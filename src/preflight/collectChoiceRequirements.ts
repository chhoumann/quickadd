import { captureCandidates, captureScopeFiles } from "src/engine/helpers/captureCandidates";
import { getQuickAddScriptInputs, toFieldRequirement } from "./scriptInputRequirements";
import { mergeRepeatedRequirement } from "./fieldRequirements";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { currentSelection } from "src/utils/currentFile";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import {
	MAX_TEMPLATE_INCLUSION_DEPTH,
	QA_INTERNAL_DATE_ORIGIN,
	VALUE_SYNTAX,
} from "src/constants";
import type { ChoiceLookup, SettingsProvider } from "src/types/pluginContext";

/** What collecting a choice's inputs reads from the plugin. */
export type PreflightPlugin = SettingsProvider & Pick<ChoiceLookup, "findChoiceById">;
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type IChoice from "src/types/choices/IChoice";
import { isCaptureChoice, isMacroChoice, isTemplateChoice } from "src/types/choices/choiceGuards";
import { dateOriginInput } from "src/utils/resolveDateOrigin";
import type IMacroChoice from "src/types/choices/IMacroChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import type { IUserScript } from "src/types/macros/IUserScript";
import { shouldLeaveTemplateTitleForDiscovery } from "src/utils/templateNoteDiscoveryEligibility";
import { collectTemplateIncludePaths } from "src/utils/templateIncludes";
import { getTemplateFile } from "src/utils/templateFolderUtils";
import { isFolder } from "src/utils/vaultQueries";
import { deriveFolderMode } from "src/utils/folderMode";
import { log } from "src/logger/logManager";
import {
	getUserScriptPreloadKey,
	isUserScriptLoadError,
	loadUserScript,
	type LoadedUserScript,
} from "src/utils/userScript";
import { hasTemplatePathSyntax } from "src/utils/templatePathSyntax";
import {
	classifyCaptureTargetScope,
	markdownFilePathForFolderCandidate,
} from "src/engine/helpers/captureTargetScope";
import { resolveExistingVariableKey } from "src/utils/valueSyntax";
import { inheritPropertyValueType, untypedPropertyValueVariable } from "src/utils/propertyCaptureFormat";
import { resolveObsidianPropertyType } from "src/utils/obsidianPropertyTypes";
import {
	RequirementCollector,
	type FieldGroup,
	type FieldRequirement,
} from "./RequirementCollector";
import { isPathScope, type PromptScopeKind } from "src/formatters/promptScope";
import {
	captureTargetKeyFor,
	countScopedCaptureTargetKeys,
	isCaptureTargetKey,
	isScopedCaptureTargetKey,
	resolveCaptureTargetVariableKey,
	unscopedAliasSatisfiesSoleCaptureTarget,
} from "./captureTargetKey";
import {
	buildFormRoster,
	type DeferredStep,
} from "./macroFormRoster";
import { defaultDateVariableFormat } from "../utils/dateTokenCodec";
import { resolveCaptureWritePosition, usesSelectionAsCaptureValue } from "src/utils/captureAction";

interface CollectChoiceRequirementsOptions {
	seedCaptureSelectionAsValue?: boolean;
	/**
	 * Caches user-script modules loaded to read `quickadd.inputs`, keyed by
	 * `getUserScriptPreloadKey`. Loading executes a script's top-level code, so
	 * the engine consumes these instead of loading again.
	 */
	preloadedUserScripts?: Map<string, LoadedUserScript>;
}

interface CollectRunRequirementsOptions extends CollectChoiceRequirementsOptions {
	/**
	 * The choice is a step of the one being run. The caller's day answers that
	 * choice, so a step only sees the day it will inherit.
	 */
	step?: boolean;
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

async function readTemplate(app: App, path: string): Promise<string> {
	const file = getTemplateFile(app, path);
	return file ? await app.vault.cachedRead(file) : "";
}

async function scanContentWithTemplateIncludes(
	app: App,
	collector: RequirementCollector,
	content: string,
	scope: PromptScopeKind = "generic",
	templateStack = new Set<string>(),
	depth = 0,
): Promise<void> {
	const pathContext = isPathScope(scope);
	// templatesToScan is a queue for this content scan. Clear it before and
	// after scanning so refs from unrelated strings are not drained together.
	const rawTemplateRefs = collectTemplateIncludePaths(content);
	collector.templatesToScan.clear();
	await collector.scanString(content, pathContext, scope);
	const nested = [...collector.templatesToScan].filter((ref) =>
		rawTemplateRefs.has(ref),
	);
	collector.templatesToScan.clear();

	if (depth >= MAX_TEMPLATE_INCLUSION_DEPTH) return;

	for (const ref of nested) {
		if (templateStack.has(ref)) continue;
		// Skip a template already fully scanned at an equal or shallower depth;
		// without this a dense DAG re-scans each template once per path. Keyed per
		// context: a template reached again from a path string must be re-scanned
		// to mark its variables as path context.
		const memoKey = `${pathContext ? "path" : "content"}:${ref}`;
		const scannedDepth = collector.scannedTemplateRefDepths.get(memoKey);
		if (scannedDepth !== undefined && scannedDepth <= depth) continue;
		collector.scannedTemplateRefDepths.set(memoKey, depth);
		templateStack.add(ref);
		try {
			await scanContentWithTemplateIncludes(
				app,
				collector,
				await readTemplate(app, ref),
				scope,
				templateStack,
				depth + 1,
			);
		} finally {
			templateStack.delete(ref);
		}
	}
}

/**
 * Collects requirements from a template source path and, when resolvable, its
 * body. Shared by Template choices and Capture "create with template". The path
 * string is always scanned; a path that uses format syntax depends on the very
 * answers being collected, so its body is left to run time (and logged).
 */
async function scanTemplateSource(
	app: App,
	collector: RequirementCollector,
	templatePath: string,
): Promise<void> {
	// The template PATH is path context; the template BODY is content.
	await collector.scanString(templatePath, true, "templatePath");
	await scanTemplateBody(app, collector, templatePath);
}

async function scanTemplateBody(
	app: App,
	collector: RequirementCollector,
	templatePath: string,
): Promise<void> {
	if (hasTemplatePathSyntax(templatePath)) {
		log.logMessage(
			`Preflight: template path "${templatePath}" uses format syntax; its body's prompts are collected at run time, not in the one-page form.`,
		);
		return;
	}

	await scanContentWithTemplateIncludes(
		app,
		collector,
		await readTemplate(app, templatePath),
		"noteBody",
		new Set([templatePath]),
	);
}

async function collectForTemplateChoice(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: ITemplateChoice,
): Promise<RequirementCollector> {
	const collector = new RequirementCollector(app, plugin, choiceExecutor);

	// Scanned in the order the run asks: the template path, the folder, the
	// file name, then the template's content.
	if (choice.templatePath) {
		await collector.scanString(choice.templatePath, true, "templatePath");
	}

	// Only the specified mode formats the configured folders; the engine never
	// reads them in the other modes, so a token there must not be required.
	if (choice.folder && deriveFolderMode(choice.folder) === "specified") {
		for (const folder of choice.folder.folders ?? []) {
			await scanContentWithTemplateIncludes(
				app,
				collector,
				folder,
				"folder",
			);
		}
	}

	// Only the enabled format is scanned. Collecting the implicit note-name
	// prompt of a disabled one would make the headless guard reject runs that the
	// engine satisfies from the editor selection.
	if (choice.fileNameFormat?.enabled) {
		await scanContentWithTemplateIncludes(
			app,
			collector,
			choice.fileNameFormat.format,
			"noteTitle",
		);
	}

	if (choice.templatePath) {
		await scanTemplateBody(app, collector, choice.templatePath);
	}

	const format = choice.fileNameFormat?.enabled
		? choice.fileNameFormat.format
		: VALUE_SYNTAX;
	if (shouldLeaveTemplateTitleForDiscovery(choice, format)) {
		const valueRequirement = collector.requirements.get("value");
		if (valueRequirement) valueRequirement.runtimeOnly = true;
	}

	return collector;
}

async function collectForCaptureChoice(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: ICaptureChoice,
	seedCaptureSelectionAsValue: boolean,
): Promise<RequirementCollector> {
	const collector = new RequirementCollector(app, plugin, choiceExecutor);

	await scanContentWithTemplateIncludes(
		app,
		collector,
		choice.captureTo,
		"captureTarget",
	);
	if (choice.propertyCapture?.property.kind === "named") {
		await scanContentWithTemplateIncludes(
			app,
			collector,
			choice.propertyCapture.property.format,
			"propertyName",
		);
	}

	const captureFormat = choice.format?.enabled ? choice.format.format : VALUE_SYNTAX;
	const propertyName = choice.propertyCapture?.property.kind === "named"
		? choice.propertyCapture.property.format.trim() : null;
	const knownPropertyType = propertyName && !hasTemplatePathSyntax(propertyName)
		? resolveObsidianPropertyType(app, propertyName, { registeredOnly: true }) : null;
	if (choice.format?.enabled || choice.propertyCapture) {
		collector.valueTakesLines = !!choice.eachLine && !choice.propertyCapture;
		await scanContentWithTemplateIncludes(
			app,
			collector,
			choice.propertyCapture ? inheritPropertyValueType(captureFormat, knownPropertyType) : captureFormat,
			choice.propertyCapture ? "propertyValue" : "captureText",
		);
		collector.valueTakesLines = false;
	}

	if (choice.propertyCapture && knownPropertyType === null) {
		const key = untypedPropertyValueVariable(captureFormat);
		const requirement = key === null ? undefined : collector.requirements.get(key);
		if (requirement) requirement.runtimeOnly = true;
	}

	const writePosition = resolveCaptureWritePosition(choice);
	if (writePosition.kind === "insertAfter" && !writePosition.insertAfter.promptHeading) {
		await scanContentWithTemplateIncludes(
			app,
			collector,
			writePosition.insertAfter.after,
			"lineTarget",
		);
	}

	if (writePosition.kind === "insertBefore") {
		await scanContentWithTemplateIncludes(
			app,
			collector,
			writePosition.insertBefore.before,
			"lineTarget",
		);
	}

	// "Create file with template" resolves format tokens in the template path, so
	// mirror the Template-choice preflight.
	const createWithTemplate = choice.createFileIfItDoesntExist;
	if (
		createWithTemplate?.enabled &&
		createWithTemplate.createWithTemplate &&
		createWithTemplate.template
	) {
		await scanTemplateSource(app, collector, createWithTemplate.template);
	}

	// One classifier, shared with CaptureChoiceEngine, so a preselected pick is
	// honoured exactly when it was legitimately collected.
	const captureScope = classifyCaptureTargetScope(
		{
			isFolder: (path) => isFolder(app, path),
			markdownFileExists: (path) =>
				app.vault.getAbstractFileByPath(
					markdownFilePathForFolderCandidate(path),
				) instanceof TFile,
		},
		choice.captureTo ?? "",
		choice.captureToActiveFile,
	);

	if (captureScope) {
		const {
			paths: options,
			labels: displayOptions,
			aliases: optionAliases,
		} = captureCandidates(app, captureScopeFiles(app, captureScope));
		const allowCreateTarget =
			choice.createFileIfItDoesntExist?.enabled ?? false;
		const captureTargetId = captureTargetKeyFor(choice.id);
		if (options.length === 0 && allowCreateTarget) {
			collector.requirements.set(captureTargetId, {
				id: captureTargetId,
				label: "Select capture target file",
				type: "file-picker",
				source: "collected",
				options,
				displayOptions,
				runtimeOnly: true,
				placeholder: "Type a new note name in the capture target picker",
			});
		} else if (options.length === 0) {
			collector.requirements.set(captureTargetId, {
				id: captureTargetId,
				label: "Select capture target file",
				type: "dropdown",
				options,
				displayOptions,
				placeholder: "No files found in target scope",
			});
		} else {
			// Searchable, with aliases, like the run's picker. A native dropdown
			// of every note in scope takes seconds to open in a large folder.
			collector.requirements.set(captureTargetId, {
				id: captureTargetId,
				label: "Select capture target file",
				type: "file-picker",
				options,
				displayOptions,
				optionAliases,
				// A typed name is a new note, as in the run's picker. Outside a folder
				// it must not name any existing note (selectFileFromSet).
				...(allowCreateTarget ? {
					suggesterConfig: { allowCustomInput: true },
					newNoteName: captureScope.kind === "folder" ? "scope" : "vault",
				} : {}),
			});
		}
		// The run picks the note before it formats anything, so the form lists
		// the picker first. It is set after the scans above so that no format
		// token can merge into this reserved id; move the other fields after it.
		for (const [id, requirement] of [...collector.requirements]) {
			if (id === captureTargetId) continue;
			collector.requirements.delete(id);
			collector.requirements.set(id, requirement);
		}
	}

	if (seedCaptureSelectionAsValue) {
		if (usesSelectionAsCaptureValue(choice, plugin.settings)) {
			const existingValue = choiceExecutor.variables.get("value");
			if (existingValue === undefined || existingValue === null) {
				const selectedText = currentSelection(app, choiceExecutor);
				if (selectedText.trim().length > 0) {
					choiceExecutor.variables.set("value", selectedText);
				}
			}
		}
	}

	return collector;
}

async function collectUserScriptRequirements(
	app: App,
	userScriptCommand: IUserScript,
	preloadedUserScripts?: Map<string, LoadedUserScript>,
): Promise<FieldRequirement[]> {
	const requirements: FieldRequirement[] = [];
	try {
		// Reuse an already-loaded module and cache what we load, so the engine does
		// not run the module body again. The key is member-aware because the
		// cached `script` is the drilled export.
		const cacheKey = getUserScriptPreloadKey(userScriptCommand);
		let loaded =
			cacheKey !== undefined
				? preloadedUserScripts?.get(cacheKey)
				: undefined;
		if (loaded === undefined) {
			loaded = await loadUserScript(userScriptCommand, app, {
				reportLoadErrors: false,
			});
			if (cacheKey !== undefined && loaded !== undefined) {
				preloadedUserScripts?.set(cacheKey, loaded);
			}
		}
		const scriptInputs = getQuickAddScriptInputs(loaded?.script);
		for (const input of scriptInputs) {
			const requirement = toFieldRequirement(input);
			if (requirement) requirements.push(requirement);
		}
	} catch (error) {
		const scriptPath = userScriptCommand.path ?? userScriptCommand.id;
		const message = error instanceof Error ? error.message : String(error);
		if (isUserScriptLoadError(error)) {
			log.logMessage(
				`QuickAdd preflight could not inspect user script '${scriptPath}': ${message}`,
			);
			return requirements;
		}
		log.logWarning(
			`Preflight could not inspect user script '${scriptPath}': ${message}`,
		);
	}

	return requirements;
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

async function collectForChoice(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: ITemplateChoice | ICaptureChoice,
	seedCaptureSelectionAsValue: boolean,
): Promise<FieldRequirement[]> {
	const collector = isTemplateChoice(choice)
		? await collectForTemplateChoice(app, plugin, choiceExecutor, choice)
		: await collectForCaptureChoice(app, plugin, choiceExecutor, choice, seedCaptureSelectionAsValue);
	return [...collector.requirements.values()];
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
	options: CollectRunRequirementsOptions = {},
): Promise<RunRequirements | null> {
	const seedCaptureSelectionAsValue = options.seedCaptureSelectionAsValue ?? false;
	const dayOf = (asker: IChoice, asStep: boolean) => dateOriginRequirement(
		asker,
		asStep
			? { clocks: dateOriginInput(asker, choiceExecutor).clocks }
			: choiceExecutor,
	);
	const day = dayOf(choice, options.step ?? false);

	if (isMacroChoice(choice)) {
		const roster = buildFormRoster(
			(id) => plugin.findChoiceById(id), choice, choiceExecutor.variables.get("value"),
		);
		const steps: StepRequirements[] = [];
		for (const entry of roster.members) {
			steps.push(entry.kind === "script"
				? {
					occurrenceId: entry.occurrenceId,
					choice: null,
					group: entry.group,
					requirements: await collectUserScriptRequirements(
						app, entry.command, options.preloadedUserScripts,
					),
				}
				: {
					occurrenceId: entry.occurrenceId,
					choice: entry.choice,
					group: entry.group,
					day: dayOf(entry.choice, true),
					requirements: await collectForChoice(
						app, plugin, choiceExecutor, entry.choice, seedCaptureSelectionAsValue,
					),
				});
		}
		registerSiblingCaptureTargets(choiceExecutor.variables, steps);
		return {
			self: { occurrenceId: choice.id, choice: null, day, requirements: [] },
			steps,
		};
	}

	if (!isTemplateChoice(choice) && !isCaptureChoice(choice)) return null;
	return {
		self: {
			occurrenceId: choice.id,
			choice,
			group: { id: choice.id, label: choice.name },
			day,
			requirements: await collectForChoice(
				app, plugin, choiceExecutor, choice, seedCaptureSelectionAsValue,
			),
		},
		steps: [],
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
			if (existing) {
				mergeRepeatedRequirement(existing, requirement);
				continue;
			}
			merged.set(requirement.id, { ...requirement, group: step.group });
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
		for (const field of stepFields(step)) fields.set(field.id, field);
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
		const resolvedKey = resolveExistingVariableKey(variables, requirement.id);
		// A variable explicitly set to null is unresolved (the documented rule is
		// "missing or null"); resolveExistingVariableKey only rejects undefined,
		// so re-check the resolved value here.
		if (!resolvedKey) return true;
		return variables.get(resolvedKey) == null;
	});
}
