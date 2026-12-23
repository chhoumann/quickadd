import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile, type App, type MarkdownView } from "obsidian";
import { CaptureChoiceFormatter } from "../formatters/captureChoiceFormatter";
import { CaptureChoiceEngine } from "./CaptureChoiceEngine";
import { createCaptureChoice } from "../types/choices/createChoice";
import { UserCancelError } from "../errors/UserCancelError";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { finishTemplaterExecution, jumpToNextTemplaterCursorIfPossible } from "../utils/templaterIntegration";

vi.mock("../quickAddSettingsTab", () => ({
	DEFAULT_SETTINGS: { choices: [], migrations: {}, showInputCancellationNotification: false },
	QuickAddSettingsTab: class {},
}));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));
vi.mock("../utils/fileOpening", () => ({ openExistingFileTab: vi.fn(() => ({})) }));
vi.mock("../utils/templaterIntegration", async (importOriginal) => ({
	...(await importOriginal<object>()),
	templaterParseTemplate: vi.fn(async (_app: App, content: string) => content),
	finishTemplaterExecution: vi.fn(async () => {}),
	hasPendingTemplaterExecution: vi.fn(() => false),
	jumpToNextTemplaterCursorIfPossible: vi.fn(async () => false),
	isTemplaterTriggerOnCreateEnabled: vi.fn(() => false),
	createNoteAfterTemplaterTrigger: vi.fn(async (_app: App, _path: string, create: () => Promise<TFile>) => create()),
}));

const {
	copyFileLinkToClipboardMock,
	appendFileLinkToDestinationFileMock,
	getAppendLinkDestinationFileMock,
} = vi.hoisted(() => ({
	copyFileLinkToClipboardMock: vi.fn(async () => true),
	appendFileLinkToDestinationFileMock: vi.fn(async () => true),
	getAppendLinkDestinationFileMock: vi.fn(),
}));

vi.mock("../utils/fileLinks", () => ({
	copyFileLinkToClipboard: copyFileLinkToClipboardMock,
	appendFileLinkToDestinationFile: appendFileLinkToDestinationFileMock,
	getAppendLinkDestinationFile: getAppendLinkDestinationFileMock,
}));

const notices = (Notice as unknown as { instances: Array<{ message: string }> }).instances;

function makeFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	file.name = path.split("/").pop() ?? path;
	file.basename = file.name.replace(/\.[^.]+$/, "");
	file.extension = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".") + 1) : "";
	return file;
}

afterEach(() => vi.restoreAllMocks());

type TargetKind = "note" | "canvasText";

function setupCaptureHarness(
	targetKind: TargetKind,
	initialText: string,
	options: {
		format?: string;
		appendLinkTo?: TFile;
		copyLinkToClipboard?: boolean;
		orderedHeading?: string;
		value?: string;
	} = {},
) {
	const file = makeFile(targetKind === "note" ? "Inbox.md" : "Boards/Board.canvas");
	let noteContent = initialText;
	let canvasRaw = JSON.stringify(
		{ nodes: [{ id: "card-1", type: "text", text: initialText }] },
		null,
		"\t",
	);
	const vaultModify = vi.fn(async (target: TFile, content: string) => {
		if (target.path === file.path) {
			if (targetKind === "canvasText") canvasRaw = content;
			else noteContent = content;
		}
	});
	const vaultProcess = vi.fn(async (target: TFile, fn: (content: string) => string) => {
		if (target.path === file.path) {
			noteContent = fn(noteContent);
			return noteContent;
		}
		return "";
	});
	const app = {
		vault: {
			adapter: { exists: vi.fn(async (path: string) => path === file.path) },
			getAbstractFileByPath: vi.fn((path: string) => (path === file.path ? file : null)),
			read: vi.fn(async (target: TFile) =>
				target.path === file.path
					? targetKind === "canvasText"
						? canvasRaw
						: noteContent
					: "",
			),
			modify: vaultModify,
			process: vaultProcess,
			create: vi.fn(),
		},
		fileManager: {
			generateMarkdownLink: vi.fn(() => "[[Link]]"),
			trashFile: vi.fn(async () => {}),
		},
		workspace: {
			getActiveFile: vi.fn(() => null),
			getActiveViewOfType: vi.fn(() => null),
			getLeavesOfType: vi.fn(() => []),
		},
		metadataCache: { getFileCache: vi.fn(() => null) },
		plugins: { plugins: {} },
	} as unknown as App;

	const plugin = {
		settings: {
			globalVariables: {},
			showCaptureNotification: true,
			showInputCancellationNotification: false,
			choices: [],
		},
	} as never;

	const choice = createCaptureChoice("Shared Lifecycle Capture");
	choice.captureTo = file.path;
	if (targetKind === "canvasText") {
		choice.captureToCanvasNodeId = "card-1";
	}
	choice.prepend = true;
	choice.format = { enabled: true, format: options.format ?? "{{VALUE}}" };
	choice.copyLinkToClipboard = options.copyLinkToClipboard ?? false;
	if (options.orderedHeading) {
		choice.prepend = false;
		choice.insertAfter = {
			...choice.insertAfter,
			enabled: true,
			after: options.orderedHeading,
			createIfNotFound: true,
			createIfNotFoundLocation: "ordered",
			orderBy: { by: "lexical", direction: "asc", unparseable: "bottom" },
		};
	}
	if (options.appendLinkTo) {
		getAppendLinkDestinationFileMock.mockReturnValue(options.appendLinkTo);
		choice.appendLink = {
			enabled: true,
			placement: "newLine",
			requireActiveFile: false,
			linkType: "link",
			destination: { type: "specifiedFile", path: options.appendLinkTo.path },
		};
	}

	const recordExecutionResult = vi.fn();
	const signalAbort = vi.fn();
	const executor = {
		...createChoiceExecutor(),
		recordExecutionResult,
		signalAbort,
		variables: new Map<string, unknown>(
			options.value !== undefined ? [["value", options.value]] : [],
		),
	};

	const engine = new CaptureChoiceEngine(
		app,
		plugin,
		testFormatterRuntime(app, plugin),
		choice,
		executor,
	);

	return {
		app,
		file,
		choice,
		executor,
		engine,
		vaultModify,
		vaultProcess,
		recordExecutionResult,
		signalAbort,
		getText: () =>
			targetKind === "canvasText"
				? (JSON.parse(canvasRaw) as { nodes: Array<{ text: string }> }).nodes[0].text
				: noteContent,
		mutateCanvasExternally: (text: string) => {
			canvasRaw = JSON.stringify(
				{ nodes: [{ id: "card-1", type: "text", text }] },
				null,
				"\t",
			);
		},
	};
}

describe.each([false, true])("existing note Templater jump with Open=%s", (openFile) => {
	const stop = "<% tp.file.cursor(1) %>";
	it.each([
		{ name: "plain text", initial: stop, format: "Log", jumps: 0 },
		{ name: "literal answer", initial: "", format: "{{VALUE}}", jumps: 0 },
		{ name: "mixed answer", initial: "", format: stop + "{{VALUE}}", jumps: 0 },
		{ name: "equal-order stops", initial: stop, format: stop, jumps: 0 },
		{ name: "earlier stop", initial: "<% tp.file.cursor(-1) %>", format: stop, jumps: 0 },
		{ name: "intentional stops", initial: "Log", format: stop + stop, jumps: 1 },
		{ name: "rendered stop", initial: "Log", format: "<% tp.file.cursor() %>", jumps: 1 },
	])("$name requests $jumps Templater jumps", async ({ initial, format, jumps }) => {
		vi.mocked(jumpToNextTemplaterCursorIfPossible).mockClear();
		const h = setupCaptureHarness("note", initial, { format, value: stop });
		h.choice.openFile = openFile;
		vi.mocked(h.app.workspace.getActiveFile).mockReturnValue(h.file);
		vi.mocked(h.app.workspace.getActiveViewOfType).mockReturnValue({
			file: h.file, editor: { getValue: h.getText, getSelection: () => "" },
		} as MarkdownView);

		await h.engine.run();

		expect(h.getText()).toContain(format.replace("{{VALUE}}", stop));
		expect(jumpToNextTemplaterCursorIfPossible).toHaveBeenCalledTimes(jumps);
	});
});

describe.each<TargetKind>(["note", "canvasText"])(
	"CaptureChoiceEngine shared commit/outcome/finish lifecycle (%s)",
	(targetKind) => {
		beforeEach(() => {
			notices.length = 0;
			vi.clearAllMocks();
			copyFileLinkToClipboardMock.mockResolvedValue(true);
			appendFileLinkToDestinationFileMock.mockResolvedValue(true);
		});

		it("commits content, records changed outcome, shows success notice, and triggers Templater teardown", async () => {
			const h = setupCaptureHarness(targetKind, "Start", {
				value: "Added",
				copyLinkToClipboard: true,
			});

			await h.engine.run();

			expect(h.getText()).toBe("Start\nAdded");
			expect(h.recordExecutionResult).toHaveBeenCalledWith({
				status: "success",
				file: h.file,
				effect: "changed",
			});
			expect(notices.map((n) => n.message)).toContain(`Captured to bottom of '${h.file.basename}'`);
			expect(copyFileLinkToClipboardMock).toHaveBeenCalledWith(h.file);
			expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
				h.app,
				expect.objectContaining({ trigger: true }),
			);
		});

		it("records unchanged outcome and nothing-to-capture notice for empty payloads without modifying canvas JSON", async () => {
			const h = setupCaptureHarness(targetKind, "Start", {
				format: "   ",
				copyLinkToClipboard: true,
			});

			await h.engine.run();

			expect(h.getText()).toBe("Start");
			if (targetKind === "canvasText") {
				expect(h.vaultModify).not.toHaveBeenCalled();
			}
			expect(h.recordExecutionResult).toHaveBeenCalledWith({
				status: "success",
				file: h.file,
				effect: "unchanged",
			});
			expect(notices.map((n) => n.message)).toContain(
				`Nothing to capture — '${h.file.basename}' unchanged`,
			);
			expect(copyFileLinkToClipboardMock).toHaveBeenCalledWith(h.file);
			expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
				h.app,
				expect.objectContaining({ trigger: true }),
			);
		});

		it("exits cleanly on marker-only {{CURSOR}} payloads without writing, copying links, or triggering Templater", async () => {
			const h = setupCaptureHarness(targetKind, "Start", {
				format: "{{CURSOR}}",
				copyLinkToClipboard: true,
			});

			await h.engine.run();

			expect(h.getText()).toBe("Start");
			expect(h.vaultModify).not.toHaveBeenCalled();
			expect(h.vaultProcess).not.toHaveBeenCalled();
			expect(h.recordExecutionResult).toHaveBeenCalledWith({
				status: "success",
				file: h.file,
				effect: "unchanged",
			});
			expect(notices.map((n) => n.message)).toContain(
				`Nothing to capture — '${h.file.basename}' unchanged`,
			);
			expect(copyFileLinkToClipboardMock).not.toHaveBeenCalled();
			expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
				h.app,
				expect.objectContaining({ trigger: false }),
			);
		});

		it("latches resolved ordered headings into the success notice", async () => {
			const h = setupCaptureHarness(targetKind, "## 2026-01-01\nold\n## 2026-01-03\nlater\n", {
				format: "- item\n",
				orderedHeading: "## {{VALUE}}",
				value: "2026-01-02",
			});

			await h.engine.run();

			expect(h.getText()).toContain("## 2026-01-02\n- item\n");
			expect(notices.map((n) => n.message)).toContain(
				`Captured to '${h.file.basename}' under '## 2026-01-02'`,
			);
		});

		it("propagates user cancellation without writing or recording a success outcome", async () => {
			const h = setupCaptureHarness(targetKind, "Start", { format: "{{VALUE}}" });
			const cancelError = new UserCancelError("Cancelled by user");
			vi.spyOn(CaptureChoiceFormatter.prototype, "formatContentOnly").mockRejectedValue(cancelError);
			vi.spyOn(CaptureChoiceFormatter.prototype, "formatContentWithFile").mockRejectedValue(cancelError);

			await h.engine.run();

			expect(h.getText()).toBe("Start");
			expect(h.vaultModify).not.toHaveBeenCalled();
			expect(h.vaultProcess).not.toHaveBeenCalled();
			expect(h.signalAbort).toHaveBeenCalledWith(cancelError);
			expect(h.recordExecutionResult).not.toHaveBeenCalled();
			expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
				h.app,
				expect.objectContaining({ trigger: false }),
			);
		});

		it("keeps committed outcome as success when post-commit append-link fails", async () => {
			const linkDest = makeFile("Indexes/MOC.md");
			appendFileLinkToDestinationFileMock.mockRejectedValueOnce(new Error("link write failed"));
			const h = setupCaptureHarness(targetKind, "Start", {
				value: "Added",
				appendLinkTo: linkDest,
			});

			await h.engine.run();

			expect(h.getText()).toBe("Start\nAdded");
			expect(h.recordExecutionResult).toHaveBeenCalledTimes(1);
			expect(h.recordExecutionResult).toHaveBeenCalledWith({
				status: "success",
				file: h.file,
				effect: "changed",
			});
			expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
				h.app,
				expect.objectContaining({ trigger: true }),
			);
		});

		it("records failure and tears down without triggering Templater when commit I/O throws", async () => {
			const h = setupCaptureHarness(targetKind, "Start", { value: "Added" });
			if (targetKind === "canvasText") {
				h.vaultModify.mockRejectedValueOnce(new Error("canvas disk error"));
			} else {
				h.vaultProcess.mockRejectedValueOnce(new Error("note disk error"));
			}

			await h.engine.run();

			expect(h.recordExecutionResult).toHaveBeenCalledTimes(1);
			expect(h.recordExecutionResult).toHaveBeenCalledWith({
				status: "error",
				reason: targetKind === "canvasText" ? "canvas disk error" : "note disk error",
			});
			expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
				h.app,
				expect.objectContaining({ trigger: false }),
			);
		});
	},
);

describe("CaptureChoiceEngine canvas concurrent-edit abort through shared lifecycle", () => {
	beforeEach(() => {
		notices.length = 0;
		vi.clearAllMocks();
	});

	it("aborts without committing or triggering Templater when configured canvas changes mid-run", async () => {
		const h = setupCaptureHarness("canvasText", "Start", { value: "Added" });
		const { formatContentWithFile } = CaptureChoiceFormatter.prototype;
		vi.spyOn(CaptureChoiceFormatter.prototype, "formatContentWithFile").mockImplementation(
			async function (this: CaptureChoiceFormatter, ...args) {
				const result = await formatContentWithFile.apply(this, args);
				h.mutateCanvasExternally("Concurrent external edit");
				return result;
			},
		);

		await h.engine.run();

		expect(h.getText()).toBe("Concurrent external edit");
		expect(h.vaultModify).not.toHaveBeenCalled();
		expect(h.signalAbort).toHaveBeenCalled();
		expect(h.recordExecutionResult).not.toHaveBeenCalled();
		expect(finishTemplaterExecution).toHaveBeenLastCalledWith(
			h.app,
			expect.objectContaining({ trigger: false }),
		);
	});
});
