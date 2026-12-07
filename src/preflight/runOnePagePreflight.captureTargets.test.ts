import { createCaptureChoice, createPreflightPlugin, createTemplateChoice } from "../../tests/helpers/preflight/choices";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import type IChoice from "src/types/choices/IChoice";
import type IMacroChoice from "src/types/choices/IMacroChoice";
import { CommandType } from "src/types/macros/CommandType";
import type { INestedChoiceCommand } from "src/types/macros/QuickCommands/INestedChoiceCommand";
import { QA_INTERNAL_CAPTURE_TARGET_FILE_PATH } from "src/constants";
import { captureTargetKeyFor, isCaptureTargetKey, readPreselectedCaptureTarget } from "./captureTargetKey";
import { getUnresolvedRequirements } from "./collectChoiceRequirements";
import type { FieldRequirement } from "./fieldRequirements";
import { runOnePagePreflight } from "./runOnePagePreflight";

const { modalOpenMock } = vi.hoisted(() => ({ modalOpenMock: vi.fn() }));

vi.mock("./OnePageInputModal", () => ({
	OnePageInputModal: class {
		waitForClose = Promise.resolve({});
		fileSelections = new Map();
		multiSelections = new Map();
		discoverySelections = new Map();
		constructor(...args: unknown[]) {
			modalOpenMock(...args);
		}
	},
}));
vi.mock("src/utils/vaultQueries", () => ({
	getMarkdownFilesInFolder: () => [],
	getMarkdownFilesMatchingFilter: () => [],
	getMarkdownFilesWithTag: () => [],
	getMarkdownFilesWithProperty: () => [],
	isFolder: (_app: unknown, path: string) => path === "Projects" || path === "Inbox",
}));
vi.mock("src/utils/templateFolderUtils", () => ({
	getTemplateFile: (_app: App, path: string) => ({ path }),
}));
vi.mock("src/logger/logManager", () => ({ log: { logMessage: vi.fn(), logWarning: vi.fn() } }));

const app = {
	vault: { cachedRead: async () => "", getAbstractFileByPath: () => null, getMarkdownFiles: () => [] },
	metadataCache: { getFileCache: () => null },
	workspace: {
		getActiveViewOfType: () => ({ editor: { getSelection: () => "" } }),
		getActiveFile: () => null,
	},
} as unknown as App;
const plugin = { ...createPreflightPlugin(), findChoiceById: () => null } as never;

function nested(choice: IChoice, id: string): INestedChoiceCommand {
	return { id, name: choice.name, type: CommandType.NestedChoice, choice };
}

const CAP_A = captureTargetKeyFor("cap-a");
const CAP_B = captureTargetKeyFor("cap-b");

/** A note-discovery Template, then two Captures that each pick a note from a folder. */
function discoveryMacroWithTwoFolderCaptures(): IMacroChoice {
	const note = { ...createTemplateChoice("Templates/Note.md"), id: "tpl", name: "Note", discoverExistingNotesBeforeCreate: true };
	const first = { ...createCaptureChoice("Projects"), id: "cap-a", name: "First" };
	const second = { ...createCaptureChoice("Inbox"), id: "cap-b", name: "Second" };
	return {
		id: "macro", name: "Macro", type: "Macro", command: false, runOnStartup: false,
		macro: { id: "macro", name: "Macro", commands: [nested(note, "note"), nested(first, "first"), nested(second, "second")] },
	};
}

/** The first Capture's target is answered, and the one-target alias is set too. */
function firstAnsweredWithAlias(): IChoiceExecutor {
	return {
		...createChoiceExecutor(),
		execute: vi.fn(),
		variables: new Map<string, unknown>([
			[CAP_A, "Projects/Atlas.md"],
			[QA_INTERNAL_CAPTURE_TARGET_FILE_PATH, "Projects/Shared.md"],
		]),
	};
}

beforeEach(() => {
	modalOpenMock.mockClear();
});

describe("two folder Captures, one already answered, with the one-target alias set", () => {
	it("still asks for the second Capture's note in the discovery form, as the run will", async () => {
		const executor = firstAnsweredWithAlias();

		await runOnePagePreflight(app, plugin, executor, discoveryMacroWithTwoFolderCaptures());

		const shown = modalOpenMock.mock.calls[0]?.[1] as FieldRequirement[] | undefined;
		expect(shown?.map((field) => field.id).filter(isCaptureTargetKey)).toEqual([CAP_B]);
		// The run sees two targets, so it refuses the alias for the second.
		expect(readPreselectedCaptureTarget(executor.variables, "cap-a")).toBe("Projects/Atlas.md");
		expect(readPreselectedCaptureTarget(executor.variables, "cap-b")).toBeUndefined();
	});

	it("judges the alias by the targets the run has, not by the ones left in the list", () => {
		const variables = new Map<string, unknown>([
			[CAP_A, "Projects/Atlas.md"],
			[CAP_B, null],
			[QA_INTERNAL_CAPTURE_TARGET_FILE_PATH, "Projects/Shared.md"],
		]);
		const onlyTheSecond: FieldRequirement[] = [{ id: CAP_B, label: "Select capture target file", type: "file-picker" }];

		expect(getUnresolvedRequirements(onlyTheSecond, variables).map((field) => field.id)).toEqual([CAP_B]);
		expect(readPreselectedCaptureTarget(variables, "cap-b")).toBeUndefined();
	});
});
