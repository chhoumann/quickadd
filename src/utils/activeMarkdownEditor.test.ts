import { describe, expect, it, vi } from "vitest";
import { MarkdownView, type App } from "obsidian";
import { getActiveMarkdownEditorView } from "./activeMarkdownEditor";

const appWithView = (view: unknown): App =>
	({
		workspace: {
			getMostRecentLeaf: () => null,
			getActiveViewOfType: vi.fn(() => view),
		},
	}) as unknown as App;

/** A pane that shows no file has focus; `recent` is the last-used leaf of the main area. */
const appWithSidebarFocused = (recent: unknown, activeFile: unknown): App =>
	({
		workspace: {
			getActiveViewOfType: () => null,
			getMostRecentLeaf: () => ({ view: recent }),
			getActiveFile: () => activeFile,
		},
	}) as unknown as App;

const markdownViewOf = (file: unknown): MarkdownView =>
	Object.assign(new MarkdownView(null as never), { file });

describe("getActiveMarkdownEditorView", () => {
	it("returns null when no markdown view is active", () => {
		expect(getActiveMarkdownEditorView(appWithView(null))).toBeNull();
	});

	it("returns null for a Markdown-masquerading view without an editor (#1536)", () => {
		// Thino patches getActiveViewOfType to answer markdown lookups with a
		// view whose editor is null.
		expect(
			getActiveMarkdownEditorView(appWithView({ editor: null })),
		).toBeNull();
	});

	it("returns the view when it has an editor", () => {
		const view = { editor: { getSelection: () => "" } };
		expect(getActiveMarkdownEditorView(appWithView(view))).toBe(view);
	});

	it("returns the active note's view while a sidebar pane has focus (#2291)", () => {
		const note = { path: "Note.md" };
		const view = markdownViewOf(note);
		expect(getActiveMarkdownEditorView(appWithSidebarFocused(view, note))).toBe(view);
	});

	it("returns null when the last-used leaf does not show the active file", () => {
		const view = markdownViewOf({ path: "Other.md" });
		expect(
			getActiveMarkdownEditorView(appWithSidebarFocused(view, { path: "Note.md" })),
		).toBeNull();
	});

	it("returns null when the last-used leaf is not a Markdown view", () => {
		const canvas = { file: { path: "Board.canvas" }, editor: {} };
		expect(
			getActiveMarkdownEditorView(appWithSidebarFocused(canvas, canvas.file)),
		).toBeNull();
	});
});
