import { TFile } from "obsidian";
import type { App } from "obsidian";
import { decodeDateToken, encodeDateToken } from "../utils/dateTokenCodec";
import { parentFolderPath } from "../utils/pathUtils";
import { splitWikilinkAwareList } from "../utils/splitWikilinkAwareList";
import {
	TYPED_VALUE_BRAND,
	isTypedNoteListValue,
	isTypedNoteValue,
	type ChoiceInputDefinition,
	type TypedNoteListValue,
	type TypedNoteValue,
} from "./types";

const UNSAFE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** An own property by exact key, else case-insensitively, as Obsidian reads property names. */
export function readProperty(
	record: Record<string, unknown> | null | undefined,
	key: string,
): { found: boolean; value: unknown } {
	const missing = { found: false, value: undefined };
	if (!record || UNSAFE_KEYS.has(key)) return missing;
	if (Object.hasOwn(record, key)) return { found: true, value: record[key] };
	const lower = key.toLowerCase();
	const match = Object.keys(record).find((candidate) => candidate.toLowerCase() === lower);
	return match === undefined || UNSAFE_KEYS.has(match) ? missing : { found: true, value: record[match] };
}

const WIKILINK_PATTERN = /^\[\[([^\]]*)\]\]$/;

export function isWikilink(text: string): boolean {
	return WIKILINK_PATTERN.test(text.trim());
}

export function extractWikilinkTarget(text: string): string | null {
	const inner = WIKILINK_PATTERN.exec(text.trim())?.[1];
	if (inner === undefined) return null;
	return inner.split("|")[0].split("#")[0].trim();
}

function lastSegmentWithoutMd(path: string): string {
	return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

export function stripWikilink(text: string): string {
	const inner = WIKILINK_PATTERN.exec(text.trim())?.[1];
	if (inner === undefined) return text.trim();
	const [target, alias] = inner.split("|");
	if (alias?.trim()) return alias.trim();
	const [path, ...heading] = target.split("#");
	return [lastSegmentWithoutMd(path.trim()), ...heading].join("#");
}

export function createTypedNoteFromFile(app: App, file: TFile, sourcePath?: string): TypedNoteValue {
	const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	const name = file.extension === "md" ? file.basename : file.name;
	return {
		[TYPED_VALUE_BRAND]: "note",
		path: file.path,
		name,
		folder: parentFolderPath(file.path),
		wikilink: app.fileManager.generateMarkdownLink(file, sourcePath ?? "") || `[[${name}]]`,
		properties: Object.fromEntries(Object.entries(frontmatter).filter(([key]) => key !== "position")),
	};
}

/** A note known only by its path, as a pick of a file that is no longer in the vault. */
export function createTypedNoteFromPath(path: string): TypedNoteValue {
	const name = lastSegmentWithoutMd(path);
	return {
		[TYPED_VALUE_BRAND]: "note",
		path,
		name,
		folder: parentFolderPath(path),
		wikilink: `[[${name}]]`,
		properties: {},
	};
}

export function createCustomTypedNote(text: string): TypedNoteValue {
	const trimmed = text.trim();
	const target = extractWikilinkTarget(trimmed);
	return {
		[TYPED_VALUE_BRAND]: "note",
		path: target ?? trimmed,
		name: stripWikilink(trimmed),
		folder: "",
		wikilink: target === null ? `[[${trimmed}]]` : trimmed,
		properties: {},
		custom: true,
	};
}

export function createTypedNoteList(items: readonly TypedNoteValue[]): TypedNoteListValue {
	return { [TYPED_VALUE_BRAND]: "note-list", items: [...items] };
}

function refTarget(ref: string): string {
	const trimmed = ref.trim().replace(/^@file:/i, "").trim();
	return extractWikilinkTarget(trimmed) ?? trimmed;
}

function findFileByRef(files: readonly TFile[], target: string): TFile | undefined {
	const lower = target.toLowerCase();
	const withoutMd = lower.replace(/\.md$/, "");
	return (
		files.find((file) => file.path.toLowerCase() === lower || file.path.toLowerCase() === `${withoutMd}.md`) ??
		files.find((file) => file.basename.toLowerCase() === withoutMd || file.name.toLowerCase() === lower)
	);
}

export function resolveNoteByRef(
	app: App,
	ref: string,
	candidateFiles?: readonly TFile[],
	sourcePath?: string,
): TFile | null {
	const target = refTarget(ref);
	if (!target) return null;
	const candidate = candidateFiles && findFileByRef(candidateFiles, target);
	if (candidate) return candidate;
	for (const path of [target, `${target}.md`]) {
		const file = app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) return file;
	}
	return (
		app.metadataCache.getFirstLinkpathDest(target, sourcePath ?? "") ??
		findFileByRef(app.vault.getMarkdownFiles(), target) ??
		null
	);
}

function coerceNote(
	app: App,
	raw: unknown,
	candidateFiles: readonly TFile[] | undefined,
	sourcePath: string | undefined,
): TypedNoteValue | null {
	if (isTypedNoteValue(raw)) return raw;
	if (raw instanceof TFile) return createTypedNoteFromFile(app, raw, sourcePath);
	if (typeof raw !== "string" || !raw.trim()) return null;
	const file = resolveNoteByRef(app, raw, candidateFiles, sourcePath);
	return file ? createTypedNoteFromFile(app, file, sourcePath) : createCustomTypedNote(raw);
}

function listItems(raw: unknown): unknown[] {
	if (Array.isArray(raw)) return raw;
	if (typeof raw === "string") return splitWikilinkAwareList(raw);
	return [raw];
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function coerceDate(raw: unknown): unknown {
	if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? raw : encodeDateToken(raw.toISOString());
	if (typeof raw !== "string" || decodeDateToken(raw) !== null) return raw;
	const trimmed = raw.trim();
	if (!ISO_DATE_PATTERN.test(trimmed)) return raw;
	const localDateTime = trimmed.length === 10 ? `${trimmed}T00:00` : trimmed.replace(" ", "T");
	const date = new Date(localDateTime);
	return Number.isNaN(date.getTime()) ? raw : encodeDateToken(date.toISOString());
}

/** Coerces a value supplied from outside the input form (API, URI, CLI, one-page form) to the input's runtime shape. */
export function coerceProvidedInputValue(
	app: App,
	def: ChoiceInputDefinition,
	raw: unknown,
	candidateFiles?: readonly TFile[],
	sourcePath?: string,
): unknown {
	switch (def.type) {
		case "note": {
			if (!def.multi) return coerceNote(app, raw, candidateFiles, sourcePath) ?? raw;
			if (isTypedNoteListValue(raw)) return raw;
			const items = isTypedNoteValue(raw) ? [raw] : listItems(raw);
			return createTypedNoteList(
				items
					.map((item) => coerceNote(app, item, candidateFiles, sourcePath))
					.filter((note) => note !== null),
			);
		}
		case "toggle": {
			if (typeof raw !== "string") return raw;
			const normalized = raw.trim().toLowerCase();
			return normalized === "true" ? true : normalized === "false" ? false : raw;
		}
		case "number": {
			if (typeof raw !== "string" || !raw.trim()) return raw;
			const parsed = Number(raw.trim());
			return Number.isFinite(parsed) ? parsed : raw;
		}
		case "date":
			return coerceDate(raw);
		case "option":
			if (def.multi) {
				return listItems(raw)
					.filter((item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean")
					.map((item) => String(item).trim())
					.filter(Boolean);
			}
			return typeof raw === "number" || typeof raw === "boolean" ? String(raw) : raw;
		case "text":
			return typeof raw === "number" || typeof raw === "boolean" ? String(raw) : raw;
	}
}
