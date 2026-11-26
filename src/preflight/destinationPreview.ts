import { TFile, TFolder, type App } from "obsidian";
import {
	BASE_FILE_EXTENSION_REGEX,
	CANVAS_FILE_EXTENSION_REGEX,
	MARKDOWN_FILE_EXTENSION_REGEX,
	VALUE_SYNTAX,
} from "src/constants";
import { classifyCaptureTargetScope, markdownFilePathForFolderCandidate } from "src/engine/helpers/captureTargetScope";
import { FileNameDisplayFormatter } from "src/formatters/fileNameDisplayFormatter";
import type { PromptScopeKind } from "src/formatters/promptScope";
import { declaredInputNames } from "src/typedInputs/prepareInputs";
import { parseVariableToken, VARIABLE_TOKEN_PATTERN } from "src/typedInputs/renderValue";
import type { ChoiceInputDefinition } from "src/typedInputs/types";
import { isCaptureChoice, isMacroChoice, isTemplateChoice } from "src/types/choices/choiceGuards";
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type IChoice from "src/types/choices/IChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import type { RunClocks } from "src/types/dateOrigin";
import type { FormatterPluginContext } from "src/types/pluginContext";
import { deriveFolderMode } from "src/utils/folderMode";
import { parentFolderPath } from "src/utils/pathUtils";
import { isFolder } from "src/utils/vaultQueries";
import type { PreflightPlugin } from "./collectChoiceRequirements";
import { buildFormRoster } from "./macroFormRoster";
import type { DestinationPreview, DestinationPreviewSegment } from "./onePagePreview";

type DestinationStep = ITemplateChoice | ICaptureChoice;

/** The step whose destination the form shows: the choice, or a macro's first Template step, else its first Capture step. */
export function destinationStep(
	plugin: PreflightPlugin,
	choice: IChoice,
	seededValue: unknown,
): DestinationStep | null {
	if (isTemplateChoice(choice)) return deriveFolderMode(choice.folder) === "prompt" ? null : choice;
	if (isCaptureChoice(choice)) return choice;
	if (!isMacroChoice(choice)) return null;
	const steps = buildFormRoster((id) => plugin.findChoiceById(id), choice, seededValue).members
		.flatMap((entry) => (entry.kind === "choice" ? [entry.choice] : []));
	return steps.find((step) => isTemplateChoice(step) && deriveFolderMode(step.folder) !== "prompt")
		?? steps.find((step) => isCaptureChoice(step))
		?? null;
}

export interface DestinationPreviewContext {
	/** The run's variables with the form's answers over them, typed answers last. */
	variables: ReadonlyMap<string, unknown>;
	clocks?: RunClocks;
	activeFile: TFile | null;
}

function trimSlashes(path: string): string {
	return path.trim().replace(/^\/+|\/+$/g, "");
}

/** Formats `text` as the run formats it for `scope`, so `{{work}}` reads as a name in a path. */
async function formatAs(formatter: FileNameDisplayFormatter, scope: PromptScopeKind, text: string): Promise<string> {
	return trimSlashes(await formatter.withPromptScope(scope, text, () => formatter.format(text)));
}

/** The folder the run creates the note in, or null when the run asks for one. */
async function createdNoteFolder(
	app: App,
	choice: ITemplateChoice,
	activeFile: TFile | null,
	formatter: FileNameDisplayFormatter,
): Promise<string | null> {
	const folder = choice.folder;
	switch (deriveFolderMode(folder)) {
		case "specified":
			return folder.folders.length === 1 && !folder.chooseFromSubfolders
				? formatAs(formatter, "folder", folder.folders[0])
				: null;
		case "active-file":
			return activeFile ? parentFolderPath(activeFile.path) : null;
		case "obsidian-default": {
			const parent = app.fileManager.getNewFileParent(activeFile?.path ?? "");
			return parent.isRoot() ? "" : parent.path;
		}
		case "prompt":
			return null;
	}
}

function templateExtension(templatePath: string): string {
	if (CANVAS_FILE_EXTENSION_REGEX.test(templatePath)) return ".canvas";
	if (BASE_FILE_EXTENSION_REGEX.test(templatePath)) return ".base";
	return ".md";
}

/** Mirrors TemplateChoiceEngine.resolveNewNotePath for a single known folder. */
async function createdNotePath(
	app: App,
	choice: ITemplateChoice,
	activeFile: TFile | null,
	formatter: FileNameDisplayFormatter,
): Promise<string | null> {
	const folder = await createdNoteFolder(app, choice, activeFile, formatter);
	if (folder === null) return null;
	formatter.setTargetFolderPath(folder);
	const name = await formatAs(
		formatter,
		"noteTitle",
		choice.fileNameFormat?.enabled ? choice.fileNameFormat.format : VALUE_SYNTAX,
	);
	if (!name) return null;
	const prefixed = folder !== "" && name.startsWith(`${folder}/`);
	const vaultRelative = !prefixed && !choice.folder.enabled && name.includes("/") &&
		app.vault.getAbstractFileByPath(name.split("/")[0]) instanceof TFolder;
	const fileName = (prefixed ? name.slice(folder.length + 1) : name)
		.replace(MARKDOWN_FILE_EXTENSION_REGEX, "")
		.replace(CANVAS_FILE_EXTENSION_REGEX, "")
		.replace(BASE_FILE_EXTENSION_REGEX, "");
	const base = folder === "" || vaultRelative ? fileName : `${folder}/${fileName}`;
	return `${base}${templateExtension(choice.templatePath)}`;
}

/** The note a Capture writes to, or null when a picker or the active note decides. */
async function captureNotePath(app: App, choice: ICaptureChoice, formatter: FileNameDisplayFormatter): Promise<string | null> {
	const captureTo = choice.captureTo ?? "";
	const pickerScope = classifyCaptureTargetScope(
		{
			isFolder: (path) => isFolder(app, path),
			markdownFileExists: (path) =>
				app.vault.getAbstractFileByPath(markdownFilePathForFolderCandidate(path)) instanceof TFile,
		},
		captureTo,
		choice.captureToActiveFile,
	);
	if (choice.captureToActiveFile || pickerScope || !captureTo.trim()) return null;
	const target = await formatAs(formatter, "captureTarget", captureTo);
	if (!target || isFolder(app, target)) return null;
	return /\.(md|canvas|base)$/i.test(target) ? target : `${target}.md`;
}

function placeholderLabelForToken(
	rawInner: string,
	isSoleFileName: boolean,
	inputsByLowerName: ReadonlyMap<string, ChoiceInputDefinition>,
): string {
	const trimmed = rawInner.trim();
	if (/^(value|name)$/i.test(trimmed)) return isSoleFileName ? "Untitled" : "…";
	const parsed = parseVariableToken(trimmed);
	if (!parsed) return isSoleFileName ? "Untitled" : "…";
	if (isSoleFileName && parsed.path.length === 0) return "Untitled";
	const def = inputsByLowerName.get(parsed.root.toLowerCase());
	const base = def?.label?.trim() || parsed.root;
	return parsed.path.length > 0 ? `<${base} ${parsed.path.join(" ")}>` : `<${base}>`;
}

/**
 * Replaces any still-empty `{{...}}` tokens with calm muted placeholders so
 * raw double-brace syntax never flashes or stares at the user in the modal.
 */
function buildDestinationSegments(
	rawPath: string,
	inputs: readonly ChoiceInputDefinition[] | undefined,
): { path: string; segments?: DestinationPreviewSegment[] } {
	const inputsByLowerName = new Map(
		(inputs ?? []).map((input) => [input.name.toLowerCase(), input] as const),
	);
	const lastSlash = rawPath.lastIndexOf("/");
	const dotExt = rawPath.search(/\.(md|canvas|base)$/i);
	const fileNameStart = lastSlash + 1;
	const fileNameEnd = dotExt > fileNameStart ? dotExt : rawPath.length;

	const segments: DestinationPreviewSegment[] = [];
	let cursor = 0;
	let hasPlaceholder = false;
	for (const match of rawPath.matchAll(VARIABLE_TOKEN_PATTERN)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		if (start > cursor) segments.push({ text: rawPath.slice(cursor, start) });
		const isSoleFileName = start === fileNameStart && end === fileNameEnd;
		segments.push({
			text: placeholderLabelForToken(match[1], isSoleFileName, inputsByLowerName),
			placeholder: true,
		});
		hasPlaceholder = true;
		cursor = end;
	}
	if (!hasPlaceholder) return { path: rawPath };
	if (cursor < rawPath.length) segments.push({ text: rawPath.slice(cursor) });
	return { path: segments.map((segment) => segment.text).join(""), segments };
}

/** Where the step will write, as far as the form's current answers say. */
export async function previewDestination(
	app: App,
	plugin: FormatterPluginContext,
	step: DestinationStep,
	context: DestinationPreviewContext,
): Promise<DestinationPreview | null> {
	const formatter = new FileNameDisplayFormatter(app, plugin);
	formatter.setRunClocks(context.clocks);
	formatter.setPromptRunContext({ declaredInputNames: declaredInputNames(step.inputs) });
	formatter.seedAnswers(Object.fromEntries(context.variables));
	const rawPath = isTemplateChoice(step)
		? await createdNotePath(app, step, context.activeFile, formatter)
		: await captureNotePath(app, step, formatter);
	if (!rawPath) return null;
	const { path, segments } = buildDestinationSegments(rawPath, step.inputs);
	const error = formatter.diagnostics.list().find((diagnostic) => diagnostic.severity === "error");
	return {
		path,
		...(segments ? { segments } : {}),
		...(error ? { error: error.message } : {}),
	};
}
