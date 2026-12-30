/**
 * The run variables that a `{{FIELD:...|link}}` picker answered. Its link starts
 * from the vault root, because one answer can be written in several notes, and
 * each writes it as Obsidian links from there. Any other answer is text, also
 * when it looks like such a link. Keyed by the run's variables map, which
 * included templates and macro steps share.
 */
const pickedLinks = new WeakMap<Map<string, unknown>, Map<string, unknown>>();

export function rememberPickedLink(variables: Map<string, unknown>, key: string): void {
	const picks = pickedLinks.get(variables) ?? new Map<string, unknown>();
	picks.set(key, variables.get(key));
	pickedLinks.set(variables, picks);
}

/** A name that has been given another answer since is no pick any more. */
export function isPickedLink(variables: Map<string, unknown>, key: string): boolean {
	const picks = pickedLinks.get(variables);
	return picks !== undefined && picks.has(key) && picks.get(key) === variables.get(key);
}
