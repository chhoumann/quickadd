// @vitest-environment jsdom
import { frontmatterManager } from "../../tests/helpers/utilities/obsidianFixtures";
import { describe, expect, it, vi } from "vitest";
import { MarkdownView, type App, type Editor, type TFile } from "obsidian";
import { prepareCapture } from "./capturePlacement";
import {
	appendToCurrentLine,
	insertCaptureInBoundEditor,
	insertFileLinkToCurrentNote,
	insertLinkWithPlacement,
	insertOnNewLineBelow,
	setMarkdownCursorAtOffset,
} from "./editorInsertion";

function createHarness({
	mode = "source",
	value = "Line A\nCAPTURE\nLine B",
	path = "Target.md",
}: {
	mode?: "source" | "preview";
	value?: string;
	path?: string;
} = {}) {
	const setCursor = vi.fn();
	const focus = vi.fn();
	const offsetToPos = vi.fn((offset: number) => ({ line: 1, ch: offset }));
	const view = {
		containerEl: document.createElement("div"),
		file: { path },
		getMode: () => mode,
		editor: {
			focus,
			getValue: () => value,
			offsetToPos,
			setCursor,
		},
	};
	const app = {
		workspace: {
			getLeavesOfType: vi.fn(() => []),
			getMostRecentLeaf: () => null,
			getActiveViewOfType: vi.fn(() => view),
		},
	} as unknown as App;
	const file = { path, extension: "md" } as TFile;

	return { app, file, offsetToPos, setCursor, focus };
}

describe("setMarkdownCursorAtOffset", () => {
	it.each(["\r\n", "\r"])("maps disk %j line endings to editor LF without changing Unicode offsets", newline => {
		const disk = ["---", "status: draft", "---", "😀 beforeafter"].join(newline);
		const value = "---\nstatus: draft\n---\n😀 beforeafter";
		const { app, file, offsetToPos } = createHarness({ value });
		expect(setMarkdownCursorAtOffset(app, file, disk.indexOf("after"), disk)).toBe(true);
		expect(offsetToPos).toHaveBeenCalledWith(value.indexOf("after"));
	});

	it("still rejects body edits when disk text uses CRLF", () => {
		const { app, file, setCursor } = createHarness({ value: "changed\nbody" });
		expect(setMarkdownCursorAtOffset(app, file, 7, "before\r\nbody")).toBe(false);
		expect(setCursor).not.toHaveBeenCalled();
	});

	it("restores editor focus when a completed prompt leaves focus on the document", () => {
		const { app, file, focus } = createHarness();
		expect(document.activeElement).toBe(document.body);
		expect(setMarkdownCursorAtOffset(app, file, 7, "Line A\nCAPTURE\nLine B")).toBe(true);
		expect(focus).toHaveBeenCalledOnce();
	});

	it("does not take focus from another input", () => {
		const { app, file, focus } = createHarness();
		const input = document.createElement("input");
		document.body.append(input);
		try {
			input.focus();
			expect(setMarkdownCursorAtOffset(app, file, 7, "Line A\nCAPTURE\nLine B")).toBe(true);
			expect(focus).not.toHaveBeenCalled();
		} finally {
			input.remove();
		}
	});

	it("sets the cursor in the active markdown editor when content matches", () => {
		const { app, file, offsetToPos, setCursor } = createHarness();

		const placed = setMarkdownCursorAtOffset(
			app,
			file,
			"Line A\nCAPTURE\n".length,
			"Line A\nCAPTURE\nLine B",
		);

		expect(placed).toBe(true);
		expect(offsetToPos).toHaveBeenCalledWith("Line A\nCAPTURE\n".length);
		expect(setCursor).toHaveBeenCalledWith({
			line: 1,
			ch: "Line A\nCAPTURE\n".length,
		});
	});

	it("skips preview mode", () => {
		const { app, file, setCursor } = createHarness({ mode: "preview" });

		const placed = setMarkdownCursorAtOffset(
			app,
			file,
			7,
			"Line A\nCAPTURE\nLine B",
		);

		expect(placed).toBe(false);
		expect(setCursor).not.toHaveBeenCalled();
	});

	it("skips when the editor buffer does not match the expected capture write", () => {
		const { app, file, setCursor } = createHarness({ value: "stale" });

		const placed = setMarkdownCursorAtOffset(
			app,
			file,
			7,
			"Line A\nCAPTURE\nLine B",
		);

		expect(placed).toBe(false);
		expect(setCursor).not.toHaveBeenCalled();
	});
});

describe("insertFileLinkToCurrentNote", () => {
	it("appends configured frontmatter links through the active file", async () => {
		const frontmatter: Record<string, unknown> = {};
		const activeFile = { path: "Folder/Host.md", extension: "md" } as TFile;
		const createdFile = { path: "Folder/Created.md" } as TFile;
		const editor = {
			listSelections: vi.fn(),
			replaceSelection: vi.fn(),
			replaceRange: vi.fn(),
		};
		const app = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({
					file: activeFile,
					editor,
				})),
			},
			fileManager: frontmatterManager(frontmatter),
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, createdFile, activeFile, {
				enabled: true,
				placement: "inFrontmatter",
				requireActiveFile: true,
				frontmatterProperty: "related",
				frontmatterHandling: "createProperty",
			}),
		).resolves.toBe(true);

		expect(app.fileManager.generateMarkdownLink).toHaveBeenCalledWith(
			createdFile,
			"Folder/Host.md",
		);
		expect(app.fileManager.processFrontMatter).toHaveBeenCalledWith(
			activeFile,
			expect.any(Function),
		);
		expect(frontmatter.related).toEqual(["[[Created]]"]);
		expect(editor.replaceSelection).not.toHaveBeenCalled();
		expect(editor.replaceRange).not.toHaveBeenCalled();
	});

	it("uses create-or-convert handling by default for frontmatter links", async () => {
		const frontmatter: Record<string, unknown> = { related: "[[Existing]]" };
		const activeFile = { path: "Folder/Host.md", extension: "md" } as TFile;
		const createdFile = { path: "Folder/Created.md" } as TFile;
		const app = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({
					file: activeFile,
					editor: {},
				})),
			},
			fileManager: frontmatterManager(frontmatter),
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, createdFile, activeFile, {
				enabled: true,
				placement: "inFrontmatter",
				requireActiveFile: true,
				frontmatterProperty: "related",
			}),
		).resolves.toBe(true);

		expect(frontmatter.related).toEqual(["[[Existing]]", "[[Created]]"]);
	});

	it("inserts an embed on a new line for newLine placement", async () => {
		const activeFile = { path: "Host.md", extension: "md" } as TFile;
		const createdFile = { path: "Notes/Created.md" } as TFile;
		const replaceRange = vi.fn();
		const editor = {
			listSelections: vi.fn(() => [
				{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } },
			]),
			replaceSelection: vi.fn(),
			replaceRange,
			getLine: vi.fn(() => "Host line one"),
			posToOffset: vi.fn(
				({ line, ch }: { line: number; ch: number }) => line * 1000 + ch,
			),
		};
		const app = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({ file: activeFile, editor })),
			},
			fileManager: {
				generateMarkdownLink: vi.fn(() => "[[Created]]"),
			},
			metadataCache: {
				fileToLinktext: vi.fn(() => "Created"),
			},
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, createdFile, activeFile, {
				enabled: true,
				placement: "newLine",
				requireActiveFile: false,
				linkType: "embed",
				destination: { type: "activeFile" },
			}),
		).resolves.toBe(true);

		// buildFileLinkText wraps the native wikilink text as an embed, and the
		// newLine placement prepends a newline before inserting at end of the line.
		expect(replaceRange).toHaveBeenCalledWith("\n![[Created]]", {
			line: 0,
			ch: "Host line one".length,
		});
		expect(editor.replaceSelection).not.toHaveBeenCalled();
	});

	it("appends frontmatter links even when the active view has no editor (#1536)", async () => {
		// Thino-style Markdown-masquerading view: has a file, but editor is null.
		// The frontmatter placement never touches the editor and must keep working.
		const frontmatter: Record<string, unknown> = {};
		const activeFile = { path: "Folder/Host.md", extension: "md" } as TFile;
		const app = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({
					file: activeFile,
					editor: null,
				})),
			},
			fileManager: frontmatterManager(frontmatter),
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Folder/Created.md" } as TFile, activeFile, {
				enabled: true,
				placement: "inFrontmatter",
				requireActiveFile: true,
				frontmatterProperty: "related",
				frontmatterHandling: "createProperty",
			}),
		).resolves.toBe(true);

		expect(frontmatter.related).toEqual(["[[Created]]"]);
	});

	it("writes a text-placement link through the vault when no editor shows the current note", async () => {
		const currentNote = { path: "Host.md", extension: "md" } as TFile;
		const otherEditor = { replaceSelection: vi.fn(), listSelections: vi.fn(() => []) };
		const process = vi.fn(async (_file: TFile, fn: (content: string) => string) => fn("Host body"));
		const app = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({ file: { path: "Other.md" }, editor: otherEditor })),
			},
			vault: { process },
			fileManager: {
				generateMarkdownLink: vi.fn(() => "[[Created]]"),
			},
		} as unknown as App;
		const mutations: unknown[] = [];

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, currentNote, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
			}, (mutation) => mutations.push(mutation), true),
		).resolves.toBe(true);

		expect(process).toHaveBeenCalledWith(currentNote, expect.any(Function));
		await expect(process.mock.results[0].value).resolves.toBe("Host body\n[[Created]]");
		expect(mutations).toEqual([{
			filePath: "Host.md", before: "Host body", after: "Host body\n[[Created]]",
			edits: [{ from: 9, to: 9, text: "\n[[Created]]" }],
		}]);
		expect(otherEditor.replaceSelection).not.toHaveBeenCalled();
	});

	it("refuses a text-placement link when no editor shows a note that wasn't named", async () => {
		const currentNote = { path: "Host.md", extension: "md" } as TFile;
		const process = vi.fn();
		const app = {
			workspace: { getLeavesOfType: vi.fn(() => []), getMostRecentLeaf: () => null, getActiveViewOfType: vi.fn(() => null) },
			vault: { process },
			fileManager: { generateMarkdownLink: vi.fn(() => "[[Created]]") },
		} as unknown as App;
		const options = { enabled: true, placement: "replaceSelection" as const };

		await expect(insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, currentNote, { ...options, requireActiveFile: true }))
			.rejects.toThrow("Cannot append link because no active Markdown view is available.");
		await expect(insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, currentNote, { ...options, requireActiveFile: false }))
			.resolves.toBe(false);
		expect(process).not.toHaveBeenCalled();
	});

	it("inserts into the current note's editor while a sidebar pane has focus (#2291)", async () => {
		const currentNote = { path: "Host.md", extension: "md" } as TFile;
		const editor = {
			listSelections: vi.fn(() => [{ anchor: { line: 0, ch: 4 }, head: { line: 0, ch: 4 } }]),
			posToOffset: vi.fn(({ ch }: { ch: number }) => ch),
			replaceSelection: vi.fn(),
		};
		const view = Object.assign(new MarkdownView(null as never), { file: currentNote, editor });
		const app = {
			workspace: {
				// The file explorer has focus: no active view, but the note is
				// still the active file and its tab the last-used leaf.
				getActiveViewOfType: vi.fn(() => null),
				getMostRecentLeaf: vi.fn(() => ({ view })),
				getActiveFile: vi.fn(() => currentNote),
			},
			fileManager: { generateMarkdownLink: vi.fn(() => "[[Created]]") },
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, currentNote, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
			}),
		).resolves.toBe(true);
		expect(editor.replaceSelection).toHaveBeenCalledWith("[[Created]]");
	});

	it("refuses a non-Markdown current note like no note at all", async () => {
		const app = {
			workspace: { getMostRecentLeaf: () => null, getActiveViewOfType: vi.fn(() => null), getLeavesOfType: vi.fn(() => []) },
		} as unknown as App;
		const canvas = { path: "Board.canvas", extension: "canvas" } as TFile;

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, canvas, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: false,
			}),
		).resolves.toBe(false);
		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, canvas, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
			}),
		).rejects.toThrow("Cannot append link because no active Markdown view is available.");
	});

	it("propagates configured frontmatter insertion failures", async () => {
		const app = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({
					file: { path: "Host.md" },
					editor: {},
				})),
			},
			fileManager: {
				generateMarkdownLink: vi.fn(() => "[[Created]]"),
				processFrontMatter: vi.fn(
					async (
						_file: TFile,
						update: (fm: Record<string, unknown>) => void,
					) => update({}),
				),
			},
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, { path: "Host.md", extension: "md" } as TFile, {
				enabled: true,
				placement: "inFrontmatter",
				requireActiveFile: true,
				frontmatterProperty: "related",
				frontmatterHandling: "error",
			}),
		).rejects.toThrow(/does not exist/);
	});
});

type Pos = { line: number; ch: number };

/**
 * Minimal real text-model editor: positions are {line, ch} over a string
 * document, transaction() applies pre-edit-coordinate changes atomically,
 * setSelections() records the resulting cursors.
 */
function createSelectionEditor(
	initial: string,
	initialSelections: Array<{ anchor: Pos; head: Pos }>,
) {
	let content = initial;
	let selections = initialSelections.map((sel) => ({
		anchor: { ...sel.anchor },
		head: { ...sel.head },
	}));

	const posToOffset = ({ line, ch }: Pos): number => {
		const lines = content.split("\n");
		let offset = 0;
		for (let i = 0; i < line; i++) offset += lines[i].length + 1;
		return offset + ch;
	};
	const offsetToPos = (offset: number): Pos => {
		const lines = content.split("\n");
		let line = 0;
		while (line < lines.length && offset > lines[line].length) {
			offset -= lines[line].length + 1;
			line++;
		}
		return { line, ch: offset };
	};

	const transaction = vi.fn(
		({ changes }: { changes: Array<{ from: Pos; to?: Pos; text: string }> }) => {
			const resolved = changes
				.map((change) => ({
					from: posToOffset(change.from),
					to: posToOffset(change.to ?? change.from),
					text: change.text.replace(/\r\n?/g, "\n"),
				}))
				.sort((a, b) => b.from - a.from);
			for (const change of resolved) {
				content =
					content.slice(0, change.from) +
					change.text +
					content.slice(change.to);
			}
		},
	);

	const editor = {
		getValue: vi.fn(() => content),
		getCursor: vi.fn(() => selections[0].head),
		listSelections: vi.fn(() => selections),
		getRange: vi.fn((from: Pos, to: Pos) =>
			content.slice(posToOffset(from), posToOffset(to)),
		),
		getLine: vi.fn((line: number) => content.split("\n")[line] ?? ""),
		posToOffset: vi.fn(posToOffset),
		offsetToPos: vi.fn(offsetToPos),
		transaction,
		setSelections: vi.fn(
			(ranges: Array<{ anchor: Pos; head?: Pos }>) => {
				selections = ranges.map((range) => ({
					anchor: { ...range.anchor },
					head: { ...(range.head ?? range.anchor) },
				}));
			},
		),
		replaceSelection: vi.fn(),
		replaceRange: vi.fn(),
	};

	return {
		editor,
		getContent: () => content,
		getSelections: () => selections,
	};
}

describe("insertCaptureInBoundEditor line endings", () => {
	it.each(["\n", "\r\n", "\r"])("keeps a marker's Unicode offset after replacing a selection with %j line endings", newline => {
		const harness = createSelectionEditor("Start replace end", [
			{ anchor: { line: 0, ch: 13 }, head: { line: 0, ch: 6 } },
		]);

		const placement = insertCaptureInBoundEditor(
			prepareCapture(`First${newline}😀 Before{{CURSOR}}after`),
			harness.editor as unknown as Editor,
			"currentLine",
		);

		expect(harness.getContent()).toBe("Start First\n😀 Beforeafter end");
		expect(placement).toEqual({
			content: "Start First\n😀 Beforeafter end",
			offsets: ["Start First\n😀 Before".length],
		});
		expect(harness.getSelections()).toEqual([
			{ anchor: { line: 1, ch: "😀 Beforeafter".length }, head: { line: 1, ch: "😀 Beforeafter".length } },
		]);
	});

	it("maps later markers and insertion ends across multiple CRLF replacements", () => {
		const harness = createSelectionEditor("one X tail\ntwo Y tail", [
			{ anchor: { line: 1, ch: 5 }, head: { line: 1, ch: 4 } },
			{ anchor: { line: 0, ch: 4 }, head: { line: 0, ch: 5 } },
		]);

		const placement = insertCaptureInBoundEditor(
			prepareCapture("A\r\n😀 B{{CURSOR}}after"),
			harness.editor as unknown as Editor,
			"currentLine",
		);

		expect(harness.getContent()).toBe("one A\n😀 Bafter tail\ntwo A\n😀 Bafter tail");
		expect(placement).toEqual({
			content: "one A\n😀 Bafter tail\ntwo A\n😀 Bafter tail",
			offsets: ["one A\n😀 B".length, "one A\n😀 Bafter tail\ntwo A\n😀 B".length],
		});
		expect(harness.getSelections()).toEqual([
			{ anchor: { line: 1, ch: 9 }, head: { line: 1, ch: 9 } },
			{ anchor: { line: 3, ch: 9 }, head: { line: 3, ch: 9 } },
		]);
	});

	describe.each(["\n", "\r\n", "\r"])("default cursor with %j line endings", newline => {
		it.each([
			{ action: "currentLine", content: "left First\nlast end", line: 1 },
			{ action: "newLineAbove", content: "First\nlast\nleft RIGHT end", line: 1 },
			{ action: "newLineBelow", content: "left RIGHT end\nFirst\nlast", line: 2 },
		])("places the cursor after inserted text for $action", ({ action, content, line }) => {
			const harness = createSelectionEditor("left RIGHT end", [
				{ anchor: { line: 0, ch: 5 }, head: { line: 0, ch: 10 } },
			]);

			const placement = insertCaptureInBoundEditor(
				prepareCapture(`First${newline}last`),
				harness.editor as unknown as Editor,
				action,
			);

			expect(harness.getContent()).toBe(content);
			expect(placement).toEqual({ content, offsets: [content.indexOf("last") + 4] });
			expect(harness.getSelections()).toEqual([
				{ anchor: { line, ch: 4 }, head: { line, ch: 4 } },
			]);
		});
	});
});

function createSelectionApp(
	harness: ReturnType<typeof createSelectionEditor>,
	{ path = "Daily.md" } = {},
) {
	return {
		workspace: {
			getLeavesOfType: vi.fn(() => []),
			getMostRecentLeaf: () => null,
			getActiveViewOfType: vi.fn(() => ({
				file: { path },
				editor: harness.editor,
			})),
		},
		fileManager: {
			generateMarkdownLink: vi.fn(
				(
					_file: TFile,
					_sourcePath: string,
					_subpath?: string,
					alias?: string,
				) => (alias === undefined ? "[[Created]]" : `[[Created|${alias}]]`),
			),
		},
		metadataCache: {
			fileToLinktext: vi.fn(() => "Created"),
		},
		vault: {
			getConfig: vi.fn(() => false),
		},
	} as unknown as App;
}

describe("insertLinkWithPlacement editor-less view (#1536)", () => {
	const editorlessApp = () =>
		({
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getMostRecentLeaf: () => null,
				getActiveViewOfType: vi.fn(() => ({
					file: { path: "Host.md" },
					editor: null,
				})),
			},
		}) as unknown as App;

	it("throws a precise error for text placements when a view is required", async () => {
		await expect(
			insertLinkWithPlacement(editorlessApp(), "[[X]]", "replaceSelection"),
		).rejects.toThrow(
			"Cannot append link because the active Markdown view has no editor.",
		);
	});

	it("silently skips text placements when no view is required", async () => {
		await expect(
			insertLinkWithPlacement(editorlessApp(), "[[X]]", "replaceSelection", {
				requireActiveView: false,
			}),
		).resolves.toBeUndefined();
	});
});

describe("insertLinkWithPlacement with textForSelection", () => {
	const linkFor = (selectedText: string) => `[[X|${selectedText}]]`;

	it("replaces a single selection with its own text and collapses the cursor after the link", async () => {
		const harness = createSelectionEditor("see Meeting with Mark today", [
			{ anchor: { line: 0, ch: 4 }, head: { line: 0, ch: 21 } },
		]);
		const app = createSelectionApp(harness);

		await insertLinkWithPlacement(app, "[[X]]", "replaceSelection", {
			textForSelection: linkFor,
		});

		expect(harness.getContent()).toBe("see [[X|Meeting with Mark]] today");
		expect(harness.editor.replaceSelection).not.toHaveBeenCalled();
		expect(harness.editor.transaction).toHaveBeenCalledTimes(1);
		expect(harness.getSelections()).toEqual([
			{
				anchor: { line: 0, ch: "see [[X|Meeting with Mark]]".length },
				head: { line: 0, ch: "see [[X|Meeting with Mark]]".length },
			},
		]);
	});

	it("gives every cursor its own alias in one atomic transaction", async () => {
		const harness = createSelectionEditor("alpha beta\ngamma delta", [
			{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 5 } },
			{ anchor: { line: 1, ch: 6 }, head: { line: 1, ch: 11 } },
		]);
		const app = createSelectionApp(harness);

		await insertLinkWithPlacement(app, "[[X]]", "replaceSelection", {
			textForSelection: linkFor,
		});

		expect(harness.getContent()).toBe("[[X|alpha]] beta\ngamma [[X|delta]]");
		expect(harness.editor.transaction).toHaveBeenCalledTimes(1);
		expect(harness.getSelections()).toEqual([
			{
				anchor: { line: 0, ch: "[[X|alpha]]".length },
				head: { line: 0, ch: "[[X|alpha]]".length },
			},
			{
				anchor: { line: 1, ch: "gamma [[X|delta]]".length },
				head: { line: 1, ch: "gamma [[X|delta]]".length },
			},
		]);
	});

	it("handles reversed selections (head before anchor)", async () => {
		const harness = createSelectionEditor("pick me now", [
			{ anchor: { line: 0, ch: 7 }, head: { line: 0, ch: 5 } },
		]);
		const app = createSelectionApp(harness);

		await insertLinkWithPlacement(app, "[[X]]", "replaceSelection", {
			textForSelection: linkFor,
		});

		expect(harness.getContent()).toBe("pick [[X|me]] now");
	});

	it("passes an empty string for collapsed cursors", async () => {
		const harness = createSelectionEditor("cursor here", [
			{ anchor: { line: 0, ch: 6 }, head: { line: 0, ch: 6 } },
		]);
		const app = createSelectionApp(harness);
		const textForSelection = vi.fn(() => "[[X]]");

		await insertLinkWithPlacement(app, "[[X]]", "replaceSelection", {
			textForSelection,
		});

		expect(textForSelection).toHaveBeenCalledWith("");
		expect(harness.getContent()).toBe("cursor[[X]] here");
	});

	it("keeps the selected text and appends the aliased link for afterSelection", async () => {
		const harness = createSelectionEditor("keep Meeting with Mark here", [
			{ anchor: { line: 0, ch: 5 }, head: { line: 0, ch: 22 } },
		]);
		const app = createSelectionApp(harness);

		await insertLinkWithPlacement(app, "[[X]]", "afterSelection", {
			textForSelection: linkFor,
		});

		expect(harness.getContent()).toBe(
			"keep Meeting with Mark[[X|Meeting with Mark]] here",
		);
		// afterSelection keeps the editor's default selection mapping, matching
		// the existing replaceRange path.
		expect(harness.editor.setSelections).not.toHaveBeenCalled();
	});

	it("leaves the plain replaceSelection path untouched when textForSelection is absent", async () => {
		const harness = createSelectionEditor("some text", [
			{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 4 } },
		]);
		const app = createSelectionApp(harness);

		await insertLinkWithPlacement(app, "[[X]]", "replaceSelection", {});

		expect(harness.editor.replaceSelection).toHaveBeenCalledWith("[[X]]");
		expect(harness.editor.transaction).not.toHaveBeenCalled();
	});
});

const DAILY = { path: "Daily.md", extension: "md" } as TFile;

describe("insertFileLinkToCurrentNote displayText", () => {
	it("keeps the selection as the link alias when displayText is 'selection'", async () => {
		const harness = createSelectionEditor("Meeting with Mark", [
			{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 17 } },
		]);
		const app = createSelectionApp(harness);

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, DAILY, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
				linkType: "link",
				displayText: "selection",
				destination: { type: "activeFile" },
			}),
		).resolves.toBe(true);

		expect(harness.getContent()).toBe("[[Created|Meeting with Mark]]");
	});

	it("inserts a plain link when displayText is omitted (legacy behavior)", async () => {
		const harness = createSelectionEditor("Meeting with Mark", [
			{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 17 } },
		]);
		const app = createSelectionApp(harness);

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, DAILY, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
				linkType: "link",
				destination: { type: "activeFile" },
			}),
		).resolves.toBe(true);

		expect(harness.editor.replaceSelection).toHaveBeenCalledWith("[[Created]]");
		expect(harness.editor.transaction).not.toHaveBeenCalled();
	});

	it("normalizes displayText away for embeds even when requested", async () => {
		const harness = createSelectionEditor("Meeting with Mark", [
			{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 17 } },
		]);
		const app = createSelectionApp(harness);

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, DAILY, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
				linkType: "embed",
				displayText: "selection",
				destination: { type: "activeFile" },
			}),
		).resolves.toBe(true);

		expect(harness.editor.replaceSelection).toHaveBeenCalledWith(
			"![[Created]]",
		);
		expect(harness.editor.transaction).not.toHaveBeenCalled();
	});
});

describe("insertFileLinkToCurrentNote raw-caller guard semantics", () => {
	it("skips silently when a partial options object omits requireActiveFile and there is no current note", async () => {
		const app = {
			workspace: { getMostRecentLeaf: () => null, getActiveViewOfType: vi.fn(() => null), getLeavesOfType: vi.fn(() => []) },
		} as unknown as App;

		// No "placement" key: normalization would treat this as a legacy value
		// and default requireActiveFile to true. The guard must keep reading the
		// raw value so this stays a silent skip, as before the displayText work.
		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, null, {
				enabled: true,
			} as never),
		).resolves.toBe(false);
	});

	it("still throws for strict callers when there is no current note", async () => {
		const app = {
			workspace: { getMostRecentLeaf: () => null, getActiveViewOfType: vi.fn(() => null), getLeavesOfType: vi.fn(() => []) },
		} as unknown as App;

		await expect(
			insertFileLinkToCurrentNote(app, { path: "Created.md" } as TFile, null, {
				enabled: true,
				placement: "replaceSelection",
				requireActiveFile: true,
			}),
		).rejects.toThrow(/no active Markdown view/);
	});

	it("falls back to the plain replaceSelection insert when there are no selections", async () => {
		const harness = createSelectionEditor("doc", []);
		const app = createSelectionApp(harness);

		await insertLinkWithPlacement(app, "[[X]]", "replaceSelection", {
			textForSelection: () => "[[never]]",
		});

		expect(harness.editor.replaceSelection).toHaveBeenCalledWith("[[X]]");
		expect(harness.editor.transaction).not.toHaveBeenCalled();
	});
});

describe("appendToCurrentLine and insertOnNewLine target the given note", () => {
	function appShowing(path: string) {
		const editor = {
			replaceSelection: vi.fn(),
			replaceRange: vi.fn(),
			setCursor: vi.fn(),
			getCursor: vi.fn(() => ({ line: 0, ch: 0 })),
			getLine: vi.fn(() => "first"),
		};
		const app = { workspace: { getMostRecentLeaf: () => null, getActiveViewOfType: vi.fn(() => ({ file: { path }, editor })) } } as unknown as App;
		return { app, editor };
	}
	const today = { path: "Daily/Today.md", extension: "md" } as TFile;

	it("inserts when the active editor shows the note", () => {
		const { app, editor } = appShowing(today.path);
		expect(appendToCurrentLine("text", app, today)).toBe(true);
		expect(editor.replaceSelection).toHaveBeenCalledWith("text");
		expect(insertOnNewLineBelow("more", app, today)).toBe(true);
		expect(editor.replaceRange).toHaveBeenCalledWith("\nmore", { line: 0, ch: 5 });
	});

	it("refuses when the active editor shows another note", () => {
		const { app, editor } = appShowing("Other.md");
		expect(appendToCurrentLine("text", app, today)).toBe(false);
		expect(insertOnNewLineBelow("more", app, today)).toBe(false);
		expect(editor.replaceSelection).not.toHaveBeenCalled();
		expect(editor.replaceRange).not.toHaveBeenCalled();
	});
});
