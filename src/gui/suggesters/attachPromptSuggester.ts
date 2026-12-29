import type { App, Scope } from "obsidian";
import type { InputPromptSuggest, TextFieldOptions } from "../../types/inputPrompt";
import { PromptSuggester } from "./promptSuggester";

/**
 * Gives a free-text field its suggestion list: the script's suggestions, then
 * QuickAdd's own. A field with neither gets no list, so a screen reader does not
 * announce a combobox that never opens.
 */
export function attachPromptSuggester(
	app: App,
	inputEl: HTMLInputElement | HTMLTextAreaElement,
	{ suggest, builtinSuggestions }: TextFieldOptions,
	builtins: () => InputPromptSuggest[],
	parentScope?: Scope,
): PromptSuggester | undefined {
	const sources = [
		...(suggest ? [suggest] : []),
		...(builtinSuggestions === false ? [] : builtins()),
	];
	return sources.length > 0 ? new PromptSuggester(app, inputEl, sources, parentScope) : undefined;
}
