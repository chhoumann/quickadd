import { ValueFormatter } from "./valueFormatter";
import { stripCursorMarkers } from "../utils/capturePlacement";
import { unescapePipesInTokens } from "../utils/pipeEscapes";
import { restoreUserText } from "./helpers/userText";
import type { PromptScopeKind } from "./promptScope";
import { replaceDateInString, replaceTimeInString, replaceDateVariableInString, renderStoredDateVariable, getDateVariableFormat } from "./helpers/dateTokens";
import { decodeDateToken, defaultDateVariableFormat } from "../utils/dateTokenCodec";
import { findInlineScriptSpans } from "../utils/inlineScriptSpans";
import { replaceCurrentFileTokens, type CurrentFileTokenOptions } from "./helpers/currentFileTokens";
import { TFile } from "obsidian";
import { TITLE_REGEX, FILE_REGEX, MACRO_REGEX, MATH_VALUE_REGEX, TEMPLATE_REGEX, FIELD_VAR_REGEX_WITH_FILTERS, FIELD_VARIABLE_PREFIX, SELECTED_REGEX, CLIPBOARD_REGEX, RANDOM_REGEX, PROPERTY_REGEX, MAX_TEMPLATE_INCLUSION_DEPTH } from "../constants";
import {
	decodeFileValue,
	fileLinkNameFromPath,
	type ParsedFileToken,
	parseFileToken,
} from "../utils/fileSyntax";
import { renderStoredFileValue } from "./helpers/fileTokenRendering";
import { getPeriodicNoteSettings, PERIODIC_NOTE_REGEX, type Period, periodicNoteLink, periodicNotePath } from "../utils/periodicNotes";
import type { RunClocks } from "../types/dateOrigin";
import type { IDateParser } from "../parsers/IDateParser";
import { escapeValueInsideQuotedYamlScalar, quoteYamlDouble, shouldQuoteTextScalar } from "../utils/yamlScalarQuoting";
import { FieldSuggestionParser } from "../utils/FieldSuggestionParser";
import { applyFieldOutput } from "../utils/fieldLinks";
import { parseMacroToken } from "../utils/macroSyntax";
import { resolveExistingVariableKey } from "../utils/valueSyntax";
import { stringifyPropertyTokenValue } from "../utils/propertyCaptureFormat";
import type { CompleteFormatter } from "./completeFormatter";
import type { SettingsProvider } from "../types/pluginContext";
import { expandGlobalVariables } from "./helpers/globalVariables";

export type LinkToCurrentFileBehavior = "required" | "optional";
export { type PromptContext } from "./valueFormatter";

export interface TemplateInclusionState {
	visited: Set<string>;
	depth: number;
	/** The formatter whose text this `{{TEMPLATE:}}` is spliced into. */
	includer?: CompleteFormatter;
}

export abstract class Formatter extends ValueFormatter {
	/** Where the {{GLOBAL_VAR:name}} snippets come from; each formatter declares its own. */
	protected declare readonly plugin?: SettingsProvider;
	protected dateParser: IDateParser | undefined;
	private linkToCurrentFileBehavior: LinkToCurrentFileBehavior = "required";
	// The folder the note is being created in, supplied by the engine before
	// formatting a file name / body. `null` means "no target folder known"
	// (e.g. the QuickAdd API, the capture "Capture to" field) — {{FOLDER}}
	// then resolves to an empty string rather than throwing.
	protected targetFolderPath: string | null = null;
	protected templateInclusion?: TemplateInclusionState;
	protected clocks?: RunClocks;

	protected runClocks(): RunClocks | undefined {
		return this.clocks;
	}

	protected abstract format(input: string): Promise<string>;

	/**
	 * Every pass a format string goes through, in the order the run applies
	 * them. The run and the file-name preview both format through here. They
	 * differ in where a pass gets its value (a prompt or a stand-in, an engine
	 * or an inert read), never in which passes run or in what order.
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
		if (!this.defersPropertyExpansion()) {
			output = this.replacePropertyInString(output);
		}

		return this.keepsCursorMarkers() ? output : stripCursorMarkers(output);
	}

	/**
	 * Formats a file path. `scope` says what the path is, so a `{{VALUE}}` inside
	 * it can name itself at prompt time.
	 */
	async formatFileName(
		input: string,
		scope: PromptScopeKind = "generic",
	): Promise<string> {
		// {{title}} in a file name would recurse.
		if (TITLE_REGEX.test(input)) this.rejectCircularTitle();

		let output = await this.withPromptScope(scope, input, () =>
			this.formatTokens(input),
		);
		// Expanded values can introduce {{title}}, so repeat the circular-title check after formatting.
		if (TITLE_REGEX.test(output)) this.rejectCircularTitle();
		// Resolve contextual tokens in one pass; missing active-folder paths must abort rather than retarget writes.
		output = this.replaceCurrentFileTokensInString(output, {
			fileName: true,
			folder: true,
			activeFolder: "path",
		});
		return restoreUserText(output);
	}

	/**
	 * The current-note tokens note content resolves and a path leaves alone:
	 * links and `{{title}}`. An included template's body is content wherever it
	 * is spliced in.
	 */
	protected replaceContentFileTokens(input: string): string {
		// A single contextual pass preserves token-looking replacement text. Content may strip optional missing tokens.
		return this.replaceCurrentFileTokensInString(input, {
			links: true,
			fileName: true,
			folder: true,
			activeFolder: "content",
			title: true,
		});
	}

	/** Runs the inline scripts in the text. A formatter that runs no code leaves them as written. */
	protected async replaceInlineJavascriptInString(input: string): Promise<string> {
		return input;
	}

	/** Splices in each `{{TEMPLATE:}}` body. */
	protected async expandTemplateIncludes(input: string): Promise<string> {
		return this.replaceTemplateInString(input);
	}

	/** True while the caller expands `{{PROPERTY}}` itself, after its later passes. */
	protected defersPropertyExpansion(): boolean {
		return false;
	}

	/** True when the caller places the cursor and so needs the `{{CURSOR}}` markers left in. */
	protected keepsCursorMarkers(): boolean {
		return false;
	}

	/** `{{title}}` is derived from the file name, so a file name cannot hold it. The run stops here. */
	protected rejectCircularTitle(): void {
		throw new Error(
			"{{title}} cannot be used in file names as it would create a circular dependency. The title is derived from the filename itself.",
		);
	}

	protected async replaceGlobalVarInString(input: string): Promise<string> {
		return expandGlobalVariables(input, this.plugin?.settings?.globalVariables);
	}

	public setTemplateInclusionState(state: TemplateInclusionState): void {
		this.templateInclusion = state;
	}
	protected replaceDateInString(input: string): string {
		const output = replaceDateInString(input, {
			clocks: () => this.runClocks(),
			applyCase: (value, style, token) => this.applyCaseOption(value, style, token),
		});
		return PERIODIC_NOTE_REGEX.test(output) ? this.replacePeriodicNotesInString(output) : output;
	}

	/**
	 * The periodic note {{DAILY}}, {{WEEKLY}}, ... named while formatting a
	 * Capture target, so the engine can treat that target as the note even when
	 * the token came from a global snippet.
	 */
	public periodicNoteTarget: { path: string; period: Period } | null = null;

	/** The formatter whose text an included template's text finally lands in. */
	private outermostIncluder(): Formatter {
		return this.templateInclusion?.includer?.outermostIncluder() ?? this;
	}

	/** {{DAILY}}, {{WEEKLY}}, ... are dates too: they name the note for the run's Which day. */
	private replacePeriodicNotesInString(input: string): string {
		const clocks = this.runClocks();
		const date = window.moment(clocks?.date ?? clocks?.now);
		const regex = new RegExp(PERIODIC_NOTE_REGEX.source, "gi");
		return input.replace(regex, (_token, name: string, link?: string) => {
			const period = name.toLowerCase() as Period;
			const path = periodicNotePath(getPeriodicNoteSettings(this.app, period), period, date);
			if (link && this.app) return periodicNoteLink(this.app, path, this.getLinkSourcePath() ?? "");
			if (this.promptScope === "captureTarget") this.outermostIncluder().periodicNoteTarget = { path, period };
			return path;
		});
	}
	protected replaceTimeInString(input: string): string {
		return replaceTimeInString(input, {
			clocks: () => this.runClocks(),
			applyCase: (value, style, token) => this.applyCaseOption(value, style, token),
		});
	}

	protected async replaceSelectedInString(input: string): Promise<string> {
		if (!SELECTED_REGEX.test(input)) return input;

		const selectedText = await this.getSelectedText();
		// One function-replacer pass: the selection is user text that may contain
		// "{{SELECTED}}", which a re-scanning loop would re-match forever.
		const regex = new RegExp(SELECTED_REGEX.source, "gi");
		const replacement = this.userText(selectedText);
		return input.replace(regex, () => replacement);
	}

	protected async replaceClipboardInString(input: string): Promise<string> {
		if (!CLIPBOARD_REGEX.test(input)) return input;

		const clipboardContent = await this.getClipboardContent();
		const regex = new RegExp(CLIPBOARD_REGEX.source, "gi");
		const replacement = this.userText(clipboardContent);
		return input.replace(regex, () => replacement);
	}


	/** Active-folder path tokens must never silently retarget a write to the vault root. */
	protected replaceCurrentFileTokensInString(input: string, opts: CurrentFileTokenOptions): string {
		return replaceCurrentFileTokens(input, opts, {
			LINKCURRENT: () => this.getCurrentFileLink(),
			LINKSECTION: () => this.getCurrentFileLinkToSection(),
			FILENAMECURRENT: () => this.getCurrentFileName(),
			FOLDER: () => this.targetFolderPath ?? "",
			FOLDERCURRENT: () => this.getCurrentFolderPath(),
			TITLE: () => this.getTitle(),
		}, this.linkToCurrentFileBehavior, (inApp) => this.missingCurrentNoteMessage(inApp));
	}

	/** What `{{title}}` resolves to in note content. */
	protected getTitle(): string {
		return this.getVariableValue("title");
	}

	/** What a required current-note token says when there is no current note. */
	protected missingCurrentNoteMessage(inApp: string): string {
		return inApp;
	}

	public setLinkToCurrentFileBehavior(behavior: LinkToCurrentFileBehavior) {
		this.linkToCurrentFileBehavior = behavior;
	}

	/**
	 * Records the folder the note is being created in so {{FOLDER}} can resolve
	 * to it. The path is normalized to a clean vault-relative form: leading and
	 * trailing slashes are stripped and the Obsidian vault root ("/" or "")
	 * collapses to an empty string. Pass `null` to clear it.
	 */
	public setTargetFolderPath(path: string | null): void {
		if (path == null) {
			this.targetFolderPath = null;
			return;
		}
		const trimmed = path.trim();
		this.targetFolderPath =
			trimmed === "/" ? "" : trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
	}

	protected abstract getCurrentFileLink(): string | null;
	protected abstract getCurrentFileName(): string | null;

	/** Resolve a link to the cursor heading; subclasses without cursor access use the file link. */
	protected getCurrentFileLinkToSection(): string | null {
		return null;
	}

	/** Active folder: null means no active file; an empty string means the vault root. */
	protected getCurrentFolderPath(): string | null {
		return null;
	}

	protected async replaceFieldVarInString(input: string) {
		const regex = new RegExp(FIELD_VAR_REGEX_WITH_FILTERS.source, "gi");
		let output = "";
		let lastIndex = 0;
		let match: RegExpExecArray | null;

		while ((match = regex.exec(input)) !== null) {
			output += input.slice(lastIndex, match.index);

			const fullMatch = match[1] + (match[2] || "");

			if (fullMatch) {
				const parsed = FieldSuggestionParser.parse(fullMatch, {
					warn: this.warnSink,
				});
				const fieldVariableKey = await this.resolveFieldVariable(fullMatch, parsed);

				// The FIELD key, not the bare specifier: the specifier would cross-read
				// the {{VALUE}} namespace. A FIELD shares its answer only through its
				// own `|name:`.
				const stored = this.hasConcreteVariable(fieldVariableKey)
					? this.variables.get(fieldVariableKey)
					: this.getVariableValue(fieldVariableKey);
				// Applied when writing, so an answer from a script, the CLI or the
				// one-page form is written the same way as a pick.
				const rawValue = parsed.output ? applyFieldOutput(stored, parsed.output) : stored;
				const matchEnd = match.index + match[0].length;
				if (!parsed.multiFormat || parsed.multiFormat === "auto") {
					this.retainSingleTokenValue(input, match.index, matchEnd, rawValue);
				}
				let replacement: string;

				if (Array.isArray(rawValue)) {
					replacement =
						this.renderCollectedOrArrayValue({
						input,
						matchStart: match.index,
						matchEnd,
						rawValue,
						fallbackKey: parsed.fieldName,
						heuristicEnabled: false,
						multiFormat: parsed.multiFormat ?? "auto",
						}) ?? rawValue.join(",");
				} else {
					// A named FIELD reads as {{VALUE:<name>}} writes it, so a date stays formatted.
					const answer = String((parsed.name ? this.getValueTokenText(fieldVariableKey) : stored) ?? "");
					// In a vault path a link is written as its note's name, with or without a flag.
					const text = this.pickTextAfter(
						output,
						parsed.output ? String(applyFieldOutput(answer, parsed.output)) : answer,
					);
					// `key: [[Note]]` is a nested YAML list, so a link that is a
					// property's whole value is quoted for the author.
					replacement = parsed.output === "link" && text && shouldQuoteTextScalar(input, match.index, matchEnd)
						? quoteYamlDouble(text)
						: escapeValueInsideQuotedYamlScalar(input, match.index, matchEnd, text);
				}

				output += this.userText(replacement);
			} else {
				output += match[0];
			}

			lastIndex = regex.lastIndex;
		}

		return output + input.slice(lastIndex);
	}

	/** Asks for a FIELD that has no answer yet and returns the key its answer is under. */
	private async resolveFieldVariable(
		fieldSpecifier: string,
		parsed: { fieldName: string; name?: string },
	): Promise<string> {
		// `|name:` shares a run variable, found as {{VALUE:<name>}} finds it.
		const key = parsed.name
			? (resolveExistingVariableKey(this.variables, parsed.name) ?? parsed.name)
			: `${FIELD_VARIABLE_PREFIX}${fieldSpecifier}`;
		if (!this.hasConcreteVariable(key)) {
			this.variables.set(key, await this.suggestForField(fieldSpecifier, parsed));
		}
		return key;
	}

	/**
	 * A FIELD with a `|name:` asks before the named VALUEs, so a
	 * `{{VALUE:<name>}}` anywhere in the same text reuses the pick instead of
	 * asking for text.
	 */
	protected override async replaceVariableInString(input: string): Promise<string> {
		for (const match of input.matchAll(new RegExp(FIELD_VAR_REGEX_WITH_FILTERS.source, "gi"))) {
			const fieldSpecifier = match[1] + (match[2] || "");
			const parsed = FieldSuggestionParser.parse(fieldSpecifier);
			if (parsed.name) await this.resolveFieldVariable(fieldSpecifier, parsed);
		}
		return super.replaceVariableInString(input);
	}

	/** Resolve FILE tokens once per identity, retaining real picks and custom text as distinct values. */
	protected async replaceFileInString(input: string): Promise<string> {
		const regex = new RegExp(FILE_REGEX.source, "gi");
		let output = "";
		let lastIndex = 0;
		let match: RegExpExecArray | null;

		while ((match = regex.exec(input)) !== null) {
			output += input.slice(lastIndex, match.index);

			const parsed = parseFileToken(match[1] ?? "", {
				warn: this.warnSink,
			});
			if (!parsed) {
				// Empty folder / malformed: leave the token literal and move on.
				output += match[0];
				lastIndex = regex.lastIndex;
				continue;
			}

			const key = parsed.variableKey;
			if (!this.hasConcreteVariable(key)) {
				this.variables.set(key, await this.suggestForFile(parsed));
			}

			const renderedValue = renderStoredFileValue(
				this.variables.get(key),
				parsed.mode,
				(stored) => this.getFileLinkForStoredValue(stored),
			);
			if (Array.isArray(renderedValue)) {
				const replacement = this.renderCollectedOrArrayValue({
					input,
					matchStart: match.index,
					matchEnd: match.index + match[0].length,
					rawValue: renderedValue,
					fallbackKey: parsed.aliasName ?? parsed.folderPath,
					heuristicEnabled: false,
					multiFormat: parsed.multiFormat,
				});
				output += this.userText(replacement ?? renderedValue.join(","));
			} else {
				output += this.userText(renderedValue);
			}
			lastIndex = regex.lastIndex;
		}

		return output + input.slice(lastIndex);
	}

	/** Only an encoded vault pick becomes a file link; custom input stays literal. */
	protected getFileLinkForStoredValue(stored: unknown): string {
		const decoded = decodeFileValue(stored);
		if (decoded.kind === "empty") return "";
		if (decoded.kind !== "file") {
			const text = decoded.kind === "custom" ? decoded.text : decoded.value;
			return text ? `[[${text}]]` : "";
		}

		const path = decoded.path;
		if (!path) return "";

		const file = this.app?.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			return (
				this.app?.fileManager.generateMarkdownLink(
					file,
					this.getLinkSourcePath() ?? "",
				) ?? `[[${fileLinkNameFromPath(path)}]]`
			);
		}
		return `[[${fileLinkNameFromPath(path)}]]`;
	}

	/**
	 * Source path used to resolve {{FILE:...|link}} (and other) wikilinks.
	 * Defaults to none (resolve from the vault root); CaptureChoiceFormatter
	 * overrides this with the capture destination so relative links are correct.
	 */
	protected getLinkSourcePath(): string | null {
		return null;
	}

	/**
	 * Prompts the user to pick a file matching the parsed FILE token and returns
	 * the encoded stored value (`@file:<path>` for a pick, `@filecustom:<text>`
	 * for a |custom type-in, or "" when skipped). Display/preview formatters
	 * return a representative value without prompting.
	 */
	protected abstract suggestForFile(
		parsed: ParsedFileToken,
	): Promise<string | string[]> | string | string[];

	protected abstract promptForMathValue(): Promise<string>;

	protected async replaceMathValueInString(input: string) {
		// One scan of the input, so math input that contains {{MVALUE}} cannot loop.
		const regex = new RegExp(MATH_VALUE_REGEX.source, "gi");

		// An already-collected answer (one-page form, `value-mvalue=`) wins. Read,
		// never write, so `{{MVALUE}} {{MVALUE}}` still prompts per occurrence when
		// nothing was collected.
		const collected = this.variables.get("mvalue");
		const collectedValue =
			typeof collected === "string" && collected.trim() ? collected : null;

		let output = "";
		let lastIndex = 0;
		let match: RegExpExecArray | null;

		while ((match = regex.exec(input)) !== null) {
			output += input.slice(lastIndex, match.index);
			output += this.userText(collectedValue ?? (await this.promptForMathValue()));
			lastIndex = match.index + match[0].length;
		}

		output += input.slice(lastIndex);
		return output;
	}

	/**
	 * Expands every `{{MACRO:...}}` once, left to right. A macro's output is
	 * inserted as text, not rescanned for macro tokens: a macro that returned
	 * `{{MACRO:A}}` would otherwise run again under this formatter's own chain,
	 * outside the re-entry guard, forever.
	 */
	protected async replaceMacrosInString(input: string): Promise<string> {
		const regex = new RegExp(MACRO_REGEX.source, "gi");
		let output = "";
		let lastIndex = 0;
		let match: RegExpExecArray | null;

		while ((match = regex.exec(input)) !== null) {
			output += input.slice(lastIndex, match.index);
			lastIndex = match.index + match[0].length;
			// An empty ({{MACRO:}}) or unparseable token is dropped.
			const parsed = match[1] ? parseMacroToken(match[1]) : null;
			if (!parsed) continue;
			const macroOutput = await this.getMacroValue(
				parsed.macroName,
				parsed.label ? { label: parsed.label } : undefined,
			);
			output += macroOutput ? macroOutput.toString() : "";
		}

		output += input.slice(lastIndex);
		return output;
	}

	/**
	 * `variableName` is the whole `{{FIELD:...}}` specifier, filters included, as
	 * the runtime suggesters parse it. `parsed` is the same specifier parsed, so
	 * previews can use just `fieldName`.
	 */
	protected abstract suggestForField(
		variableName: string,
		parsed: { fieldName: string },
	): Promise<string | string[]>;
	protected async replaceDateVariableInString(input: string): Promise<string> {
		return replaceDateVariableInString(input, {
			variables: this.variables, dateParser: this.dateParser, prompt: (name, options) => this.promptForVariable(name, options),
			applyCase: (value, style, token) => this.applyCaseOption(value, style, token),
		});
	}

	protected getValueTokenText(variableName: string): string {
		const stored = this.variables.get(variableName);
		const storedIso = decodeDateToken(stored);
		// An unparseable @date: value prints as-is, as it always has.
		if (typeof stored === "string" && storedIso !== null && window.moment?.(storedIso).isValid()) {
			const dateFormat =
				getDateVariableFormat(this.variables, variableName) ??
				defaultDateVariableFormat(false);
			return (
				renderStoredDateVariable(stored, dateFormat, undefined, this.dateParser)
					?.text ?? ""
			);
		}
		return super.getValueTokenText(variableName);
	}

	protected async replaceTemplateInString(input: string): Promise<string> {
		let output: string = input;

		while (TEMPLATE_REGEX.test(output)) {
			const exec = TEMPLATE_REGEX.exec(output);
			if (!exec || !exec[1]) continue;

			const templatePath = exec[1];
			this.templateInclusion ??= { visited: new Set<string>(), depth: 0 };

			if (this.templateInclusion.visited.has(templatePath)) {
				const placeholder = `[QuickAdd: template inclusion cycle detected at "${templatePath}"]`;
				this.reportProblem(placeholder);
				output = this.replacer(output, TEMPLATE_REGEX, placeholder);
				continue;
			}

			if (this.templateInclusion.depth >= MAX_TEMPLATE_INCLUSION_DEPTH) {
				const placeholder = `[QuickAdd: max template inclusion depth (${MAX_TEMPLATE_INCLUSION_DEPTH}) exceeded at "${templatePath}"]`;
				this.reportProblem(placeholder);
				output = this.replacer(output, TEMPLATE_REGEX, placeholder);
				continue;
			}

			this.templateInclusion.visited.add(templatePath);
			let templateContent: string;
			try {
				templateContent = await this.getTemplateContent(templatePath);
			} finally {
				this.templateInclusion.visited.delete(templatePath);
			}

			output = this.replacer(output, TEMPLATE_REGEX, templateContent);
		}

		return output;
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
				// code, not to this token — the fence wins and the `{{` is plain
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


	protected abstract getMacroValue(
		macroName: string,
		context?: { label?: string },
	): Promise<string> | string;

	protected abstract getTemplateContent(templatePath: string): Promise<string>;

	protected abstract getSelectedText(): Promise<string>;

	protected abstract getClipboardContent(): Promise<string>;

	protected replaceRandomInString(input: string): string {
		let output = input;

		while (RANDOM_REGEX.test(output)) {
			const match = RANDOM_REGEX.exec(output);
			if (!match || !match[1]) continue;

			const length = parseInt(match[1]);
			if (length <= 0 || length > 100) {
				throw new Error(`Random string length must be between 1 and 100. Got: ${length}`);
			}

			output = output.replace(match[0], this.randomString(length));
		}

		return output;
	}

	/** The text one `{{RANDOM:n}}` becomes, for a length already checked. */
	protected randomString(length: number): string {
		const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
		let randomString = '';

		for (let i = 0; i < length; i++) {
			randomString += chars.charAt(Math.floor(Math.random() * chars.length));
		}

		return randomString;
	}

	/**
	 * True when `replacePropertyInString` expanded `{{PROPERTY}}` during the
	 * latest format pass. Cleared by {@link consumePropertyTokenExpanded}.
	 * Used so compose mode still applies when macros, templates, or global
	 * variables inject the token after the raw Capture format is read.
	 */
	private propertyTokenExpanded = false;

	/** Whether `{{PROPERTY}}` expanded since the last consume. Clears the flag. */
	public consumePropertyTokenExpanded(): boolean {
		const expanded = this.propertyTokenExpanded;
		this.propertyTokenExpanded = false;
		return expanded;
	}

	/**
	 * Expands `{{PROPERTY}}` to the seeded `propertyValue` snapshot (property
	 * Captures only). Elsewhere the token is a hard error so it cannot leak as
	 * literal text into a note body.
	 */
	protected replacePropertyInString(input: string): string {
		if (!PROPERTY_REGEX.test(input)) return input;
		if (this.promptScope !== "propertyValue") {
			throw new Error(
				"{{PROPERTY}} can only be used in a property Capture format.",
			);
		}
		this.propertyTokenExpanded = true;
		const raw = this.variables.get("propertyValue");
		if (/^{{PROPERTY}}$/i.test(input.trim()) && input.trim() === input) {
			this.retainSingleTokenValue(
				input,
				0,
				input.length,
				raw === undefined ? "" : raw,
			);
		}
		const text = this.userText(stringifyPropertyTokenValue(raw));
		return input.replace(new RegExp(PROPERTY_REGEX.source, "gi"), () => text);
	}
}
