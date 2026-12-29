import type { App, Scope } from "obsidian";
import type { InputPromptRange, InputPromptSuggest, InputPromptSuggestion } from "../../types/inputPrompt";
import { readInputPromptContext } from "../inputPromptContext";
import { TextInputSuggest } from "./suggest";
import { createRenderFallbackWarner, normalizeDisplayItem, replaceInputRange } from "./utils";

/** A suggestion that is safe to show and pick. */
interface Offer {
	suggestion: InputPromptSuggestion;
	label: string;
	replace: InputPromptRange;
	/** The text and cursor it was suggested for. */
	askedFor: string;
}

/**
 * The one suggestion list of a text prompt. Its sources are `suggest` functions,
 * a script's and QuickAdd's own alike, and the first with something to offer
 * fills the list.
 */
export class PromptSuggester extends TextInputSuggest<Offer> {
	private askedFor = "";
	private latestAsk = 0;
	private readonly warnFailure = createRenderFallbackWarner("Suggestions for the prompt failed");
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
		private readonly sources: readonly InputPromptSuggest[],
		/** Gets the keys the open list has no use for, such as a form's Mod+Enter. */
		parentScope?: Scope,
	) {
		super(app, inputEl, parentScope);
		this.acceptOn("Tab");
		this.cursorDocument = inputEl.ownerDocument;
		this.cursorDocument.addEventListener("selectionchange", this.cursorListener);
	}

	async getSuggestions(): Promise<Offer[]> {
		const context = readInputPromptContext(this.inputEl);
		const askedFor = this.inputState();
		this.askedFor = askedFor;
		const ask = ++this.latestAsk;
		for (const source of this.sources) {
			try {
				const suggestions = await source(context);
				if (ask !== this.latestAsk) return [];
				if (!suggestions) continue;
				if (typeof suggestions === "string") throw new TypeError("suggest must return a list");
				const offers = [...suggestions].flatMap((item) => this.offer(item, context.value, askedFor));
				if (offers.length > 0) return offers;
			} catch (error) {
				// A script may cancel its older request, which is not a failure.
				if (ask !== this.latestAsk) return [];
				this.warnFailure(error);
			}
		}
		return [];
	}

	/** Scripts are untyped. What can't be shown or picked safely is reported and left out. */
	private offer(item: string | InputPromptSuggestion, value: string, askedFor: string): Offer[] {
		const isObject = typeof item === "object" && item !== null;
		// `cond && item` leaves `false` behind in an array.
		if (!isObject && toText(item) === "") return [];
		const suggestion = isObject ? item : { label: item };
		// A failed `matchBefore`: there is nothing here to complete.
		if (suggestion.replace === null) return [];
		const replace = suggestion.replace ?? { start: 0, end: value.length };
		const label = toText(suggestion.label);
		const problem = !label.trim()
			? "a suggestion needs a label"
			: !isPosition(replace.start, value.length) || !isPosition(replace.end, value.length) || replace.start > replace.end
				? "replace needs a start and an end inside the field's text"
				: !isAbsent(suggestion.cursorOffset) && !isPosition(suggestion.cursorOffset, insertedText(suggestion).length)
					? "cursorOffset must be inside insertText"
					: null;
		if (problem) {
			this.warnFailure(new TypeError(problem));
			return [];
		}
		return [{ suggestion, label, replace, askedFor }];
	}

	private inputState(): string {
		const { selectionStart, selectionEnd, value } = this.inputEl;
		return `${selectionStart}-${selectionEnd} ${value}`;
	}

	renderSuggestion(offer: Offer, el: HTMLElement): void {
		try {
			const drawing: unknown = offer.suggestion.render?.(el);
			// `render` may be an async function, which fails later.
			Promise.resolve(drawing).catch((error) => {
				if (!el.isConnected) return;
				this.warnFailure(error);
				this.renderLabel(offer, el);
			});
			if (el.hasChildNodes()) return;
		} catch (error) {
			this.warnFailure(error);
		}
		this.renderLabel(offer, el);
	}

	private renderLabel({ suggestion, label }: Offer, el: HTMLElement): void {
		const detail = toText(suggestion.detail);
		el.replaceChildren();
		el.addClass("qa-prompt-suggestion");
		el.createSpan({ text: label });
		if (detail) el.createSpan({ cls: "qa-prompt-suggestion-detail", text: detail });
	}

	selectSuggestion({ suggestion, replace, askedFor }: Offer): void {
		// A pick can land while newer suggestions load. `replace` is a range of the
		// older text, so applying it now would cut into what was typed since.
		if (askedFor !== this.inputState()) return;
		replaceInputRange(this.inputEl, replace.start, replace.end, insertedText(suggestion), {
			fromCompletion: true,
			cursorOffset: isAbsent(suggestion.cursorOffset) ? undefined : suggestion.cursorOffset,
		});
		this.close();
	}

	override destroy(): void {
		this.latestAsk++;
		this.cursorDocument.removeEventListener("selectionchange", this.cursorListener);
		super.destroy();
	}
}

/** Read when picked: building a link for every note in a large vault would be slow. */
function insertedText({ insertText, label }: InputPromptSuggestion): string {
	return toText(isAbsent(insertText) ? label : insertText);
}

/** `cond && text` is `false` when there is no text. */
function isAbsent(value: unknown): value is null | undefined | false {
	return value === null || value === undefined || value === false;
}

function toText(value: unknown): string {
	return isAbsent(value) ? "" : normalizeDisplayItem(value);
}

function isPosition(position: number, length: number): boolean {
	return Number.isInteger(position) && position >= 0 && position <= length;
}
