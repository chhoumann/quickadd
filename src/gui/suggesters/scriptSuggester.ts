import type { App } from "obsidian";
import type { InputPromptSuggest, InputPromptSuggestion } from "../../types/inputPrompt";
import { readInputPromptContext } from "../inputPromptContext";
import { TextInputSuggest } from "./suggest";
import { createRenderFallbackWarner, normalizeDisplayItem, replaceInputRange } from "./utils";

/** The list a script's `suggest` fills in `inputPrompt` and `wideInputPrompt`. */
export class ScriptSuggester extends TextInputSuggest<InputPromptSuggestion> {
	/** The answer for the latest text; null leaves the text to QuickAdd's own suggesters. */
	private answer: Promise<InputPromptSuggestion[] | null> = Promise.resolve(null);
	private readonly warnFailure = createRenderFallbackWarner("The prompt's suggest function failed");
	private askedSelection = "";
	/**
	 * The suggestions are for the text at the cursor, so moving it asks again.
	 * Typing also reports a selection change, late enough that asking again for
	 * the same cursor would undo an arrow key's highlight.
	 */
	private readonly cursorListener = () => {
		if (this.isPopupOpen() && this.selection() !== this.askedSelection) void this.debouncedOnInputChanged();
	};
	private readonly cursorDocument: Document;

	constructor(
		app: App,
		inputEl: HTMLInputElement | HTMLTextAreaElement,
		private readonly suggestFor: InputPromptSuggest,
	) {
		super(app, inputEl);
		this.acceptOn("Tab");
		this.cursorDocument = inputEl.ownerDocument;
		this.cursorDocument.addEventListener("selectionchange", this.cursorListener);
	}

	async getSuggestions(): Promise<InputPromptSuggestion[]> {
		this.answer = this.ask();
		return (await this.answer) ?? [];
	}

	async claimsInput(): Promise<boolean> {
		return (await this.answer) !== null;
	}

	private selection(): string {
		return `${this.inputEl.selectionStart}-${this.inputEl.selectionEnd}`;
	}

	private async ask(): Promise<InputPromptSuggestion[] | null> {
		this.askedSelection = this.selection();
		try {
			const suggestions = await this.suggestFor(readInputPromptContext(this.inputEl));
			return suggestions?.map((suggestion) =>
				typeof suggestion === "string"
					? { label: suggestion }
					: { ...suggestion, label: normalizeDisplayItem(suggestion.label) },
			) ?? null;
		} catch (error) {
			this.warnFailure(error);
			return null;
		}
	}

	renderSuggestion({ label, detail }: InputPromptSuggestion, el: HTMLElement): void {
		el.addClass("qa-prompt-suggestion");
		el.createSpan({ text: label });
		if (detail) el.createSpan({ cls: "qa-prompt-suggestion-detail", text: detail });
	}

	selectSuggestion({ label, insertText = label, replace, cursorOffset }: InputPromptSuggestion): void {
		// A click can land while newer suggestions load. `replace` is a range of the
		// older text, so applying it now would cut into what was typed since.
		if (this.inputEl.value !== this.listQuery) return;
		const { start, end } = replace ?? { start: 0, end: this.inputEl.value.length };
		replaceInputRange(this.inputEl, start, end, insertText, { fromCompletion: true, cursorOffset });
		this.close();
	}

	override destroy(): void {
		this.cursorDocument.removeEventListener("selectionchange", this.cursorListener);
		super.destroy();
	}
}
