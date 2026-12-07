/** Wrap a value as an Obsidian wikilink for |multi:linklist, idempotently. */
export function toWikiLink(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return trimmed;
	return /^\[\[.*\]\]$/.test(trimmed) ? trimmed : `[[${trimmed}]]`;
}

/**
 * The name of the note a value links to, when the whole value is one wikilink:
 * `[[Dune]]`, `[[Fiction/Dune|The saga]]` and `[[Dune#Plot]]` all name `Dune`.
 * Any other value is returned as it is.
 */
export function linkedNoteName(value: string): string {
	const target = /^\[\[([^\]|#^]+)[^\]]*\]\]$/.exec(value.trim())?.[1];
	if (target === undefined) return value;
	return (target.trim().split("/").pop() ?? "").replace(/\.md$/i, "") || value;
}
