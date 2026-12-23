import { Notice, type TFile, View } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureRun, copyImageToClipboard } from "../../tests/helpers/captureRun";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import { insertFileLinkToCurrentNote } from "../utils/editorInsertion";

vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));
vi.mock("../utils/editorInsertion", async (importOriginal) => ({
	...(await importOriginal<object>()),
	insertFileLinkToCurrentNote: vi.fn(),
}));

const BOARD = "Boards/Map.canvas";
const NOTE = "Folder/Note.md";
const notices = (Notice as unknown as { instances: Array<{ message: string }> }).instances;

interface Card {
	id: string;
	type: "text" | "file";
	text?: string;
	file?: { path: string };
	setText?: (text: string) => void;
}

/** A capture to the active file while BOARD is open with `card` selected. */
function captureToCard(card: Card, configure: (choice: ICaptureChoice) => void = () => {}, notes: Record<string, string> = { [NOTE]: "old\n" }) {
	const capture = captureRun({ notes: { [BOARD]: "{}", ...notes }, choice: (choice) => {
		choice.captureToActiveFile = true;
		choice.activeFileWritePosition = "bottom";
		configure(choice);
	} });
	const board = capture.file(BOARD);
	const requestSave = vi.fn();
	const view = {
		getViewType: () => "canvas", file: board,
		canvas: { selection: new Set([card]), getData: () => ({ nodes: [card] }), requestSave },
	};
	capture.spies.workspace.getActiveFile.mockReturnValue(board);
	const showEditor = { current: false };
	(capture.spies.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>).mockImplementation((type: unknown) =>
		type === View ? view : showEditor.current ? { editor: {} } : null);
	return { ...capture, board, requestSave, showEditor };
}

const fileCard = (path = NOTE): Card => ({ id: "card", type: "file", file: { path } });
function textCard(text: string) {
	const card = { id: "card", type: "text" as const, text, setText: (next: string) => { card.text = next; } };
	return card;
}
const succeeded = (file: TFile) => [[{ status: "success", file, effect: "changed" }]];

beforeEach(() => {
	notices.length = 0;
	vi.mocked(insertFileLinkToCurrentNote).mockReset();
});

describe("a capture with a Canvas file card selected", () => {
	it("writes to the card's note and leaves the Canvas alone", async () => {
		const capture = captureToCard(fileCard());
		await capture.run();
		expect(capture.read(NOTE)).toBe("old\ncaptured");
		expect(capture.read(BOARD)).toBe("{}");
		expect(capture.outcome.mock.calls).toEqual(succeeded(capture.file(NOTE)));
	});

	it("skips a link that needs an editor, and says so", async () => {
		const capture = captureToCard(fileCard(), (choice) => { choice.appendLink = true; });
		await capture.run();
		expect(capture.read(NOTE)).toBe("old\ncaptured");
		expect(insertFileLinkToCurrentNote).not.toHaveBeenCalled();
		expect(notices.map(({ message }) => message)).toContain("Canvas capture skipped link insertion because no Markdown editor is focused.");
	});

	it("still adds a link to properties, which need no editor", async () => {
		const capture = captureToCard(fileCard(), (choice) => {
			choice.appendLink = { enabled: true, placement: "inFrontmatter", requireActiveFile: true, frontmatterProperty: "related", frontmatterHandling: "error" };
		});
		await capture.run();
		expect(insertFileLinkToCurrentNote).toHaveBeenCalledExactlyOnceWith(
			capture.app, capture.file(NOTE), capture.board,
			expect.objectContaining({ placement: "inFrontmatter", frontmatterProperty: "related", destination: { type: "activeFile" } }),
			undefined, false,
		);
	});

	it("refuses to write at the cursor", async () => {
		const capture = captureToCard(fileCard(), (choice) => { choice.activeFileWritePosition = "cursor"; choice.prepend = false; });
		await capture.run();
		expect(capture.read(NOTE)).toBe("old\n");
		expect(capture.aborted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
			message: expect.stringContaining("Canvas file cards do not support cursor-based capture modes"),
		}));
	});
});

describe("a capture with a Canvas text card selected", () => {
	it("writes to the card, and skips a link that needs an editor", async () => {
		const card = textCard("old");
		const capture = captureToCard(card, (choice) => { choice.appendLink = true; });
		await capture.run();
		expect(card.text).toBe("old\ncaptured");
		expect(capture.requestSave).toHaveBeenCalledOnce();
		expect(insertFileLinkToCurrentNote).not.toHaveBeenCalled();
		expect(capture.outcome.mock.calls).toEqual(succeeded(capture.board));
	});

	it("writes under the heading of the card that was picked", async () => {
		const pickHeading = vi.spyOn(InputSuggester, "Suggest").mockResolvedValue("## Today");
		const card = textCard("## Today\n- old\n## Later");
		await captureToCard(card, (choice) => {
			choice.activeFileWritePosition = "cursor";
			choice.prepend = false;
			choice.insertAfter = { ...choice.insertAfter, enabled: true, promptHeading: true, insertAtEnd: false };
			choice.format = { enabled: true, format: "- new\n" };
		}).run();
		expect(pickHeading.mock.calls[0][2]).toEqual(["## Today", "## Later"]);
		expect(card.text).toBe("## Today\n- new\n- old\n## Later");
		pickHeading.mockRestore();
	});

	it("keeps an image it pasted when the link after it fails", async () => {
		copyImageToClipboard();
		vi.mocked(insertFileLinkToCurrentNote).mockRejectedValue(new Error("The link could not be added."));
		const card = textCard("");
		const capture = captureToCard(card, (choice) => {
			choice.appendLink = true;
			choice.format = { enabled: true, format: "{{CLIPBOARD}}" };
		});
		capture.showEditor.current = true;

		await capture.run();

		expect(insertFileLinkToCurrentNote).toHaveBeenCalledOnce();
		expect(card.text).toMatch(/^!\[\[Clipboard image .*\.png\]\]$/);
		expect(capture.trashed).toEqual([]);
		expect(capture.outcome.mock.calls).toEqual(succeeded(capture.board));
	});
});

it("creates the missing note of a file card the capture is set to", async () => {
	const board = JSON.stringify({ nodes: [{ id: "node-1", type: "file", file: "Folder/Missing.md" }] });
	const capture = captureRun({ notes: { "Boards/Plan.canvas": board }, choice: (choice) => {
		choice.captureTo = "Boards/Plan.canvas";
		choice.captureToCanvasNodeId = "node-1";
		choice.createFileIfItDoesntExist.enabled = true;
	} });

	await capture.run();

	expect(capture.read("Folder/Missing.md")).toBe("captured");
	expect(capture.read("Boards/Plan.canvas")).toBe(board);
	expect(capture.outcome.mock.calls).toEqual([[{ status: "success", file: capture.file("Folder/Missing.md"), effect: "created" }]]);
});
