import type { App } from "obsidian";
import {
	CLIPBOARD_REGEX,
	MACRO_REGEX,
	NAME_VALUE_REGEX,
	RANDOM_REGEX,
	SELECTED_REGEX,
	TEMPLATE_REGEX,
} from "../constants";
import { log } from "../logger/logManager";
import type { RunClocks } from "../types/dateOrigin";
import type { SettingsProvider } from "../types/pluginContext";
import { stripCursorMarkers } from "../utils/capturePlacement";
import { isSupportedCaseStyle, SUPPORTED_CASE_STYLES, transformCase } from "../utils/caseTransform";
import { findInlineScriptSpans } from "../utils/inlineScriptSpans";
import { parseMacroToken } from "../utils/macroSyntax";
import { getPeriodicNoteSettings, PERIODIC_NOTE_REGEX, type Period, periodicNoteLink, periodicNotePath } from "../utils/periodicNotes";
import { unescapePipesInTokens } from "../utils/pipeEscapes";
import { isFreeTextList, type IsOpen, parseAnonymousValueOptions } from "../utils/valueSyntax";
import type { NumericInputConfig, SliderConfig, ValueInputType } from "../utils/valueSyntaxTypes";
import { SILENT_WARN, type WarnSink } from "../utils/warnSink";
import { findDateVariableFormat, replaceDateInString, replaceTimeInString } from "./helpers/dateTokens";
import { expandGlobalVariables } from "./helpers/globalVariables";
import { everyToken, replaceTokens, type TokenReplacement, tokensIn } from "./helpers/tokenScan";
import {
	type InputToken,
	inputTokenPattern,
	inputTokensIn,
	readInputToken,
	type StoredInputToken,
	type VariableToken,
} from "./inputTokens";
import { valueAnswersWholeScope, type PromptScopeKind } from "./promptScope";

export interface PromptContext {
	type?: string;
	dateFormat?: string;
	defaultValue?: string;
	label?: string;
	placeholder?: string;
	variableKey?: string;
	inputTypeOverride?: ValueInputType; // Undefined means use global input prompt setting.
	numericConfig?: NumericInputConfig;
	sliderConfig?: SliderConfig;
	optional?: boolean; // Token carries |optional: empty submissions are accepted as the answer.
	withTime?: boolean; // VDATE |time/|datetime: render a date AND time picker.
}

/**
 * An included template's output, kept so that a template reached by many paths is
 * read once. It depends on the templates around it only where one of them is
 * included again and so cut off as a cycle, so it serves any include for which
 * the same ones would be.
 */
export class IncludeOutput {
	/** Every template tried inside this one, and whether it was a cycle. */
	private readonly reached = new Map<string, boolean>();

	private constructor(readonly output: string) {}

	/** Runs `format` for a template included in `state`, which it must read from there, and keeps what it gives. */
	static async record(state: TemplateInclusionState, format: () => Promise<string>): Promise<IncludeOutput> {
		const around = state.reached;
		const inside = (state.reached = new Set());
		try {
			const result = new IncludeOutput(await format());
			for (const path of inside) result.reached.set(path, state.visited.has(path));
			return result;
		} finally {
			state.reached = around;
			for (const path of inside) around.add(path);
		}
	}

	/** The output for an include in `state`, or undefined when a cycle would be cut elsewhere. */
	reuseIn(state: TemplateInclusionState): string | undefined {
		for (const [path, isCycle] of this.reached) {
			if (state.visited.has(path) !== isCycle) return undefined;
		}
		// For the includes around this one, those templates were tried here too.
		for (const path of this.reached.keys()) state.reached.add(path);
		return this.output;
	}
}

export interface TemplateInclusionState {
	/** The templates being included right now, outermost first. */
	visited: Set<string>;
	/** Every template tried inside the current one, cycles included. See {@link IncludeOutput}. */
	reached: Set<string>;
	/** What formats the text this `{{TEMPLATE:}}` is spliced into. */
	includer?: TokenPipeline;
}

/** Where a placeholder sits: its match, and the text before it with every earlier one already filled in. */
export interface TokenPlace {
	match: RegExpExecArray;
	before: string;
}

/**
 * How format text is read: which placeholders it holds, and the order they are
 * dealt with. The run, the previews and the one-page form's discovery each say
 * what a placeholder becomes ({@link settleInput}, {@link fillInput}). None of
 * them can change what is found or in which order it asks.
 */
export abstract class TokenPipeline {
	/** Where the {{GLOBAL_VAR:name}} snippets come from; each subclass declares its own. */
	protected declare readonly plugin?: SettingsProvider;
	protected variables: Map<string, unknown> = new Map<string, unknown>();
	protected clocks?: RunClocks;
	protected templateInclusion?: TemplateInclusionState;
	/** Declared prompt scope, restored by withPromptScope across nested formatting. */
	protected promptScope: PromptScopeKind = "generic";
	/** Whether an anonymous {{VALUE}} answers the whole of what the scope names. */
	protected promptScopeSoleValue = false;
	/** What the text's anonymous {{VALUE}}s say, together, about the one prompt they share. */
	protected valuePromptContext?: PromptContext;
	/** The {{VALUE}} prompt's input type when the token sets none. */
	protected defaultValueInputType?: ValueInputType;

	/** A run fills in everything inside a placeholder before it reads it. The one-page form reads the same text earlier. */
	protected readonly isOpen: IsOpen = () => false;

	protected constructor(protected readonly app?: App) {}

	/** Finds the answer `token` reuses, or gets one, and returns the key it is stored under. */
	protected abstract settleInput(token: StoredInputToken): Promise<string>;

	/** What `token` becomes in the text. */
	protected abstract fillInput(token: InputToken, place: TokenPlace): TokenReplacement | Promise<TokenReplacement>;

	protected abstract getMacroValue(
		macroName: string,
		context?: { label?: string },
	): Promise<string> | string;
	protected abstract getTemplateContent(templatePath: string): Promise<string>;
	protected abstract getSelectedText(): Promise<string>;
	protected abstract getClipboardContent(): Promise<string>;

	// == Passes == //

	/**
	 * Every pass a format string goes through, in the order the run applies
	 * them. A preview or a discovery differs in where a pass gets its value (a
	 * prompt or a stand-in, an engine or an inert read), never in which passes
	 * run or in what order.
	 */
	protected async formatTokens(input: string): Promise<string> {
		return this.formatScalarTokens(await this.expandCodeAndIncludes(input));
	}

	/** The stage that runs code: inline scripts, macros, included templates, and global snippets. */
	protected async expandCodeAndIncludes(input: string): Promise<string> {
		// {{MACRO:}} is read in this stage, so its options must be decoded first.
		let output = unescapePipesInTokens(input);

		output = await this.replaceInlineJavascriptInString(output);
		output = await this.replaceMacrosInString(output);
		output = await this.expandTemplateIncludes(output);
		// Expand global variables early so injected snippets can be further formatted
		return this.replaceGlobalVarInString(output);
	}

	/**
	 * A Capture's text and line targets go through this before every other pass:
	 * `\n` is a line break in the format and in its global snippets. Expanding the
	 * snippets here also means that a template one of them includes is included.
	 */
	protected async expandCaptureText(input: string): Promise<string> {
		return this.expandLinebreakEscapesOutsideTokens(await this.replaceGlobalVarInString(input));
	}

	/** A template path runs no code and includes nothing, so only its global snippets expand before its tokens are filled. */
	protected async expandTemplatePath(input: string): Promise<string> {
		return this.replaceGlobalVarInString(unescapePipesInTokens(input));
	}

	protected async formatScalarTokens(input: string): Promise<string> {
		let output = input;
		output = this.replaceDateInString(output);
		output = this.replaceTimeInString(output);
		output = await this.replaceValueInString(output);
		output = await this.replaceSelectedInString(output);
		output = await this.replaceClipboardInString(output);
		output = await this.replaceDateVariableInString(output);
		output = await this.replaceVariableInString(output);
		output = await this.replaceFieldVarInString(output);
		output = await this.replaceFileInString(output);
		output = await this.replaceMathValueInString(output);
		output = this.replaceRandomInString(output);
		// PROPERTY last so seeded property text is never re-scanned as format
		// tokens. Scripts, macros and globals above can still inject the token.
		output = this.replacePropertyInString(output);

		return this.keepsCursorMarkers() ? output : stripCursorMarkers(output);
	}

	/** True when the caller places the cursor and so needs the `{{CURSOR}}` markers left in. */
	protected keepsCursorMarkers(): boolean {
		return false;
	}

	/**
	 * Runs `fn` with the prompt scope set to what `input` will become. Restored
	 * in a `finally` so a throwing pass cannot leak its scope into the next one.
	 */
	public async withPromptScope<T>(
		scope: PromptScopeKind,
		input: string,
		fn: () => Promise<T>,
	): Promise<T> {
		const previousScope = this.promptScope;
		const previousSoleValue = this.promptScopeSoleValue;
		this.promptScope = scope;
		this.promptScopeSoleValue = valueAnswersWholeScope(scope, input);
		try {
			return await fn();
		} finally {
			this.promptScope = previousScope;
			this.promptScopeSoleValue = previousSoleValue;
		}
	}

	/** Expand escapes outside tokens and inline scripts; their contents retain literal backslashes. */
	protected expandLinebreakEscapesOutsideTokens(input: string): string {
		const scriptSpans = findInlineScriptSpans(input);
		let output = "";
		let i = 0;
		let spanIdx = 0;

		while (i < input.length) {
			while (spanIdx < scriptSpans.length && scriptSpans[spanIdx].end <= i) {
				spanIdx++;
			}
			const nextSpan = scriptSpans[spanIdx];
			if (nextSpan && nextSpan.start === i) {
				output += input.slice(nextSpan.start, nextSpan.end);
				i = nextSpan.end;
				continue;
			}

			if (input[i] === "{" && input[i + 1] === "{") {
				const close = input.indexOf("}}", i + 2);
				// A `}}` that sits inside a script fence belongs to the script's
				// code, not to this token - the fence wins and the `{{` is plain
				// text. Otherwise the token skip would end mid-fence and the rest
				// of the script would get its `\n` escapes expanded. Any fence can
				// be the victim (the first `}}` may fall in a later fence), so
				// check every span the skip could end inside of.
				let cutsIntoScript = false;
				if (close !== -1) {
					const skipEnd = close + 2;
					for (let k = spanIdx; k < scriptSpans.length; k++) {
						const span = scriptSpans[k];
						if (span.start >= skipEnd) break;
						if (skipEnd < span.end && skipEnd > span.start) {
							cutsIntoScript = true;
							break;
						}
					}
				}
				if (close !== -1 && !cutsIntoScript) {
					output += input.slice(i, close + 2);
					i = close + 2;
					continue;
				}
			}

			const curr = input[i];
			const next = input[i + 1];

			if (curr === "\\") {
				if (next === "n") {
					output += "\n";
					i += 2;
				} else if (next === "\\") {
					output += "\\";
					i += 2;
				} else {
					// Invalid use of escape character, but we keep it anyway.
					output += "\\";
					i += 1;
				}
			} else {
				output += curr;
				i += 1;
			}
		}

		return output;
	}

	// == Placeholders that ask == //

	protected async replaceValueInString(input: string): Promise<string> {
		if (!NAME_VALUE_REGEX.test(input)) return input;
		this.valuePromptContext = this.getValuePromptContext(input);
		return this.fillInputs(input, "value");
	}

	protected async replaceDateVariableInString(input: string): Promise<string> {
		return this.fillInputs(input, "date");
	}

	/**
	 * A FIELD with a `|name:` asks before the named VALUEs, so a
	 * `{{VALUE:<name>}}` anywhere in the same text reuses the pick instead of
	 * asking for text.
	 */
	protected async replaceVariableInString(input: string): Promise<string> {
		for (const token of inputTokensIn(input, "field")) {
			if (token.parsed.name) await this.settleInput(token);
		}
		for (const definition of this.definitionsReusedEarlier(input)) {
			await this.settleIncludingTextDate(definition.key);
			await this.settleInput(definition);
		}
		return replaceTokens(input, inputTokenPattern("variable"), async (match, before) => {
			const token = readInputToken("variable", match, this.warnSink, this.isOpen);
			if (!token) {
				const context = `${before.slice(-10)}${match.input.slice(match.index, match.index + 30)}`;
				throw new Error(`Unable to parse variable. Invalid syntax in: "${context}..."`);
			}
			await this.settleIncludingTextDate(token.key);
			return this.fillInput(token, { match, before });
		});
	}

	protected async replaceFieldVarInString(input: string): Promise<string> {
		return this.fillInputs(input, "field");
	}

	protected async replaceFileInString(input: string): Promise<string> {
		return this.fillInputs(input, "file");
	}

	protected async replaceMathValueInString(input: string): Promise<string> {
		return this.fillInputs(input, "math");
	}

	/** Fills each placeholder of one kind. An incomplete one stays as written. */
	private fillInputs(input: string, kind: Exclude<InputToken["kind"], "variable">): Promise<string> {
		return replaceTokens(input, inputTokenPattern(kind), (match, before) => {
			const token = readInputToken(kind, match, this.warnSink);
			return token ? this.fillInput(token, { match, before }) : match[0];
		});
	}

	/**
	 * The `{{VALUE:a,b|name:x}}` pick lists and `{{VALUE:x|multi}}` typed lists that
	 * come after a bare `{{VALUE:x}}`. They ask first, so the reuse does not ask for text.
	 */
	private definitionsReusedEarlier(input: string): VariableToken[] {
		if (!/\|\s*(?:name\s*:|multi)/i.test(input)) return [];

		let tokens: VariableToken[];
		try {
			tokens = inputTokensIn(input, "variable", this.isOpen);
		} catch {
			// The main pass throws for the malformed token, before any suggester is shown.
			return [];
		}

		const reused = new Set<string>();
		const definitions = new Map<string, VariableToken>();
		for (const token of tokens) {
			const key = token.key.toLowerCase();
			const isList = token.parsed.hasOptions || this.isOpen(token.parsed.variableName);
			const defines = isFreeTextList(token.parsed) || (isList && token.parsed.aliasName);
			if (!defines) reused.add(key);
			else if (reused.has(key) && !definitions.has(key)) definitions.set(key, token);
		}
		return [...definitions.values()];
	}

	protected getValuePromptContext(input: string): PromptContext | undefined {
		let context: PromptContext | undefined;

		for (const [token] of tokensIn(input, NAME_VALUE_REGEX)) {
			const inner = token.slice(2, -2);
			const optionsIndex = inner.indexOf("|");
			if (optionsIndex === -1) continue;
			const rawOptions = inner.slice(optionsIndex);

			// Silent: the replacer pass emits any |case warning, so it fires once.
			const parsed = parseAnonymousValueOptions(rawOptions, {
				warn: SILENT_WARN,
			});
			if (!context) context = {};

			// An unnamed VALUE has no name of its own, so its |label: names it.
			if (!context.label && parsed.label) {
				context.label = parsed.label;
			}
			if (!context.defaultValue && parsed.defaultValue) {
				context.defaultValue = parsed.defaultValue;
			}
			if (parsed.inputTypeOverride && !context.inputTypeOverride) {
				context.inputTypeOverride = parsed.inputTypeOverride;
			}
			if (parsed.numericConfig && !context.numericConfig) {
				context.numericConfig = parsed.numericConfig;
			}
			if (parsed.sliderConfig && !context.sliderConfig) {
				context.sliderConfig = parsed.sliderConfig;
			}
			if (parsed.optional) {
				context.optional = true;
			}
		}

		return context;
	}

	// == Included templates == //

	public setTemplateInclusionState(state: TemplateInclusionState): void {
		this.templateInclusion = state;
	}

	/** This pipeline's text while its `{{TEMPLATE:}}` includes render. */
	private includingText: string | null = null;

	/** Splices in each `{{TEMPLATE:}}` body. */
	protected async expandTemplateIncludes(input: string): Promise<string> {
		const outerIncludingText = this.includingText;
		// Globals expand after the includes render, but a VDATE inside one still counts.
		this.includingText = await this.replaceGlobalVarInString(input);
		try {
			return await this.replaceTemplateInString(input);
		} finally {
			this.includingText = outerIncludingText;
		}
	}

	/**
	 * Includes render before the including text's `{{VDATE}}`s. So when an
	 * include's `{{VALUE:<name>}}` reuses one, settle that VDATE now: it asks
	 * the date prompt (or takes the prefilled answer) and records its format, as
	 * a reuse in the including text itself would.
	 */
	private async settleIncludingTextDate(variableName: string): Promise<void> {
		let includer = this.templateInclusion?.includer;
		if (!includer || findDateVariableFormat(this.variables, variableName) !== undefined) return;
		for (; includer; includer = includer.templateInclusion?.includer) {
			// Every VDATE a named VALUE could match, in order, as the including
			// text's own VDATE phase would settle them before its VALUEs.
			const sameName = inputTokensIn(includer.includingText ?? "", "date")
				.filter((token) => token.key.toLowerCase() === variableName.toLowerCase());
			if (sameName.length > 0) {
				await includer.replaceDateVariableInString(sameName.map((token) => token.raw).join(""));
				return;
			}
		}
	}

	protected async replaceTemplateInString(input: string): Promise<string> {
		return replaceTokens(input, TEMPLATE_REGEX, (match) => this.includeTemplate(match[1]));
	}

	private async includeTemplate(templatePath: string): Promise<string> {
		const { visited, reached } = (this.templateInclusion ??= { visited: new Set(), reached: new Set() });
		reached.add(templatePath);
		if (visited.has(templatePath)) {
			const placeholder = `[QuickAdd: template inclusion cycle detected at "${templatePath}"]`;
			this.reportProblem(placeholder);
			return placeholder;
		}

		visited.add(templatePath);
		try {
			// A global snippet in the template can name another one. It is included
			// from inside this one, so a snippet that names this one is a cycle.
			return await this.replaceTemplateInString(await this.getTemplateContent(templatePath));
		} finally {
			visited.delete(templatePath);
		}
	}

	// == Placeholders that ask nothing == //

	/** Runs the inline scripts in the text. A pipeline that runs no code leaves them as written. */
	protected async replaceInlineJavascriptInString(input: string): Promise<string> {
		return input;
	}

	protected async replaceGlobalVarInString(input: string): Promise<string> {
		return expandGlobalVariables(input, this.plugin?.settings?.globalVariables);
	}

	/**
	 * Expands every `{{MACRO:...}}` once, left to right. A macro's output is
	 * inserted as text, not rescanned for macro tokens: a macro that returned
	 * `{{MACRO:A}}` would otherwise run again under this pipeline's own chain,
	 * outside the re-entry guard, forever.
	 */
	protected async replaceMacrosInString(input: string): Promise<string> {
		return replaceTokens(input, MACRO_REGEX, async (match) => {
			// An empty ({{MACRO:}}) or unparseable token is dropped.
			const parsed = match[1] ? parseMacroToken(match[1]) : null;
			if (!parsed) return "";
			const output = await this.getMacroValue(
				parsed.macroName,
				parsed.label ? { label: parsed.label } : undefined,
			);
			return output ? output.toString() : "";
		});
	}

	protected runClocks(): RunClocks | undefined {
		return this.clocks;
	}

	protected replaceDateInString(input: string): string {
		const output = replaceDateInString(input, {
			clocks: () => this.runClocks(),
			applyCase: (value, style, token) => this.dateText(this.applyCaseOption(value, style, token)),
		});
		return PERIODIC_NOTE_REGEX.test(output) ? this.replacePeriodicNotesInString(output) : output;
	}

	/** The text a token that writes the run's day becomes: a `{{DATE}}`, or a periodic note's path or link. */
	protected dateText(text: string): string {
		return text;
	}

	protected replaceTimeInString(input: string): string {
		return replaceTimeInString(input, {
			clocks: () => this.runClocks(),
			applyCase: (value, style, token) => this.applyCaseOption(value, style, token),
		});
	}

	/**
	 * The periodic note {{DAILY}}, {{WEEKLY}}, ... named while formatting a
	 * Capture target, so the engine can treat that target as the note even when
	 * the token came from a global snippet.
	 */
	public periodicNoteTarget: { path: string; period: Period } | null = null;

	/** What formats the text an included template's text finally lands in. */
	private outermostIncluder(): TokenPipeline {
		return this.templateInclusion?.includer?.outermostIncluder() ?? this;
	}

	/** {{DAILY}}, {{WEEKLY}}, ... are dates too: they name the note for the run's Which day. */
	private replacePeriodicNotesInString(input: string): string {
		const clocks = this.runClocks();
		const date = window.moment(clocks?.date ?? clocks?.now);
		return input.replace(everyToken(PERIODIC_NOTE_REGEX), (_token, name: string, link?: string) => {
			const period = name.toLowerCase() as Period;
			const path = periodicNotePath(getPeriodicNoteSettings(this.app, period), period, date);
			if (link && this.app) return this.dateText(periodicNoteLink(this.app, path, this.getLinkSourcePath() ?? ""));
			if (this.promptScope === "captureTarget") this.outermostIncluder().periodicNoteTarget = { path, period };
			return this.dateText(path);
		});
	}

	/**
	 * Source path used to resolve {{FILE:...|link}} (and other) wikilinks.
	 * Defaults to none (resolve from the vault root); CaptureChoiceFormatter
	 * overrides this with the capture destination so relative links are correct.
	 */
	protected getLinkSourcePath(): string | null {
		return null;
	}

	protected async replaceSelectedInString(input: string): Promise<string> {
		return this.replaceWithUserText(input, SELECTED_REGEX, () => this.getSelectedText());
	}

	protected async replaceClipboardInString(input: string): Promise<string> {
		return this.replaceWithUserText(input, CLIPBOARD_REGEX, () => this.getClipboardContent());
	}

	/** `read` runs once, and only when the token is there. */
	private async replaceWithUserText(input: string, token: RegExp, read: () => Promise<string>): Promise<string> {
		if (!token.test(input)) return input;
		const text = this.userText(await read());
		return replaceTokens(input, token, () => text);
	}

	/**
	 * Wraps text substituted from an answer, selection, clipboard or picked
	 * value. CompleteFormatter marks it so later steps leave tokens and
	 * Templater tags inside it alone (see helpers/userText).
	 */
	protected userText(text: string): string {
		return text;
	}

	protected replaceRandomInString(input: string): string {
		return input.replace(everyToken(RANDOM_REGEX), (_token, digits: string) => {
			const length = parseInt(digits);
			if (length <= 0 || length > 100) {
				throw new Error(`Random string length must be between 1 and 100. Got: ${length}`);
			}
			return this.randomString(length);
		});
	}

	/** The text one `{{RANDOM:n}}` becomes, for a length already checked. */
	protected randomString(length: number): string {
		const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
		return Array.from({ length }, () => chars.charAt(Math.floor(Math.random() * chars.length))).join("");
	}

	/** Only a run has a property to read `{{PROPERTY}}` from, so elsewhere the token stays as written. */
	protected replacePropertyInString(input: string): string {
		return input;
	}

	protected applyCaseOption(
		value: string,
		style: string | undefined,
		tokenDisplay: string,
	): string {
		if (!style) return value;
		if (!isSupportedCaseStyle(style)) {
			this.warn(
				`QuickAdd: Unsupported |case style "${style}" in token "${tokenDisplay}". Supported styles: ${SUPPORTED_CASE_STYLES.join(", ")}.`,
			);
			return value;
		}
		return transformCase(value, style);
	}

	// == Reporting == //

	/** The run warns with a Notice; previews collect the warning, and discovery leaves it to the run. */
	protected warn(message: string): void {
		log.logWarning(message);
	}

	/** Like {@link warn}, for a problem that stopped a token from resolving at all. */
	protected reportProblem(message: string): void {
		log.logError(message);
	}

	/** Bound warning sink because parsers invoke it without the pipeline receiver. */
	protected readonly warnSink: WarnSink = (message) => this.warn(message);
}
