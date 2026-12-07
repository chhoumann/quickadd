import type { App } from "obsidian";
import { MarkdownView } from "obsidian";

/**
 * The Markdown view of the note Obsidian reports as the active file.
 *
 * While a pane that shows no file has focus (file explorer, search, any
 * sidebar), `getActiveViewOfType` answers null but `getActiveFile` still
 * names the note the user last worked in. That note's view is the answer
 * here, so "the active file" and "the active view" never disagree.
 */
export function getActiveMarkdownView(app: App): MarkdownView | null {
	const active = app.workspace.getActiveViewOfType(MarkdownView);
	if (active) return active;

	const recent = app.workspace.getMostRecentLeaf()?.view;
	return recent instanceof MarkdownView &&
		recent.file !== null &&
		recent.file === app.workspace.getActiveFile()
		? recent
		: null;
}

/**
 * The active MarkdownView, but only when it actually exposes an editor.
 *
 * Some plugins (e.g. Thino) patch `Workspace.getActiveViewOfType` to answer
 * Markdown lookups with their own Markdown-masquerading view whose `editor`
 * is null. Every editor-dependent code path must treat such a view exactly
 * like "no active Markdown view".
 */
export function getActiveMarkdownEditorView(app: App): MarkdownView | null {
	const view = getActiveMarkdownView(app);
	return view?.editor ? view : null;
}

/** The active markdown editor's selection, or "" when there is none. */
export function getActiveEditorSelection(app: App): string {
	return getActiveMarkdownEditorView(app)?.editor.getSelection() ?? "";
}
