import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureRun, showInEditor } from "../../tests/helpers/captureRun";
import { installTemplater } from "../../tests/helpers/memoryApp";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import { appendToCurrentLine, insertFileLinkToCurrentNote, setMarkdownCursorAtOffset } from "../utils/editorInsertion";
import { openFile } from "../utils/fileOpening";
import { jumpToNextTemplaterCursorIfPossible } from "../utils/templaterIntegration";

// Opening the note after a capture, and where the cursor goes in it.

vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));
vi.mock("../utils/fileOpening", () => ({ openExistingFileTab: vi.fn(() => null), openFile: vi.fn() }));
vi.mock("../utils/editorInsertion", async (importOriginal) => ({
	...(await importOriginal<object>()),
	appendToCurrentLine: vi.fn(() => true),
	insertFileLinkToCurrentNote: vi.fn(),
	setMarkdownCursorAtOffset: vi.fn(() => true),
}));
vi.mock("../utils/templaterIntegration", async (importOriginal) => ({
	...(await importOriginal<object>()),
	jumpToNextTemplaterCursorIfPossible: vi.fn(async () => false),
}));

const opens = (choice: ICaptureChoice) => { choice.openFile = true; };

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(jumpToNextTemplaterCursorIfPossible).mockResolvedValue(false);
	vi.mocked(insertFileLinkToCurrentNote).mockResolvedValue(true);
});

describe("the cursor after a capture", () => {
	it("goes after the captured text in the opened note", async () => {
		const capture = captureRun({ notes: { "Inbox.md": "Line A\nLine B\n" }, choice: (choice) => {
			opens(choice);
			choice.prepend = false;
			choice.insertAfter = { ...choice.insertAfter, enabled: true, after: "Line A", insertAtEnd: false };
			choice.format = { enabled: true, format: "captured\n" };
		} });

		await capture.run();

		const written = "Line A\ncaptured\nLine B\n";
		expect(capture.read("Inbox.md")).toBe(written);
		expect(setMarkdownCursorAtOffset).toHaveBeenCalledExactlyOnceWith(
			capture.app, capture.file("Inbox.md"), "Line A\ncaptured\n".length, written,
		);
	});

	it("opens in a focused tab when the choice has no opening settings", async () => {
		const capture = captureRun({ choice: (choice) => {
			opens(choice);
			Object.assign(choice, { fileOpening: undefined });
		} });
		await capture.run();
		expect(openFile).toHaveBeenCalledExactlyOnceWith(capture.app, capture.file("Inbox.md"),
			expect.objectContaining({ location: "tab", direction: "vertical", mode: "default", focus: true }));
	});

	it("stays when the note opens without focus", async () => {
		const capture = captureRun({ choice: (choice) => {
			opens(choice);
			choice.fileOpening = { ...choice.fileOpening, focus: false };
		} });
		await capture.run();
		expect(openFile).toHaveBeenCalledOnce();
		expect(setMarkdownCursorAtOffset).not.toHaveBeenCalled();
	});

	// The editor may not show the rewritten note yet, so an offset into it is unsafe.
	it.each([
		["a link added to a note", (choice: ICaptureChoice, path: string) => {
			choice.appendLink = { enabled: true, requireActiveFile: true, placement: "newLine", destination: { type: "specifiedFile", path } };
		}],
		["a link added to the active note's properties", (choice: ICaptureChoice) => {
			choice.appendLink = { enabled: true, requireActiveFile: true, placement: "inFrontmatter", destination: { type: "activeFile" } };
		}],
		["a link added to the property that had the focus", (choice: ICaptureChoice) => {
			choice.appendLink = { enabled: true, requireActiveFile: true, placement: "replaceSelection", destination: { type: "activeFile" } };
		}, "related"],
	])("stays after %s that is the captured one", async (_what, link, focusedKey?: string) => {
		for (const [linkedNote, moves] of [["Inbox.md", 0], ["Other.md", 1]] as const) {
			vi.mocked(setMarkdownCursorAtOffset).mockClear();
			const capture = captureRun({ notes: { "Inbox.md": "", "Other.md": "" }, choice: (choice) => {
				opens(choice);
				choice.format = { enabled: true, format: "A{{CURSOR}}B" };
				link(choice, linkedNote);
			} });
			const linked = capture.file(linkedNote);
			capture.spies.workspace.getActiveFile.mockReturnValue(linked);
			if (focusedKey) capture.executor.focusedProperty = { file: linked, key: focusedKey };

			await capture.run();

			expect(capture.outcome.mock.calls).toEqual([[expect.objectContaining({ status: "success" })]]);
			expect(setMarkdownCursorAtOffset, linkedNote).toHaveBeenCalledTimes(moves);
		}
	});

	it.each([
		["rewrites it", "<% title %>\n", "Inbox\ncaptured", 0],
		["leaves it alone", "<% stays %>\n", "<% stays %>\ncaptured", 1],
	])("only goes in when running Templater on the whole note %s", async (_what, before, after, moves) => {
		const capture = captureRun({ notes: { "Inbox.md": before }, choice: (choice) => {
			opens(choice);
			choice.templater = { afterCapture: "wholeFile" };
		} });
		installTemplater(capture, (text) => text.replace("<% title %>", "Inbox"));

		await capture.run();

		expect(capture.read("Inbox.md")).toBe(after);
		expect(setMarkdownCursorAtOffset).toHaveBeenCalledTimes(moves);
	});
});

describe("a Templater cursor in the captured text", () => {
	const STOP = "<% tp.file.cursor() %>";

	it.each([false, true])("wins over {{CURSOR}} with Open=%s", async (openFileAfter) => {
		vi.mocked(jumpToNextTemplaterCursorIfPossible).mockResolvedValue(true);
		const capture = captureRun({ choice: (choice) => {
			choice.openFile = openFileAfter;
			choice.format = { enabled: true, format: `A{{CURSOR}}${STOP}B` };
		} });
		showInEditor(capture);

		await capture.run();

		expect(capture.read("Inbox.md")).toBe(`A${STOP}B`);
		expect(jumpToNextTemplaterCursorIfPossible).toHaveBeenCalledExactlyOnceWith(capture.app, capture.file("Inbox.md"));
		expect(setMarkdownCursorAtOffset).not.toHaveBeenCalled();
	});

	it("is not looked for when nothing was captured", async () => {
		const capture = captureRun({ choice: (choice) => { choice.format = { enabled: true, format: "  " }; } });
		showInEditor(capture);
		await capture.run();
		expect(jumpToNextTemplaterCursorIfPossible).not.toHaveBeenCalled();
	});
});

describe("a capture at the cursor that runs Templater", () => {
	const atCursor = (choice: ICaptureChoice) => {
		choice.captureToActiveFile = true;
		choice.prepend = false;
		choice.format = { enabled: true, format: "<% now %>" };
	};
	const setup = (configure: (choice: ICaptureChoice) => void = () => {}) => {
		const capture = captureRun({ choice: (choice) => { atCursor(choice); configure(choice); } });
		return { capture, templater: installTemplater(capture, (text) => text.replace("<% now %>", "03:04")) };
	};

	it("saves the editor before other plugins hear that Templater is done, even if a later step fails", async () => {
		const events: string[] = [];
		const { capture, templater } = setup((choice) => { choice.appendLink = true; });
		showInEditor(capture, async () => { events.push("save"); });
		vi.mocked(appendToCurrentLine).mockImplementationOnce((text) => { events.push(`insert ${text}`); return true; });
		capture.spies.workspace.trigger.mockImplementation((event: string) => { events.push(event); });
		templater.teardown.mockImplementation(async () => { events.push("teardown"); });
		vi.mocked(insertFileLinkToCurrentNote).mockRejectedValue(new Error("The link could not be added."));

		await capture.run();

		expect(events).toEqual(["save", "insert 03:04", "save", "templater:all-templates-executed", "teardown"]);
	});

	it("does not tell them when the editor cannot be saved", async () => {
		const { capture, templater } = setup();
		let inserted = false;
		vi.mocked(appendToCurrentLine).mockImplementationOnce(() => (inserted = true));
		showInEditor(capture, async () => { if (inserted) throw new Error("The disk is full."); });

		await capture.run();

		expect(capture.outcome.mock.calls).toEqual([[expect.objectContaining({ status: "success", effect: "changed" })]]);
		expect(templater.announced()).toBe(false);
		expect(templater.teardown).toHaveBeenCalledOnce();
	});
});
