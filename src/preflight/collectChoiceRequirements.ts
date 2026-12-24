import type { App } from "obsidian";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import { QA_INTERNAL_DATE_ORIGIN } from "src/constants";
import { pathAnswerWriter } from "src/formatters/fileNameDisplayFormatter";
import { hasAnswer } from "src/formatters/inputTokens";
import type { ChoiceLookup, SettingsProvider } from "src/types/pluginContext";
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type IChoice from "src/types/choices/IChoice";
import type IMacroChoice from "src/types/choices/IMacroChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import { isCaptureChoice, isMacroChoice, isTemplateChoice } from "src/types/choices/choiceGuards";
import { usesSelectionAsCaptureValue } from "src/utils/captureAction";
import { currentSelection } from "src/utils/currentFile";
import { defaultDateVariableFormat } from "src/utils/dateTokenCodec";
import { dateOriginInput } from "src/utils/resolveDateOrigin";
import type { LoadedUserScript } from "src/utils/userScript";
import { resolveExistingVariableKey } from "src/utils/valueSyntax";
import {
	countScopedCaptureTargetKeys,
	isCaptureTargetKey,
	isScopedCaptureTargetKey,
	resolveCaptureTargetVariableKey,
	unscopedAliasSatisfiesSoleCaptureTarget,
} from "./captureTargetKey";
import { collectCaptureInputs, collectTemplateInputs } from "./choiceInputs";
import { answersWaitingField, type FieldGroup, type FieldRequirement, looksUpOwnNameOnly, mergeRepeatedRequirement } from "./fieldRequirements";
import { buildFormRoster, type DeferredStep } from "./macroFormRoster";
import { plannedClocks } from "./plannedClocks";
import { type CollectorOptions, RequirementCollector } from "./RequirementCollector";
import { collectUserScriptInputs } from "./scriptInputRequirements";

/** What collecting a choice's inputs reads from the plugin. */
export type PreflightPlugin = SettingsProvider & Pick<ChoiceLookup, "findChoiceById">;

interface CollectChoiceRequirementsOptions {
	seedCaptureSelectionAsValue?: boolean;
	/**
	 * Caches user-script modules loaded to read `quickadd.inputs`, keyed by
	 * `getUserScriptPreloadKey`. Loading executes a script's top-level code, so
	 * the engine consumes these instead of loading again.
	 */
	preloadedUserScripts?: Map<string, LoadedUserScript>;
}

/** What one asker in a run needs: the choice being run, or one step of a macro. */
export interface StepRequirements {
	/** What its prepared inputs are filed under: the choice's id, or the macro command's. */
	occurrenceId: string;
	/** The Template or Capture it runs. A macro and a user script run neither. */
	choice: ITemplateChoice | ICaptureChoice | null;
	/** The heading its fields sit under. A macro's own day has none. */
	group?: FieldGroup;
	/** Its Which day, when it asks for one. */
	day?: FieldRequirement;
	/** What its texts were read with. A macro and a user script read none. */
	context?: Omit<CollectorOptions, "earlier">;
	requirements: FieldRequirement[];
}

/**
 * What a run needs, before a form decides how to ask for it. The flat form
 * ({@link collectChoiceRequirements}) and the note-discovery form
 * (`buildDiscoveryFormPlan`) are both views of this, so an input that is
 * collected here reaches both.
 */
export interface RunRequirements {
	self: StepRequirements;
	/** A macro's steps, in the order they run. */
	steps: StepRequirements[];
}

/**
 * With two capture targets in one run, the unscoped key no longer names either,
 * so each scoped key is stamped for `readPreselectedCaptureTarget` to count.
 */
function registerSiblingCaptureTargets(
	variables: Map<string, unknown>,
	steps: readonly StepRequirements[],
): void {
	const scopedIds = new Set<string>();
	for (const step of steps) {
		for (const requirement of step.requirements) {
			if (isScopedCaptureTargetKey(requirement.id)) scopedIds.add(requirement.id);
		}
	}
	if (scopedIds.size < 2) return;

	for (const id of scopedIds) {
		if (!variables.has(id)) variables.set(id, null);
	}
}

function dateOriginRequirement(
	choice: IChoice,
	choiceExecutor: Pick<IChoiceExecutor, "clocks" | "callerDay">,
): FieldRequirement | undefined {
	const { setting: dateOrigin, clocks } = dateOriginInput(choice, choiceExecutor);
	if (dateOrigin?.kind !== "ask" || clocks?.date) {
		return undefined;
	}

	return {
		id: QA_INTERNAL_DATE_ORIGIN,
		label: `Date for ${choice.name}`,
		type: "date",
		dateFormat: defaultDateVariableFormat(false),
		defaultValue: dateOrigin.defaultValue,
		source: "collected",
	};
}

/** A step's fields in the order it asks for them: its day first. */
function withDay(
	day: FieldRequirement | undefined,
	requirements: FieldRequirement[],
): FieldRequirement[] {
	if (!day) return requirements;
	return [
		day,
		...requirements.filter(
			(requirement) => requirement.id !== QA_INTERNAL_DATE_ORIGIN,
		),
	];
}

export function stepFields(step: StepRequirements): FieldRequirement[] {
	return withDay(step.day, step.requirements);
}

/** Everything one Template or Capture asks for, besides its day. */
async function collectInputs(
	app: App,
	plugin: PreflightPlugin,
	executor: IChoiceExecutor,
	choice: ITemplateChoice | ICaptureChoice,
	context: CollectorOptions,
): Promise<FieldRequirement[]> {
	const collector = new RequirementCollector(app, plugin, executor, context);
	return isTemplateChoice(choice)
		? collectTemplateInputs(collector, choice)
		: collectCaptureInputs(app, collector, choice, context.isLater);
}

/**
 * What a Template step asks for when it is applied to a note that exists, which
 * formats neither a folder nor a file name. `earlier` is what the run asks before.
 */
export async function fieldsForExistingNote(
	app: App,
	plugin: PreflightPlugin,
	executor: IChoiceExecutor,
	{ day, context }: StepRequirements,
	template: ITemplateChoice,
	earlier: ReadonlyMap<string, FieldRequirement>,
): Promise<FieldRequirement[]> {
	const applied: ITemplateChoice = {
		...template,
		fileNameFormat: { enabled: false, format: "" },
		folder: { ...template.folder, enabled: false },
	};
	return withDay(day, await collectInputs(app, plugin, executor, applied, { ...context, earlier }));
}

/**
 * Answers {{VALUE}} with the selected text when one of `choices` is a Capture
 * that takes it. The answer holds for the whole run, so every step is read with it.
 */
function seedSelectionAsValue(
	app: App,
	plugin: PreflightPlugin,
	executor: IChoiceExecutor,
	choices: readonly IChoice[],
): void {
	if (executor.variables.get("value") != null) return;
	if (!choices.some((choice) => isCaptureChoice(choice) && usesSelectionAsCaptureValue(choice, plugin.settings))) return;
	const selectedText = currentSelection(app, executor);
	if (selectedText.trim()) executor.variables.set("value", selectedText);
}

/**
 * The one place that decides what a run needs. Returns null for a choice that
 * collects nothing up front (a Multi).
 */
export async function collectRunRequirements(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IChoice,
	{ seedCaptureSelectionAsValue, preloadedUserScripts }: CollectChoiceRequirementsOptions = {},
): Promise<RunRequirements | null> {
	const day = dateOriginRequirement(choice, choiceExecutor);
	const clocks = plannedClocks(choice, choiceExecutor, choiceExecutor.variables);

	if (isTemplateChoice(choice) || isCaptureChoice(choice)) {
		if (seedCaptureSelectionAsValue) seedSelectionAsValue(app, plugin, choiceExecutor, [choice]);
		return {
			self: {
				occurrenceId: choice.id,
				choice,
				group: { id: choice.id, label: choice.name },
				day,
				context: { clocks },
				requirements: await collectInputs(app, plugin, choiceExecutor, choice, { clocks }),
			},
			steps: [],
		};
	}
	if (!isMacroChoice(choice)) return null;

	const roster = buildFormRoster(
		(id) => plugin.findChoiceById(id), choice, choiceExecutor.variables.get("value"),
	);
	if (seedCaptureSelectionAsValue) {
		seedSelectionAsValue(app, plugin, choiceExecutor,
			roster.members.flatMap((entry) => entry.kind === "choice" ? [entry.choice] : []));
	}
	const steps: StepRequirements[] = [];
	const writeAnswer = pathAnswerWriter(app, plugin, choiceExecutor.variables);
	const asked = new Map<string, FieldRequirement>();
	const addStep = (step: StepRequirements) => {
		steps.push(step);
		for (const requirement of step.requirements) if (!asked.has(requirement.id)) asked.set(requirement.id, requirement);
	};
	for (const entry of roster.members) {
		const { occurrenceId, group } = entry;
		if (entry.kind === "script") {
			const inputs = await collectUserScriptInputs(app, entry.command, preloadedUserScripts);
			const requirements = inputs.map((input) =>
				answersWaitingField(input.id, asked, choiceExecutor.variables) ? { ...input, runtimeOnly: true } : input);
			addStep({ occurrenceId, choice: null, group, requirements });
			continue;
		}
		// A day the macro sets or asks for is every step's day. Without one, a step answers its own Which day.
		const [stepDay, stepClocks] = clocks === "unknown"
			? [undefined, clocks]
			: [dateOriginRequirement(entry.choice, { clocks }), plannedClocks(entry.choice, { clocks }, choiceExecutor.variables)];
		const context = { clocks: stepClocks, isLater: entry.isLater, writeAnswer };
		addStep({
			occurrenceId,
			choice: entry.choice,
			group,
			day: stepDay,
			context,
			requirements: await collectInputs(app, plugin, choiceExecutor, entry.choice, { ...context, earlier: asked }),
		});
	}
	registerSiblingCaptureTargets(choiceExecutor.variables, steps);
	return {
		self: { occurrenceId: choice.id, choice: null, day, requirements: [] },
		steps,
	};
}

/**
 * The run's inputs as one list, each asked once: the day, then every field in
 * step order. A field several steps share sits under the first step that asks
 * for it, and each step's own day is left for that step to ask.
 */
export async function collectChoiceRequirements(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IChoice,
	options?: CollectChoiceRequirementsOptions,
): Promise<FieldRequirement[]> {
	const run = await collectRunRequirements(app, plugin, choiceExecutor, choice, options);
	if (!run) return [];

	const merged = new Map<string, FieldRequirement>();
	for (const requirement of run.self.requirements) {
		merged.set(requirement.id, requirement);
	}
	for (const step of run.steps) {
		for (const requirement of step.requirements) {
			const existing = merged.get(requirement.id);
			if (existing) mergeRepeatedRequirement(existing, requirement);
			else merged.set(requirement.id, { ...requirement, group: step.group });
		}
	}
	return withDay(run.self.day, [...merged.values()]);
}

/**
 * The ids in `run` that `variables` leave unanswered. Judged across the whole
 * run: the one-target alias answers a capture target only when it is the only
 * one, however the form groups the steps.
 */
export function unresolvedRequirementIds(
	run: RunRequirements,
	variables: Map<string, unknown>,
): Set<string> {
	const fields = new Map<string, FieldRequirement>();
	for (const step of [run.self, ...run.steps]) {
		// The step that asks first decides which answer it can reuse.
		for (const field of stepFields(step)) if (!fields.has(field.id)) fields.set(field.id, field);
	}
	return new Set(
		getUnresolvedRequirements([...fields.values()], variables).map((field) => field.id),
	);
}

export function listDeferredMacroSteps(
	plugin: Pick<ChoiceLookup, "findChoiceById">,
	choice: IMacroChoice,
	seededValue: unknown,
): DeferredStep[] {
	return buildFormRoster((id) => plugin.findChoiceById(id), choice, seededValue).deferred;
}

export function getUnresolvedRequirements(
	requirements: FieldRequirement[],
	variables: Map<string, unknown>,
): FieldRequirement[] {
	// The run counts the targets stamped in its variables
	// (readPreselectedCaptureTarget), so a list that holds only some of them,
	// such as one already filtered, must not make the alias look valid again.
	const scopedCaptureTargetCount = Math.max(
		requirements.filter((requirement) => isScopedCaptureTargetKey(requirement.id)).length,
		countScopedCaptureTargetKeys(variables),
	);

	return requirements.filter((requirement) => {
		if (requirement.unnamed) return true;
		if (isCaptureTargetKey(requirement.id)) {
			if (resolveCaptureTargetVariableKey(variables, requirement.id) !== null) {
				return false;
			}
			return !unscopedAliasSatisfiesSoleCaptureTarget(
				variables,
				requirement.id,
				scopedCaptureTargetCount,
			);
		}
		const exact = requirement.id === "mvalue" || looksUpOwnNameOnly(requirement);
		const key = exact ? requirement.id : resolveExistingVariableKey(variables, requirement.id);
		// A variable explicitly set to null is unresolved: the documented rule is
		// "missing or null".
		return key === null || !hasAnswer(variables, key);
	});
}
