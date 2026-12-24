import { type App, TFile } from "obsidian";
import { CANVAS_FILE_EXTENSION_REGEX, VALUE_SYNTAX } from "src/constants";
import { captureCandidates, captureScopeFiles } from "src/engine/helpers/captureCandidates";
import { classifyCaptureTargetScope, markdownFilePathForFolderCandidate } from "src/engine/helpers/captureTargetScope";
import { restoreUserText } from "src/formatters/helpers/userText";
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import { resolveCaptureWritePosition } from "src/utils/captureAction";
import { deriveFolderMode } from "src/utils/folderMode";
import { previewGeneratedFilePath } from "src/utils/generatedFilePath";
import { resolveObsidianPropertyType } from "src/utils/obsidianPropertyTypes";
import { inheritPropertyValueType, untypedPropertyValueVariable } from "src/utils/propertyCaptureFormat";
import { shouldLeaveTemplateTitleForDiscovery } from "src/utils/templateNoteDiscoveryEligibility";
import { hasTemplatePathSyntax } from "src/utils/templatePathSyntax";
import { isFolder } from "src/utils/vaultQueries";
import { captureTargetKeyFor } from "./captureTargetKey";
import type { FieldRequirement } from "./fieldRequirements";
import type { RequirementCollector } from "./RequirementCollector";

/** What a Template asks for. Its texts are read in the order the run formats them. */
export async function collectTemplateInputs(
	collector: RequirementCollector,
	choice: ITemplateChoice,
): Promise<FieldRequirement[]> {
	const { templatePath, folder, fileNameFormat } = choice;
	if (templatePath) await collector.collect(templatePath, "templatePath");

	// Only the specified mode formats the configured folders; the engine never
	// reads them in the other modes, so a token there must not be required.
	if (folder && deriveFolderMode(folder) === "specified") {
		for (const path of folder.folders ?? []) await collector.collect(path, "folder");
	}

	// Only the enabled format is read. Collecting the implicit note-name
	// prompt of a disabled one would make the headless guard reject runs that the
	// engine satisfies from the editor selection.
	if (fileNameFormat?.enabled) await collector.collect(fileNameFormat.format, "noteTitle");
	if (templatePath) await collector.collectTemplateBody(templatePath);

	const titleFormat = fileNameFormat?.enabled ? fileNameFormat.format : VALUE_SYNTAX;
	if (shouldLeaveTemplateTitleForDiscovery(choice, titleFormat)) leaveToRun(collector, "value");
	return [...collector.requirements.values()];
}

/** What a Capture asks for. Its texts are read in the order the run formats them. */
export async function collectCaptureInputs(
	app: App,
	collector: RequirementCollector,
	choice: ICaptureChoice,
	isLater = false,
): Promise<FieldRequirement[]> {
	const captureTo = choice.captureToActiveFile ? "" : await collector.collect(choice.captureTo, "captureTarget");
	const noteIsThere = () => !isLater && (choice.captureToActiveFile || namesNoteThatExists(app, captureTo));
	if (choice.propertyCapture) {
		await collectNewNoteTemplate(collector, choice, noteIsThere);
		await collectProperty(app, collector, choice, choice.propertyCapture);
	} else {
		if (choice.format?.enabled) {
			await collector.collect(choice.format.format, "captureText", choice.eachLine ? "multiline" : undefined);
		}
		await collectNewNoteTemplate(collector, choice, noteIsThere);
		await collector.collect(lineTarget(choice), "lineTarget");
	}

	const inputs = [...collector.requirements.values()];
	const target = captureTargetRequirement(app, choice);
	// The run picks the note before it formats anything. A format token that
	// spells the reserved id must not take the picker's place.
	return target ? [target, ...inputs.filter(({ id }) => id !== target.id)] : inputs;
}

/** "Create file with template" formats the template's path and content as a Template choice does, unless the note is there already. */
async function collectNewNoteTemplate(
	collector: RequirementCollector,
	choice: ICaptureChoice,
	noteIsThere: () => boolean,
): Promise<void> {
	const { enabled, createWithTemplate, template } = choice.createFileIfItDoesntExist ?? {};
	if (!enabled || !createWithTemplate || !template || noteIsThere()) return;
	await collector.collect(template, "templatePath");
	await collector.collectTemplateBody(template);
}

/**
 * Whether a formatted "Capture to" leaves the run no other note than one that is
 * there. A path that waits for an answer, or for the note that is current by then,
 * still has a mark or a {{FILENAMECURRENT}} in it, so no note has it. A Canvas can
 * hold a card whose note is missing, and a folder, tag or property opens a picker.
 */
function namesNoteThatExists(app: App, captureTo: string): boolean {
	const { path } = previewGeneratedFilePath(restoreUserText(captureTo));
	if (CANVAS_FILE_EXTENSION_REGEX.test(path) || pickerScope(app, path)) return false;
	return app.vault.getAbstractFileByPath(markdownFilePathForFolderCandidate(path)) !== null;
}

/** One classifier, shared with CaptureTarget, so a preselected pick is honoured exactly when it was legitimately collected. */
function pickerScope(app: App, captureTo: string) {
	return classifyCaptureTargetScope(
		{
			isFolder: (path) => isFolder(app, path),
			markdownFileExists: (path) =>
				app.vault.getAbstractFileByPath(markdownFilePathForFolderCandidate(path)) instanceof TFile,
		},
		captureTo,
		false,
	);
}

async function collectProperty(
	app: App,
	collector: RequirementCollector,
	choice: ICaptureChoice,
	{ property }: NonNullable<ICaptureChoice["propertyCapture"]>,
): Promise<void> {
	const name = property.kind === "named" ? property.format : null;
	if (name !== null) await collector.collect(name, "propertyName");

	const type = name?.trim() && !hasTemplatePathSyntax(name)
		? resolveObsidianPropertyType(app, name.trim(), { registeredOnly: true })
		: null;
	const format = choice.format?.enabled ? choice.format.format : VALUE_SYNTAX;
	await collector.collect(inheritPropertyValueType(format, type), "propertyValue");
	// The run asks a value of unknown type once it has found the note's property.
	if (type === null) leaveToRun(collector, untypedPropertyValueVariable(format));
}

function lineTarget(choice: ICaptureChoice): string {
	const position = resolveCaptureWritePosition(choice);
	if (position.kind === "insertBefore") return position.insertBefore.before;
	return position.kind === "insertAfter" && !position.insertAfter.promptHeading ? position.insertAfter.after : "";
}

function leaveToRun(collector: RequirementCollector, id: string | null): void {
	const requirement = id === null ? undefined : collector.requirements.get(id);
	if (!requirement) return;
	requirement.runtimeOnly = true;
	if (id === "value") requirement.asksItself = true;
}

/** The picker for a "Capture to" that names a folder, tag or property instead of a note. */
function captureTargetRequirement(app: App, choice: ICaptureChoice): FieldRequirement | null {
	const scope = choice.captureToActiveFile ? null : pickerScope(app, choice.captureTo ?? "");
	if (!scope) return null;

	const { paths: options, labels: displayOptions, aliases: optionAliases } =
		captureCandidates(app, captureScopeFiles(app, scope));
	const createsNotes = choice.createFileIfItDoesntExist?.enabled ?? false;
	const target = {
		id: captureTargetKeyFor(choice.id),
		label: "Select capture target file",
		options,
		displayOptions,
	};
	if (options.length > 0) {
		// Searchable, with aliases, like the run's picker. A native dropdown
		// of every note in scope takes seconds to open in a large folder.
		return {
			...target,
			type: "file-picker",
			optionAliases,
			// A typed name is a new note, as in the run's picker. Outside a folder
			// it must not name any existing note (selectFileFromSet).
			...(createsNotes ? {
				suggesterConfig: { allowCustomInput: true },
				newNoteName: scope.kind === "folder" ? "scope" : "vault",
			} : {}),
		};
	}
	return createsNotes
		? {
			...target,
			type: "file-picker",
			source: "collected",
			runtimeOnly: true,
			placeholder: "Type a new note name in the capture target picker",
		}
		: { ...target, type: "dropdown", placeholder: "No files found in target scope" };
}
