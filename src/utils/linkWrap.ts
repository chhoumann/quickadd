import { fileLinkNameFromPath } from "./fileSyntax";

const WIKILINK = /^!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/;
/** Brackets in the text are escaped or, as Obsidian writes them, in pairs: `[Dune [1965]](Dune%20[1965].md)`. A pair with `(` after it is a link of its own. */
const MARKDOWN_LINK = /^!?\[((?:\\.|[^\\[\]]|\[(?:\\.|[^\\[\]])*\](?!\())*)\]\((.+)\)$/;
const LINK_TITLE = /\s"[^"]*"$/;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;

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

/** A value that is one whole link: where it points, whether that is a URL, and the text it shows when it has its own. */
export function parseLink(value: string): { path: string; isUrl: boolean; text?: string } | null {
	const wiki = WIKILINK.exec(value.trim());
	if (wiki) return { path: wiki[1].trim(), isUrl: false, text: wiki[2]?.trim() || undefined };

	const markdown = MARKDOWN_LINK.exec(value.trim());
	if (!markdown || !isOneDestination(markdown[2])) return null;
	let path = markdown[2].trim().replace(LINK_TITLE, "").trim().replace(/^<(.*)>$/, "$1");
	try {
		path = decodeURI(path);
	} catch {
		// A stray `%` is not an encoding: the destination is the path as written.
	}
	const text = markdown[1].replace(/\\([\\[\]])/g, "$1").trim();
	return { path, isUrl: URL_SCHEME.test(path), text: text || undefined };
}

/** The note a value names: a link's target without its heading or block, or the plain text. */
export function linkPath(value: string): string {
	const link = parseLink(value);
	return (link ? link.path.split("#")[0] : value).trim();
}

/** Wrap a value as an Obsidian wikilink for |multi:linklist, idempotently. */
export function toWikiLink(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return trimmed;
	return /^\[\[.*\]\]$/.test(trimmed) ? trimmed : `[[${trimmed}]]`;
}

/**
 * The name of the note a value links to, when the whole value is one link:
 * `[[Dune]]`, `[[Fiction/Dune|The saga]]`, `[[Dune#Plot]]` and
 * `[The saga](Fiction/Dune.md)` all name `Dune`. Any other value, a link to a
 * URL included, is returned as it is.
 */
export function linkedNoteName(value: string): string {
	const link = parseLink(value);
	if (!link || link.isUrl) return value;
	return fileLinkNameFromPath(linkPath(value)) || value;
}
