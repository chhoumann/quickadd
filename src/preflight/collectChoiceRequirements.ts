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
import { isMacroChoice, isTemplateChoice } from "src/types/choices/choiceGuards";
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
	type FieldRequirement,
} from "./RequirementCollector";
import { isPathScope, type PromptScopeKind } from "src/formatters/promptScope";
import {
	captureTargetKeyFor,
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
import { usesSelectionAsCaptureValue } from "src/utils/captureAction";
import { getValueVariableBaseName } from "src/utils/valueSyntax";
import { parseChoiceInputs } from "src/typedInputs/types";
import { parseVariableExpression } from "src/typedInputs/renderValue";
import { extractReferencedVariables } from "src/typedInputs/dependencyGraph";
import { buildTypedInputRequirements, loadBaseContentsForInputs } from "./typedInputRequirements";

interface CollectChoiceRequirementsOptions {
	seedCaptureSelectionAsValue?: boolean;
	/**
	 * Caches user-script modules loaded to read `quickadd.inputs`, keyed by
	 * `getUserScriptPreloadKey`. Loading executes a script's top-level code, so
	 * the engine consumes these instead of loading again.
	 */
	preloadedUserScripts?: Map<string, LoadedUserScript>;
	/**
	 * A step of the choice being run. The caller's day answers that choice, so
	 * a step only sees the day it will inherit.
	 */
	step?: boolean;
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

/** The variable a field answers, lowercased: `work` for `work`, `Work` or `work.folder`. */
function requirementRoot(id: string): string {
	return (parseVariableExpression(getValueVariableBaseName(id))?.root ?? id).toLowerCase();
}

async function declaredInputRequirements(
	app: App,
	choiceExecutor: IChoiceExecutor,
	rawInputs: unknown,
): Promise<FieldRequirement[]> {
	const inputs = parseChoiceInputs(rawInputs);
	if (inputs.length === 0) return [];
	return buildTypedInputRequirements(app, inputs, {
		existingVariables: choiceExecutor.variables,
		activeFile: choiceExecutor.triggerContext?.activeFile ?? null,
		baseContents: await loadBaseContentsForInputs(app, inputs),
	}).requirements;
}

/**
 * Lists a choice's declared inputs ahead of the fields its format strings ask
 * for. A token that names a declared input reads that input instead of asking
 * again; it only marks the input as used in a path.
 */
function applyDeclaredInputs(
	requirements: Map<string, FieldRequirement>,
	declared: FieldRequirement[],
	pathStrings: readonly string[],
): void {
	if (declared.length === 0) return;
	const inputs = new Map(declared.map((requirement) => [requirement.id.toLowerCase(), requirement]));
	for (const name of pathStrings.flatMap(extractReferencedVariables)) {
		const input = inputs.get(name.toLowerCase());
		if (input) input.pathContext = true;
	}
	const scanned = [...requirements];
	requirements.clear();
	for (const requirement of declared) requirements.set(requirement.id, requirement);
	for (const [id, requirement] of scanned) {
		const input = inputs.get(requirementRoot(id));
		if (!input) requirements.set(id, requirement);
		else if (requirement.pathContext) input.pathContext = true;
	}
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

	applyDeclaredInputs(
		collector.requirements,
		await declaredInputRequirements(app, choiceExecutor, choice.inputs),
		[
			choice.templatePath ?? "",
			...(choice.folder && deriveFolderMode(choice.folder) === "specified" ? choice.folder.folders ?? [] : []),
			choice.fileNameFormat?.enabled ? choice.fileNameFormat.format : "",
		],
	);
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

	if (!choice.propertyCapture && choice.insertAfter?.enabled && !choice.insertAfter.promptHeading) {
		await scanContentWithTemplateIncludes(
			app,
			collector,
			choice.insertAfter.after,
			"lineTarget",
		);
	}

	if (!choice.propertyCapture && choice.insertBefore?.enabled) {
		await scanContentWithTemplateIncludes(
			app,
			collector,
			choice.insertBefore.before,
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

	applyDeclaredInputs(
		collector.requirements,
		await declaredInputRequirements(app, choiceExecutor, choice.inputs),
		[choice.captureTo ?? "", createWithTemplate?.createWithTemplate ? createWithTemplate.template ?? "" : ""],
	);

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

async function collectForMacroChoice(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IMacroChoice,
	options?: CollectChoiceRequirementsOptions,
): Promise<FieldRequirement[]> {
	const roster = buildFormRoster(
		(id) => plugin.findChoiceById(id), choice, choiceExecutor.variables.get("value"),
	);
	const merged = new Map<string, FieldRequirement>();
	// Declared inputs by lowercased name, so every step's use of one shares its field.
	const inputs = new Map<string, FieldRequirement>();
	let afterTemplateStep = false;
	const seedCaptureSelectionAsValue =
		options?.seedCaptureSelectionAsValue ?? false;

	for (const entry of roster.members) {
		const collected =
			entry.kind === "script"
				? await collectUserScriptRequirements(
						app,
						entry.command,
						options?.preloadedUserScripts,
					)
				: isTemplateChoice(entry.choice)
					? Array.from(
							(
								await collectForTemplateChoice(
									app,
									plugin,
									choiceExecutor,
									entry.choice,
								)
							).requirements.values(),
						)
					: Array.from(
							(
								await collectForCaptureChoice(
									app,
									plugin,
									choiceExecutor,
									entry.choice,
									seedCaptureSelectionAsValue,
								)
							).requirements.values(),
						);

		for (const requirement of collected) {
			const root = requirementRoot(requirement.id);
			// A Template step names the note it creates `createdNote` for the steps after it.
			if (afterTemplateStep && root === "creatednote") continue;
			const input = inputs.get(root);
			if (input) {
				if (requirement.typedInput) mergeRepeatedRequirement(input, requirement);
				else if (requirement.pathContext) input.pathContext = true;
				continue;
			}
			if (requirement.typedInput) {
				const field = { ...requirement, group: entry.group };
				for (const [id, earlier] of merged) {
					if (requirementRoot(id) !== root) continue;
					merged.delete(id);
					if (earlier.pathContext) field.pathContext = true;
				}
				inputs.set(root, field);
				merged.set(field.id, field);
				continue;
			}
			const existing = merged.get(requirement.id);
			if (existing) {
				mergeRepeatedRequirement(existing, requirement);
				continue;
			}
			merged.set(requirement.id, { ...requirement, group: entry.group });
		}
		if (entry.kind === "choice" && isTemplateChoice(entry.choice)) afterTemplateStep = true;
	}

	registerSiblingCaptureTargets(choiceExecutor.variables, merged);

	return Array.from(merged.values());
}

function registerSiblingCaptureTargets(
	variables: Map<string, unknown>,
	merged: Map<string, FieldRequirement>,
): void {
	const scopedIds: string[] = [];
	for (const requirement of merged.values()) {
		if (isScopedCaptureTargetKey(requirement.id)) scopedIds.push(requirement.id);
	}
	if (scopedIds.length < 2) return;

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

function withDateOriginRequirement(
	choice: IChoice,
	choiceExecutor: Pick<IChoiceExecutor, "clocks" | "callerDay">,
	requirements: FieldRequirement[],
): FieldRequirement[] {
	const dateRequirement = dateOriginRequirement(choice, choiceExecutor);
	if (!dateRequirement) return requirements;
	return [
		dateRequirement,
		...requirements.filter(
			(requirement) => requirement.id !== QA_INTERNAL_DATE_ORIGIN,
		),
	];
}

export async function collectChoiceRequirements(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IChoice,
	options?: CollectChoiceRequirementsOptions,
): Promise<FieldRequirement[]> {
	let requirements: FieldRequirement[];
	if (isMacroChoice(choice)) {
		requirements = await collectForMacroChoice(app, plugin, choiceExecutor, choice, options);
	} else if (isTemplateChoice(choice)) {
		const collector = await collectForTemplateChoice(app, plugin, choiceExecutor, choice);
		requirements = [...collector.requirements.values()];
	} else if (choice.type === "Capture") {
		const collector = await collectForCaptureChoice(
			app, plugin, choiceExecutor, choice as ICaptureChoice,
			options?.seedCaptureSelectionAsValue ?? false,
		);
		requirements = [...collector.requirements.values()];
	} else {
		return [];
	}
	return withDateOriginRequirement(
		choice,
		options?.step
			? { clocks: dateOriginInput(choice, choiceExecutor).clocks }
			: choiceExecutor,
		requirements,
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
	const scopedCaptureTargetCount = requirements.filter((requirement) =>
		isScopedCaptureTargetKey(requirement.id),
	).length;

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
