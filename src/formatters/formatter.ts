import { ValueFormatter } from "./valueFormatter";
import { restoreUserText } from "./helpers/userText";
import type { PromptScopeKind } from "./promptScope";
import { askForDate, getDateVariableFormat, renderDateAnswer, renderStoredDateVariable } from "./helpers/dateTokens";
import { decodeDateToken, defaultDateVariableFormat } from "../utils/dateTokenCodec";
import { replaceCurrentFileTokens, type CurrentFileTokenOptions } from "./helpers/currentFileTokens";
import { TFile } from "obsidian";
import { PROPERTY_REGEX, TITLE_REGEX } from "../constants";
import {
	decodeFileValue,
	fileLinkNameFromPath,
	type ParsedFileToken,
} from "../utils/fileSyntax";
import { renderStoredFileValue } from "./helpers/fileTokenRendering";
import type { IDateParser } from "../parsers/IDateParser";
import { escapeValueInsideQuotedYamlScalar, quoteYamlDouble, shouldQuoteTextScalar } from "../utils/yamlScalarQuoting";
import { applyFieldOutput } from "../utils/fieldLinks";
import { stringifyPropertyTokenValue } from "../utils/propertyCaptureFormat";
import { rememberPickedLink } from "./helpers/pickedLinks";
import { everyToken, type TokenReplacement } from "./helpers/tokenScan";
import { type DateToken, type FieldToken, type FileToken, type InputToken, isMathAnswer, reusedAnswerKey, type StoredInputToken } from "./inputTokens";
import type { TokenPlace } from "./tokenPipeline";

export type LinkToCurrentFileBehavior = "required" | "optional";
export type { PromptContext, TemplateInclusionState } from "./tokenPipeline";

/** What a run or a preview puts in place of each placeholder. */
export abstract class Formatter extends ValueFormatter {
	protected dateParser: IDateParser | undefined;
	private linkToCurrentFileBehavior: LinkToCurrentFileBehavior = "required";
	// The folder the note is being created in, supplied by the engine before
	// formatting a file name / body. `null` means "no target folder known"
	// (e.g. the QuickAdd API, the capture "Capture to" field) — {{FOLDER}}
	// then resolves to an empty string rather than throwing.
	protected targetFolderPath: string | null = null;

	protected abstract format(input: string): Promise<string>;

	/** The key `token`'s answer is under, asking for one when there is none to reuse. */
	protected override async settleInput(token: StoredInputToken): Promise<string> {
		if (token.kind === "variable") this.warnOnNamedOptionConflict(token.parsed);
		let key = reusedAnswerKey(token, this.variables);
		if (key === undefined) {
			key = token.key;
			this.variables.set(key, await this.ask(token));
		}
		if (token.kind === "field" && token.parsed.output === "link") rememberPickedLink(this.variables, key);
		return key;
	}

	private ask(token: StoredInputToken): Promise<unknown> | unknown {
		switch (token.kind) {
			case "variable":
				return this.askForVariable(token.parsed);
			case "date":
				return askForDate(token, this.dateParser, (name, context) => this.promptForVariable(name, context));
			case "field":
				return this.suggestForField(token.specifier, token.parsed);
			case "file":
				return this.suggestForFile(token.parsed);
		}
	}

	protected override async fillInput(token: InputToken, place: TokenPlace): Promise<TokenReplacement> {
		switch (token.kind) {
			case "value":
				return this.fillValue(place);
			case "math":
				return this.fillMathValue();
			case "variable":
				return this.renderVariable(token, await this.settleInput(token), place);
			case "date":
				return this.fillDate(token);
			case "field":
				return this.renderField(token, await this.settleInput(token), place);
			case "file":
				return this.renderFile(token, await this.settleInput(token), place);
		}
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

	/** True while the caller expands `{{PROPERTY}}` itself, after its later passes. */
	protected defersPropertyExpansion(): boolean {
		return false;
	}

	/** `{{title}}` is derived from the file name, so a file name cannot hold it. The run stops here. */
	protected rejectCircularTitle(): void {
		throw new Error(
			"{{title}} cannot be used in file names as it would create a circular dependency. The title is derived from the filename itself.",
		);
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

	/** The text one `{{FIELD:...}}` becomes, with its answer under `answerKey`. */
	private renderField({ parsed }: FieldToken, answerKey: string, { match, before }: TokenPlace): string {
		const { index: matchStart, input } = match;
		const matchEnd = matchStart + match[0].length;

		// The FIELD key, not the bare specifier: the specifier would cross-read
		// the {{VALUE}} namespace. A FIELD shares its answer only through its
		// own `|name:`.
		const stored = this.linkedFromHere(answerKey, this.hasConcreteVariable(answerKey)
			? this.variables.get(answerKey)
			: this.getVariableValue(answerKey), before);
		// Applied when writing, so an answer from a script, the CLI or the
		// one-page form is written the same way as a pick.
		const rawValue = parsed.output ? applyFieldOutput(stored, parsed.output) : stored;
		if (!parsed.multiFormat || parsed.multiFormat === "auto") {
			this.retainSingleTokenValue(input, matchStart, matchEnd, rawValue);
		}

		if (Array.isArray(rawValue)) {
			return this.userText(
				this.renderCollectedOrArrayValue({
					input,
					matchStart,
					matchEnd,
					rawValue,
					fallbackKey: parsed.fieldName,
					heuristicEnabled: false,
					multiFormat: parsed.multiFormat ?? "auto",
				}) ?? rawValue.join(","),
			);
		}

		// A named FIELD reads as {{VALUE:<name>}} writes it, so a date stays formatted.
		const answer = String((parsed.name ? this.linkedFromHere(answerKey, this.getValueTokenText(answerKey), before) : stored) ?? "");
		// In a vault path a link is written as its note's name, with or without a flag.
		const text = this.pickTextAfter(
			before,
			parsed.output ? String(applyFieldOutput(answer, parsed.output)) : answer,
		);
		// `key: [[Note]]` is a nested YAML list, so a link that is a
		// property's whole value is quoted for the author.
		const quote = parsed.output === "link" && text && shouldQuoteTextScalar(input, matchStart, matchEnd);
		return this.userText(
			quote ? quoteYamlDouble(text) : escapeValueInsideQuotedYamlScalar(input, matchStart, matchEnd, text),
		);
	}

	/** The text one `{{FILE:...}}` becomes: a real pick and custom text are distinct values. */
	private renderFile({ parsed }: FileToken, answerKey: string, { match }: TokenPlace): string {
		const rendered = renderStoredFileValue(
			this.variables.get(answerKey),
			parsed.mode,
			(stored) => this.getFileLinkForStoredValue(stored),
		);
		if (!Array.isArray(rendered)) return this.userText(rendered);
		return this.userText(
			this.renderCollectedOrArrayValue({
				input: match.input,
				matchStart: match.index,
				matchEnd: match.index + match[0].length,
				rawValue: rendered,
				fallbackKey: parsed.aliasName ?? parsed.folderPath,
				heuristicEnabled: false,
				multiFormat: parsed.multiFormat,
			}) ?? rendered.join(","),
		);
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
	 * Prompts the user to pick a file matching the parsed FILE token and returns
	 * the encoded stored value (`@file:<path>` for a pick, `@filecustom:<text>`
	 * for a |custom type-in, or "" when skipped). Display/preview formatters
	 * return a representative value without prompting.
	 */
	protected abstract suggestForFile(
		parsed: ParsedFileToken,
	): Promise<string | string[]> | string | string[];

	protected abstract promptForMathValue(): Promise<string>;

	/**
	 * An already-collected answer (one-page form, `value-mvalue=`) wins. A typed
	 * one is not stored, so `{{MVALUE}} {{MVALUE}}` asks for each.
	 */
	private async fillMathValue(): Promise<string> {
		const collected = this.variables.get("mvalue");
		return this.userText(
			isMathAnswer(collected) ? collected : await this.promptForMathValue(),
		);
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
	private async fillDate(token: DateToken): Promise<string> {
		const isFreshAnswer = reusedAnswerKey(token, this.variables) === undefined;
		await this.settleInput(token);
		const text = renderDateAnswer(token, this.variables, this.dateParser, isFreshAnswer);
		return this.applyCaseOption(text, token.caseStyle, token.raw);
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
	protected override replacePropertyInString(input: string): string {
		if (this.defersPropertyExpansion() || !PROPERTY_REGEX.test(input)) return input;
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
		return input.replace(everyToken(PROPERTY_REGEX), () => text);
	}
}
