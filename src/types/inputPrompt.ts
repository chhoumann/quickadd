type MaybePromise<T> = T | Promise<T>;

/** What is in the field, and where the cursor is. */
export interface InputPromptContext {
	readonly value: string;
	/** The cursor, or the start of the selected text. */
	readonly selectionStart: number;
	/** Same as `selectionStart` when no text is selected. */
	readonly selectionEnd: number;
	/**
	 * Matches `pattern` against the text that ends at the cursor, such as
	 * `/\B#(\w*)/` for the tag being typed. Pass the match as a suggestion's
	 * `replace` to swap that text for the suggestion.
	 */
	matchBefore(pattern: RegExp): InputPromptMatch | null;
}

/** A range of the field's text, as offsets into `value`. */
interface InputPromptRange {
	start: number;
	end: number;
}

type InputPromptMatch = RegExpExecArray & InputPromptRange;

export interface InputPromptSuggestion {
	label: string;
	/** Muted text beside the label, such as the date "tomorrow" stands for. */
	detail?: string;
	/** What picking the suggestion types. Defaults to `label`. */
	insertText?: string;
	/** The text it replaces, inside `value`. Defaults to everything in the field. */
	replace?: InputPromptRange;
	/** Where the cursor lands inside `insertText`. Defaults to its end. */
	cursorOffset?: number;
}

export type InputPromptSuggest = (
	context: InputPromptContext,
) => MaybePromise<readonly (string | InputPromptSuggestion)[] | false | null | undefined | void>;

export type InputPromptPreview = (
	context: InputPromptContext,
) => MaybePromise<string | Node | false | null | undefined | void>;

export interface InputPromptOptions {
	cursorAtEnd?: boolean;
	/**
	 * Suggests completions as the user types. An array, even an empty one, takes
	 * the place of QuickAdd's own `[[` and `#` suggestions for the current text.
	 * Return nothing, or `false`, to leave the text to them.
	 */
	suggest?: InputPromptSuggest;
	/**
	 * Shows text or an element between the field and the buttons, updated as the
	 * text changes. Return nothing, or an empty string, to hide it.
	 */
	preview?: InputPromptPreview;
	/**
	 * The note the answer is written into. File suggestions link relative to
	 * it, and a cancelled draft is kept for that note only.
	 */
	linkSourcePath?: string;
	/**
	 * Offer Peek so the user can read or select from the open note and come
	 * back to the same draft. Opt in only for prompts that sit on the vault
	 * (choice runs, `quickAddApi.inputPrompt`). Nested settings/builder
	 * prompts keep the parent modal up, so Peek cannot reach the note.
	 */
	allowPeek?: boolean;
	/** Token carries |optional: show a Skip button and accept empty submissions as the answer. */
	optional?: boolean;
	/**
	 * Accept clipboard image paste and dropped image files. Vault images
	 * dropped with a file transfer are embedded in place (no copy). Other
	 * images are saved as a new attachment and an embed link is inserted at
	 * the caret. Clipboard text wins on paste. Image files win on drop because
	 * file managers include the filesystem path as text. Dropped files keep a
	 * sanitized original name. Set ONLY for prompts whose value flows into
	 * note content as free text, never for file-name, folder, or path prompts.
	 */
	imagePaste?: {
		/** Note path the link will live in when known; "" (default) emits vault-root links that resolve from anywhere. */
		sourcePath?: string;
	};
	numeric?: {
		min?: number;
		max?: number;
		step?: number;
	};
	slider?: {
		min: number;
		max: number;
		step: number;
	};
	/**
	 * Muted one-liner under the modal title saying which choice is asking and,
	 * when the engine already knows it, where the answer lands.
	 */
	contextLine?: string;
	/**
	 * {@link contextLine} with the destination path un-elided, shown as the
	 * hover tooltip so the whole path stays reachable on a narrow modal.
	 */
	contextLineFull?: string;
	/**
	 * Stable per-choice discriminator for the input-draft key, so two prompts
	 * sharing a derived title, or two same-named choices, never share a draft.
	 */
	draftScopeId?: string;
}
