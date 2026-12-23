import type { ChoiceType } from "./choiceType";
import type ICaptureChoice from "./ICaptureChoice";
import type { ChoiceBase } from "./IChoice";
import type IChoice from "./IChoice";
import type IMacroChoice from "./IMacroChoice";
import type IMultiChoice from "./IMultiChoice";
import type ITemplateChoice from "./ITemplateChoice";
import { normalizeFileOpening } from "../../utils/fileOpeningDefaults";
import { uuidv4 } from "../../utils/uuid";
import { createMacro } from "../macros/createCommand";

// A new choice is plain data, the same shape data.json gives back on the next
// load. Svelte's `$state` tracks edits inside plain objects only, so a class
// instance would behave differently until Obsidian restarts.

function choiceBase<Type extends ChoiceType>(type: Type, name: string): ChoiceBase<Type> {
	return { id: uuidv4(), name, type, command: false };
}

export function createTemplateChoice(name: string): ITemplateChoice {
	return {
		...choiceBase("Template", name),
		templatePath: "",
		fileNameFormat: { enabled: false, format: "" },
		discoverExistingNotesBeforeCreate: false,
		folder: {
			enabled: false,
			folders: [],
			chooseWhenCreatingNote: false,
			createInSameFolderAsActiveFile: false,
			chooseFromSubfolders: false,
		},
		appendLink: false,
		copyLinkToClipboard: false,
		openFile: false,
		fileOpening: normalizeFileOpening(),
		fileExistsBehavior: { kind: "prompt" },
	};
}

export function createCaptureChoice(name: string): ICaptureChoice {
	return {
		...choiceBase("Capture", name),
		appendLink: false,
		copyLinkToClipboard: false,
		captureTo: "",
		captureToActiveFile: false,
		captureToCanvasNodeId: "",
		activeFileWritePosition: "cursor",
		createFileIfItDoesntExist: { enabled: false, createWithTemplate: false, template: "" },
		format: { enabled: false, format: "" },
		// Only read once "After line…" is picked. Most After-line captures append
		// to the section and create a missing heading, so new ones start that way.
		// Saved choices keep theirs.
		insertAfter: {
			enabled: false,
			after: "",
			insertAtEnd: true,
			considerSubsections: false,
			createIfNotFound: true,
			createIfNotFoundLocation: "top",
			inline: false,
			replaceExisting: false,
			blankLineAfterMatchMode: "auto",
			promptHeading: false,
		},
		insertBefore: {
			enabled: false,
			before: "",
			createIfNotFound: false,
			createIfNotFoundLocation: "top",
		},
		newLineCapture: { enabled: false, direction: "below" },
		prepend: false,
		task: false,
		openFile: false,
		fileOpening: normalizeFileOpening(),
		templater: { afterCapture: "none" },
	};
}

export function createMacroChoice(name: string): IMacroChoice {
	return { ...choiceBase("Macro", name), runOnStartup: false, macro: createMacro(name) };
}

export function createMultiChoice(name: string, choices: IChoice[] = []): IMultiChoice {
	return { ...choiceBase("Multi", name), choices, collapsed: false };
}

const creators: Record<ChoiceType, (name: string) => IChoice> = {
	Template: createTemplateChoice,
	Capture: createCaptureChoice,
	Macro: createMacroChoice,
	Multi: (name) => createMultiChoice(name),
};

export function createChoice(type: ChoiceType, name: string): IChoice {
	const create = creators[type];
	if (!create) throw new Error(`Unknown choice type: ${type}`);
	return create(name);
}
