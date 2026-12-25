/**
 * Built-in `vault` tools for the AI Agent. Read tools are readOnly and
 * auto-run; they return everything unless the model asks for a page, and say
 * where the next page starts. Write tools need approval,
 * run every model-chosen path through sanitizeVaultPath and the realpath guard,
 * check existence (create fails on an existing file; append/insert require
 * one), and respect frontmatter. run_choice/apply_template/set_frontmatter are
 * deliberately not shipped.
 */
import { type App, TFile } from "obsidian";
import { ensureParentFolders } from "../../../utils/ensureParentFolders";
import { getMarkdownFilesInFolder } from "../../../utils/vaultQueries";
import { insertTextAfterPositionInBody } from "../../../utils/insertionPositioning";
import { insertAtNoteBodyStart } from "../../../utils/noteContentInsertion";
import { processNote } from "../../../utils/noteContent";
import { isWithinAllowedRoots } from "../allowedRoots";
import { sanitizeVaultPath } from "../sanitizeVaultPath";
import { assertWriteStaysInVault } from "../../../utils/vaultWriteGuards";
import type { JSONSchema } from "../NormalizedTools";
import { addPropertyValues } from "../../../utils/propertyValues";
import { applyGroupOptions, defineTool, pageBounds, readTextRange, TEXT_RANGE_PROPERTIES, type BuiltinGroupOptions, type ToolSetMap } from "./shared";

export function createVaultTools(
	app: App,
	options: BuiltinGroupOptions = {},
): ToolSetMap {
	const roots = options.allowedRoots;
	// Read tools confine results to allowedRoots by filtering each app-owned
	// TFile.path through isWithinAllowedRoots, the identity-preserving predicate
	// the workspace group uses (NFC only, never trimmed, so " AI" cannot pass as
	// "AI"). sanitizeVaultPath is only for model-chosen inputs.

	const tools: ToolSetMap = {
		read_note: defineTool({
			description:
				"Read a note's markdown content by vault path: all of it, or a range of a long note.",
			inputSchema: obj(
				{ path: str("Vault path to the note, e.g. Notes/Foo.md"), ...TEXT_RANGE_PROPERTIES },
				["path"],
			),
			readOnly: true,
			execute: async ({ path, ...range }) => {
				const norm = sanitizeVaultPath(String(path), { allowedRoots: roots });
				const file = app.vault.getAbstractFileByPath(norm);
				if (!(file instanceof TFile)) return { found: false, path: norm };
				const content = await app.vault.cachedRead(file);
				return { found: true, path: norm, ...readTextRange(content, range) };
			},
		}),

		list_notes: defineTool({
			description: "List markdown notes, optionally within a folder.",
			inputSchema: obj(
				{
					folder: str("Folder to list (omit for the whole vault)."),
					...PAGE_PROPERTIES,
				},
				[],
			),
			readOnly: true,
			execute: async ({ folder, offset, limit }) => {
				const base = folder ? sanitizeVaultPath(String(folder), { allowedRoots: roots }) : "";
				const files = getMarkdownFilesInFolder(app, base).filter((f) =>
					isWithinAllowedRoots(f.path, roots),
				);
				const { items, nextOffset } = page(files, offset, limit);
				return {
					total: files.length,
					notes: items.map((f) => ({ path: f.path, basename: f.basename })),
					...(nextOffset === undefined ? {} : { nextOffset }),
				};
			},
		}),

		search_notes: defineTool({
			description:
				"Search notes by name and/or content. Returns matching paths with a short snippet.",
			inputSchema: obj(
				{
					query: str("Text to search for."),
					in: enumStr(["name", "content", "both"], "Where to search (default both)."),
					...PAGE_PROPERTIES,
				},
				["query"],
			),
			readOnly: true,
			execute: async ({ query, in: where, offset, limit }, { abortSignal }) => {
				const q = String(query).toLowerCase();
				const scope = (where as string) ?? "both";
				const bounds = pageBounds(offset, limit);
				const end = bounds.offset + (bounds.limit ?? Number.POSITIVE_INFINITY);
				const files = app.vault
					.getMarkdownFiles()
					.filter((f) => isWithinAllowedRoots(f.path, roots));
				const results: Array<{ path: string; snippet?: string }> = [];
				let matches = 0;
				let scannedFiles = 0;
				let truncated = false;
				for (const f of files) {
					abortSignal?.throwIfAborted();
					let match: { path: string; snippet?: string } | null = null;
					if (scope !== "content" && f.basename.toLowerCase().includes(q)) {
						match = { path: f.path };
					} else if (scope !== "name") {
						scannedFiles++;
						const text = await app.vault.cachedRead(f);
						const idx = text.toLowerCase().indexOf(q);
						if (idx >= 0) match = { path: f.path, snippet: snippetAround(text, idx) };
					}
					if (!match) continue;
					// One match past the page proves there is more; the scan can stop.
					if (matches >= end) {
						truncated = true;
						break;
					}
					if (matches >= bounds.offset) results.push(match);
					matches++;
				}
				return {
					results,
					scannedFiles,
					truncated,
					...(truncated ? { nextOffset: end } : {}),
				};
			},
		}),

		get_property_values: defineTool({
			description:
				"List the distinct values a frontmatter property takes across the vault (e.g. existing tags or statuses).",
			inputSchema: obj(
				{
					field: str("Frontmatter property name."),
					folder: str("Optional folder scope."),
					...PAGE_PROPERTIES,
				},
				["field"],
			),
			readOnly: true,
			execute: async ({ field, folder, offset, limit }) => {
				const base = folder ? sanitizeVaultPath(String(folder), { allowedRoots: roots }) : "";
				const files = (
					folder ? getMarkdownFilesInFolder(app, base) : app.vault.getMarkdownFiles()
				).filter((f) => isWithinAllowedRoots(f.path, roots));
				const values = new Set<string>();
				for (const f of files) {
					addPropertyValues(values, app.metadataCache.getFileCache(f)?.frontmatter?.[String(field)]);
				}
				const { items, nextOffset } = page([...values].sort(), offset, limit);
				return {
					field: String(field),
					values: items,
					...(nextOffset === undefined ? {} : { nextOffset }),
				};
			},
		}),

		create_note: defineTool({
			description: "Create a new markdown note. Fails if the path already exists.",
			inputSchema: obj(
				{ path: str("Vault path for the new note."), content: str("Initial markdown content.") },
				["path"],
			),
			needsApproval: true,
			execute: async ({ path, content }) => {
				const norm = sanitizeVaultPath(ensureMarkdownPath(String(path)), { allowedRoots: roots });
				await assertWriteStaysInVault(app, norm);
				await ensureParentFolders(app, norm);
				const file = await app.vault.create(norm, String(content ?? ""));
				return { created: true, path: file.path };
			},
		}),

		append_to_note: defineTool({
			description: "Append text to an existing note (frontmatter-aware for top inserts).",
			inputSchema: obj(
				{
					path: str("Vault path to the existing note."),
					content: str("Markdown to append."),
					position: enumStr(["top", "bottom"], "Where to add it (default bottom)."),
				},
				["path", "content"],
			),
			needsApproval: true,
			execute: async ({ path, content, position }) => {
				const norm = sanitizeVaultPath(ensureMarkdownPath(String(path)), { allowedRoots: roots });
				const file = requireFile(app, norm);
				await assertWriteStaysInVault(app, norm);
				const text = String(content);
				await processNote(app, file, (body) =>
					position === "top"
						? insertAtNoteBodyStart(body, text.endsWith("\n") ? text : text + "\n")
						: `${body}${body.endsWith("\n") || body.length === 0 ? "" : "\n"}${text}`,
				);
				return { appended: true, path: norm };
			},
		}),

		insert_under_heading: defineTool({
			description:
				"Insert markdown under an existing heading (matched exactly). Errors if the heading is not found.",
			inputSchema: obj(
				{
					path: str("Vault path to the existing note."),
					heading: str("Exact heading text (without the # markers)."),
					content: str("Markdown to insert under the heading."),
				},
				["path", "heading", "content"],
			),
			needsApproval: true,
			execute: async ({ path, heading, content }) => {
				const norm = sanitizeVaultPath(ensureMarkdownPath(String(path)), { allowedRoots: roots });
				const file = requireFile(app, norm);
				await assertWriteStaysInVault(app, norm);
				// Section positions come from Obsidian's heading parse, which only
				// exists for the saved text, so this stays a disk write; Obsidian
				// merges it into an open editor with unsaved typing.
				const headings = app.metadataCache.getFileCache(file)?.headings ?? [];
				const target = headings.find((h) => h.heading === String(heading));
				if (!target) throw new Error(`Heading "${heading}" not found in ${norm}`);
				const body = await app.vault.read(file);
				const lines = body.split("\n");
				const headingLine = target.position.start.line;
				const nextHeading = headings.find(
					(h) => h.position.start.line > headingLine && h.level <= target.level,
				);
				// Write after the section's last non-blank line, so blank lines before the
				// next heading stay below the new text.
				let lastLine = (nextHeading?.position.start.line ?? lines.length) - 1;
				while (lastLine > headingLine && lines[lastLine].trim() === "") lastLine--;
				const next = insertTextAfterPositionInBody(String(content), body, lastLine, false);
				await app.vault.modify(file, next.content);
				return { inserted: true, path: norm, heading: String(heading) };
			},
		}),
	};

	return applyGroupOptions(tools, options);
}

// --- helpers ----------------------------------------------------------------

function obj(properties: Record<string, JSONSchema>, required: string[]): JSONSchema {
	return { type: "object", properties, required };
}
function str(description: string): JSONSchema {
	return { type: "string", description };
}
function int(description: string): JSONSchema {
	return { type: "integer", description };
}
function enumStr(values: string[], description: string): JSONSchema {
	return { type: "string", enum: values, description };
}
/** Paging fields for tools that return a list. */
const PAGE_PROPERTIES = {
	offset: int("Results to skip (default 0). Pass the previous nextOffset to continue."),
	limit: int("Max results (default: all)."),
};
/** The requested page of `items`, and where the next one starts when there is more. */
function page<T>(items: T[], offset: unknown, limit: unknown): { items: T[]; nextOffset?: number } {
	const bounds = pageBounds(offset, limit);
	const end = bounds.limit === undefined ? items.length : bounds.offset + bounds.limit;
	return {
		items: items.slice(bounds.offset, end),
		...(end < items.length ? { nextOffset: end } : {}),
	};
}
// These are NOTE tools: confine them to markdown. A bare name gets `.md`; an
// explicit non-`.md` extension is refused so a model can't create/modify a `.js`
// (which a macro could then run) or any other arbitrary file type via a "note" tool.
function ensureMarkdownPath(path: string): string {
	if (/\.md$/i.test(path)) return path;
	if (/\.[a-z0-9]+$/i.test(path)) {
		throw new Error(
			`This tool only operates on markdown notes (.md); refused path: "${path}".`,
		);
	}
	return `${path}.md`;
}
function requireFile(app: App, normalizedPath: string): TFile {
	const file = app.vault.getAbstractFileByPath(normalizedPath);
	if (!(file instanceof TFile)) {
		throw new Error(`Note not found: ${normalizedPath}`);
	}
	return file;
}
function snippetAround(text: string, idx: number): string {
	const start = Math.max(0, idx - 40);
	return text.slice(start, idx + 80).replace(/\s+/g, " ").trim();
}
