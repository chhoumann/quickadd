import type { App } from "obsidian";
import type { InputPromptSuggest, InputPromptSuggestion } from "../../types/inputPrompt";
import { readInputPromptContext } from "../inputPromptContext";
import { TextInputSuggest } from "./suggest";
import { createRenderFallbackWarner, normalizeDisplayItem, replaceInputRange } from "./utils";

/** A script's suggestion with its defaults filled in. */
type ScriptSuggestion = Required<InputPromptSuggestion> & {
	/** The text and cursor the script suggested it for. */
	askedFor: string;
};

/**
 * Scripts are untyped, so numbers become text, and a position outside the text
 * is an error here: picking it would duplicate or drop what the user typed.
 */
function readSuggestion(
	suggestion: string | InputPromptSuggestion,
	value: string,
): Required<InputPromptSuggestion> {
	const item = typeof suggestion === "string" ? { label: suggestion } : suggestion;
	const insertText = normalizeDisplayItem(item.insertText ?? item.label);
	const replace = item.replace ?? { start: 0, end: value.length };
	const cursorOffset = item.cursorOffset ?? insertText.length;
	if (!isPosition(replace.start, value.length) || !isPosition(replace.end, value.length) || replace.start > replace.end) {
		throw new RangeError("replace needs a start and an end inside the field's text");
	}
	if (!isPosition(cursorOffset, insertText.length)) {
		throw new RangeError("cursorOffset must be inside insertText");
	}
	return {
		label: normalizeDisplayItem(item.label),
		detail: normalizeDisplayItem(item.detail),
		insertText,
		replace,
		cursorOffset,
	};
}

function isPosition(position: number, length: number): boolean {
	return Number.isInteger(position) && position >= 0 && position <= length;
}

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
			const context = readInputPromptContext(this.inputEl);
			const suggestions = await this.suggestFor(context);
			if (!suggestions) return null;
			return suggestions.map((suggestion) => ({ ...readSuggestion(suggestion, context.value), askedFor }));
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

	selectSuggestion({ insertText, replace, cursorOffset, askedFor }: ScriptSuggestion): void {
		// A pick can land while newer suggestions load. `replace` is a range of the
		// older text, so applying it now would cut into what was typed since.
		if (askedFor !== this.inputState()) return;
		replaceInputRange(this.inputEl, replace.start, replace.end, insertText, { fromCompletion: true, cursorOffset });
		this.close();
	}

	override destroy(): void {
		this.cursorDocument.removeEventListener("selectionchange", this.cursorListener);
		super.destroy();
	}
}
