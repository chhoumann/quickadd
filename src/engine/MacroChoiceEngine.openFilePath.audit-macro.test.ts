import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { describe, expect, it, vi, beforeEach, afterEach, afterAll } from "vitest";

const { formatFileNameMock, openFileMock, setPromptRunContextMock } =
	vi.hoisted(() => ({
	formatFileNameMock: vi.fn(async (path: string) => path),
	setPromptRunContextMock: vi.fn(),
	openFileMock: vi.fn(
		async (_app: unknown, _file: unknown, _options?: unknown) => {}
	),
	}));

vi.mock("../quickAddApi", () => ({ createQuickAddApi: vi.fn() }));
vi.mock("../gui/GenericSuggester/genericSuggester", () => ({
	default: class GenericSuggesterMock {
		static Suggest() {
			return Promise.resolve(undefined);
		}
	},
}));
vi.mock("../main", () => ({
	default: class QuickAddMock {},
}));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({}));
vi.mock("../quickAddSettingsTab", () => ({
	DEFAULT_SETTINGS: {},
	QuickAddSettingsTab: class {},
}));
vi.mock("../settingsStore", () => ({
	settingsStore: {
		getState: () => ({
			ai: {},
			disableOnlineFeatures: false,
			showInputCancellationNotification: false,
		}),
	},
}));
vi.mock("../formatters/completeFormatter", () => ({
	CompleteFormatter: class CompleteFormatterMock {
		formatFileName = formatFileNameMock;
		// The engine hands its ad-hoc formatter the choice name and a per-command
		// draft scope before formatting the path (issue #1546).
		setPromptRunContext = setPromptRunContextMock;
	},
}));
vi.mock("../utils/userScript", () => ({
	getUserScript: vi.fn(),
	loadUserScript: vi.fn(),
}));
vi.mock("../utils/fileOpening", () => ({
	openFile: openFileMock,
}));
vi.mock("../quickAddInstance", () => ({
	getQuickAddInstance: vi.fn(() => ({})),
}));
vi.mock("../ai/AIAssistant", () => ({
	runAIAssistant: vi.fn(),
}));
vi.mock("../ai/aiHelpers", () => ({
	getModelByName: vi.fn(),
	getModelNames: vi.fn().mockReturnValue([]),
	getModelProvider: vi.fn().mockReturnValue({ apiKey: "" }),
}));

import type { App, WorkspaceLeaf } from "obsidian";
import { TFile } from "obsidian";
import { MacroChoiceEngine } from "./MacroChoiceEngine";
import { createOpenFileCommand } from "../types/macros/createCommand";
import type { IMacro } from "../types/macros/commands";
import type IMacroChoice from "../types/choices/IMacroChoice";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { createQuickAddApi } from "../quickAddApi";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { promptCancelled } from "../errors/UserCancelError";

const getApiMock = createQuickAddApi as unknown as ReturnType<typeof vi.fn>;

function makeFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	return file;
}

function createEngine(filePath: string | string[], existingPaths: Record<string, TFile>, originLeaf?: WorkspaceLeaf) {
	const app = {
		vault: {
			getAbstractFileByPath: vi.fn(
				(path: string) => existingPaths[path] ?? null
			),
		},
	} as unknown as App;

	const plugin = {
		getChoiceById: vi.fn(),
		getChoiceByName: vi.fn(),
	} as unknown as any;

	const macro: IMacro = {
		name: "Test macro",
		id: "macro-id",
		commands: [filePath].flat().map((path) => createOpenFileCommand(path)),
	};

	const choice: IMacroChoice = {
		name: "Test choice",
		id: "choice-id",
		type: "Macro",
		command: false,
		macro,
		runOnStartup: false,
	};

	const choiceExecutor: IChoiceExecutor = {
		...createChoiceExecutor(),
		execute: vi.fn(),
		variables: new Map<string, unknown>(),
	};

	const engine = new MacroChoiceEngine(
		app,
		plugin,
		testFormatterRuntime(app, plugin),
		choice,
		choiceExecutor,
		new Map<string, unknown>(),
		{ originLeaf },
	);

	return { engine, choiceExecutor };
}

describe("MacroChoiceEngine executeOpenFile path validation", () => {
	beforeEach(() => {
		getApiMock.mockReturnValue({});
		formatFileNameMock.mockClear();
		openFileMock.mockClear();
	});

	afterEach(() => {
		getApiMock.mockClear();
	});

	afterAll(() => {
		getApiMock.mockReset();
	});

	it("opens a legitimate file whose name contains '..'", async () => {
		const file = makeFile("log..2024.md");
		const { engine } = createEngine("log..2024.md", {
			"log..2024.md": file,
		});

		await engine.run();

		expect(openFileMock).toHaveBeenCalledTimes(1);
		expect(openFileMock.mock.calls[0][1]).toBe(file);
	});

	it("opens it from the leaf the macro was started in", async () => {
		const leaf = {} as WorkspaceLeaf;
		await createEngine("Next.md", { "Next.md": makeFile("Next.md") }, leaf).engine.run();
		expect(openFileMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.anything(), expect.objectContaining({ originLeaf: leaf }));
	});

	it("still rejects an actual '..' traversal segment", async () => {
		const file = makeFile("../secret.md");
		const { engine } = createEngine("../secret.md", {
			"../secret.md": file,
		});

		await engine.run();

		expect(openFileMock).not.toHaveBeenCalled();
	});

	it("rejects a '..' segment that Windows collapses from trailing dots or spaces", async () => {
		const file = makeFile(".. /secret.md");
		const { engine } = createEngine(".. /secret.md", {
			".. /secret.md": file,
		});

		await engine.run();

		expect(openFileMock).not.toHaveBeenCalled();
	});
});

describe("MacroChoiceEngine executeOpenFile cancellation", () => {
	beforeEach(() => {
		getApiMock.mockReturnValue({});
		formatFileNameMock.mockClear();
		openFileMock.mockClear();
	});

	it("stops the macro when a prompt in the path is dismissed, instead of running the next step", async () => {
		const { engine, choiceExecutor } = createEngine(["{{VALUE}}.md", "Next.md"], {
			"Next.md": makeFile("Next.md"),
		});
		choiceExecutor.signalAbort = vi.fn();
		formatFileNameMock.mockRejectedValueOnce(promptCancelled());

		await engine.run();

		expect(formatFileNameMock).toHaveBeenCalledTimes(1);
		expect(openFileMock).not.toHaveBeenCalled();
		expect(choiceExecutor.signalAbort).toHaveBeenCalledTimes(1);
	});
});
