/**
 * A `property:` clause, as the Capture target `property:type=draft` and the
 * `|property:` / `|exclude-property:` filters of `{{FILE}}` and `{{FIELD}}`
 * write it: notes whose frontmatter `field` has `value`, or, without a value,
 * notes that have the field at all.
 */
export interface PropertyClause {
	/** Frontmatter field name, matched case-insensitively. "" when the clause names none. */
	field: string;
	/** `undefined` asks only whether the field is there, an empty value included. */
	value?: string;
}

/**
 * Parse the `field=value` text of a clause. Splits on the first `=`, so a value
 * may hold further ones. `field` and `field=` both ask for the field's presence.
 */
export function parsePropertyClause(text: string): PropertyClause {
	const eq = text.indexOf("=");
	const field = (eq >= 0 ? text.slice(0, eq) : text).trim();
	const value = eq >= 0 ? text.slice(eq + 1).trim() : "";
	return value ? { field, value } : { field };
}

/** The clause as it is written, for messages and cache keys. */
export function describePropertyClause({ field, value }: PropertyClause): string {
	return value === undefined ? field : `${field}=${value}`;
}

/**
 * The note a value links to, when the whole value is one wikilink or one
 * Markdown link: `[[Note]]`, `[[folder/Note#Heading|alias]]`,
 * `[alias](folder/Note.md)`. Null for any other text.
 */
function linkTarget(text: string): string | null {
	let target: string | undefined;
	// One link, not two side by side: the first `]]` is the one that ends the text.
	if (text.startsWith("[[") && text.endsWith("]]") && text.indexOf("]]") === text.length - 2) {
		target = text.slice(2, -2).split("|")[0];
	} else if (text.startsWith("[") && text.endsWith(")")) {
		const open = text.indexOf("](");
		if (open === -1) return null;
		// `[text](path "title")`: the title is not part of the path.
		target = text.slice(open + 2, -1).trim().replace(/\s+"[^"]*"$/, "").replace(/^<|>$/g, "");
		try {
			target = decodeURIComponent(target);
		} catch {
			// A stray `%` is not an encoded path; compare it as written.
		}
	}
	target = target?.split("#")[0].trim();
	return target ? target : null;
}

/** A note name or path, as two spellings of the same note compare. */
function noteKey(nameOrPath: string): string {
	return nameOrPath.trim().toLowerCase().replace(/\.md$/, "");
}

/** A bare name names the same note as a path that ends in it, as Obsidian's shortest links do. */
function sameNote(a: string, b: string): boolean {
	const lastSegment = (key: string) => key.slice(key.lastIndexOf("/") + 1);
	return (
		a === b ||
		(!a.includes("/") && a === lastSegment(b)) ||
		(!b.includes("/") && b === lastSegment(a))
	);
}

/**
 * Whether a frontmatter value equals a target. Matching is case-insensitive
 * and trimmed.
 *
 * - `null`/`undefined` never matches, which also stops the
 *   `String(null) === "null"` trap (an empty `type:` would otherwise match
 *   `property:type=null`).
 * - A list matches if ANY element does (`type: [draft, idea]` matches
 *   `draft`), mirroring multi-valued tags.
 * - Scalars match by `String(value)`, so `0` and `false` compare correctly.
 * - A link matches the note it points to, whatever its alias or heading:
 *   `[[Note]]`, `[[folder/Note|alias]]` and `[alias](folder/Note.md)` all
 *   match the target `Note`. The target may be written as a link too. Links
 *   are compared as written, not resolved: a bare name matches a note of that
 *   name in any folder, and a `../` path only its own spelling.
 * - Nested objects never match.
 *
 * Obsidian stores frontmatter dates as strings, so no Date handling is needed.
 */
export function frontmatterValueMatches(raw: unknown, target: string): boolean {
	const wanted = target.trim();
	const wantedLink = linkTarget(wanted);
	const matches = (element: unknown): boolean => {
		if (element === null || element === undefined || typeof element === "object") return false;
		const text = String(element).trim();
		if (text.toLowerCase() === wanted.toLowerCase()) return true;
		const link = linkTarget(text);
		if (link === null && wantedLink === null) return false;
		return sameNote(noteKey(link ?? text), noteKey(wantedLink ?? wanted));
	};
	return Array.isArray(raw) ? raw.some(matches) : matches(raw);
}

/**
 * Whether a note's frontmatter satisfies a clause. The field name matches
 * case-insensitively: Obsidian's metadata cache keeps the author's key case
 * (`Type`), so an exact lookup would miss it. A field with an empty value
 * (which Obsidian stores as `null`) is still present.
 */
export function frontmatterMatchesProperty(
	frontmatter: Record<string, unknown> | undefined,
	clause: PropertyClause,
): boolean {
	const field = clause.field.trim().toLowerCase();
	if (!frontmatter || !field) return false;
	const entry = Object.entries(frontmatter).find(([key]) => key.toLowerCase() === field);
	if (!entry) return false;
	return clause.value === undefined || frontmatterValueMatches(entry[1], clause.value);
}
