import type { App } from "obsidian";
import { promptCancelled } from "../errors/UserCancelError";
import GenericCheckboxPrompt from "../gui/GenericCheckboxPrompt/genericCheckboxPrompt";
import GenericInfoDialog from "../gui/GenericInfoDialog/GenericInfoDialog";
import GenericInputPrompt from "../gui/GenericInputPrompt/GenericInputPrompt";
import GenericSuggester from "../gui/GenericSuggester/genericSuggester";
import GenericWideInputPrompt from "../gui/GenericWideInputPrompt/GenericWideInputPrompt";
import GenericYesNoPrompt from "../gui/GenericYesNoPrompt/GenericYesNoPrompt";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import { normalizeDisplayItem } from "../gui/suggesters/utils";
import VDateInputPrompt from "../gui/VDateInputPrompt/VDateInputPrompt";
import { type PromptRoutingContext, routePrompt, scriptPromptHeadless } from "../interactive/routePrompt";
import type { InputPromptOptions } from "../types/inputPrompt";
import { formatISODate } from "../utils/dateParser";
import { decodeDateToken } from "../utils/dateTokenCodec";

/**
 * The prompts a script opens. Each goes where the run's prompts go, and rejects
 * with a UserCancelError when the user dismisses it.
 */
export function createPromptApi(app: App, executor: PromptRoutingContext) {
	// API prompts open over the editor, so peek is on by default; a caller can
	// still pass allowPeek: false.
	const withPeek = (options?: InputPromptOptions): InputPromptOptions => ({ allowPeek: true, ...options });

	return {
		inputPrompt: (header: string, placeholder?: string, value?: string, options?: InputPromptOptions) =>
			routePrompt(executor, {
				remote: (provider) => provider.inputPrompt(header, placeholder, value),
				headless: scriptPromptHeadless("an input prompt", header),
				app: () => GenericInputPrompt.Prompt(app, header, placeholder, value, undefined, withPeek(options)),
			}),

		wideInputPrompt: (header: string, placeholder?: string, value?: string, options?: InputPromptOptions) =>
			routePrompt(executor, {
				remote: (provider) => provider.wideInputPrompt(header, placeholder, value),
				headless: scriptPromptHeadless("a wide input prompt", header),
				app: () => GenericWideInputPrompt.Prompt(app, header, placeholder, value, undefined, withPeek(options)),
			}),

		datePrompt: (
			header: string,
			options?: { placeholder?: string; defaultValue?: string; dateFormat?: string },
		) =>
			routePrompt(executor, {
				remote: (provider) => provider.datePrompt(header, options),
				headless: scriptPromptHeadless("a date prompt", header),
				app: async () => {
					const { placeholder, defaultValue, dateFormat } = options ?? {};
					const value = await VDateInputPrompt.Prompt(app, header, placeholder, defaultValue, dateFormat);
					const iso = decodeDateToken(value);
					if (iso === null) return value;
					return (dateFormat ? formatISODate(iso, dateFormat) : null) ?? iso;
				},
			}),

		yesNoPrompt: (header: string, text?: string) =>
			routePrompt(executor, {
				remote: (provider) => provider.yesNoPrompt(header, text),
				headless: scriptPromptHeadless("a yes/no prompt", header),
				app: async () => {
					// Scripts are the one caller that must tell "No" from "the user walked
					// away": answering No returns false and the script carries on, while
					// dismissing the dialog aborts the macro like every other prompt does.
					const answer = await GenericYesNoPrompt.Ask(app, header, text);
					if (answer === null) throw promptCancelled();
					return answer;
				},
			}),

		infoDialog: (header: string, text: string[] | string) =>
			routePrompt(executor, {
				remote: (provider) => provider.infoDialog(header, text),
				headless: scriptPromptHeadless("an info dialog", header),
				app: () => GenericInfoDialog.Show(app, header, text),
			}),

		suggester: (
			displayItems: string[] | ((value: string, index?: number, arr?: string[]) => string),
			actualItems: string[],
			placeholder?: string,
			allowCustomInput = false,
			options?: { renderItem?: (value: string, el: HTMLElement) => void },
		) =>
			routePrompt(executor, {
				remote: (provider) => provider.suggester(displayItems, actualItems, placeholder, allowCustomInput),
				headless: scriptPromptHeadless("a suggester", placeholder),
				app: () => {
					const labels = (
						typeof displayItems === "function"
							? actualItems.map((value, index, arr) => displayItems(value, index, arr))
							: displayItems
					).map((item) => normalizeDisplayItem(item));
					const renderItem = options?.renderItem;
					return allowCustomInput
						? InputSuggester.Suggest(app, labels, actualItems, {
								...(placeholder ? { placeholder } : {}),
								...(renderItem ? { renderItem } : {}),
							})
						: GenericSuggester.Suggest(app, labels, actualItems, placeholder, renderItem);
				},
			}),

		checkboxPrompt: (items: string[], selectedItems?: string[], header?: string) =>
			routePrompt(executor, {
				remote: (provider) => provider.checkboxPrompt(items, selectedItems, header),
				headless: scriptPromptHeadless("a checkbox prompt", header),
				app: () => GenericCheckboxPrompt.Open(app, items, selectedItems, header),
			}),
	};
}
