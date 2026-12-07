import type { App } from "obsidian";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import type { PreflightPlugin } from "./collectChoiceRequirements";
import type IChoice from "src/types/choices/IChoice";
import { isCaptureChoice, isMacroChoice, isTemplateChoice } from "src/types/choices/choiceGuards";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import { RESERVED_VARIABLE_PREFIX, VALUE_SYNTAX } from "src/constants";
import type { TemplateNoteSelection } from "src/utils/templateNoteDiscovery";
import { shouldRunTemplateNoteDiscovery } from "src/utils/templateNoteDiscoveryEligibility";
import { getExistingNoteAction } from "src/template/fileExistsPolicy";
import { commandListOf, isCommandLike } from "src/utils/macroUtils";
import { currentSelection } from "src/utils/currentFile";
import { classifyStep } from "./macroCommandRole";
import { collectRunRequirements, stepFields, unresolvedRequirementIds } from "./collectChoiceRequirements";
import type { FieldGroup, FieldRequirement } from "./RequirementCollector";
import { mergeRepeatedRequirement } from "./fieldRequirements";
import { isDiscoveryMacro, markDiscoveryMacro, setPreparedChoiceInputs } from "./preparedChoiceInputs";
import { usesSelectionAsCaptureValue } from "src/utils/captureAction";

export interface DiscoveryNoteField {
	id: string;
	choice: ITemplateChoice;
	group: FieldGroup;
}

export interface DiscoveryFormConfig {
	notes: DiscoveryNoteField[];
	visibleForNotes: Map<string, DiscoveryInputCondition[]>;
	fieldUsages: Map<string, DiscoveryFieldUsage[]>;
}

type DiscoveryFieldMetadata = FieldRequirement;

type DiscoveryFieldUsage =
	| { kind: "always"; metadata: DiscoveryFieldMetadata }
	| {
		kind: "note";
		noteId: string;
		create: DiscoveryFieldMetadata;
		existing: DiscoveryFieldMetadata | null;
	};

export function resolveDiscoveryFieldRequirement(
	usages: readonly DiscoveryFieldUsage[],
	selections: ReadonlyMap<string, TemplateNoteSelection>,
): FieldRequirement | null {
	const active = usages.flatMap((usage) => {
		if (usage.kind === "always") return [usage.metadata];
		const selection = selections.get(usage.noteId);
		if (selection?.kind === "create") return [usage.create];
		return selection?.kind === "existing" && usage.existing ? [usage.existing] : [];
	});
	if (active.length === 0) return null;
	// The flat form's rule for a field several steps share, over the steps the
	// picked notes leave asking for it.
	const [first, ...rest] = active;
	const resolved: FieldRequirement = {
		...first,
		optional: Boolean(first.optional),
		pathContext: Boolean(first.pathContext),
		runtimeOnly: Boolean(first.runtimeOnly),
	};
	for (const metadata of rest) mergeRepeatedRequirement(resolved, metadata);
	return resolved;
}

function fieldMetadata(requirement: FieldRequirement): DiscoveryFieldMetadata {
	return { ...requirement };
}

interface DiscoveryInputCondition {
	noteId: string;
	includeExisting: boolean;
}

export function acceptsDiscoverySelection(
	condition: DiscoveryInputCondition,
	selections: ReadonlyMap<string, TemplateNoteSelection>,
): boolean {
	const selection = selections.get(condition.noteId);
	return selection?.kind === "create" || (condition.includeExisting && selection?.kind === "existing");
}

interface DiscoveryFormStep {
	occurrenceId: string;
	choiceId: string;
	noteId: string | null;
	bindings: Map<string, { variable: string; condition: DiscoveryInputCondition | null }>;
}

interface DiscoveryFormPlan {
	requirements: FieldRequirement[];
	config: DiscoveryFormConfig;
	steps: DiscoveryFormStep[];
}

function needsDiscovery(choice: IChoice, executor: IChoiceExecutor): choice is ITemplateChoice {
	return isTemplateChoice(choice) && shouldRunTemplateNoteDiscovery(
		choice,
		choice.fileNameFormat.enabled ? choice.fileNameFormat.format : VALUE_SYNTAX,
		executor.variables.get("value"),
	);
}

/**
 * Lays the run's requirements out one step at a time, around the note each
 * discovery Template picks. It decides nothing about what a step needs: that
 * is `collectRunRequirements`, which the flat form reads too.
 */
export async function buildDiscoveryFormPlan(
	app: App,
	plugin: PreflightPlugin,
	executor: IChoiceExecutor,
	choice: IChoice,
): Promise<DiscoveryFormPlan | null> {
	if (isMacroChoice(choice)) {
		for (const command of commandListOf(choice.macro?.commands)) {
			if (!isCommandLike(command)) continue;
			const role = classifyStep(command, (id) => plugin.findChoiceById(id));
			if (role.collect.kind === "scanChoice" && needsDiscovery(role.collect.choice, executor)) {
				markDiscoveryMacro(executor, choice.id);
			}
		}
		if (!isDiscoveryMacro(executor, choice.id)) return null;
	} else if (!needsDiscovery(choice, executor)) {
		return null;
	}

	const run = await collectRunRequirements(app, plugin, executor, choice, {
		preloadedUserScripts: executor.preloadedUserScripts,
	});
	if (!run) return null;

	const requirements = new Map<string, FieldRequirement>();
	const consumers = new Map<string, Array<DiscoveryInputCondition | null>>();
	const config: DiscoveryFormConfig = { notes: [], visibleForNotes: new Map(), fieldUsages: new Map() };
	const steps: DiscoveryFormStep[] = [];
	// A Template run on its own is its only step, and the caller's day is its to answer.
	const stepsAreNested = isMacroChoice(choice);
	const unresolved = unresolvedRequirementIds(run, executor.variables);
	for (const asker of [run.self, ...run.steps]) {
		const collected = stepFields(asker).filter((field) => unresolved.has(field.id));
		// A macro with nothing of its own to ask prepares nothing, so the form
		// for the steps after a discovery boundary still opens.
		if (asker === run.self && stepsAreNested && collected.length === 0) continue;

		const group = asker.group ? { ...asker.group, id: asker.occurrenceId } : undefined;
		const child = asker.choice;
		const discovery = child !== null && needsDiscovery(child, executor) ? child : null;
		const noteId = discovery ? `${RESERVED_VARIABLE_PREFIX}note.${asker.occurrenceId}` : null;
		const step: DiscoveryFormStep = {
			occurrenceId: asker.occurrenceId,
			choiceId: child?.id ?? asker.occurrenceId,
			noteId,
			bindings: new Map(),
		};
		steps.push(step);
		if (discovery && noteId && group) {
			config.notes.push({ id: noteId, choice: discovery, group });
			requirements.set(noteId, { id: noteId, label: "Note", type: "text", pathContext: true, group });
		}
		const existingNoteInputs = new Map<string, FieldRequirement>();
		if (discovery && getExistingNoteAction(discovery.existingNoteAction) !== "open") {
			// Applied to a note that exists, the Template formats neither a folder nor a file name.
			const existingTarget: ITemplateChoice = {
				...discovery,
				fileNameFormat: { enabled: false, format: "" },
				folder: { ...discovery.folder, enabled: false },
			};
			const existing = await collectRunRequirements(app, plugin, executor, existingTarget, { step: stepsAreNested });
			for (const requirement of existing ? stepFields(existing.self) : []) {
				existingNoteInputs.set(requirement.id, requirement);
			}
		}
		const captureSelection = child && isCaptureChoice(child) && usesSelectionAsCaptureValue(child, plugin.settings)
			? currentSelection(app, executor)
			: "";
		for (const requirement of collected) {
			if (discovery && requirement.id === "value") continue;
			const id = requirement.id === "value" ? `${RESERVED_VARIABLE_PREFIX}value.${asker.occurrenceId}` : requirement.id;
			const condition = noteId ? { noteId, includeExisting: existingNoteInputs.has(requirement.id) } : null;
			step.bindings.set(id, { variable: requirement.id, condition });
			const usages = config.fieldUsages.get(id) ?? [];
			const existingNoteRequirement = existingNoteInputs.get(requirement.id);
			const field: FieldRequirement = {
				...requirement, id,
				...(group ? { group } : {}),
				...(requirement.id === "value" && captureSelection.trim()
					? { defaultValue: captureSelection } : {}),
			};
			usages.push(noteId ? {
				kind: "note", noteId, create: fieldMetadata(field),
				existing: existingNoteRequirement ? fieldMetadata(existingNoteRequirement) : null,
			} : { kind: "always", metadata: fieldMetadata(field) });
			config.fieldUsages.set(id, usages);
			const existing = requirements.get(id);
			if (existing) {
				mergeRepeatedRequirement(existing, requirement);
			} else {
				requirements.set(id, field);
			}
			const owners = consumers.get(id) ?? [];
			owners.push(condition);
			consumers.set(id, owners);
		}
	}
	for (const [id, owners] of consumers) {
		if (!owners.includes(null)) {
			config.visibleForNotes.set(id, owners.filter((owner): owner is DiscoveryInputCondition => owner !== null));
		}
	}
	return { requirements: [...requirements.values()], config, steps };
}

export function storeDiscoveryFormAnswers(
	executor: IChoiceExecutor,
	plan: DiscoveryFormPlan,
	answers: ReadonlyMap<string, unknown>,
	selections: ReadonlyMap<string, TemplateNoteSelection>,
): void {
	for (const step of plan.steps) {
		const discovery = step.noteId ? selections.get(step.noteId) ?? null : null;
		const values = new Map<string, unknown>();
		for (const [fieldId, { variable, condition }] of step.bindings) {
			if ((!condition || acceptsDiscoverySelection(condition, selections)) && answers.has(fieldId)) {
				values.set(variable, answers.get(fieldId));
			}
		}
		setPreparedChoiceInputs(executor, step.occurrenceId, { choiceId: step.choiceId, values, discovery });
	}
}
