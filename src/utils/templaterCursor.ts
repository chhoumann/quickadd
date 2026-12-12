// Match the stops Templater's CursorJumper can consume, including numbered groups.
const TEMPLATER_CURSOR_MARKER_REGEX =
	/<%\s*tp\.file\.cursor\((?:-?[0-9]+(?:\.[0-9]+)?)?\)\s*%>/g;

export function templaterCursorMarkers(text: string): string[] {
	return text.match(TEMPLATER_CURSOR_MARKER_REGEX) ?? [];
}

/** The rendered capture still has literal answers protected at this point. */
export function captureTemplaterCursors(rendered: string, prior: string): string[] | undefined {
	const markers = rendered.match(TEMPLATER_CURSOR_MARKER_REGEX);
	if (!markers || templaterCursorMarkers(prior).length) return undefined;
	return markers;
}

// CursorJumper scans the whole buffer and deletes equal-order stops together.
// Check again after restoring user text, merging edits, and inserting links.
export function hasOnlyCapturedCursors(editorText: string, expected: string[]): boolean {
	const actual = templaterCursorMarkers(editorText);
	return actual.length === expected.length && expected.every((stop, i) => stop === actual[i]);
}
