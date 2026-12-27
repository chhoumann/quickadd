import type { App } from "obsidian";
import type { InputPromptSuggest } from "../../types/inputPrompt";
import { noteLinkSuggestions } from "./noteLinkSuggestions";
import { tagSuggestions } from "./tagSuggestions";

/**
 * QuickAdd's own suggestions for free text: notes after `[[`, tags after `#`.
 * `sourcePath` is the note the text goes into, which links are relative to.
 */
export function vaultSuggestions(app: App, sourcePath?: string): InputPromptSuggest[] {
	return [noteLinkSuggestions(app, sourcePath), tagSuggestions(app)];
}
