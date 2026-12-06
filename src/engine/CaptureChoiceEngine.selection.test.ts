// @vitest-environment jsdom
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownView, Notice, prepareFuzzySearch, TFile, TFolder, View, type App, type SearchMatches } from "obsidian";
import InputSuggester from "src/gui/InputSuggester/inputSuggester";
import { CaptureChoiceEngine } from "./CaptureChoiceEngine";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { getMarkdownFilesInFolder, getMarkdownFilesMatchingFilter, getMarkdownFilesWithProperty, isFolder } from "../utils/vaultQueries";
import { insertOnNewLineBelow, insertFileLinkToCurrentNote, setMarkdownCursorAtOffset } from "../utils/editorInsertion";
import { jumpToNextTemplaterCursorIfPossible, overwriteTemplaterOnce, templaterParseTemplate } from "../utils/templaterIntegration";
import { openFile } from "../utils/fileOpening";
import { QA_INTERNAL_CAPTURE_TARGET_FILE_PATH } from "../constants";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { MacroAbortError } from "../errors/MacroAbortError";
import { InputPromptDraftHandler } from "../utils/InputPromptDraftHandler";
import { InputPromptDraftStore } from "../utils/InputPromptDraftStore";
import { log } from "../logger/logManager";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import type * as VaultFiles from "./vaultFiles";
import type * as TemplaterIntegration from "../utils/templaterIntegration";

const {
	setUseSelectionAsCaptureValueMock,
	setTitleMock,
	singleTemplateRunMock,
	promptResponses,
	promptHydratedValues,
	createdClipboardAttachmentPaths,
} = vi.hoisted(() => ({
	setUseSelectionAsCaptureValueMock: vi.fn(),
	setTitleMock: vi.fn(),
	singleTemplateRunMock: vi.fn(async () => ""),
	promptResponses: [] as string[],
	promptHydratedValues: [] as string[],
	createdClipboardAttachmentPaths: [] as string[],
}));

// The vault write is replaced per test; every other test creates through the real one.
const { createFileWithInputMock, realVaultFiles } = vi.hoisted(() => ({
	createFileWithInputMock: vi.fn(),
	realVaultFiles: {} as { createFileWithInput?: (...args: unknown[]) => unknown },
}));
vi.mock("./vaultFiles", async (importOriginal) => {
	const actual = await importOriginal<typeof VaultFiles>();
	realVaultFiles.createFileWithInput = actual.createFileWithInput as never;
	return { ...actual, createFileWithInput: createFileWithInputMock };
});

vi.mock("../formatters/captureChoiceFormatter", () => ({
	CaptureChoiceFormatter: class {
		setLinkToCurrentFileBehavior() {}
		setUseSelectionAsCaptureValue(value: boolean) {
			setUseSelectionAsCaptureValueMock(value);
		}
		setTitle(value: string) {
			setTitleMock(value);
		}
		setDestinationFile() {}
		setPromptRunContext() {}
		setDestinationSourcePath() {}
		async withTemplatePropertyCollection<T>(work: () => Promise<T>) {
			return await work();
		}
		async formatContentOnly(content: string) {
			if (/\{\{clipboard\}\}/i.test(content)) {
				createdClipboardAttachmentPaths.push("Clipboard image.png");
				return content.replace(/\{\{clipboard\}\}/gi, "![[Clipboard image.png]]");
			}

			if (!/\{\{value\}\}/i.test(content)) return content;

			const draftHandler = new InputPromptDraftHandler(
				{
					kind: "single",
					header: "Capture Choice",
					placeholder: "",
				},
				() => true,
			);
			const hydrated = draftHandler.hydrate("");
			promptHydratedValues.push(hydrated);
			const submitted = promptResponses.shift() ?? hydrated;
			draftHandler.markChanged();
			draftHandler.persist(submitted, true);

			return content.replace(/\{\{value\}\}/gi, submitted);
		}
		async formatContentWithFile(content: string) {
			if (/\{\{clipboard\}\}/i.test(content)) {
				createdClipboardAttachmentPaths.push("Clipboard image.png");
				content = content.replace(/\{\{clipboard\}\}/gi, "![[Clipboard image.png]]");
			}
			return { content, captureContent: content, cursor: { kind: "none" } };
		}
		async insertFormattedContent(content: string) {
			return { content, captureContent: content, cursor: { kind: "none" } };
		}
		async formatFileName(name: string) {
			return name;
		}
		getAndClearTemplatePropertyVars() {
			return new Map();
		}
		consumeCreatedClipboardAttachmentPaths() {
			return createdClipboardAttachmentPaths.splice(0);
		}
	},
	setUseSelectionAsCaptureValueMock,
}));

vi.mock("../utils/editorInsertion", () => ({
	// Editor-insertion helpers return true when the insertion lands; default the mocks
	// to "inserted" so capture-to-active-file paths proceed to the cosmetic/openFile steps.
	appendToCurrentLine: vi.fn(() => true),
	insertFileLinkToCurrentNote: vi.fn(),
	insertOnNewLineAbove: vi.fn(() => true),
	insertOnNewLineBelow: vi.fn(() => true),
	setMarkdownCursorAtOffset: vi.fn(() => true),
}));
vi.mock("../utils/vaultQueries", () => ({
	getMarkdownFilesInFolder: vi.fn(() => []),
	getMarkdownFilesMatchingFilter: vi.fn(() => []),
	getMarkdownFilesWithProperty: vi.fn(() => []),
	getMarkdownFilesWithTag: vi.fn(() => []),
	isFolder: vi.fn(() => false),
}));
const { realTemplaterIntegration } = vi.hoisted(() => ({
	realTemplaterIntegration: {} as { templaterParseTemplate?: typeof templaterParseTemplate },
}));
vi.mock("../utils/templaterIntegration", async (importOriginal) => {
	const actual = await importOriginal<typeof TemplaterIntegration>();
	realTemplaterIntegration.templaterParseTemplate = actual.templaterParseTemplate;
	return {
		...actual,
		isTemplaterTriggerOnCreateEnabled: vi.fn(() => false),
		jumpToNextTemplaterCursorIfPossible: vi.fn(),
		overwriteTemplaterOnce: vi.fn(),
		templaterParseTemplate: vi.fn(async (_app, content) => content),
		createNoteAfterTemplaterTrigger: vi.fn(async (_app: unknown, _path: string, create: () => Promise<unknown>) => create()),
	};
});
vi.mock("../utils/fileOpening", () => ({
	openExistingFileTab: vi.fn(() => null),
	openFile: vi.fn(),
}));

vi.mock("three-way-merge", () => ({
	default: vi.fn(() => ({})),
	__esModule: true,
}));

vi.mock("src/gui/InputSuggester/inputSuggester", () => ({
	default: class {},
}));

vi.mock("./SingleTemplateEngine", () => ({
	SingleTemplateEngine: class {
		setLinkToCurrentFileBehavior() {}
		setDestinationPath() {}
		setPromptRunContext() {}
		setKeepUserTextProtected() {}
		async run() {
			return await singleTemplateRunMock();
		}
		getAndClearTemplatePropertyVars() {
			return new Map();
		}
	},
}));

vi.mock("../main", () => ({
	default: class QuickAddMock {},
}));

/**
 * Like Obsidian's: `View` gets the active leaf's view (a canvas in some tests);
 * a MarkdownView lookup gets `markdownView`.
 */
function activeViewOfType(markdownView: unknown = null) {
	return vi.fn(function (this: { activeLeaf?: { view?: unknown } | null }, type: unknown) {
		return type === View ? this.activeLeaf?.view ?? null : markdownView;
	});
}

const createApp = () => {
	const app = {
		vault: {
			adapter: {
				exists: vi.fn(async () => false),
			},
			getAbstractFileByPath: vi.fn(() => null),
			delete: vi.fn(async () => {}),
			modify: vi.fn(async () => {}),
			read: vi.fn(async () => ""),
			getMarkdownFiles: vi.fn(() => []),
		},
		metadataCache: {
			getFileCache: vi.fn(() => null),
		},
		workspace: {
			getActiveFile: vi.fn(() => null),
			getMostRecentLeaf: () => null,
			getActiveViewOfType: activeViewOfType(),
			getLeavesOfType: vi.fn(() => []),
		},
		fileManager: {
			getNewFileParent: vi.fn(() => ({ path: "" })),
			trashFile: vi.fn(async () => {}),
		},
	} as unknown as App;
	// Like Obsidian's, but over this fake's `read` and `modify`, which tests replace.
	app.vault.process = vi.fn(async (file: TFile, fn: (content: string) => string) => {
		const next = fn(await app.vault.read(file));
		await app.vault.modify(file, next);
		return next;
	});
	return app;
};

const createChoice = (overrides: Partial<ICaptureChoice> = {}): ICaptureChoice => ({
	id: "capture-choice-id",
	name: "Capture Choice",
	type: "Capture",
	command: false,
	captureTo: "Inbox.md",
	captureToActiveFile: false,
	createFileIfItDoesntExist: {
		enabled: false,
		createWithTemplate: false,
		template: "",
	},
	format: { enabled: false, format: "" },
	prepend: false,
	appendLink: false,
	task: false,
	insertAfter: {
		enabled: false,
		after: "",
		insertAtEnd: false,
		considerSubsections: false,
		createIfNotFound: false,
		createIfNotFoundLocation: "",
	},
	newLineCapture: {
		enabled: false,
		direction: "below",
	},
	openFile: false,
	fileOpening: {
		location: "tab",
		direction: "vertical",
		mode: "default",
		focus: true,
	},
	...overrides,
});

const createExecutor = (): IChoiceExecutor => ({
	...createChoiceExecutor(),
	execute: vi.fn(),
	variables: new Map<string, unknown>(),
});

function createCaptureEngine({
	app = createApp(), choice = createChoice(), executor = createExecutor(), selection = false,
}: { app?: App; choice?: ICaptureChoice; executor?: IChoiceExecutor; selection?: boolean } = {}) {
	return new CaptureChoiceEngine(app,
		{ settings: { useSelectionAsCaptureValue: selection } } as any,
		testFormatterRuntime(), choice, executor);
}

describe("CaptureChoiceEngine selection-as-value resolution", () => {
	beforeEach(() => {
		setUseSelectionAsCaptureValueMock.mockClear();
		setTitleMock.mockClear();
		promptResponses.length = 0;
		promptHydratedValues.length = 0;
		createdClipboardAttachmentPaths.length = 0;
		InputPromptDraftStore.getInstance().clearAll();
		vi.mocked(openFile).mockClear();
		vi.mocked(getMarkdownFilesMatchingFilter).mockReset();
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([]);
		vi.mocked(getMarkdownFilesWithProperty).mockReset();
		vi.mocked(getMarkdownFilesWithProperty).mockReturnValue([]);
		vi.mocked(insertFileLinkToCurrentNote).mockReset();
		vi.mocked(insertOnNewLineBelow).mockReturnValue(true);
		vi.mocked(overwriteTemplaterOnce).mockClear();
		vi.mocked(jumpToNextTemplaterCursorIfPossible).mockReset();
		vi.mocked(jumpToNextTemplaterCursorIfPossible).mockResolvedValue(false);
		vi.mocked(setMarkdownCursorAtOffset).mockClear();
		createFileWithInputMock.mockReset();
		createFileWithInputMock.mockImplementation((...args: unknown[]) => realVaultFiles.createFileWithInput?.(...args));
	});

	it("uses global setting when no override is set", async () => {
		const engine = createCaptureEngine();

		await engine.run();

		expect(setUseSelectionAsCaptureValueMock).toHaveBeenCalledWith(false);
	});

	it("uses per-choice override when provided", async () => {
		const engine = createCaptureEngine({ choice: createChoice({ useSelectionAsCaptureValue: false }), selection: true });

		await engine.run();

		expect(setUseSelectionAsCaptureValueMock).toHaveBeenCalledWith(false);
	});

	it("allows per-choice override to enable selection", async () => {
		const engine = createCaptureEngine({ choice: createChoice({ useSelectionAsCaptureValue: true }) });

		await engine.run();

		expect(setUseSelectionAsCaptureValueMock).toHaveBeenCalledWith(true);
	});

	it("defaults fileOpening when missing", async () => {
		const choice = createChoice({
			openFile: true,
			fileOpening: undefined as unknown as ICaptureChoice["fileOpening"],
			captureToActiveFile: true,
		});
		const engine = createCaptureEngine({ choice: choice, selection: true });
		const file = { path: "Test.md", basename: "Test" } as any;

		(engine as any).getFormattedPathToCaptureTo = vi
			.fn()
			.mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "content",
			priorContent: "",
			captureContent: "content",
		});

		await engine.run();

		expect(openFile).toHaveBeenCalledWith(
			expect.anything(),
			file,
			expect.objectContaining({
				location: "tab",
				direction: "vertical",
				mode: "default",
				focus: true,
			}),
		);
	});

	it("places the cursor after a focused opened file-based capture", async () => {
		const app = createApp();
		const choice = createChoice({
			openFile: true,
			captureToActiveFile: false,
		});
		const engine = createCaptureEngine({ choice: choice, app: app, selection: true });
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;

		(engine as any).getFormattedPathToCaptureTo = vi
			.fn()
			.mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "Line A\nCAPTURE\nLine B",
			priorContent: "",
			captureContent: "CAPTURE\n",
			cursor: { kind: "offset", source: "defaultEnd", value: "Line A\nCAPTURE\n".length },
		});

		await engine.run();

		expect(setMarkdownCursorAtOffset).toHaveBeenCalledWith(
			app,
			file,
			"Line A\nCAPTURE\n".length,
			"Line A\nCAPTURE\nLine B",
		);
	});

	it("does not place the cursor when the opened file is not focused", async () => {
		const choice = createChoice({
			openFile: true,
			captureToActiveFile: false,
			fileOpening: {
				location: "tab",
				direction: "vertical",
				mode: "default",
				focus: false,
			},
		});
		const engine = createCaptureEngine({ choice: choice, selection: true });
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;

		(engine as any).getFormattedPathToCaptureTo = vi
			.fn()
			.mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "CAPTURE",
			priorContent: "",
			captureContent: "CAPTURE",
			cursor: { kind: "offset", source: "defaultEnd", value: "CAPTURE".length },
		});

		await engine.run();

		expect(setMarkdownCursorAtOffset).not.toHaveBeenCalled();
	});

	it.each(["specifiedFile", "frontmatter", "focusedProperty"] as const)(
		"invalidates a cursor before a same-file %s link rewrite can leave the editor stale",
		async kind => {
			for (const sameFile of [true, false]) {
				vi.mocked(setMarkdownCursorAtOffset).mockClear();
				const app = createApp();
				const file = Object.assign(new TFile(), { path: "Test.md", basename: "Test", extension: "md" });
				const destination = sameFile ? file : Object.assign(new TFile(), { path: "Other.md", extension: "md" });
				vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(destination);
				vi.mocked(app.workspace.getActiveFile).mockReturnValue(destination);
				const executor = createExecutor();
				if (kind === "focusedProperty") executor.focusedProperty = { file: destination, key: "related" };
				const choice = createChoice({
					openFile: true,
					appendLink: {
						enabled: true,
						requireActiveFile: true,
						placement: kind === "frontmatter" ? "inFrontmatter" : "replaceSelection",
						destination: kind === "specifiedFile" ? { type: "specifiedFile", path: destination.path } : { type: "activeFile" },
					},
				});
				const engine = createCaptureEngine({ app, choice, executor });
				const insertLink = vi.fn(async () => {});
				engine.app.vault.adapter.exists = vi.fn(async () => true);
				Object.assign(engine, {
					getFormattedPathToCaptureTo: vi.fn(async () => file.path),
					onFileExists: vi.fn(async () => ({
						file, newFileContent: "AB", captureContent: "AB", priorContent: "",
						cursor: { kind: "offset", source: "marker", value: 1 },
					})),
					insertCaptureLink: insertLink,
				});

				await engine.run();

				expect(insertLink).toHaveBeenCalledOnce();
				expect(setMarkdownCursorAtOffset).toHaveBeenCalledTimes(sameFile ? 0 : 1);
			}
		},
	);

	it("does not override Templater cursor jumps", async () => {
		vi.mocked(jumpToNextTemplaterCursorIfPossible).mockResolvedValue(true);
		const choice = createChoice({
			openFile: true,
			captureToActiveFile: false,
		});
		const engine = createCaptureEngine({ choice: choice, selection: true });
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;

		(engine as any).getFormattedPathToCaptureTo = vi
			.fn()
			.mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "CAPTURE",
			priorContent: "",
			captureContent: "CAPTURE",
			cursor: { kind: "offset", source: "defaultEnd", value: "CAPTURE".length },
		});

		await engine.run();

		expect(setMarkdownCursorAtOffset).not.toHaveBeenCalled();
	});

	it("runs Templater cursor jump on an active-file capture even when openFile is false", async () => {
		const app = createApp();
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;
		app.workspace.getActiveViewOfType = vi.fn(() => ({ file, editor: { getSelection: () => "" } }) as any);
		const choice = createChoice({
			openFile: false,
			captureToActiveFile: true,
			activeFileWritePosition: "bottom",
		});
		const engine = createCaptureEngine({ app, choice, selection: true });
		(engine as any).getFormattedPathToCaptureTo = vi.fn().mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "A<% tp.file.cursor() %>B",
			priorContent: "",
			captureContent: "A<% tp.file.cursor() %>B",
			cursor: { kind: "offset", source: "defaultEnd", value: "A<% tp.file.cursor() %>B".length },
		});

		await engine.run();

		expect(jumpToNextTemplaterCursorIfPossible).toHaveBeenCalledExactlyOnceWith(app, file);
		expect(setMarkdownCursorAtOffset).not.toHaveBeenCalled();
	});

	it("skips Templater cursor jump when openFile is false and capture wrote nothing", async () => {
		const app = createApp();
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;
		app.workspace.getActiveViewOfType = vi.fn(() => ({ file, editor: { getSelection: () => "" } }) as any);
		const choice = createChoice({
			openFile: false,
			captureToActiveFile: true,
			activeFileWritePosition: "bottom",
		});
		const engine = createCaptureEngine({ app, choice, selection: true });
		(engine as any).getFormattedPathToCaptureTo = vi.fn().mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "Existing",
			priorContent: "Existing",
			captureContent: "",
			cursor: { kind: "none" },
		});

		await engine.run();

		expect(jumpToNextTemplaterCursorIfPossible).not.toHaveBeenCalled();
	});

	it("suppresses Templater completion hooks when flushing the editor fails after capture", async () => {
		const app = createApp() as any;
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;
		const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file,
			editor: { getSelection: () => "" },
			getMode: () => "source",
			save: vi.fn().mockRejectedValue(new Error("save timed out")),
		});
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		app.workspace.getActiveViewOfType = vi.fn(() => view);
		app.workspace.getActiveFile = vi.fn(() => file);
		app.workspace.trigger = trigger;
		app.plugins = {
			plugins: {
				"templater-obsidian": {
					templater: {
						files_with_pending_templates: new Set<string>(),
						functions_generator: { teardown },
						parse_template: async () => "parsed",
					},
				},
			},
		};
		vi.mocked(templaterParseTemplate).mockImplementationOnce((...args) =>
			realTemplaterIntegration.templaterParseTemplate!(...args),
		);
		const choice = createChoice({
			openFile: false,
			captureToActiveFile: true,
			activeFileWritePosition: "cursor",
		});
		const engine = createCaptureEngine({ app, choice, selection: true });
		(engine as any).getFormattedPathToCaptureTo = vi.fn().mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "<% 'parsed' %>",
			priorContent: "",
			captureContent: "<% 'parsed' %>",
			cursor: { kind: "none" },
		});

		await engine.run();

		expect(view.save).toHaveBeenCalledTimes(1);
		expect(trigger).not.toHaveBeenCalled();
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it("flushes a committed editor capture before triggering hooks even when a post-commit step throws", async () => {
		const events: string[] = [];
		const app = createApp() as any;
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;
		const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file,
			editor: { getSelection: () => "" },
			getMode: () => "source",
			save: vi.fn(async () => { events.push("save"); }),
		});
		const trigger = vi.fn(() => { events.push("trigger"); });
		const teardown = vi.fn(async () => { events.push("teardown"); });
		app.workspace.getActiveViewOfType = vi.fn(() => view);
		app.workspace.getActiveFile = vi.fn(() => file);
		app.workspace.trigger = trigger;
		app.plugins = {
			plugins: {
				"templater-obsidian": {
					templater: {
						files_with_pending_templates: new Set<string>(),
						functions_generator: { teardown },
						parse_template: async () => "parsed",
					},
				},
			},
		};
		vi.mocked(templaterParseTemplate).mockImplementationOnce((...args) =>
			realTemplaterIntegration.templaterParseTemplate!(...args),
		);
		const choice = createChoice({
			openFile: false,
			captureToActiveFile: true,
			activeFileWritePosition: "cursor",
		});
		const engine = createCaptureEngine({ app, choice, selection: true });
		(engine as any).getFormattedPathToCaptureTo = vi.fn().mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "<% 'parsed' %>",
			priorContent: "",
			captureContent: "<% 'parsed' %>",
			cursor: { kind: "none" },
		});
		(engine as any).insertCaptureLink = vi.fn().mockRejectedValue(new Error("append link failed"));

		await engine.run();

		expect(events).toEqual(["save", "trigger", "teardown"]);
	});

	async function captureWithWholeFileTemplater(content: string, templater: (disk: string) => string) {
		const app = createApp();
		let disk = "";
		app.vault.read = vi.fn(async () => disk);
		app.vault.modify = vi.fn(async (_file: TFile, next: string) => { disk = next; });
		vi.mocked(overwriteTemplaterOnce).mockImplementationOnce(async () => {
			disk = templater(disk);
			return true;
		});
		const choice = createChoice({
			openFile: true,
			captureToActiveFile: false,
			templater: { afterCapture: "wholeFile" },
		});
		const engine = createCaptureEngine({ app, choice, selection: true });
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;

		(engine as any).getFormattedPathToCaptureTo = vi
			.fn()
			.mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: content,
			priorContent: "",
			captureContent: content,
			cursor: { kind: "offset", source: "defaultEnd", value: content.length },
		});

		await engine.run();
		expect(overwriteTemplaterOnce).toHaveBeenCalled();
		return { app, file, disk };
	}

	it("does not place the cursor after whole-file Templater rewrites the note", async () => {
		const { disk } = await captureWithWholeFileTemplater("<% tp.file.title %> CAPTURE",
			text => text.replace("<% tp.file.title %>", "Test"));

		expect(disk).toBe("Test CAPTURE");
		expect(setMarkdownCursorAtOffset).not.toHaveBeenCalled();
	});

	it("places the cursor when whole-file Templater leaves the note unchanged", async () => {
		const { app, file } = await captureWithWholeFileTemplater("CAPTURE", text => text);

		expect(setMarkdownCursorAtOffset).toHaveBeenCalledWith(app, file, "CAPTURE".length, "CAPTURE");
	});

	it("warns when FILE multi cannot become a YAML list in Capture", async () => {
		const warningSpy = vi
			.spyOn(log, "logWarning")
			.mockImplementation(() => {});
		const choice = createChoice({
			format: {
				enabled: true,
				format: "---\nrelated: {{FILE:People|multi}}\n---\n",
			},
		});
		const engine = createCaptureEngine({ choice: choice });
		const file = { path: "Test.md", basename: "Test", extension: "md" } as any;

		(engine as any).getFormattedPathToCaptureTo = vi
			.fn()
			.mockResolvedValue("Test.md");
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn().mockResolvedValue({
			file,
			newFileContent: "content",
			priorContent: "",
			captureContent: "content",
		});

		try {
			await engine.run();

			expect(warningSpy).toHaveBeenCalledWith(
				expect.stringContaining("{{FILE:…|multi}}"),
			);
		} finally {
			warningSpy.mockRestore();
		}
	});
});

describe("CaptureChoiceEngine capture target resolution", () => {
	beforeEach(() => {
		vi.mocked(isFolder).mockReset();
		vi.mocked(getMarkdownFilesInFolder).mockReset();
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([]);
		vi.mocked(insertFileLinkToCurrentNote).mockReset();
		delete (InputSuggester as any).Suggest;
		setTitleMock.mockClear();
		singleTemplateRunMock.mockReset();
		singleTemplateRunMock.mockResolvedValue("");
	});

	it("treats folder path without trailing slash as folder when folder exists", () => {
		const app = createApp();
		vi.mocked(isFolder).mockReturnValue(true);

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "journals" }), app: app });

		const result = (engine as any).resolveCaptureTarget("journals");

		expect(result).toEqual({ kind: "folder", folder: "journals" });
	});

	it("treats trailing slash as folder even when folder does not exist", () => {
		const app = createApp();
		vi.mocked(isFolder).mockReturnValue(false);

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "journals/" }), app: app });

		const result = (engine as any).resolveCaptureTarget("journals/");

		expect(result).toEqual({ kind: "folder", folder: "journals" });
	});

	it("normalizes control characters before folder route decisions", () => {
		const app = createApp();
		vi.mocked(isFolder).mockReturnValue(false);

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "journals\n/" }), app: app });

		const result = (engine as any).resolveCaptureTarget("journals\n/");

		expect(result).toEqual({ kind: "folder", folder: "journals" });
	});

	it("treats folder path as file when a same-name note exists", () => {
		const app = createApp();
		vi.mocked(isFolder).mockReturnValue(true);
		// A real note (TFile) at `journals.md`, not just any abstract file - a
		// folder that merely shares the name must NOT count (see the TFolder case).
		vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(
			Object.assign(new TFile(), { path: "journals.md" }),
		);

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "journals" }), app: app });

		const result = (engine as any).resolveCaptureTarget("journals");

		expect(result).toEqual({ kind: "file", path: "journals" });
	});

	it("treats folder path as folder when a same-name FOLDER (not a note) exists", () => {
		const app = createApp();
		vi.mocked(isFolder).mockReturnValue(true);
		// `journals.md` is a folder, not a note -> the bare name stays a folder
		// scope; resolving to the file path would target a folder and fail the write.
		vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(
			Object.assign(new TFolder(), { path: "journals.md" }),
		);

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "journals" }), app: app });

		const result = (engine as any).resolveCaptureTarget("journals");

		expect(result).toEqual({ kind: "folder", folder: "journals" });
	});

	it("resolves a property:field=value target", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "property:type=draft" }), app: app });

		expect(
			(engine as any).resolveCaptureTarget("property:type=draft"),
		).toEqual({ kind: "property", field: "type", value: "draft", filter: {} });
	});

	it("keeps a .md-bearing property value as a property target (no misroute)", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "property:type=draft.md" }), app: app });

		// The property branch must precede the .md/extension/folder checks so a
		// value that happens to contain ".md" is matched literally, not as a file.
		expect(
			(engine as any).resolveCaptureTarget("property:type=draft.md"),
		).toEqual({
			kind: "property",
			field: "type",
			value: "draft.md",
			filter: {},
		});
	});

	it("parses pipe filters on a property target", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "property:type=draft|folder:Notes" }), app: app });

		expect(
			(engine as any).resolveCaptureTarget("property:type=draft|folder:Notes"),
		).toEqual({
			kind: "property",
			field: "type",
			value: "draft",
			filter: { folder: "Notes", folders: ["Notes"] },
		});
	});

	it("resolves a hashtag target with extra pipe filters", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "#work|tag:project" }), app: app });

		expect(
			(engine as any).resolveCaptureTarget("#work|tag:project"),
		).toEqual({
			kind: "filter",
			filter: { tags: ["work", "project"] },
		});
	});

	it("resolves repeated folder filters as a filtered target", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "folder:Goals|folder:Projects|tag:active" }), app: app });

		expect(
			(engine as any).resolveCaptureTarget(
				"folder:Goals|folder:Projects|tag:active",
			),
		).toEqual({
			kind: "filter",
			filter: {
				folder: "Goals",
				folders: ["Goals", "Projects"],
				tags: ["active"],
			},
		});
	});

	it("rejects multi-select on capture target filters", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "tag:work|multi" }), app: app });

		expect(() =>
			(engine as any).resolveCaptureTarget("tag:work|multi"),
		).toThrow(ChoiceAbortError);
	});

	it("throws on a property target with no field name", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "property:" }), app: app });

		expect(() => (engine as any).resolveCaptureTarget("property:")).toThrow(
			ChoiceAbortError,
		);
	});

	it("rejects explicit .base capture target paths", () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Boards/Kanban.base" }), app: app });

		expect(() =>
			(engine as any).resolveCaptureTarget("Boards/Kanban.base"),
		).toThrow(ChoiceAbortError);
	});

	it("rejects preselected .base capture target paths", async () => {
		const app = createApp();
		const executor = createExecutor();
		executor.variables.set(
			QA_INTERNAL_CAPTURE_TARGET_FILE_PATH,
			"Boards/Kanban.base",
		);
		// A vault-wide "Capture to" legitimately honours a preselected pick, so the
		// `.base` guard is exercised on the path it actually uses.
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "" }), app: app, executor: executor });

		await expect(
			(engine as any).getFormattedPathToCaptureTo(false),
		).rejects.toBeInstanceOf(ChoiceAbortError);
	});

	it("preserves explicit .canvas capture target paths", async () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Boards/Map.canvas" }), app: app });

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Boards/Map.canvas");
	});

	it("preserves explicit .CANVAS capture target paths", async () => {
		const app = createApp();
		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Boards/Map.CANVAS" }), app: app });

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Boards/Map.CANVAS");
	});

	// Security: a drive/absolute 'Capture to' must be rejected at path assembly,
	// BEFORE run()'s existence probe of the target path — otherwise on Windows
	// the probe would stat an out-of-vault path. normalizeGeneratedFilePath passes
	// drive paths through to the boundary check, so this exercises that guard.
	it("refuses a drive/absolute capture target before the existence probe", async () => {
		// A leading-slash "/etc/secret.md" is stripped to the in-vault "etc/secret.md"
		// (root-relative convention), so the escapes that reach this guard are the
		// drive forms that normalizeGeneratedFilePath passes through.
		for (const captureTo of ["C:/secret.md", "C:\\secret.md"]) {
			const app = createApp();
			const engine = createCaptureEngine({ choice: createChoice({ captureTo }), app: app });

			await expect(
				(engine as any).getFormattedPathToCaptureTo(false),
			).rejects.toBeInstanceOf(ChoiceAbortError);
			// The out-of-vault path never reached an existence probe.
			expect(app.vault.adapter.exists).not.toHaveBeenCalled();
		}
	});

	it("builds a single-slash path for a typed custom filename in a folder capture", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([
			{ path: "Inbox/Existing.md" } as any,
		]);
		(InputSuggester as any).Suggest = vi.fn(async () => "note");

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Inbox/" }) });

		const resolved = await (engine as any).selectFileInFolder("Inbox/", false);

		expect(resolved).not.toContain("//");
		expect(resolved).toBe("Inbox/note.md");
	});

	it("uses normalized folder paths for folder capture pickers", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([
			{ path: "Inbox/Existing.md" } as any,
		]);
		const suggestSpy = vi.fn(async () => "Inbox/Existing.md");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Inbox\n/" }) });

		const resolved = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(getMarkdownFilesInFolder).toHaveBeenCalledWith(
			expect.anything(),
			"Inbox/",
		);
		expect(resolved).toBe("Inbox/Existing.md");
	});

	it("orders the folder picker by recency and gates the create row when enabled", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([
			{ path: "Inbox/Apple.md", basename: "Apple" },
			{ path: "Inbox/Zebra.md", basename: "Zebra" },
			{ path: "Inbox/Mango.md", basename: "Mango" },
		] as any);

		const suggestSpy = vi.fn(async () => "Inbox/Apple.md");
		(InputSuggester as any).Suggest = suggestSpy;

		const app = createApp() as any;
		app.workspace.getLastOpenFiles = () => ["Inbox/Zebra.md"];

		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "Inbox/",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app });

		await (engine as any).selectFileInFolder("Inbox/", false);

		expect(suggestSpy).toHaveBeenCalledTimes(1);
		const [, displayItems, items, options] = suggestSpy.mock
			.calls[0] as unknown as [
			unknown,
			string[],
			string[],
			{
				allowCustomValue: boolean;
				customValueLabel: (value: string) => string;
				searchItems: string[];
			},
		];

		// Recently opened (Zebra) first, then the rest alphabetically.
		expect(items).toEqual([
			"Inbox/Zebra.md",
			"Inbox/Apple.md",
			"Inbox/Mango.md",
		]);
		expect(displayItems).toEqual(["Zebra", "Apple", "Mango"]);
		expect(options.searchItems).toEqual([
			"Zebra Inbox/Zebra.md",
			"Apple Inbox/Apple.md",
			"Mango Inbox/Mango.md",
		]);
		expect(options.allowCustomValue).toBe(true);
		expect(options.customValueLabel("New")).toBe("Create new note: New");
	});

	it("highlights a match in a titled note's file name on its path line", async () => {
		const file = Object.assign(new TFile(), {
			path: "People/Thomas Anderson.md",
			name: "Thomas Anderson.md",
			basename: "Thomas Anderson",
			extension: "md",
		});
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([file]);
		const suggestSpy = vi.fn(async () => file.path);
		(InputSuggester as any).Suggest = suggestSpy;
		const app = createApp() as any;
		app.vault.getAbstractFileByPath = vi.fn((path: string) => (path === file.path ? file : null));
		app.metadataCache.getFileCache = vi.fn(() => ({ frontmatter: { title: "The Matrix" } }));

		await (createCaptureEngine({ choice: createChoice({ captureTo: "People/" }), app }) as any)
			.selectFileInFolder("People/", false);

		const options = (suggestSpy.mock.calls[0] as unknown as [unknown, unknown, unknown, {
			searchItems: string[];
			renderItem: (path: string, el: HTMLElement, matches: SearchMatches) => void;
		}])[3];
		const found = prepareFuzzySearch("thomas")(options.searchItems[0]);
		const el = document.createElement("div");
		options.renderItem(file.path, el, found?.matches ?? []);
		expect(el.querySelector(".suggestion-title")?.textContent).toBe("The Matrix");
		expect(Array.from(el.querySelectorAll(".suggestion-highlight"), (span) => span.textContent))
			.toEqual(["Thomas"]);
	});

	it("captures into the note whose alias a remote client typed, instead of creating one (#2062)", async () => {
		const file = Object.assign(new TFile(), {
			path: "People/Thomas Anderson.md",
			name: "Thomas Anderson.md",
			basename: "Thomas Anderson",
			extension: "md",
		});
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([file]);
		const app = createApp() as any;
		app.metadataCache.getFileCache = vi.fn(() => ({ frontmatter: { aliases: ["Neo", "The One"] } }));
		// A Raycast client typed "neo" and chose its "Use custom value" row.
		const suggester = vi.fn(async () => "neo");
		const executor = { ...createExecutor(), interactive: true, promptProvider: { suggester } } as unknown as IChoiceExecutor;
		const choice = createChoice({
			captureTo: "People/",
			createFileIfItDoesntExist: { enabled: true, createWithTemplate: false, template: "" },
		});

		await expect((createCaptureEngine({ choice, app, executor }) as any).selectFileInFolder("People/", false))
			.resolves.toBe("People/Thomas Anderson.md");
		expect(suggester).toHaveBeenCalledTimes(1);
	});

	it("suppresses folder create rows for values that normalize to existing files", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([
			{ path: "Inbox/Apple.md", basename: "Apple" },
		] as any);

		const suggestSpy = vi.fn(async () => "Inbox/Apple.md");
		(InputSuggester as any).Suggest = suggestSpy;
		const app = createApp() as any;
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Inbox/Line Break.md" ? { path } : null,
		);

		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "Inbox/",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app });

		await (engine as any).selectFileInFolder("Inbox/", false);

		const options = (suggestSpy.mock.calls[0] as unknown[])[3] as {
			valueExists: (value: string) => boolean;
		};
		expect(options.valueExists("Line\nBreak")).toBe(true);
	});

	it("suppresses vault create rows for basenames normalized to existing files", () => {
		const engine = createCaptureEngine();

		expect(
			(engine as any).captureTargetAlreadyExists(
				"Line\nBreak",
				new Set(["line break"]),
			),
		).toBe(true);
	});

	it("disables the create row when create-if-not-exists is off", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([
			{ path: "Inbox/Apple.md", basename: "Apple" },
		] as any);

		const suggestSpy = vi.fn(async () => "Inbox/Apple.md");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Inbox/" }) });

		await (engine as any).selectFileInFolder("Inbox/", false);

		const options = (suggestSpy.mock.calls[0] as unknown[])[3] as {
			allowCustomValue: boolean;
		};
		expect(options.allowCustomValue).toBe(false);
	});

	it("opens the folder picker for an empty folder when create-if-not-exists is on", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([]);
		const suggestSpy = vi.fn(async () => "New From Empty");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "Inbox/",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}) });

		const resolved = await (engine as any).selectFileInFolder("Inbox", false);

		expect(suggestSpy).toHaveBeenCalledTimes(1);
		const [, displayItems, items, options] = suggestSpy.mock
			.calls[0] as unknown as [
			unknown,
			string[],
			string[],
			{
				allowCustomValue: boolean;
				placeholder: string;
				emptyStateText: string;
				valueExists: (value: string) => boolean;
			},
		];
		expect(displayItems).toEqual([]);
		expect(items).toEqual([]);
		expect(options.allowCustomValue).toBe(true);
		expect(options.placeholder).toBe("Choose a note or type to create one");
		expect(options.emptyStateText).toBe("Type a note name to create it");
		expect(options.valueExists("New From Empty")).toBe(false);
		expect(resolved).toBe("Inbox/New From Empty.md");
	});

	it("keeps empty folder captures as an error when create-if-not-exists is off", async () => {
		vi.mocked(getMarkdownFilesInFolder).mockReturnValue([]);
		const suggestSpy = vi.fn();
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "Inbox/" }) });

		await expect(
			(engine as any).selectFileInFolder("Inbox", false),
		).rejects.toThrow("Folder Inbox/ is empty.");
		expect(suggestSpy).not.toHaveBeenCalled();
	});

	it("opens scoped filter pickers with no matches when create-if-not-exists is on", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([]);
		const suggestSpy = vi.fn(async () => "New From Empty");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "#empty",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}) });

		const resolved = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(getMarkdownFilesMatchingFilter).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ tags: ["empty"] }),
		);
		expect(suggestSpy).toHaveBeenCalledTimes(1);
		const [, displayItems, items, options] = suggestSpy.mock
			.calls[0] as unknown as [
			unknown,
			string[],
			string[],
			{
				allowCustomValue: boolean;
				placeholder: string;
				emptyStateText: string;
			},
		];
		expect(displayItems).toEqual([]);
		expect(items).toEqual([]);
		expect(options.allowCustomValue).toBe(true);
		expect(options.placeholder).toBe("Choose a note or type to create one");
		expect(options.emptyStateText).toBe("Type a note name to create it");
		expect(resolved).toBe("New From Empty.md");
	});

	it("opens empty property pickers with vault-wide duplicate suppression when create-if-not-exists is on", async () => {
		vi.mocked(getMarkdownFilesWithProperty).mockReturnValue([]);
		const suggestSpy = vi.fn(async () => "Fresh Draft");
		(InputSuggester as any).Suggest = suggestSpy;
		const app = createApp() as any;
		app.vault.getMarkdownFiles = vi.fn(() => [
			{ path: "Archive/Existing.md", basename: "Existing" },
		]);

		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "property:type=draft",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app });

		const resolved = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(getMarkdownFilesWithProperty).toHaveBeenCalledWith(
			app,
			"type",
			"draft",
			expect.any(Object),
		);
		const options = (suggestSpy.mock.calls[0] as unknown[])[3] as {
			valueExists: (value: string) => boolean;
		};
		expect(options.valueExists("Existing")).toBe(true);
		expect(options.valueExists("Fresh Draft")).toBe(false);
		expect(resolved).toBe("Fresh Draft.md");
	});

	it("keeps empty scoped filter captures as an error when create-if-not-exists is off", async () => {
		const suggestSpy = vi.fn();
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = createCaptureEngine({ choice: createChoice({ captureTo: "#empty" }) });

		await expect(
			(engine as any).getFormattedPathToCaptureTo(false),
		).rejects.toThrow("No files matched the capture target filters.");
		expect(suggestSpy).not.toHaveBeenCalled();
	});

	it("uses extensionless title for created .canvas capture files", async () => {
		const app = createApp() as any;
		app.vault.read = vi.fn(async () => "");

		const engine = createCaptureEngine({ choice: createChoice({
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app });

		createFileWithInputMock.mockImplementation(async (_app: App, path: string) => ({
			path,
			basename: path.split("/").pop()?.replace(/\.(base|canvas)$/i, "") ?? "",
			extension: path.endsWith(".base") ? "base" : "canvas",
		}));

		await (engine as any).onCreateFileIfItDoesntExist(
			"Boards/Map.canvas",
			"capture",
		);

		expect(setTitleMock).toHaveBeenCalledWith("Map");
	});

	it("does not copy formatted capture content to clipboard when creating the target file fails", async () => {
		const clipboardWriteText = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: clipboardWriteText },
			configurable: true,
		});
		(Notice as unknown as { instances: unknown[] }).instances.length = 0;

		const engine = new CaptureChoiceEngine(
			createApp(),
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "Bad:Title.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
				format: {
					enabled: true,
					format: "Capture body to preserve",
				},
			}),
			createExecutor(),
		);

		createFileWithInputMock.mockImplementation(async () => {
			throw new Error("File name cannot contain ':'");
		});

		await engine.run();

		expect(clipboardWriteText).not.toHaveBeenCalled();
	});

	it("removes a created clipboard attachment when editor insertion fails before commit", async () => {
		const targetFile = new TFile();
		targetFile.path = "Inbox.md";
		targetFile.basename = "Inbox";
		const attachmentFile = new TFile();
		attachmentFile.path = "Clipboard image.png";
		attachmentFile.basename = "Clipboard image";
		const app = createApp() as any;
		app.workspace.getActiveFile = vi.fn(() => targetFile);
		app.vault.adapter.exists = vi.fn(async () => true);
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Inbox.md" ? targetFile : attachmentFile,
		);
		vi.mocked(insertOnNewLineBelow).mockReturnValue(false);

		const executor = createExecutor();
		executor.recordExecutionResult = vi.fn();
		const engine = new CaptureChoiceEngine(
			app,
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureToActiveFile: true,
				newLineCapture: { enabled: true, direction: "below" },
				format: { enabled: true, format: "{{clipboard}}" },
			}),
			executor,
		);

		await engine.run();

		expect(app.fileManager.trashFile).toHaveBeenCalledWith(attachmentFile);
		// The reason travels with the outcome so a CLI/interactive caller is told WHY,
		// instead of the fixed "Choice execution failed; no file was created." (#1603).
		expect(executor.recordExecutionResult).toHaveBeenCalledWith({
			status: "error",
			reason: expect.stringContaining("no active Markdown editor"),
		});
	});

	it("refuses an impossible target before prompting or creating (#1591)", async () => {
		// The refusal used to arrive from vault.create, after the user had
		// answered the whole prompt chain.
		const app = createApp();
		const engine = new CaptureChoiceEngine(
			app,
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "Bad: Title.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
				format: { enabled: true, format: "{{VALUE}}" },
			}),
			createExecutor(),
		);


		await engine.run();

		expect(createFileWithInputMock).not.toHaveBeenCalled();
		// And the capture's own {{VALUE}} prompt never opened: the whole point of
		// #1591 is that the user does not answer a prompt chain for a note that
		// cannot be created.
		expect(promptHydratedValues).toHaveLength(0);
	});

	it("refuses before the heading picker, not after it (#1591)", async () => {
		// Placement, not just presence: the "Choose heading when capturing" picker
		// runs between the existence check and the create dispatch, so a guard
		// sited at the sink would still have asked the user to pick a heading for
		// a note that cannot be created. This case fails if the guard moves down.
		const suggestSpy = vi.fn(async () => "## Today");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = new CaptureChoiceEngine(
			createApp(),
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "Bad: Title.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
				insertAfter: {
					enabled: true,
					after: "",
					insertAtEnd: false,
					considerSubsections: false,
					createIfNotFound: false,
					createIfNotFoundLocation: "",
					promptHeading: true,
				},
			}),
			createExecutor(),
		);

		await engine.run();

		expect(suggestSpy).not.toHaveBeenCalled();
		expect(createFileWithInputMock).not.toHaveBeenCalled();
	});

	it("still appends to an EXISTING file whose name carries a colon (#1591)", async () => {
		// ":" is legal on macOS/Linux at the filesystem level, so a note made
		// outside Obsidian can have one - and capturing to it works today,
		// because nothing ever asks Obsidian to accept the name.
		const app = createApp();
		const engine = new CaptureChoiceEngine(
			app,
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "Bad: Title.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}),
			createExecutor(),
		);
		engine.app.vault.adapter.exists = vi.fn(async () => true);
		const onFileExists = vi.fn(async () => ({
			file: { path: "Bad: Title.md", basename: "Bad: Title" },
			newFileContent: "",
			priorContent: "",
			captureContent: "x",
		}));
		(engine as any).onFileExists = onFileExists;

		await engine.run();

		expect(onFileExists).toHaveBeenCalled();
	});

	it("keeps submitted VALUE prompt draft after failed target creation and clears it after success", async () => {
		promptResponses.push("Capture body to preserve");
		const store = InputPromptDraftStore.getInstance();
		const draftKey = store.makeKey({
			kind: "single",
			header: "Capture Choice",
			placeholder: "",
		});

		const engine = new CaptureChoiceEngine(
			createApp(),
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				// A LEGAL target: an impossible one is now refused before the
				// prompt is ever opened (#1591), which is a different behaviour
				// with its own test below. What this case is about is a create
				// that fails for some other reason after the answer is in.
				captureTo: "Notes/Target.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
				format: {
					enabled: true,
					format: "{{VALUE}}",
				},
			}),
			createExecutor(),
		);

		createFileWithInputMock.mockImplementation(async () => {
			throw new Error("Disk is on fire");
		});

		const clipboardWriteText = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: clipboardWriteText },
			configurable: true,
		});

		const draftScope = store.beginExecutionScope();
		await engine.run();
		store.commitExecutionScope(draftScope);

		expect(store.get(draftKey)).toBe("Capture body to preserve");
		expect(clipboardWriteText).not.toHaveBeenCalled();

		const nextDraftHandler = new InputPromptDraftHandler(
			{
				kind: "single",
				header: "Capture Choice",
				placeholder: "",
			},
			() => true,
		);

		expect(nextDraftHandler.hydrate("")).toBe("Capture body to preserve");

		const successfulEngine = new CaptureChoiceEngine(
			createApp(),
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "Recovered.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
				format: {
					enabled: true,
					format: "{{VALUE}}",
				},
			}),
			createExecutor(),
		);
		createFileWithInputMock.mockImplementation(async (_app: App, path: string) => ({
				path,
				basename: "Recovered",
				extension: "md",
			}),
		);

		const retryScope = store.beginExecutionScope();
		await successfulEngine.run();
		store.commitExecutionScope(retryScope);

		expect(promptHydratedValues).toContain("Capture body to preserve");
		expect(store.get(draftKey)).toBeUndefined();
	});

	it("folds line breaks out of generated capture target file paths", async () => {
		const engine = new CaptureChoiceEngine(
			createApp(),
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "Issue\n221",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
				format: {
					enabled: true,
					format: "Capture body",
				},
			}),
			createExecutor(),
		);
		createFileWithInputMock.mockResolvedValue({
			path: "Issue 221.md",
			basename: "Issue 221",
			extension: "md",
		});

		await engine.run();

		expect(createFileWithInputMock).toHaveBeenCalledWith(
			expect.anything(),
			"Issue 221.md",
			"",
			expect.objectContaining({ suppressTemplaterOnCreate: false }),
		);
		expect(setTitleMock).toHaveBeenCalledWith("Issue 221");
	});

	it("does not copy capture content to clipboard when template creation is cancelled", async () => {
		const clipboardWriteText = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: clipboardWriteText },
			configurable: true,
		});
		singleTemplateRunMock.mockRejectedValueOnce(
			new MacroAbortError("Input cancelled by user"),
		);

		const engine = new CaptureChoiceEngine(
			createApp(),
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				captureTo: "New.md",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: true,
					template: "Templates/New.md",
				},
				format: {
					enabled: true,
					format: "Capture body should not overwrite clipboard",
				},
			}),
			createExecutor(),
		);

		await engine.run();

		expect(clipboardWriteText).not.toHaveBeenCalled();
	});

	it("routes active canvas file-card capture to linked markdown path", async () => {
		const canvasFile = {
			path: "Boards/Map.canvas",
			basename: "Map",
			extension: "canvas",
		};
		const linkedFile = {
			path: "Folder/Note.md",
			basename: "Note",
			extension: "md",
		};
		const app = createApp() as any;
		app.workspace.activeLeaf = {
			view: {
				getViewType: () => "canvas",
				file: canvasFile,
				canvas: {
					selection: new Set([
						{ type: "file", file: { path: "Folder/Note.md" } },
					]),
				},
			},
		};
		app.workspace.getActiveFile = vi.fn(() => canvasFile);
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Folder/Note.md" ? linkedFile : null,
		);
		app.vault.modify = vi.fn(async () => {});

		const engine = createCaptureEngine({ choice: createChoice({
				captureToActiveFile: true,
				activeFileWritePosition: "top",
			}), app: app });

		const fileExistsMock = vi.fn(async () => true);
		const onFileExistsMock = vi.fn(async () => ({
			file: linkedFile,
			newFileContent: "updated",
			priorContent: "",
			captureContent: "capture",
			cursor: { kind: "none" },
		}));
		engine.app.vault.adapter.exists = fileExistsMock;
		(engine as any).onFileExists = onFileExistsMock;

		await engine.run();

		expect(fileExistsMock).toHaveBeenCalledWith("Folder/Note.md");
		expect(fileExistsMock).not.toHaveBeenCalledWith("Boards/Map.canvas");
		expect(onFileExistsMock).toHaveBeenCalledWith(
			"Folder/Note.md",
			expect.any(String),
			false,
		);
		expect(app.vault.modify).toHaveBeenCalledWith(linkedFile, "updated");
	});

	it("skips required append-link insertion for canvas file-card capture without markdown context", async () => {
		vi.mocked(insertFileLinkToCurrentNote).mockImplementation(() => {
			throw new Error("link insertion should be skipped");
		});

		const canvasFile = {
			path: "Boards/Map.canvas",
			basename: "Map",
			extension: "canvas",
		};
		const linkedFile = {
			path: "Folder/Note.md",
			basename: "Note",
			extension: "md",
		};
		const app = createApp() as any;
		app.workspace.activeLeaf = {
			view: {
				getViewType: () => "canvas",
				file: canvasFile,
				canvas: {
					selection: new Set([
						{ type: "file", file: { path: "Folder/Note.md" } },
					]),
				},
			},
		};
		app.workspace.getActiveFile = vi.fn(() => canvasFile);
		app.workspace.getActiveViewOfType = activeViewOfType();
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Folder/Note.md" ? linkedFile : null,
		);
		app.vault.modify = vi.fn(async () => {});

		const engine = createCaptureEngine({ choice: createChoice({
				appendLink: true,
				captureToActiveFile: true,
				activeFileWritePosition: "top",
			}), app: app });

		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn(async () => ({
			file: linkedFile,
			newFileContent: "updated",
			priorContent: "",
			captureContent: "capture",
			cursor: { kind: "none" },
		}));

		await engine.run();

		expect(app.vault.modify).toHaveBeenCalledWith(linkedFile, "updated");
		expect(insertFileLinkToCurrentNote).not.toHaveBeenCalled();
	});

	it("does not skip configured frontmatter link insertion for canvas file-card capture", async () => {
		vi.mocked(insertFileLinkToCurrentNote).mockImplementation(() => {
			throw new Error("frontmatter link insertion failed");
		});

		const canvasFile = {
			path: "Boards/Map.canvas",
			basename: "Map",
			extension: "canvas",
		};
		const linkedFile = {
			path: "Folder/Note.md",
			basename: "Note",
			extension: "md",
		} as TFile;
		const app = createApp() as any;
		app.workspace.activeLeaf = {
			view: {
				getViewType: () => "canvas",
				file: canvasFile,
				canvas: {
					selection: new Set([
						{ type: "file", file: { path: "Folder/Note.md" } },
					]),
				},
			},
		};
		app.workspace.getActiveFile = vi.fn(() => canvasFile);
		app.workspace.getActiveViewOfType = activeViewOfType();
		app.vault.read = vi.fn(async () => "existing");
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Folder/Note.md" ? linkedFile : null,
		);
		app.vault.modify = vi.fn(async () => {});

		const executor = createExecutor();
		executor.recordExecutionResult = vi.fn();
		const appendLink = {
			enabled: true,
			placement: "inFrontmatter" as const,
			requireActiveFile: true,
			linkType: "link" as const,
			frontmatterProperty: "related",
			frontmatterHandling: "error" as const,
		};
		const engine = new CaptureChoiceEngine(
			app,
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: false,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				appendLink,
				captureToActiveFile: true,
				activeFileWritePosition: "top",
			}),
			executor,
		);

		engine.app.vault.adapter.exists = vi.fn(async () => true);
		(engine as any).onFileExists = vi.fn(async () => ({
			file: linkedFile,
			newFileContent: "updated",
			cursor: { kind: "none" },
			captureContent: "capture",
			// Stated, so the `effect: "changed"` assertion below rests on a real
			// comparison. Left undefined, `newFileContent !== priorContent` is
			// `"updated" !== undefined`, which can never yield "unchanged" (#1615).
			priorContent: "existing",
		}));

		await engine.run();

		expect(app.vault.modify).toHaveBeenCalledWith(linkedFile, "updated");
		expect(executor.recordExecutionResult).toHaveBeenCalledWith({
			status: "success",
			file: linkedFile,
			effect: "changed",
		});
		expect(insertFileLinkToCurrentNote).toHaveBeenCalledWith(
			app,
			linkedFile,
			canvasFile,
			expect.objectContaining({
				...appendLink,
				destination: { type: "activeFile" },
			}),
			undefined,
			false,
		);
	});

	it("skips required append-link insertion for active canvas text-card capture without markdown context", async () => {
		vi.mocked(insertFileLinkToCurrentNote).mockImplementation(() => {
			throw new Error("link insertion should be skipped");
		});

		const setTextMock = vi.fn();
		const app = createApp() as any;
		app.workspace.activeLeaf = {
			view: {
				getViewType: () => "canvas",
				file: {
					path: "Boards/Map.canvas",
					basename: "Map",
					extension: "canvas",
				},
				canvas: {
					selection: new Set([
						{
							id: "text-node-1",
							type: "text",
							text: "Current",
							setText: setTextMock,
						},
					]),
					getData: vi.fn(() => ({
						nodes: [{ id: "text-node-1", type: "text", text: "Current" }],
					})),
					requestSave: vi.fn(),
				},
			},
		};
		app.workspace.getActiveFile = vi.fn(() => ({
			path: "Boards/Map.canvas",
			basename: "Map",
			extension: "canvas",
		}));
		app.workspace.getActiveViewOfType = activeViewOfType();

		const engine = createCaptureEngine({ choice: createChoice({
				appendLink: true,
				captureToActiveFile: true,
				activeFileWritePosition: "top",
			}), app: app });

		await engine.run();

		expect(setTextMock).toHaveBeenCalled();
		expect(insertFileLinkToCurrentNote).not.toHaveBeenCalled();
	});

	it("does not delete a clipboard attachment after a canvas text-card write if later link insertion fails", async () => {
		vi.mocked(insertFileLinkToCurrentNote).mockImplementation(() => {
			throw new Error("link insertion failed after canvas write");
		});

		const canvasFile = new TFile();
		canvasFile.path = "Boards/Map.canvas";
		canvasFile.basename = "Map";
		canvasFile.extension = "canvas";
		const attachmentFile = new TFile();
		attachmentFile.path = "Clipboard image.png";
		attachmentFile.basename = "Clipboard image";
		const setTextMock = vi.fn();
		const app = createApp() as any;
		app.workspace.activeLeaf = {
			view: {
				getViewType: () => "canvas",
				file: canvasFile,
				canvas: {
					selection: new Set([
						{
							id: "text-node-1",
							type: "text",
							text: "Current",
							setText: setTextMock,
						},
					]),
					getData: vi.fn(() => ({
						nodes: [{ id: "text-node-1", type: "text", text: "Current" }],
					})),
					requestSave: vi.fn(),
				},
			},
		};
		app.workspace.getActiveFile = vi.fn(() => canvasFile);
		app.workspace.getActiveViewOfType = activeViewOfType({ editor: {} });
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Clipboard image.png" ? attachmentFile : null,
		);

		const engine = new CaptureChoiceEngine(
			app,
			{
				settings: {
					useSelectionAsCaptureValue: false,
					showCaptureNotification: true,
				},
			} as any,
			testFormatterRuntime(),
			createChoice({
				appendLink: true,
				captureToActiveFile: true,
				activeFileWritePosition: "top",
				format: { enabled: true, format: "{{clipboard}}" },
			}),
			createExecutor(),
		);

		await engine.run();

		expect(setTextMock).toHaveBeenCalledWith("![[Clipboard image.png]]");
		expect(insertFileLinkToCurrentNote).toHaveBeenCalled();
		expect(app.fileManager.trashFile).not.toHaveBeenCalledWith(attachmentFile);
	});

	it("creates missing linked markdown file for configured canvas file-card targets", async () => {
		const configuredCanvasFile = {
			path: "Boards/Plan.canvas",
			basename: "Plan",
			extension: "canvas",
		};
		const createdFile = {
			path: "Folder/Missing.md",
			basename: "Missing",
			extension: "md",
		};

		const app = createApp() as any;
		app.vault.read = vi.fn(async (file: TFile) => file === createdFile ? "" :
			JSON.stringify({
				nodes: [{ id: "node-1", type: "file", file: "Folder/Missing.md" }],
			}),
		);
		app.vault.getAbstractFileByPath = vi.fn((path: string) =>
			path === "Boards/Plan.canvas" ? configuredCanvasFile : null,
		);
		app.vault.modify = vi.fn(async () => {});

		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "Boards/Plan.canvas",
				captureToCanvasNodeId: "node-1",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app });

		const fileExistsMock = vi.fn(async () => false);
		const onCreateFileIfItDoesntExistMock = vi.fn(
			async (_path: string, _capture: string) => ({
				file: createdFile,
				newFileContent: "created",
				priorContent: "",
				captureContent: "capture",
			}),
		);

		engine.app.vault.adapter.exists = fileExistsMock;
		(engine as any).onCreateFileIfItDoesntExist =
			onCreateFileIfItDoesntExistMock;

		await engine.run();

		expect(fileExistsMock).toHaveBeenCalledWith("Folder/Missing.md");
		expect(onCreateFileIfItDoesntExistMock).toHaveBeenCalledWith(
			"Folder/Missing.md",
			expect.any(String),
			expect.objectContaining({ enabled: false }),
		);
		expect(app.vault.modify).toHaveBeenCalledWith(createdFile, "created");
	});

	it("aborts cursor-mode capture for active canvas file cards before writes", async () => {
		const canvasFile = {
			path: "Boards/Map.canvas",
			basename: "Map",
			extension: "canvas",
		};
		const app = createApp() as any;
		app.workspace.activeLeaf = {
			view: {
				getViewType: () => "canvas",
				file: canvasFile,
				canvas: {
					selection: new Set([
						{ type: "file", file: { path: "Folder/Note.md" } },
					]),
				},
			},
		};
		app.workspace.getActiveFile = vi.fn(() => canvasFile);
		app.vault.getAbstractFileByPath = vi.fn();
		app.vault.modify = vi.fn(async () => {});

		const engine = createCaptureEngine({ choice: createChoice({
				captureToActiveFile: true,
			}), app: app });

		const fileExistsMock = vi.fn();
		const onFileExistsMock = vi.fn();
		engine.app.vault.adapter.exists = fileExistsMock;
		(engine as any).onFileExists = onFileExistsMock;

		await engine.run();

		expect(app.vault.getAbstractFileByPath).not.toHaveBeenCalled();
		expect(fileExistsMock).not.toHaveBeenCalled();
		expect(onFileExistsMock).not.toHaveBeenCalled();
		expect(app.vault.modify).not.toHaveBeenCalled();
	});
});

describe("CaptureChoiceEngine reserved capture-target variable (security)", () => {
	const makeEngine = (
		choice: Partial<ICaptureChoice>,
		preselected: string | undefined,
	) => {
		const app = createApp();
		const executor = createExecutor();
		if (preselected !== undefined) {
			executor.variables.set(
				QA_INTERNAL_CAPTURE_TARGET_FILE_PATH,
				preselected,
			);
		}
		return createCaptureEngine({ choice: createChoice(choice), app: app, executor: executor });
	};

	// The reserved variable is attacker-injectable across QuickAdd's trust
	// boundaries (obsidian:// URI, CLI value-<name>=, {{VALUE:__qa.…}} tokens). For
	// a definite-file "Capture to" the configured path is authoritative, so a stray
	// reserved key must NOT redirect the write to an arbitrary note.
	it("ignores an injected target variable for a fixed-file Capture target", async () => {
		const engine = makeEngine({ captureTo: "Inbox.md" }, "Secrets/payload.md");

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Inbox.md");
	});

	it("ignores an injected target variable for a definite file target with extension", async () => {
		const engine = makeEngine(
			{ captureTo: "Notes/Daily.md" },
			"Secrets/payload.md",
		);

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Notes/Daily.md");
	});

	it("ignores an injected target variable when capturing to the active file", async () => {
		const app = createApp();
		(app.workspace.getActiveFile as any) = vi.fn(() => ({ path: "Active.md" }));
		const executor = createExecutor();
		executor.variables.set(
			QA_INTERNAL_CAPTURE_TARGET_FILE_PATH,
			"Secrets/payload.md",
		);
		const engine = createCaptureEngine({ choice: createChoice({ captureToActiveFile: true }), app: app, executor: executor });

		const result = await (engine as any).getFormattedPathToCaptureTo(true);

		expect(result).toBe("Active.md");
	});

	// The legitimate flow: a folder-scoped capture genuinely needs a runtime file
	// selection, supplied by trusted preflight OR a non-interactive CLI value. That
	// selection (inside the scope) is still honoured.
	it("honours a preselected target for a folder-scope Capture target", async () => {
		const engine = makeEngine({ captureTo: "Inbox/" }, "Inbox/Picked.md");

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Inbox/Picked.md");
	});

	it("honours a preselected target for a vault-wide Capture target", async () => {
		const engine = makeEngine({ captureTo: "" }, "Anywhere/Picked.md");

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Anywhere/Picked.md");
	});

	// A folder scope confines the pick to the folder (mirroring the interactive
	// picker's re-prefix) so an injected out-of-folder value cannot escape it.
	it("confines an out-of-folder preselected target back into the folder", async () => {
		const engine = makeEngine({ captureTo: "Inbox/" }, "Outside/Note.md");

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Inbox/Outside/Note.md");
		expect(result).not.toBe("Outside/Note.md");
	});

	// A filter scope without "create if it doesn't exist" only accepts notes the
	// filter matches; an injected out-of-set value is rejected and the normal
	// picker runs instead.
	it("rejects an out-of-set preselected target for a filter scope (create off)", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([
			{ path: "Work/A.md" } as any,
		]);
		const suggestSpy = vi.fn(async () => "Work/A.md");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = makeEngine({ captureTo: "tag:work" }, "Secrets/Payload.md");

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Work/A.md");
		expect(result).not.toBe("Secrets/Payload.md");
		expect(suggestSpy).toHaveBeenCalled();
	});

	it("honours an in-set preselected target for a filter scope (create off)", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([
			{ path: "Work/A.md" } as any,
		]);
		const suggestSpy = vi.fn(async () => "should-not-be-used");
		(InputSuggester as any).Suggest = suggestSpy;

		const engine = makeEngine({ captureTo: "tag:work" }, "Work/A.md");

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Work/A.md");
		expect(suggestSpy).not.toHaveBeenCalled();
	});

	// With "create if it doesn't exist" on, a filter scope allows a NEW note name
	// (the picker's "type to create"), so a preselected non-existing path is kept.
	it("honours a preselected NEW note for a filter scope (create on)", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([
			{ path: "Work/A.md" } as any,
		]);
		const app = createApp();
		(app.vault.getAbstractFileByPath as any) = vi.fn(() => null); // nothing exists yet
		const executor = createExecutor();
		executor.variables.set(
			QA_INTERNAL_CAPTURE_TARGET_FILE_PATH,
			"Work/Fresh.md",
		);
		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "tag:work",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app, executor: executor });

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Work/Fresh.md");
	});

	// But it must NOT let an injected value append to an EXISTING note the filter
	// does not match - the interactive picker suppresses that, and it is the
	// arbitrary-note redirect this fix exists to prevent.
	it("rejects a preselected EXISTING unmatched note for a filter scope (create on)", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([
			{ path: "Work/A.md" } as any,
		]);
		const app = createApp();
		// The injected target already exists but is NOT in the matched set.
		(app.vault.getAbstractFileByPath as any) = vi.fn((p: string) =>
			p === "Secrets/Dangerous.md" ? ({ path: p } as any) : null,
		);
		const suggestSpy = vi.fn(async () => "Work/A.md");
		(InputSuggester as any).Suggest = suggestSpy;
		const executor = createExecutor();
		executor.variables.set(
			QA_INTERNAL_CAPTURE_TARGET_FILE_PATH,
			"Secrets/Dangerous.md",
		);
		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "tag:work",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app, executor: executor });

		const result = await (engine as any).getFormattedPathToCaptureTo(false);

		expect(result).toBe("Work/A.md");
		expect(result).not.toBe("Secrets/Dangerous.md");
		expect(suggestSpy).toHaveBeenCalled();
	});

	// A trailing-space/dot variant normalizes to an existing note before the write,
	// so the existence check must normalize too - otherwise it slips past as "new".
	it("rejects a trailing-space variant of an existing note for a filter scope (create on)", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([]);
		const app = createApp();
		(app.vault.getAbstractFileByPath as any) = vi.fn((p: string) =>
			p === "Secrets/Dangerous.md" ? ({ path: p } as any) : null,
		);
		const suggestSpy = vi.fn(async () => {
			throw "cancelled";
		});
		(InputSuggester as any).Suggest = suggestSpy;
		const executor = createExecutor();
		executor.variables.set(
			QA_INTERNAL_CAPTURE_TARGET_FILE_PATH,
			"Secrets/Dangerous.md ", // trailing space
		);
		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "tag:work",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app, executor: executor });

		// Rejected -> falls through to the (cancelling) picker, never honoured.
		await expect(
			(engine as any).getFormattedPathToCaptureTo(false),
		).rejects.toBeTruthy();
		expect(suggestSpy).toHaveBeenCalled();
	});

	// Mirror the picker's basename guard: a bare name colliding with an existing
	// note's basename anywhere must not be accepted as a new note.
	it("rejects a basename-colliding preselected for a filter scope (create on)", async () => {
		vi.mocked(getMarkdownFilesMatchingFilter).mockReturnValue([]);
		const app = createApp();
		(app.vault.getAbstractFileByPath as any) = vi.fn(() => null);
		(app.vault.getMarkdownFiles as any) = vi.fn(() => [
			{ path: "Archive/Daily.md", basename: "Daily" },
		]);
		const suggestSpy = vi.fn(async () => {
			throw "cancelled";
		});
		(InputSuggester as any).Suggest = suggestSpy;
		const executor = createExecutor();
		executor.variables.set(QA_INTERNAL_CAPTURE_TARGET_FILE_PATH, "Daily");
		const engine = createCaptureEngine({ choice: createChoice({
				captureTo: "tag:work",
				createFileIfItDoesntExist: {
					enabled: true,
					createWithTemplate: false,
					template: "",
				},
			}), app: app, executor: executor });

		await expect(
			(engine as any).getFormattedPathToCaptureTo(false),
		).rejects.toBeTruthy();
		expect(suggestSpy).toHaveBeenCalled();
	});
});
