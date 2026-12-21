import { TextInputSuggest } from "./suggest";
import type { App } from "obsidian";
import type { ChoiceBuilderPlugin } from "../../types/pluginContext";
import { replaceInputRange } from "./utils";
import { flattenChoices } from "../../utils/choiceUtils";
import { DATE_REGEX, DATE_REGEX_FORMATTED, TIME_REGEX, TIME_REGEX_FORMATTED } from "../../constants";
import type {
	FormatSuggestContext,
	FormatTokenSuggestion,
} from "./formatTokenRegistry";
import {
	CASE_STYLE_SUGGESTIONS,
	EXPANSION_MIN_PREFIX,
	entriesForContext,
	timeZoneSuggestions,
} from "./formatTokenRegistry";


const CASE_FRAGMENT_REGEX =
	/^\{\{(VALUE|NAME|DATE|TIME|VDATE)([^\n\r}]*)\|case:([a-z-]*)$/i;
const TIME_ZONE_FRAGMENT_REGEX = /^\{\{(?:DATE|TIME)[^\n\r}]*\|tz:([^\n\r}|]*)$/i;
/** A DATE or TIME token up to and including the `|tz:` being completed. */
const TIME_ZONE_PREFIX_REGEX = /^\{\{(?:DATE|TIME)([^\n\r{}]*)\|tz:$/i;
/** The whole-token grammars a completed zone must satisfy. */
const DATE_TIME_TOKENS = [DATE_REGEX, DATE_REGEX_FORMATTED, TIME_REGEX, TIME_REGEX_FORMATTED].map(
	(regex) => new RegExp(`^(?:${regex.source})$`, "i"),
);
/** An unfinished {{GLOBAL_VAR: token; the name is trimmed at runtime, so skip leading blanks. */
const GLOBAL_VAR_NAME_FRAGMENT_REGEX = /^\{\{GLOBAL_VAR:[ \t]*([^\n\r}]*)$/i;
const GLOBAL_VAR_PREFIX = "{{GLOBAL_VAR:";
const DATE_TOKEN_TYPES = new Set(["DATE", "TIME", "VDATE"]);
/** The `<folder>`-style fill-in-the-blank inside an example row. */
const PLACEHOLDER_REGEX = /<[^<>\n\r]+>/;

/** True when a date format's `[` literal is still open, so a `|` there is text. */
function isInOpenMomentLiteral(tokenBody: string): boolean {
	return tokenBody.lastIndexOf("[") > tokenBody.lastIndexOf("]");
}

/** `\|` is a token's `|` written inside a Markdown table cell; the run reads it as `|`. */
function unescapePipes(text: string): string {
	return text.split("\\|").join("|");
}

/**
 * Where a `|tz:` completion's replacement ends, for the zone that starts at
 * `from` with the caret at `caret`. In a closed token the zone is the whole
 * option value, up to the next `|`, `\|` or `}}`, spaces around it included:
 * the run trims it. In an unclosed one it is the zone's own characters, so a
 * space, `|`, `\|`, brace or line break after it, and everything beyond, is
 * never replaced. Null when `from` no longer follows the `|tz:` of a DATE or
 * TIME token that a zone would complete: a malformed token, options after the
 * zone that the token kind does not take (TIME has no snap), or a second `|tz:`,
 * which the run would reject.
 */
function timeZoneEnd(value: string, from: number, caret: number): number | null {
	const tokenStart = value.lastIndexOf("{{", from - 1);
	if (tokenStart === -1) return null;
	const prefix = unescapePipes(value.slice(tokenStart, from));
	const body = TIME_ZONE_PREFIX_REGEX.exec(prefix)?.[1];
	if (body === undefined || isInOpenMomentLiteral(body)) return null;
	// A [bracketed] `|tz:` is format text, not a second zone.
	if (/\|tz:/i.test(body.replace(/\[[^\]\n\r]*\]/g, ""))) return null;

	const zoneAndRest = value.slice(from);
	let end: number;
	if (/^[^\n\r{}]*\}\}/.test(zoneAndRest)) {
		end = from + (/^[^|{}\\\n\r]*/.exec(zoneAndRest)?.[0].length ?? 0);
	} else {
		// Spaces after `|tz:` lead the zone only when the caret is in the word
		// after them, or there is no word yet. Otherwise they separate the token
		// from text that follows it, like "{{DATE|tz: after", which must survive.
		const spaces = /^[ \t]*/.exec(zoneAndRest)?.[0].length ?? 0;
		const word = /^[^\s|{}\\]*/.exec(value.slice(from + spaces))?.[0].length ?? 0;
		const typingAfterSpaces = word === 0 ? caret >= from + spaces : caret > from + spaces && caret <= from + spaces + word;
		end = spaces > 0 && !typingAfterSpaces ? from : from + spaces + word;
	}
	const after = value.slice(end);
	if (/\|tz:/i.test(unescapePipes(/^[^\n\r{}]*/.exec(after)?.[0] ?? ""))) return null;
	// Once the token is closed, everything after the zone is its options.
	const closedRest = /^([^\n\r{}]*)\}\}/.exec(after)?.[1];
	const options = closedRest === undefined ? "" : unescapePipes(closedRest);
	if (!DATE_TIME_TOKENS.some((token) => token.test(`${prefix}UTC${options}}}`))) return null;
	return end;
}

export class FormatSyntaxSuggester extends TextInputSuggest<FormatTokenSuggestion> {
	/** Start offset of the fragment the accepted suggestion replaces. */
	private replaceFrom = 0;
	/** Whether the open list completes a {{GLOBAL_VAR: variable name. */
	private completingGlobalVarName = false;
	/**
	 * Set while the open list completes the zone after a `|tz:`: the text it was
	 * built for and where the zone ends in it. Moving the caret alone keeps that
	 * zone; only an edit makes acceptance look again.
	 */
	private timeZoneTarget: { value: string; end: number } | null = null;
	/** The letters typed after "{{", used to highlight what matched. */
	private matchedQuery = "";
	private readonly macroNames: string[];
	private readonly templatePaths: string[];

	constructor(
		public app: App,
		public inputEl: HTMLInputElement | HTMLTextAreaElement,
		private plugin: ChoiceBuilderPlugin,
		private context: FormatSuggestContext = "noteContent",
	) {
		super(app, inputEl);

		this.macroNames = flattenChoices(this.plugin.settings.choices)
			.filter((choice) => choice.type === "Macro")
			.map((choice) => choice.name);

		this.templatePaths = this.plugin.getTemplateFiles().map((file) => file.path);
	}

	getSuggestions(inputStr: string): FormatTokenSuggestion[] {
		if (this.inputEl.selectionStart === null) return [];
		const cursorPosition: number = this.inputEl.selectionStart;

		// Find the last opening braces "{{" before the cursor – we only care about the fragment
		// the user is currently typing, not earlier, already-completed tokens.
		const startBrace = inputStr.lastIndexOf("{{", cursorPosition - 1);
		if (startBrace === -1) return [];
		this.completingGlobalVarName = false;
		this.timeZoneTarget = null;

		const inputSegment = inputStr.slice(startBrace, cursorPosition);

		// If the user has already typed the closing braces in this segment, nothing to suggest.
		if (inputSegment.includes("}}")) {
			return [];
		}

		// Suggest casing styles inside every token family that supports |case:.
		const caseMatch = inputSegment.match(CASE_FRAGMENT_REGEX);
		if (caseMatch) {
			const tokenType = caseMatch[1]?.toUpperCase() ?? "";
			const tokenBody = caseMatch[2] ?? "";
			if (DATE_TOKEN_TYPES.has(tokenType) && isInOpenMomentLiteral(tokenBody)) {
				return [];
			}

			const fragment = caseMatch[3] ?? "";
			this.matchedQuery = fragment;
			this.replaceFrom = cursorPosition - fragment.length;

			const normalizedFragment = fragment.toLowerCase();
			return CASE_STYLE_SUGGESTIONS.filter((style) =>
				style.insert.startsWith(normalizedFragment),
			).map((style) => ({ ...style }));
		}

		// Complete a zone after |tz: inside {{DATE}} and {{TIME}}.
		const timeZoneMatch = inputSegment.match(TIME_ZONE_FRAGMENT_REGEX);
		if (timeZoneMatch) {
			const fragment = timeZoneMatch[1] ?? "";
			const from = cursorPosition - fragment.length;
			const end = timeZoneEnd(inputStr, from, cursorPosition);
			if (end === null) return [];
			this.matchedQuery = fragment.trim();
			this.replaceFrom = from;
			this.timeZoneTarget = { value: inputStr, end };
			return timeZoneSuggestions(this.matchedQuery);
		}

		// Inside {{GLOBAL_VAR:, keep completing the variable name from the ones
		// defined in settings, as the list did before the colon was typed.
		const globalVarMatch = inputSegment.match(GLOBAL_VAR_NAME_FRAGMENT_REGEX);
		if (globalVarMatch) {
			const typedName = globalVarMatch[1] ?? "";
			this.replaceFrom = startBrace;
			this.matchedQuery = `GLOBAL_VAR:${typedName}`;
			this.completingGlobalVarName = true;
			return Object.keys(this.plugin?.settings?.globalVariables ?? {})
				.filter((name) => name.toLowerCase().startsWith(typedName.toLowerCase()))
				.map((name) => ({
					insert: `${GLOBAL_VAR_PREFIX}${name}}}`,
					description: `Inserts your "${name}" snippet`,
					caretOffset: 0,
				}));
		}

		// If the segment already contains a colon we consider the token "open" for user parameters → no more format suggestions.
		if (inputSegment.includes(":")) {
			return [];
		}

		const suggestions: FormatTokenSuggestion[] = [];
		const seen = new Set<string>();
		const add = (suggestion: FormatTokenSuggestion) => {
			if (seen.has(suggestion.insert)) return;
			seen.add(suggestion.insert);
			suggestions.push(suggestion);
		};

		// Every token matcher is anchored on the leading "{{", and a match is only
		// accepted when it runs to the cursor, so an accepted match is always the
		// whole segment: the replaced span and the matched letters are the same
		// for every row and can be settled once.
		this.replaceFrom = startBrace;
		// Highlight only the letters typed after "{{": at a bare "{{" the braces
		// are on every row, and marking them just adds noise.
		this.matchedQuery = inputSegment.slice(2);

		const matched = entriesForContext(this.context).filter((entry) => {
			const match = entry.regex.exec(inputSegment);
			// Only accept matches that run right up to the cursor (i.e., the user is still typing this token)
			return (
				match !== null &&
				match.index + match[0].length === inputSegment.length
			);
		});

		// Tokens the typed letters actually start come first. The matchers admit
		// interior matches too ("{{dat" reaches {{VDATE:}} because its optional
		// letter classes skip the V), and those should never outrank the token the
		// user is most likely spelling. The partition is stable, so the curated
		// registry order survives within each half; at a bare "{{" the query is
		// empty, every row prefix-matches, and the whole list keeps its order.
		const query = this.matchedQuery.toLowerCase();
		const startsWithQuery = (entry: (typeof matched)[number]) =>
			entry.suggestion.insert.slice(2).toLowerCase().startsWith(query);
		const ranked = [
			...matched.filter(startsWithQuery),
			...matched.filter((entry) => !startsWithQuery(entry)),
		];

		for (const entry of ranked) {
			add(entry.suggestion);

			// Worked examples arrive once the user has named the token they want,
			// so the bare "{{" list stays an index of what exists.
			if (!entry.expansions) continue;
			if (this.matchedQuery.length < EXPANSION_MIN_PREFIX) continue;
			for (const expansion of entry.expansions({
				templatePaths: this.templatePaths,
				macroNames: this.macroNames,
				globalVariableNames: Object.keys(
					this.plugin?.settings?.globalVariables ?? {},
				),
				context: this.context,
				formatDate: (momentFormat) =>
					typeof window.moment === "function"
						? window.moment().format(momentFormat)
						: momentFormat,
			})) {
				add(expansion);
			}
		}

		return suggestions;
	}

	selectSuggestion(item: FormatTokenSuggestion): void {
		if (this.inputEl.selectionStart === null) return;

		const cursorPosition: number = this.inputEl.selectionStart;
		const replaceStart = this.replaceFrom;

		let replaceEnd = cursorPosition;
		if (this.timeZoneTarget) {
			// The list is rebuilt on a debounce, so the text may have changed since
			// it was built; then the zone is looked up again. Only the zone is replaced.
			const value = this.inputEl.value;
			const end =
				value === this.timeZoneTarget.value
					? this.timeZoneTarget.end
					: timeZoneEnd(value, replaceStart, cursorPosition);
			if (end === null) {
				this.close();
				return;
			}
			replaceEnd = end;
		} else if (this.completingGlobalVarName) {
			// Checked against the caret now, not when the list was built: the list
			// is rebuilt on a debounce, so it can be a keystroke stale, and moving
			// the caret does not rebuild it at all. A row only completes the
			// unfinished {{GLOBAL_VAR: fragment the caret is still in, and only
			// while its name still starts with what has been typed there.
			const value = this.inputEl.value;
			const fragment = value.slice(replaceStart, cursorPosition);
			const typedName = GLOBAL_VAR_NAME_FRAGMENT_REGEX.exec(fragment)?.[1];
			const rowName = item.insert.slice(GLOBAL_VAR_PREFIX.length, -2);
			if (
				fragment.lastIndexOf("{{") !== 0 ||
				typedName === undefined ||
				!rowName.toLowerCase().startsWith(typedName.toLowerCase())
			) {
				this.close();
				return;
			}
			// Accepting the empty {{GLOBAL_VAR:}} row parks the caret before its
			// "}}"; the completed token brings its own, so consume those.
			if (value.startsWith("}}", cursorPosition)) replaceEnd += 2;
		}

		replaceInputRange(this.inputEl, replaceStart, replaceEnd, item.insert, {
			fromCompletion: true,
		});

		// A row like {{FILE:<folder>}} is a shape to fill in, not a finished token.
		// Selecting the first <placeholder> means the next keystroke replaces it,
		// instead of leaving the literal angle brackets in the format.
		const placeholder = PLACEHOLDER_REGEX.exec(item.insert);
		if (placeholder) {
			const start = replaceStart + placeholder.index;
			this.inputEl.setSelectionRange(start, start + placeholder[0].length);
		} else if (item.caretOffset > 0) {
			const newCursorPos = replaceStart + item.insert.length - item.caretOffset;
			this.inputEl.setSelectionRange(newCursorPos, newCursorPos);
		}

		this.close();
	}

	renderSuggestion(value: FormatTokenSuggestion, el: HTMLElement): void {
		if (!value) return;
		el.classList.add("qa-format-suggestion");

		const tokenEl = el.createSpan({
			cls: value.isFragment
				? "qa-format-suggestion-token qa-format-suggestion-token-fragment"
				: "qa-format-suggestion-token",
		});
		this.renderMatch(tokenEl, value.insert, this.matchedQuery);

		el.createSpan({ cls: "qa-format-suggestion-description", text: value.description });
	}
}
