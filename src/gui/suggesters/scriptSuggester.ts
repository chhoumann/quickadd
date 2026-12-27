import type { App } from "obsidian";
import type { InputPromptSuggest, InputPromptSuggestion } from "../../types/inputPrompt";
import { readInputPromptContext } from "../inputPromptContext";
import { TextInputSuggest } from "./suggest";
import { createRenderFallbackWarner, normalizeDisplayItem, replaceInputRange } from "./utils";

/** `askedFor` is the text and cursor the script suggested it for. */
type ScriptSuggestion = InputPromptSuggestion & { askedFor: string };

/** The list a script's `suggest` fills in `inputPrompt` and `wideInputPrompt`. */
export class ScriptSuggester extends TextInputSuggest<ScriptSuggestion> {
	private askedFor = "";
	/** The answer for `askedFor`; null leaves the text to QuickAdd's own suggesters. */
	private answer: Promise<ScriptSuggestion[] | null> = Promise.resolve(null);
	private readonly warnFailure = createRenderFallbackWarner("The prompt's suggest function failed");
	/**
	 * The suggestions are for the text at the cursor, so moving it asks again.
	 * Typing also reports a selection change, late enough that asking again for
	 * the same cursor would undo an arrow key's highlight.
	 */
	private readonly cursorListener = () => {
		if (this.isPopupOpen() && this.inputState() !== this.askedFor) void this.debouncedOnInputChanged();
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

	async getSuggestions(): Promise<ScriptSuggestion[]> {
		this.answer = this.ask();
		return (await this.answer) ?? [];
	}

	async claimsInput(): Promise<boolean> {
		// Enter can refresh another list before this one has seen the latest text.
		if (this.inputState() !== this.askedFor) this.answer = this.ask();
		return (await this.answer) !== null;
	}

	private inputState(): string {
		const { selectionStart, selectionEnd, value } = this.inputEl;
		return `${selectionStart}-${selectionEnd} ${value}`;
	}

	private async ask(): Promise<ScriptSuggestion[] | null> {
		const askedFor = this.inputState();
		this.askedFor = askedFor;
		try {
			const suggestions = await this.suggestFor(readInputPromptContext(this.inputEl));
			return suggestions?.map((suggestion) =>
				typeof suggestion === "string"
					? { label: suggestion, askedFor }
					: { ...suggestion, label: normalizeDisplayItem(suggestion.label), askedFor },
			) ?? null;
		} catch (error) {
			this.warnFailure(error);
			return null;
		}
	}

	renderSuggestion({ label, detail }: ScriptSuggestion, el: HTMLElement): void {
		el.addClass("qa-prompt-suggestion");
		el.createSpan({ text: label });
		if (detail) el.createSpan({ cls: "qa-prompt-suggestion-detail", text: detail });
	}

	selectSuggestion({ label, insertText = label, replace, cursorOffset, askedFor }: ScriptSuggestion): void {
		// A pick can land while newer suggestions load. `replace` is a range of the
		// older text, so applying it now would cut into what was typed since.
		if (askedFor !== this.inputState()) return;
		const { start, end } = replace ?? { start: 0, end: this.inputEl.value.length };
		replaceInputRange(this.inputEl, start, end, insertText, { fromCompletion: true, cursorOffset });
		this.close();
	}

	override destroy(): void {
		this.cursorDocument.removeEventListener("selectionchange", this.cursorListener);
		super.destroy();
	}
}
