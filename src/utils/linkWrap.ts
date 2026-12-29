/** Wrap a value as an Obsidian wikilink for |multi:linklist, idempotently. */
export function toWikiLink(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return trimmed;
	return /^\[\[.*\]\]$/.test(trimmed) ? trimmed : `[[${trimmed}]]`;
}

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
export function parseLink(value: string): { path: string; text?: string } | null {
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

/** Where a Markdown link to a web page or another app starts, which no note path does. */
const MARKDOWN_LINK_TO_URL = /^\[[^\]]*\]\(<?[a-z][a-z\d+.-]*:/i;

/**
 * The name of the note a value links to, when the whole value is one link:
 * `[[Dune]]`, `[[Fiction/Dune|The saga]]`, `[[Dune#Plot]]` and
 * `[The saga](Fiction/Dune.md)` all name `Dune`. Any other value is returned as it is.
 */
export function linkedNoteName(value: string): string {
	const link = value.trim();
	if (link.startsWith("!") || MARKDOWN_LINK_TO_URL.test(link)) return value;
	const path = parseLink(link)?.path ?? "";
	return (path.split(/[#^]/)[0].trim().split("/").pop() ?? "").replace(/\.md$/i, "") || value;
}
