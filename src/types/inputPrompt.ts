type MaybePromise<T> = T | Promise<T>;

/** What is in the field, and where the cursor is. */
export interface InputPromptContext {
	readonly value: string;
	/** The cursor, or the start of the selected text. */
	readonly selectionStart: number;
	/** Same as `selectionStart` when no text is selected. */
	readonly selectionEnd: number;
	/**
	 * Finds the text being typed: the match of `pattern` that ends at the
	 * cursor, or null. Pass it on as a suggestion's `replace`.
	 *
	 * @example
	 * const tag = matchBefore(/#(\w*)/); // "#bi" in "pay rent #bi|"
	 * // tag[1] is "bi", and tag.start and tag.end are its place in `value`.
	 */
	readonly matchBefore: (pattern: RegExp) => InputPromptMatch | null;
}

/** A range of the field's text, as offsets into `value`. */
export interface InputPromptRange {
	start: number;
	end: number;
}

type InputPromptMatch = RegExpExecArray & InputPromptRange;

/** A row of the list, and what picking it does to the text. */
export interface InputPromptSuggestion {
	label: string;
	/** Muted text beside the label, such as the date "tomorrow" stands for. */
	detail?: string | false | null;
	/** What picking the suggestion types. Defaults to `label`. */
	insertText?: string | false | null;
	/**
	 * The text it replaces. Defaults to everything in the field. With null, as
	 * from a `matchBefore` that found nothing, the suggestion is not offered.
	 */
	replace?: InputPromptRange | null;
	/** Where the cursor lands inside `insertText`. Defaults to its end. */
	cursorOffset?: number | false | null;
	/** Draws the row instead of `label` and `detail`, which show if this fails. */
	render?: (el: HTMLElement) => void;
}

/**
 * Suggests completions for a text prompt as the user types.
 *
 * @example
 * // Complete the whole field.
 * ({ value }) => books.filter((title) => title.includes(value))
 *
 * @example
 * // Complete the word at the cursor.
 * ({ matchBefore }) => {
 * 	const tag = matchBefore(/#(\w*)/);
 * 	return tag && tags
 * 		.filter((name) => name.startsWith(tag[1]))
 * 		.map((name) => ({ label: name, insertText: `#${name} `, replace: tag }));
 * }
 */
export type InputPromptSuggest = (
	context: InputPromptContext,
) => MaybePromise<readonly (string | InputPromptSuggestion)[] | false | null | undefined | void>;

/**
 * Shows what a text prompt's text will do.
 *
 * @example
 * ({ value }) => value && `Creates ${value}.md`
 */
export type InputPromptPreview = (
	context: InputPromptContext,
) => MaybePromise<string | Node | false | null | undefined | void>;

/** What a script adds to a free-text field: a text prompt's, or one in a `requestInputs` form. */
export interface TextFieldOptions {
	/**
	 * Suggests completions as the user types. While it has none to offer,
	 * QuickAdd's own `[[` and `#` suggestions show, unless `builtinSuggestions`
	 * is false.
	 */
	suggest?: InputPromptSuggest;
	/**
	 * QuickAdd's own suggestions, notes after `[[` and tags after `#`. On unless
	 * this is `false`, for text where those characters mean something else.
	 */
	builtinSuggestions?: boolean;
	/**
	 * Shows text or an element under the field, from when the prompt or form
	 * opens. Return nothing, or an empty string, to hide it.
	 */
	preview?: InputPromptPreview;
}

export interface InputPromptOptions extends TextFieldOptions {
	cursorAtEnd?: boolean;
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
