import { untrack } from "svelte";
import type { Attachment } from "svelte/attachments";
import type { TextInputSuggest } from "../../suggesters/suggest";

type AnySuggest = Pick<TextInputSuggest<unknown>, "destroy">;
type SuggesterFactory = (
	el: HTMLInputElement | HTMLTextAreaElement,
) => AnySuggest | AnySuggest[] | void;

function toList(result: ReturnType<SuggesterFactory>): AnySuggest[] {
	if (!result) return [];
	return Array.isArray(result) ? result : [result];
}

/**
 * Svelte attachment adding one or more Obsidian input suggesters to a bound
 * `<input>`/`<textarea>`. The suggesters key themselves per inputEl+class in a
 * WeakMap (suggest.ts) and `selectSuggestion` writes `inputEl.value` then
 * dispatches a real bubbling `input` event, so the selected value round-trips
 * through Svelte `bind:value` / the element's `oninput` handler.
 *
 * Suggesters are constructed once on mount and destroyed on unmount. `make` runs
 * untracked: an attachment re-runs when state it read changes, which would
 * replace a suggester while the user is typing in it.
 */
export function suggester(
	make: SuggesterFactory,
): Attachment<HTMLInputElement | HTMLTextAreaElement> {
	return (node) => {
		const made = untrack(() => toList(make(node)));
		return () => made.forEach((instance) => instance.destroy());
	};
}
