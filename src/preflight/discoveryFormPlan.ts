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
import { collectRunRequirements, fieldsForExistingNote, stepFields, type StepRequirements, unresolvedRequirementIds } from "./collectChoiceRequirements";
import type { FieldGroup, FieldRequirement } from "./fieldRequirements";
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

type DiscoveryFieldUsage =
	| { kind: "always"; metadata: FieldRequirement }
	| {
		kind: "note";
		noteId: string;
		create: FieldRequirement;
		existing: FieldRequirement | null;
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

export interface DiscoveryFormPlan {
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

/** Whether the choice, or a step of the macro, picks an existing note or a new title before anything else. */
function opensOnNotePicker(plugin: PreflightPlugin, executor: IChoiceExecutor, choice: IChoice): boolean {
	if (!isMacroChoice(choice)) return needsDiscovery(choice, executor);
	const steps = commandListOf(choice.macro?.commands)
		.filter(isCommandLike)
		.map((command) => classifyStep(command, (id) => plugin.findChoiceById(id)).collect);
	if (steps.some((step) => step.kind === "scanChoice" && needsDiscovery(step.choice, executor))) {
		markDiscoveryMacro(executor, choice.id);
	}
	return isDiscoveryMacro(executor, choice.id);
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
	if (!opensOnNotePicker(plugin, executor, choice)) return null;
	const run = await collectRunRequirements(app, plugin, executor, choice, {
		preloadedUserScripts: executor.preloadedUserScripts,
	});
	if (!run) return null;

	const planner = new DiscoveryPlanner(app, plugin, executor);
	const unresolved = unresolvedRequirementIds(run, executor.variables);
	for (const asker of [run.self, ...run.steps]) {
		const inputs = stepFields(asker).filter((field) => unresolved.has(field.id));
		// A macro with nothing of its own to ask prepares nothing, so the form
		// for the steps after a discovery boundary still opens.
		if (asker === run.self && isMacroChoice(choice) && inputs.length === 0) continue;
		await planner.addStep(asker, inputs);
	}
	return planner.plan();
}

class DiscoveryPlanner {
	private readonly fields = new Map<string, FieldRequirement>();
	private readonly notes: DiscoveryNoteField[] = [];
	private readonly usages = new Map<string, DiscoveryFieldUsage[]>();
	private readonly steps: DiscoveryFormStep[] = [];

	constructor(
		private readonly app: App,
		private readonly plugin: PreflightPlugin,
		private readonly executor: IChoiceExecutor,
	) {}

	async addStep(asker: StepRequirements, inputs: FieldRequirement[]): Promise<void> {
		const { occurrenceId, choice, group: asked } = asker;
		const group = asked && { ...asked, id: occurrenceId };
		const discovery = choice && needsDiscovery(choice, this.executor) ? choice : null;
		const noteId = discovery ? `${RESERVED_VARIABLE_PREFIX}note.${occurrenceId}` : null;
		const step: DiscoveryFormStep = { occurrenceId, choiceId: choice?.id ?? occurrenceId, noteId, bindings: new Map() };
		this.steps.push(step);
		if (discovery && noteId && group) {
			this.notes.push({ id: noteId, choice: discovery, group });
			this.fields.set(noteId, { id: noteId, label: "Note", type: "text", pathContext: true, group });
		}

		const forExistingNote = discovery ? await this.existingNoteInputs(asker, discovery, inputs) : null;
		const selection = this.selectionAnsweringValue(choice);
		for (const input of inputs) {
			// Every step has a {{VALUE}} of its own here, so the run asks what depends on one.
			if (input.dependsOn?.ids.includes("value")) continue;
			const field: FieldRequirement = { ...input, ...(group ? { group } : {}) };
			if (input.id === "value") {
				// The note picker answers the title of the note it creates.
				if (discovery) continue;
				// Each step's {{VALUE}} has its own answer. Every other name is shared.
				field.id = `${RESERVED_VARIABLE_PREFIX}value.${occurrenceId}`;
				field.defaultValue = selection ?? field.defaultValue;
			}
			this.addUse(step, input.id, field, forExistingNote?.get(input.id) ?? null);
		}
	}

	/** `existing` is the field as the step asks for it when an existing note is picked, or null when it does not. */
	private addUse(step: DiscoveryFormStep, variable: string, field: FieldRequirement, existing: FieldRequirement | null): void {
		const { noteId } = step;
		step.bindings.set(field.id, {
			variable,
			condition: noteId === null ? null : { noteId, includeExisting: existing !== null },
		});
		this.usages.set(field.id, [...(this.usages.get(field.id) ?? []), noteId === null
			? { kind: "always", metadata: { ...field } }
			: { kind: "note", noteId, create: { ...field }, existing: existing && { ...existing } }]);
		const shared = this.fields.get(field.id);
		if (shared) mergeRepeatedRequirement(shared, field);
		else this.fields.set(field.id, field);
	}

	/** What `step` asks for, out of `inputs`, when an existing note is picked for it. */
	private async existingNoteInputs(
		step: StepRequirements,
		template: ITemplateChoice,
		inputs: FieldRequirement[],
	): Promise<Map<string, FieldRequirement>> {
		if (getExistingNoteAction(template.existingNoteAction) === "open") return new Map();
		const earlier = new Map([...this.fields, ...inputs.map((field) => [field.id, field] as const)]);
		const fields = await fieldsForExistingNote(this.app, this.plugin, this.executor, step, template, earlier);
		return new Map(fields.map((field) => [field.id, field]));
	}

	private selectionAnsweringValue(choice: StepRequirements["choice"]): string | undefined {
		if (!choice || !isCaptureChoice(choice) || !usesSelectionAsCaptureValue(choice, this.plugin.settings)) return undefined;
		const selection = currentSelection(this.app, this.executor);
		return selection.trim() ? selection : undefined;
	}

	plan(): DiscoveryFormPlan {
		// A field only notes ask for is shown once one of them is picked.
		const visibleForNotes = new Map<string, DiscoveryInputCondition[]>();
		for (const [id, usages] of this.usages) {
			const conditions = usages.flatMap((usage) =>
				usage.kind === "note" ? [{ noteId: usage.noteId, includeExisting: usage.existing !== null }] : []);
			if (conditions.length === usages.length) visibleForNotes.set(id, conditions);
		}
		return {
			requirements: [...this.fields.values()],
			config: { notes: this.notes, visibleForNotes, fieldUsages: this.usages },
			steps: this.steps,
		};
	}
}

export function storeDiscoveryFormAnswers(
	executor: IChoiceExecutor,
	plan: DiscoveryFormPlan,
	answers: ReadonlyMap<string, unknown>,
	selections: ReadonlyMap<string, TemplateNoteSelection>,
	/** The plan's fields, as the answers left them. */
	fields: readonly FieldRequirement[] = plan.requirements,
): void {
	const answerKeys = new Map(fields.map(({ id, answerKey }) => [id, answerKey]));
	for (const step of plan.steps) {
		const discovery = step.noteId ? selections.get(step.noteId) ?? null : null;
		const values = new Map<string, unknown>();
		for (const [fieldId, { variable, condition }] of step.bindings) {
			const answerKey = answerKeys.get(fieldId);
			if ((!condition || acceptsDiscoverySelection(condition, selections)) && answers.has(answerKey ?? fieldId)) {
				values.set(answerKey ?? variable, answers.get(answerKey ?? fieldId));
			}
		}
		setPreparedChoiceInputs(executor, step.occurrenceId, { choiceId: step.choiceId, values, discovery });
	}
}
