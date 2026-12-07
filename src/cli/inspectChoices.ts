import type { CliData } from "obsidian";
import { ChoiceExecutor } from "../choiceExecutor";
import type { ChoiceRuntimePlugin } from "../types/pluginContext";
import type IChoice from "../types/choices/IChoice";
import type IMacroChoice from "../types/choices/IMacroChoice";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import type ITemplateChoice from "../types/choices/ITemplateChoice";
import { resolveCaptureWritePosition, toCliWritePosition } from "../utils/captureAction";
import { deriveFolderMode } from "../utils/folderMode";
import { flattenChoicesWithPath } from "../utils/choiceUtils";
import { collectChoiceRequirements, getUnresolvedRequirements, listDeferredMacroSteps } from "../preflight/collectChoiceRequirements";
import { analysePackagePreview, readQuickAddPackage } from "../services/packageImportService";
import { decodeAssetPreview, type AssetPreviewContent, type PackagePreview } from "../services/packagePreview";
import { applyInvocationDate } from "../utils/resolveDateOrigin";
import { describeChoice, extractVariables, isTruthy, missingFlagFor, resolveChoiceFromParams, resolveCurrentNote, RESERVED_CHECK_PARAMS, setExecutorVariables, toDetailedFieldSummary, toMissingFieldSummary } from "./params";
import { describeCurrentNoteUse, type CurrentNoteUse } from "./currentNoteUse";

interface CliChoiceSummary {
	id: string;
	name: string;
	type: IChoice["type"];
	command: boolean;
	path: string;
	runnable: boolean;
	currentNote: CurrentNoteUse;
	writes?: Record<string, string | boolean>;
}
const SUPPORTED_LIST_TYPES = new Set(["template", "capture", "macro", "multi"]);

/**
 * What a Template or Capture writes, read from its stored settings with the
 * same rules the choice builder and engines use, so a caller (a person or an
 * agent) can pick the right choice without opening it. Formats stay
 * unexpanded; `<ask>` marks a part QuickAdd asks for at run time.
 */
function describeWrites(choice: IChoice): CliChoiceSummary["writes"] {
	if (choice.type === "Capture") {
		const capture = choice as ICaptureChoice;
		const resolved = resolveCaptureWritePosition(capture);
		const writes: Record<string, string | boolean> = {
			target: capture.captureToActiveFile ? "<active file>" : capture.captureTo,
			position: toCliWritePosition(resolved),
		};
		if (resolved.kind === "insertAfter") {
			writes.line = resolved.insertAfter.promptHeading ? "<ask>" : resolved.insertAfter.after;
		} else if (resolved.kind === "insertBefore") {
			writes.line = resolved.insertBefore.before ?? "";
		} else if (resolved.kind === "property") {
			const property = resolved.propertyCapture.property;
			writes.property = property.kind === "named" ? property.format : "<ask>";
		}
		writes.format = capture.format?.enabled ? capture.format.format : "{{VALUE}}";
		// Task and One entry per line don't apply to a property capture.
		if (resolved.kind !== "property") {
			if (capture.task) writes.task = true;
			if (capture.eachLine) writes.eachLine = true;
		}
		const create = capture.createFileIfItDoesntExist;
		if (create?.enabled && create.createWithTemplate && create.template) writes.createWithTemplate = create.template;
		return writes;
	}
	if (choice.type === "Template") {
		const template = choice as ITemplateChoice;
		// A list must not fail on one hand-edited choice, so read defensively.
		const folder = template.folder ?? { enabled: false, folders: [] };
		const mode = deriveFolderMode(folder);
		return {
			template: template.templatePath,
			folder:
				mode === "obsidian-default" ? "<default>" :
				mode === "active-file" ? "<active file's folder>" :
				mode === "specified" && folder.folders?.length === 1 && !folder.chooseFromSubfolders ? folder.folders[0] :
				"<ask>",
			fileName: template.fileNameFormat?.enabled ? template.fileNameFormat.format : "{{VALUE}}",
		};
	}
	return undefined;
}

async function summarizeChoices(
	plugin: ChoiceRuntimePlugin,
	choices: IChoice[],
): Promise<CliChoiceSummary[]> {
	const summaries: CliChoiceSummary[] = [];
	for (const { choice, path } of flattenChoicesWithPath(choices)) {
		summaries.push({
			id: choice.id,
			name: choice.name,
			type: choice.type,
			command: choice.command,
			path: path.join(" / "),
			runnable: choice.type !== "Multi",
			currentNote: await describeCurrentNoteUse(plugin, choice),
			writes: describeWrites(choice),
		});
	}
	return summaries;
}

export async function listChoicesHandler(plugin: ChoiceRuntimePlugin, params: CliData) {
	const rawType = typeof params.type === "string" ? params.type.trim() : "";
	const type = rawType.toLowerCase();
	if (type && !SUPPORTED_LIST_TYPES.has(type)) {
		return { ok: false, error: `Invalid type filter '${rawType}'.` };
	}
	const choices = (await summarizeChoices(plugin, plugin.settings.choices)).filter((choice) =>
		(!type || choice.type.toLowerCase() === type) &&
		(!isTruthy(params.commands) || choice.command),
	);
	return { ok: true, count: choices.length, choices };
}

export async function checkChoiceHandler(
	plugin: ChoiceRuntimePlugin,
	params: CliData,
) {
	const choice = resolveChoiceFromParams(plugin, params);
	if (choice.type === "Multi") {
		return {
			ok: false,

			error: "Multi choices are interactive and cannot be checked via CLI.",
			choice: await describeChoice(plugin, choice),
		};
	}

	const variables = extractVariables(params, RESERVED_CHECK_PARAMS);
	const choiceExecutor = new ChoiceExecutor(
		plugin.app,
		plugin,
	);
	const current = resolveCurrentNote(plugin.app, params);
	if (current !== undefined) choiceExecutor.setCurrentFile(current);
	setExecutorVariables(choiceExecutor, variables);
	// The day `quickadd:run date=` would use, so a "Which day" ask it answers
	// is not reported missing.
	if (!applyInvocationDate(choiceExecutor, params.date)) {
		return {
			ok: false,
			error: `Could not parse date origin '${params.date}'.`,
			choice: await describeChoice(plugin, choice),
		};
	}

	const requirements = await collectChoiceRequirements(
		plugin.app,
		plugin,
		choiceExecutor,
		choice,
	);
	const unresolved = getUnresolvedRequirements(
		requirements,
		choiceExecutor.variables,
	);
	const summarize = isTruthy(params.fields)
		? toDetailedFieldSummary
		: toMissingFieldSummary;

	return {
		ok: unresolved.length === 0,

		choice: await describeChoice(plugin, choice),
		requiredInputCount: requirements.length,
		missingInputCount: unresolved.length,
		missing: unresolved.map(summarize),
		missingFlags: unresolved.map(missingFlagFor),
		...(choice.type === "Macro"
			? { deferred: listDeferredMacroSteps(plugin, choice as IMacroChoice, choiceExecutor.variables.get("value")) }
			: {}),
	};
}

export async function previewPackageHandler(
	plugin: ChoiceRuntimePlugin,
	params: CliData,
) {
	const path =
		typeof params.path === "string" ? params.path.trim() : "";
	if (!path) {
		return {
			ok: false,

			error: "Missing package path. Provide path=<vault-path>.",
		};
	}

	const { pkg } = await readQuickAddPackage(plugin.app, path);
	const preview = await analysePackagePreview(
		plugin.app,
		plugin.settings.choices,
		pkg,
	);

	const response: { ok: boolean; preview: PackagePreview; contents?: Array<{ path: string } & AssetPreviewContent> } = {
		ok: true,

		preview,
	};

	if (isTruthy(params.decode)) {
		response.contents = preview.files.map((file) => ({
			path: file.originalPath,
			...decodeAssetPreview(pkg, file.originalPath),
		}));
	}

	return response;
}
