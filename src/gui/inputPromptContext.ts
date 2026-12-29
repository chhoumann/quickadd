import type { InputPromptContext } from "../types/inputPrompt";

/** The field as it is now, for a script's `suggest` and `preview`. */
export function readInputPromptContext(
	inputEl: HTMLInputElement | HTMLTextAreaElement,
): InputPromptContext {
	const { value } = inputEl;
	const selectionStart = inputEl.selectionStart ?? value.length;
	const selectionEnd = inputEl.selectionEnd ?? selectionStart;
	return {
		value,
		selectionStart,
		selectionEnd,
		matchBefore: (pattern) => {
			// `(?![^])` is the end of the text whatever the flags; `$` with the `m`
			// flag is also the end of any line. `y` would only match at the start.
			const atCursor = new RegExp(`(?:${pattern.source})(?![^])`, pattern.flags.replace("y", ""));
			const match = atCursor.exec(value.slice(0, selectionStart));
			// Like typing, picking a suggestion replaces the selected text.
			return match && Object.assign(match, { start: match.index, end: selectionEnd });
		},
	};
}
