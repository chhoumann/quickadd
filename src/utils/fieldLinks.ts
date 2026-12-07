import type { App, TFile } from "obsidian";
import { buildFileDisplayInfos, fileLinkNameFromPath } from "./fileSyntax";
import { toWikiLink } from "./linkWrap";

/** How `{{FIELD:...}}` writes its answer: `|link` as a link, `|text` as a link's text. */
export type FieldOutput = "link" | "text";

const WIKILINK = /^!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/;
const MARKDOWN_LINK = /^!?\[([^\]]*)\]\((.+)\)$/;

/**
 * Whether the text between a Markdown link's `(` and the value's last `)` is one
 * destination. A path may hold parentheses when they balance. A `)` that closes
 * early means text follows the link: `[A](a.md) (archived)`, `[A](a.md) and [B](b.md)`.
 */
function isOneDestination(destination: string): boolean {
	let depth = 0;
	for (const char of destination) {
		if (char === "(") depth++;
		else if (char === ")" && --depth < 0) return false;
	}
	return depth === 0;
}

/** A value that is one whole link: where it points, and the text it shows when it has its own. */
function parseLink(value: string): { path: string; text?: string } | null {
	const wiki = WIKILINK.exec(value.trim());
	if (wiki) return { path: wiki[1].trim(), text: wiki[2]?.trim() || undefined };

	const markdown = MARKDOWN_LINK.exec(value.trim());
	if (!markdown || !isOneDestination(markdown[2])) return null;
	let path = markdown[2].trim().replace(/^<(.*)>$/, "$1");
	try {
		path = decodeURI(path);
	} catch {
		// A stray `%` is not an encoding: the destination is the path as written.
	}
	return { path, text: markdown[1].trim() || undefined };
}

/** The note a value names: a link's target without its heading or block, or the plain text. */
function linkPath(value: string): string {
	const link = parseLink(value);
	return (link ? link.path.split("#")[0] : value).trim();
}

/** `|text`: a link becomes the text it shows, its alias or else its note's name. Other values are unchanged. */
export function linkText(value: string): string {
	const link = parseLink(value);
	if (!link) return value;
	return link.text ?? (fileLinkNameFromPath(linkPath(value)) || value);
}

/** `|link`: a value that is not a link yet becomes a wikilink to the note it names. */
export function asLink(value: string): string {
	return parseLink(value) ? value.trim() : toWikiLink(value);
}

/** Writes a FIELD's answer as `output` says: each pick of a list, or the one value. */
export function applyFieldOutput(answer: unknown, output: FieldOutput): string | string[] {
	const write = output === "link" ? asLink : linkText;
	return Array.isArray(answer)
		? answer.map((pick) => write(String(pick)))
		: write(String(answer ?? ""));
}

export interface LinkOption {
	/** Identity, and what a picker returns: the note's path, or the lowercased name of a note that does not exist. */
	key: string;
	/** The note's name, as the FILE picker shows it. */
	label: string;
	aliases: readonly string[];
	/** The note linked to. A value that points at no note keeps the link it is written as. */
	target: TFile | string;
	/** Whether the property already has this value. */
	existing: boolean;
}

/** Where a value points: links resolve from the vault root, as a link in a new note would. */
function linkTarget(app: App, value: string): { key: string; path: string; file: TFile | null } | null {
	const path = linkPath(value);
	if (!path) return null;
	const file = app.metadataCache.getFirstLinkpathDest(path, "");
	return { key: file?.path ?? path.replace(/\.md$/i, "").toLowerCase(), path, file };
}

/**
 * The notes a `|link` FIELD can link to: the property's `values` first, merged
 * when they point at the same note (`[[Note]]`, `[[path/Note|Alias]]`,
 * `[Alias](path/Note.md)` and a plain `Note`), then every other note in the
 * vault. The values are listed by note name, after `lead`, the prompt's default.
 */
export function linkOptions(app: App, values: readonly string[], lead?: string): LinkOption[] {
	const existing = new Map<string, { label: string; target: TFile | string }>();
	for (const value of values) {
		const found = linkTarget(app, value);
		if (!found || existing.has(found.key)) continue;
		existing.set(found.key, {
			label: fileLinkNameFromPath(found.path),
			target: found.file ?? asLink(value),
		});
	}

	const files = [
		...[...existing.values()].flatMap(({ target }) => (typeof target === "string" ? [] : [target])),
		...app.vault.getMarkdownFiles().filter((file) => !existing.has(file.path)),
	];
	const infos = buildFileDisplayInfos(files, (file) => app.metadataCache.getFileCache(file));
	const notes = new Map(
		files.map((file, index) => [
			file.path,
			{ key: file.path, label: infos[index].label, aliases: infos[index].aliases, target: file },
		]),
	);

	const options: LinkOption[] = [];
	for (const [key, value] of existing) {
		options.push({ ...(notes.get(key) ?? { key, aliases: [], ...value }), existing: true });
		notes.delete(key);
	}
	const leadKey = lead === undefined ? undefined : linkTarget(app, lead)?.key;
	options.sort(
		(a, b) =>
			Number(b.key === leadKey) - Number(a.key === leadKey) ||
			a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
	);
	for (const note of notes.values()) options.push({ ...note, existing: false });
	return options;
}

/** Whether `name` is the option's name or one of its aliases, ignoring case. */
export function isLinkOptionName(option: LinkOption, name: string): boolean {
	const wanted = name.trim().toLowerCase();
	return (
		option.label.toLowerCase() === wanted ||
		option.aliases.some((alias) => alias.toLowerCase() === wanted)
	);
}

/** The option an answer means: a picker's key, a link or name that points at the option's note, or its name or alias. */
export function findLinkOption(
	app: App,
	options: readonly LinkOption[],
	answer: string,
): LinkOption | undefined {
	const key = linkTarget(app, answer)?.key;
	return (
		options.find((option) => option.key === answer) ??
		options.find((option) => option.key === key) ??
		options.find((option) => isLinkOptionName(option, answer))
	);
}

/**
 * The link an answer writes: its option's note, linked as Obsidian's link
 * settings say, or else a wikilink to the typed name. An answer typed as a
 * whole link is written as typed, alias and heading included. No note is created.
 */
export function pickedLink(
	app: App,
	options: readonly LinkOption[],
	answer: string,
	sourcePath: string,
): string {
	const option = options.find(({ key }) => key === answer);
	if (!option && parseLink(answer)) return answer.trim();
	const target = (option ?? findLinkOption(app, options, answer))?.target;
	if (target === undefined) return asLink(answer);
	return typeof target === "string"
		? target
		: app.fileManager.generateMarkdownLink(target, sourcePath);
}

/**
 * How far a value the property already has is lifted over other notes. Obsidian's
 * scorer puts a query that starts a word near -0.01, one inside a word near
 * -0.11 and a gapped match below -1 (measured on Obsidian 1.15.1). Half the first
 * gap keeps an existing value ahead of an equal match, and a better kind of match
 * on another note ahead of it.
 */
const EXISTING_VALUE_BOOST = 0.05;

type ScoredMatch = { item: string; match: { score: number } };

/**
 * Orders a link picker's matches. Before anything is typed, only the property's
 * existing values are listed. A typed name lists other notes too: a note of
 * exactly that name first, then existing values ahead of an equally good match.
 * The typed value's own row (scored -Infinity) stays last.
 */
export function rankLinkMatches<T extends ScoredMatch>(
	query: string,
	matches: readonly T[],
	byKey: ReadonlyMap<string, LinkOption>,
): T[] {
	if (!query.trim()) return matches.filter(({ item }) => byKey.get(item)?.existing);

	const ranked = matches.map((match) => {
		const option = byKey.get(match.item);
		return {
			match,
			exact: option !== undefined && isLinkOptionName(option, query),
			score: match.match.score + (option?.existing ? EXISTING_VALUE_BOOST : 0),
		};
	});
	ranked.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
	return ranked.map(({ match }) => match);
}
