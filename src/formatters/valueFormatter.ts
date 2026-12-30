import type { App } from "obsidian";
import { type PromptRunContext, writesVaultPath } from "./promptScope";
import { TemplatePropertyCollector } from "../utils/TemplatePropertyCollector";
import { transformCase } from "../utils/caseTransform";
import { getYamlPlaceholder } from "../utils/yamlValues";
import {
	escapeValueInsideQuotedYamlScalar,
	isTokenExactlyQuotedYamlScalar,
	quoteYamlDouble,
	shouldQuoteTextScalar,
} from "../utils/yamlScalarQuoting";
import {
	renderExplicitMultiValue,
	writesPicksAsItems,
	type MultiValueFormat,
} from "../utils/multiValueFormat";
import { linkFrom } from "../utils/fieldLinks";
import { linkedNoteName, toWikiLink } from "../utils/linkWrap";
import { quotedListItems } from "../utils/valueQuotedList";
import { isFreeTextList, type ParsedValueToken, parseAnonymousValueOptions } from "../utils/valueSyntax";
import { isPickedLink } from "./helpers/pickedLinks";
import type { TokenReplacement } from "./helpers/tokenScan";
import { formatUnknownValue } from "../utils/conditionalHelpers";
import type { VariableToken } from "./inputTokens";
import { type PromptContext, TokenPipeline, type TokenPlace } from "./tokenPipeline";

const TYPED_SCALAR_OVERRIDES: ReadonlySet<string> = new Set([
	"number",
	"slider",
	"checkbox",
]);

/** VALUE answers, how they are written, and structured property collection. */
export abstract class ValueFormatter extends TokenPipeline {

	protected value: string;
	/** Which choice is asking and, once known, where the answer lands. */
	protected promptRunContext?: PromptRunContext;

	private readonly propertyCollector: TemplatePropertyCollector;
	private templatePropertyCollectionDepth = 0;
	private singleTokenValue?: { input: string; result?: { value: unknown } };
	/** Set while formatting a list property value, where each pick of a list is one line, so one item. */
	protected listPicksAsLines = false;

	protected writesListPicksAsLines(): boolean {
		return this.listPicksAsLines;
	}

	/** A format that is exactly one token or one inline script keeps its native value (number, list, ...). */
	protected async preserveSingleTokenValue(input: string, work: () => Promise<string>): Promise<unknown> {
		const previous = this.singleTokenValue;
		const capture: typeof this.singleTokenValue = /^(?:\{\{(?:VALUE|NAME)(?::[^{}]+|\|[^{}]+)?\}\}|\{\{(?:FIELD|FILE):[^{}]+\}\}|\{\{PROPERTY\}\}|`{3,}js quickadd[\s\S]*`{3,})$/i.test(input)
			? { input }
			: undefined;
		this.singleTokenValue = capture;
		try {
			const text = await work();
			return capture?.result && typeof capture.result.value !== "string" ? capture.result.value : text;
		} finally {
			this.singleTokenValue = previous;
		}
	}

	protected retainSingleTokenValue(input: string, start: number, end: number, value: unknown): boolean {
		if (this.singleTokenValue?.input === input && start === 0 && end === input.length) {
			this.singleTokenValue.result = { value };
			return true;
		}
		return false;
	}

	private propertyTokenValue(value: unknown, inputType?: string): unknown {
		if (inputType === "text") return formatUnknownValue(value);
		if (inputType === "checkbox") {
			if (typeof value === "boolean") return value;
			if (value === "true") return true;
			if (value === "false") return false;
			throw new Error("A checkbox property value must be true or false.");
		}
		if (inputType === "number" || inputType === "slider") {
			if (typeof value === "number" && Number.isFinite(value)) return value;
			if (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) || !Number.isFinite(Number(value))) {
				throw new Error("A number property value must be a finite number.");
			}
			return Number(value);
		}
		return value;
	}

	// Warn once per conflicting named option signature across the whole run, independent of answers.
	private readonly namedSuggesterOptionSigs = new Map<string, string>();
	private readonly namedSuggesterConflictsWarned = new Set<string>();

	protected constructor(app?: App) {
		super(app);
		this.propertyCollector = new TemplatePropertyCollector(app);
	}

	/**
	 * Merges into the run context describing which choice is asking and where its
	 * output lands. Engines call this at run start with the choice, then again
	 * with `destination` as soon as the target resolves.
	 */
	public setPromptRunContext(context: PromptRunContext): void {
		this.promptRunContext = { ...this.promptRunContext, ...context };
	}

	/** Null and empty string count as intentional values; only undefined is missing. */
	protected hasConcreteVariable(name: string): boolean {
		if (!this.variables.has(name)) return false;
		return this.variables.get(name) !== undefined;
	}

	public setTitle(title: string): void {
		// A script may have set {{VALUE:title}}; keep it.
		if (!this.hasConcreteVariable("title")) {
			this.variables.set("title", title);
		}
	}

	public getAnonymousValue(): string | undefined {
		return this.value;
	}

	/**
	 * A pick that is a link is written as the note's name where the text after
	 * `before` is a vault path: `[[Dune]]` in `Fiction/{{VALUE:work}}` or
	 * `{{FILE:Fiction/{{VALUE:work}}}}` is `Dune`. A token's options and the
	 * value of a `property:` capture target match values, so they keep the link.
	 */
	protected pickTextAfter(before: string, text: string): string {
		return writesVaultPath(this.promptScope, before) ? linkedNoteName(text) : text;
	}

	/**
	 * `value`, the answer under `key`, with a picked link written as Obsidian links
	 * from this note. Inside a placeholder it still is the answer to compare with.
	 */
	protected linkedFromHere(key: string, value: unknown, before: string): unknown {
		const { app } = this;
		const sourcePath = this.getLinkSourcePath();
		const isInPlaceholder = before.lastIndexOf("{{") > before.lastIndexOf("}}");
		if (!app || !sourcePath || isInPlaceholder || !isPickedLink(this.variables, key)) return value;
		const write = (link: unknown) => typeof link === "string" ? linkFrom(app, link, sourcePath) : link;
		return Array.isArray(value) ? value.map(write) : write(value);
	}

	protected abstract promptForValue(header?: string): Promise<string> | string;

	/** Settles the {{VALUE}} answer for `input`'s tokens, asking at most once per run. */
	protected async resolveValue(input: string): Promise<string> {
		this.valuePromptContext = this.getValuePromptContext(input);
		return this.settleValue();
	}

	private async settleValue(): Promise<string> {
		// Preserve programmatic VALUE injection via reserved variable name `value`.
		if (this.hasConcreteVariable("value")) {
			const existingValue = this.variables.get("value");
			this.value = formatUnknownValue(existingValue);
		}

		// Prompt only once per formatter run (empty string is a valid value).
		if (this.value === undefined) {
			this.value = await this.promptForValue();
		}
		return this.value;
	}

	/** The text one `{{VALUE|...}}` or `{{NAME}}` becomes. */
	protected async fillValue({ match }: TokenPlace): Promise<string> {
		await this.settleValue();
		const token = match[0];
		const { index: start, input: source } = match;
		const end = start + token.length;
		const inner = token.slice(2, -2);
		const optionsIndex = inner.indexOf("|");
		if (optionsIndex === -1) {
			this.retainSingleTokenValue(source, start, end,
				this.hasConcreteVariable("value") ? this.variables.get("value") : this.value);
			return this.userText(escapeValueInsideQuotedYamlScalar(source, start, end, this.value));
		}
		const parsed = parseAnonymousValueOptions(inner.slice(optionsIndex), {
			warn: this.warnSink,
		});
		// An empty submission takes the default unless |optional explicitly permits empty.
		const takesDefault = this.value === "" && parsed.defaultValue && !parsed.optional;
		const transformed = this.applyValueTextOptions(takesDefault ? parsed.defaultValue : this.value, parsed);
		if (this.singleTokenValue) {
			const rawValue = takesDefault
				? parsed.defaultValue
				: this.hasConcreteVariable("value") ? this.variables.get("value") : this.value;
			this.retainSingleTokenValue(source, start, end,
				this.propertyTokenValue(this.applyValueTokenOptions(rawValue, parsed), parsed.inputTypeOverride));
		}
		// |type:text on the anonymous {{VALUE|...}} form quotes the same way
		// as the named form (see renderVariable).
		if (parsed.inputTypeOverride === "text" && transformed !== "" && shouldQuoteTextScalar(source, start, end)) {
			return this.userText(quoteYamlDouble(transformed));
		}
		// Same contract as the named form: a value substituted inside an
		// author-quoted front matter scalar must be escaped for those quotes.
		return this.userText(escapeValueInsideQuotedYamlScalar(source, start, end, transformed));
	}

	private applyValueTextOptions(
		value: unknown,
		options: { trim?: boolean; caseStyle?: string },
	): string {
		const text = String(value ?? "");
		const trimmed = options.trim ? text.trim() : text;
		return transformCase(trimmed, options.caseStyle);
	}

	private applyValueTokenOptions(
		value: unknown,
		parsed: Pick<ParsedValueToken, "trim" | "caseStyle">,
	): unknown {
		if (Array.isArray(value)) {
			return parsed.trim
				? value.map((item) =>
						typeof item === "string" ? item.trim() : item,
					)
				: value;
		}
		if (typeof value === "string") {
			return this.applyValueTextOptions(value, parsed);
		}
		return value;
	}

	/**
	 * Returns the template variables that should be processed as proper property types
	 * and clears the internal tracking.
	 */
	public getAndClearTemplatePropertyVars(): Map<string, unknown> {
		return this.propertyCollector.drain();
	}

	public mergeTemplatePropertyVars(vars: Map<string, unknown>): void {
		this.propertyCollector.merge(vars);
	}

	/** Collect sole frontmatter values before rendering arrays. Callers retain scalar policy. */
	protected renderCollectedOrArrayValue(args: {
		input: string;
		matchStart: number;
		matchEnd: number;
		rawValue: unknown;
		fallbackKey: string;
		heuristicEnabled: boolean;
		multiFormat?: MultiValueFormat;
	}): string | undefined {
		if (this.writesListPicksAsLines() && Array.isArray(args.rawValue) && writesPicksAsItems({ ...args, format: args.multiFormat })) {
			const picks = args.rawValue.map(String);
			const whole = this.retainSingleTokenValue(args.input, args.matchStart, args.matchEnd, args.rawValue);
			// Lines are the item boundary, so a pick with a line break would silently become several items.
			if (!whole && picks.some((pick) => /[\r\n]/.test(pick))) {
				throw new Error("A list item that contains a line break can only be written when its token is the whole Capture format.");
			}
			return picks.join("\n");
		}
		if (!args.multiFormat || args.multiFormat === "auto") {
			this.retainSingleTokenValue(args.input, args.matchStart, args.matchEnd, args.rawValue);
		}
		if (Array.isArray(args.rawValue) && args.multiFormat) {
			const explicit = renderExplicitMultiValue({
				input: args.input,
				matchStart: args.matchStart,
				values: args.rawValue,
				format: args.multiFormat,
			});
			if (explicit !== undefined) return explicit;
		}

		const structuredYamlValue = this.propertyCollector.maybeCollect({
			...args,
			collectionActive: this.templatePropertyCollectionDepth > 0,
		});
		const placeholder = getYamlPlaceholder(structuredYamlValue);
		if (placeholder !== undefined) return placeholder;
		if (Array.isArray(args.rawValue)) {
			return escapeValueInsideQuotedYamlScalar(
				args.input,
				args.matchStart,
				args.matchEnd,
				args.rawValue.join(","),
			);
		}
		return undefined;
	}

	/**
	 * Runs a formatting operation in a scope where structured YAML values should
	 * be collected and replaced with temporary placeholders for later
	 * `processFrontMatter()` post-processing.
	 */
	public async withTemplatePropertyCollection<T>(
		work: () => Promise<T>,
	): Promise<T> {
		this.templatePropertyCollectionDepth += 1;

		try {
			return await work();
		} finally {
			this.templatePropertyCollectionDepth -= 1;
		}
	}

	protected warnOnNamedOptionConflict(parsed: ParsedValueToken): void {
		if (!parsed.aliasName || !parsed.hasOptions) return;
		const nameKey = parsed.variableKey.toLowerCase();
		const signature = JSON.stringify([
			parsed.suggestedValues,
			parsed.allowCustomInput,
			parsed.displayValues ?? null,
			parsed.multiSelect,
			parsed.multiEmit,
		]);
		const previous = this.namedSuggesterOptionSigs.get(nameKey);
		if (previous === undefined) {
			this.namedSuggesterOptionSigs.set(nameKey, signature);
			return;
		}
		if (previous !== signature && !this.namedSuggesterConflictsWarned.has(nameKey)) {
			this.namedSuggesterConflictsWarned.add(nameKey);
			this.warn(
				`QuickAdd: named value "${parsed.variableKey}" is defined with different option lists; the first definition's value is reused.`,
			);
		}
	}

	/** Asks for a `{{VALUE:<name>|...}}` that has no answer yet and returns the value to store. */
	protected async askForVariable(parsed: ParsedValueToken): Promise<unknown> {
		const { variableName, variableKey, label, defaultValue, hasOptions } = parsed;
		const emitPicks = (picks: string[]) => parsed.multiEmit === "linklist" ? picks.map(toWikiLink) : picks;

		if (isFreeTextList(parsed)) {
			return emitPicks(await this.promptForVariableList(
				variableName, quotedListItems(defaultValue), { label, variableKey, optional: parsed.optional }));
		}
		if (!hasOptions) {
			const answer = await this.promptForVariable(variableName, {
				defaultValue,
				label,
				inputTypeOverride: parsed.inputTypeOverride,
				numericConfig: parsed.numericConfig,
				sliderConfig: parsed.sliderConfig,
				variableKey,
				optional: parsed.optional,
			});
			return this.orDefault(answer, parsed);
		}

		// A picker in a property Capture is answering for that property, so it is named after it.
		const propertyKey = this.promptScope === "propertyValue" ? this.variables.get("propertyKey") : undefined;
		const context = {
			placeholder: label || (typeof propertyKey === "string" ? propertyKey : undefined),
			variableKey,
			displayValues: parsed.displayValues,
			optional: parsed.optional,
		};
		if (!parsed.multiSelect) {
			const pick = await this.suggestForValue(parsed.suggestedValues, parsed.allowCustomInput, context);
			return this.orDefault(pick, parsed);
		}
		// |multi stores a real array so the property collector writes a YAML list.
		return emitPicks(await this.suggestForValueMulti(parsed.suggestedValues, parsed.allowCustomInput, context));
	}

	/**
	 * Optional tokens take an empty submission at face value: the default was
	 * visibly pre-filled, so an empty box means the user cleared it.
	 */
	private orDefault(answer: string, { defaultValue, optional }: ParsedValueToken): string {
		return !answer && defaultValue && !optional ? defaultValue : answer;
	}

	/** The text one `{{VALUE:<name>|...}}` becomes, with its answer under `answerKey`. */
	protected renderVariable({ parsed }: VariableToken, answerKey: string, { match, before }: TokenPlace): TokenReplacement {
		// What the token becomes depends on the YAML around it, with the tokens before it already replaced.
		const text = before + match.input.slice(match.index);
		const start = before.length;
		const end = start + match[0].length;
		const effectiveRawValue = this.applyValueTokenOptions(this.linkedFromHere(answerKey, this.variables.get(answerKey), before), parsed);
		if (this.singleTokenValue && (!parsed.multiFormat || parsed.multiFormat === "auto")) {
			this.retainSingleTokenValue(text, start, end,
				this.propertyTokenValue(effectiveRawValue, parsed.inputTypeOverride));
		}

		// Collect containers in YAML regardless of the flag; only string coercion is opt-in.
		const structured = this.renderCollectedOrArrayValue({
			input: text,
			matchStart: start,
			matchEnd: end,
			rawValue: this.singleTokenValue?.result ? this.singleTokenValue.result.value : effectiveRawValue,
			fallbackKey: parsed.variableName,
			// |type:text forces a string: never run the string->structured
			// heuristic on it, or a comma/bracket value (`a,b`, `[x]`) would be
			// collected as a List and bypass the quoting path below.
			heuristicEnabled:
				this.isTemplatePropertyTypesEnabled() &&
				this.templatePropertyCollectionDepth > 0 &&
				parsed.inputTypeOverride !== "text",
			multiFormat: parsed.multiFormat,
		});
		if (structured !== undefined) return this.userText(structured);

		const value = this.pickTextAfter(
			before,
			this.applyValueTextOptions(this.linkedFromHere(answerKey, this.getValueTokenText(answerKey), before), parsed),
		);
		// |type:text quotes a sole-value front-matter position so Obsidian
		// cannot retype it ("0042" -> 42, "true" -> boolean, "#todo" -> a comment).
		if (parsed.inputTypeOverride === "text" && value !== "" && shouldQuoteTextScalar(text, start, end)) {
			return this.userText(quoteYamlDouble(value));
		}
		// Typed number/boolean overrides consume surrounding quotes; text and multiline retain string semantics.
		if (TYPED_SCALAR_OVERRIDES.has(parsed.inputTypeOverride ?? "") && isTokenExactlyQuotedYamlScalar(text, start, end)) {
			return { withQuotes: this.userText(value) };
		}
		return this.userText(escapeValueInsideQuotedYamlScalar(text, start, end, value));
	}

	protected abstract getVariableValue(variableName: string): string;

	/** The text a `{{VALUE:<name>}}` token renders for a resolved variable. */
	protected getValueTokenText(variableName: string): string {
		return this.getVariableValue(variableName);
	}

	protected abstract suggestForValue(
		suggestedValues: string[],
		allowCustomInput?: boolean,
		context?: {
			placeholder?: string;
			variableKey?: string;
			displayValues?: string[];
			optional?: boolean;
		},
	): Promise<string> | string;

	/** Multi-select VALUE answers remain arrays for YAML collection; inert formatters default to empty. */
	protected suggestForValueMulti(
		_suggestedValues: string[],
		_allowCustomInput?: boolean,
		_context?: {
			placeholder?: string;
			variableKey?: string;
			displayValues?: string[];
			optional?: boolean;
		},
	): Promise<string[]> | string[] {
		return [];
	}

	protected abstract promptForVariable(
		variableName: string,
		context?: PromptContext,
	): Promise<string>;

	/** The entries typed for `{{VALUE:<name>|multi}}`. Formatters that never prompt give the one entry they stand in for text. */
	protected async promptForVariableList(
		variableName: string,
		_defaultEntries: string[],
		context?: PromptContext,
	): Promise<string[]> {
		return [await this.promptForVariable(variableName, context)];
	}

	protected abstract isTemplatePropertyTypesEnabled(): boolean;
}
