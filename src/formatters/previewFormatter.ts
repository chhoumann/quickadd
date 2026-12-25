import { Formatter, type PromptContext } from "./formatter";
import { PreviewDiagnostics } from "./previewDiagnostics";
import { DateFormatPreviewGenerator, fieldValuePreview, getCurrentFileLinkPreview, getCurrentFileLinkToSectionPreview, getCurrentFileNamePreview, getCurrentFolderPathPreview, getMacroPreview, getVariableExample, getVariablePromptExample } from "./helpers/previewHelpers";
import { findDateVariableFormat, rememberDateVariableFormat, renderStoredDateVariable, snapshotDateVariableFormats } from "./helpers/dateTokens";
import { defaultDateVariableFormat } from "../utils/dateTokenCodec";
import { applyDateSnap, type DateSnap } from "../utils/dateModifiers";
import { getFileTokenFiles } from "../utils/vaultQueries";
import { FILE_CUSTOM_PREFIX, FILE_PICK_PREFIX, type ParsedFileToken } from "../utils/fileSyntax";
import type { ParsedVDateOptions } from "../utils/vdateSyntax";
import { getValueVariableBaseName } from "../utils/valueSyntax";
import { findInlineScriptSpans } from "../utils/inlineScriptSpans";
import { getTemplateFile } from "../utils/templateFolderUtils";
import { parseVDateOptionsForPreview } from "../utils/vdateSyntax";
import { DATE_VARIABLE_REGEX } from "../constants";
import { everyToken } from "./helpers/tokenScan";
import { IncludeOutput } from "./tokenPipeline";
import { describePreviewFailure } from "./previewDiagnostics";

/**
 * Today, snapped as `|startof:`/`|endof:` will snap it at run time, for the
 * example an unanswered `{{VDATE:}}` preview shows. Both preview rows use it, so
 * the example agrees with the answered branch and with `{{DATE:...|startof:}}`.
 * Without a snap it never touches Obsidian's `window.moment`.
 */
function snappedExampleDate(snap: DateSnap | undefined): Date {
	const now = new Date();
	if (!snap) return now;
	return applyDateSnap(window.moment(now), snap).toDate();
}

interface PreviewAnswers {
	values: Map<string, unknown>;
	/** The format each date answer is reused in, which is kept beside the answers. */
	dateFormats: Map<string, unknown>;
}

function snapshotAnswers(variables: Map<string, unknown>): PreviewAnswers {
	const dateFormats = [...snapshotDateVariableFormats(variables)].map(([name, { answer, dateFormat }]) =>
		[name, JSON.stringify([dateFormat, answer === variables.get(name)])] as const);
	return { values: new Map(variables), dateFormats: new Map(dateFormats) };
}

function sameAnswers(a: PreviewAnswers, b: PreviewAnswers): boolean {
	return sameEntries(a.values, b.values) && sameEntries(a.dateFormats, b.dateFormats);
}

function sameEntries(a: Map<string, unknown>, b: Map<string, unknown>): boolean {
	return a.size === b.size && [...a].every(([key, value]) => b.has(key) && Object.is(value, b.get(key)));
}

/** Shared inert resolvers. Concrete previews retain their own pass order. */
export abstract class PreviewFormatter extends Formatter {
	public diagnostics = new PreviewDiagnostics();

	/**
	 * Whether a token's preview may carry hints about its prompt, such as
	 * " (default: X)". A file name may not: the run splices in the value and
	 * nothing else.
	 */
	protected abstract readonly showsTokenHints: boolean;

	/** Answers the run already has, so the preview shows what it will write. */
	public seedAnswers(values: Readonly<Record<string, unknown>>): void {
		for (const [key, value] of Object.entries(values)) this.variables.set(key, value);
	}

	/** Included templates this pass already formatted, with the answers they were formatted under. */
	private readonly includes = new Map<string, { result: IncludeOutput; answers: PreviewAnswers }>();

	/** Starts a preview pass: fresh diagnostics, and templates read again. */
	protected beginPreviewPass(): void {
		this.diagnostics = new PreviewDiagnostics();
		this.includes.clear();
	}

	/** Formats an included template's body the way this preview formats its own text. */
	protected abstract formatIncludedTemplate(body: string, templatePath: string): Promise<string>;

	/** The shared pipeline's include pass. A preview runs no scripts, so their source is still in the text. */
	protected override async expandTemplateIncludes(input: string): Promise<string> {
		return this.replaceTemplateOutsideScripts(input);
	}

	/**
	 * Applies a pass to the text outside inline scripts. The run has run every
	 * script by the time it reaches `{{RANDOM}}` and `{{PROPERTY}}`, so a token in
	 * a script's source never reaches those passes. Here the source is still in
	 * the text and must not be judged as if it were the result.
	 */
	private outsideScripts(input: string, pass: (text: string) => string): string {
		let output = "";
		let index = 0;
		for (const span of findInlineScriptSpans(input)) {
			output += pass(input.slice(index, span.start));
			output += input.slice(span.start, span.end);
			index = span.end;
		}
		return output + pass(input.slice(index));
	}

	protected override replacePropertyInString(input: string): string {
		return this.outsideScripts(input, (text) => super.replacePropertyInString(text));
	}

	/** Skip script fences during inclusion: runtime consumes scripts first, while previews must remain inert. */
	protected async replaceTemplateOutsideScripts(input: string): Promise<string> {
		const spans = findInlineScriptSpans(input);
		if (spans.length === 0) return this.replaceTemplateInString(input);

		let output = "";
		let index = 0;
		for (const span of spans) {
			output += await this.replaceTemplateInString(input.slice(index, span.start));
			output += input.slice(span.start, span.end);
			index = span.end;
		}
		return output + (await this.replaceTemplateInString(input.slice(index)));
	}

	/** Resolve included bodies through this preview, never a runtime engine that could execute scripts or prompt. */
	protected async getTemplateContent(templatePath: string): Promise<string> {
		const app = this.app;
		if (!app) {
			this.reportProblem(`Template preview unavailable: ${templatePath}`);
			return `[QuickAdd: template preview unavailable] ${templatePath}`;
		}

		const file = getTemplateFile(app, templatePath);
		if (!file) {
			// An error, not a quiet placeholder: the run THROWS here
			// (TemplateEngine.getTemplateContent) and the choice dies, so the row
			// must read "Unresolved:" rather than presenting a preview.
			this.reportProblem(`Template not found: ${templatePath}`);
			return `[QuickAdd: template not found] ${templatePath}`;
		}

		// A preview runs on every keystroke, so templates that include each other
		// many times over are formatted once, not once per path to them.
		const usage = `${this.promptScope}:${templatePath}`;
		const inclusion = (this.templateInclusion ??= { visited: new Set<string>(), reached: new Set<string>() });
		const answers = snapshotAnswers(this.variables);
		const known = this.includes.get(usage);
		if (known && sameAnswers(known.answers, answers)) {
			const output = known.result.reuseIn(inclusion);
			if (output !== undefined) return output;
		}
		try {
			const result = await IncludeOutput.record(inclusion, async () =>
				this.formatIncludedTemplate(await app.vault.cachedRead(file), templatePath));
			this.includes.set(usage, { result, answers });
			return result.output;
		} catch (error) {
			// Contained here rather than by format()'s catch, so one bad token
			// inside an included template does not blank the whole field's preview.
			const described = describePreviewFailure(error);
			if (described) this.diagnostics.add("error", described);
			return `[QuickAdd: template preview failed] ${templatePath}`;
		}
	}

	/**
	 * A named {{VDATE}} as its date. Only a NAMELESS token stays literal, which
	 * is what the run does with it, so its options are not read either.
	 */
	protected async replaceDateVariableInString(input: string): Promise<string> {
		return input.replace(everyToken(DATE_VARIABLE_REGEX), (match, variableName, dateFormat, rawOptions) => {
			const name = variableName?.trim();
			if (!name) return match;

			// A unit that never resolves is an authoring mistake the run aborts on,
			// so it belongs on the diagnostics channel rather than being swallowed.
			// The options still come back usable, so the text does not flicker
			// while the unit is being typed.
			const { options, error } = parseVDateOptionsForPreview(rawOptions);
			if (error) this.reportProblem(error);

			const date = this.previewDateVariable(match, name, dateFormat, options);
			if (date.answered || !this.showsTokenHints) return date.text ?? `[${date.format}]`;

			// Hints about the prompt belong on the example, not on an answer.
			let preview = date.text ?? `[${date.format} format]`;
			if (options.defaultValue) preview += ` (default: ${options.defaultValue})`;
			if (options.optional) preview += ` (optional)`;
			return preview;
		});
	}

	/** {{RANDOM:n}} as a stable example, so the preview does not change on every keystroke. */
	protected override randomString(length: number): string {
		const example = "ABC123".slice(0, Math.min(length, 6));
		if (length <= 6) return example;
		return this.showsTokenHints ? `${example}... (${length} chars)` : `${example}...`;
	}

	protected override replaceRandomInString(input: string): string {
		return this.outsideScripts(input, (text) => super.replaceRandomInString(text));
	}

	protected warn(message: string): void {
		this.diagnostics.add("warning", message);
	}

	protected reportProblem(message: string): void {
		this.diagnostics.add("error", message);
	}

	/**
	 * The text shown for a prompt the preview never opens. The file-name
	 * preview swaps one that could not be part of a file name for `neutral`.
	 */
	protected standIn(value: string, _neutral: string): string {
		return value;
	}

	protected promptForValue(header?: string): string {
		return this.standIn(
			header || this.valuePromptContext?.label || "user input",
			"user input",
		);
	}

	protected getVariableValue(variableName: string): string {
		const stored = this.variables.get(variableName);
		if (typeof stored === "string") return stored;
		const baseName = getValueVariableBaseName(variableName);
		return this.standIn(getVariableExample(baseName), "user input");
	}

	protected async promptForVariable(
		variableName: string,
		context?: PromptContext,
	): Promise<string> {
		// A {{VALUE:<name>}} reuse of an unanswered {{VDATE:<name>,...}} shows
		// the VDATE's example date, as the run prints the one answer.
		const dateFormat = findDateVariableFormat(
			this.variables,
			context?.variableKey ?? variableName,
		);
		if (dateFormat) return DateFormatPreviewGenerator.generate(dateFormat);
		return this.standIn(getVariablePromptExample(variableName), "user input");
	}

	protected getMacroValue(macroName: string, _context?: { label?: string }) {
		return this.standIn(getMacroPreview(macroName), "macro_output");
	}

	protected async suggestForField(
		_variableName: string,
		parsed: { fieldName: string },
	): Promise<string> {
		return this.standIn(fieldValuePreview(parsed), "field_value");
	}

	protected getCurrentFileLink(): string | null {
		if (!this.app) return null;
		return getCurrentFileLinkPreview(this.app.workspace.getActiveFile());
	}

	protected getCurrentFileLinkToSection(): string | null {
		if (!this.app) return getCurrentFileLinkToSectionPreview(null);
		return getCurrentFileLinkToSectionPreview(
			this.app.workspace.getActiveFile(),
		);
	}

	protected getCurrentFileName(): string | null {
		if (!this.app) return "current_filename";
		return getCurrentFileNamePreview(this.app.workspace.getActiveFile());
	}

	protected getCurrentFolderPath(): string | null {
		if (!this.app) return "current_folder";
		return getCurrentFolderPathPreview(this.app.workspace.getActiveFile());
	}

	/**
	 * A named {{VDATE}} as the run renders it, with the run's default format when
	 * none is named. An answered date wins, through the run's own renderer;
	 * otherwise the example is today, snapped and cased like the run. `text` is
	 * undefined when the example cannot be rendered (the snap needs moment).
	 */
	protected previewDateVariable(
		token: string,
		variableName: string,
		dateFormat: string | undefined,
		options: ParsedVDateOptions,
	):
		| { format: string; text: string; answered: true }
		| { format: string; text?: string; answered: false } {
		const { withTime, snap, caseStyle } = options;
		const format = dateFormat?.trim() || defaultDateVariableFormat(withTime);
		const stored = renderStoredDateVariable(
			this.variables.get(variableName),
			format,
			snap,
			this.dateParser,
		);
		// As in the run, a {{VALUE}} that reuses a typed date then writes it in this format.
		if (stored?.normalized !== undefined) this.variables.set(variableName, stored.normalized);
		rememberDateVariableFormat(this.variables, variableName, format);

		if (stored) {
			return {
				format,
				text: this.applyCaseOption(stored.text, caseStyle, token),
				answered: true,
			};
		}

		try {
			const example = DateFormatPreviewGenerator.generate(
				format,
				snappedExampleDate(snap),
			);
			return {
				format,
				text: this.applyCaseOption(example, caseStyle, token),
				answered: false,
			};
		} catch {
			return { format, answered: false };
		}
	}

	protected promptForMathValue(): Promise<string> {
		return Promise.resolve("calculation_result");
	}

	protected async getSelectedText(): Promise<string> {
		return "selected_text";
	}

	protected async getClipboardContent(): Promise<string> {
		return "clipboard_content";
	}

	protected suggestForFile(parsed: ParsedFileToken): string {
		// Preview: show a representative real file, else a placeholder. Never prompt.
		const files = this.app ? getFileTokenFiles(this.app, parsed) : [];
		if (files.length > 0) return `${FILE_PICK_PREFIX}${files[0].path}`;
		return `${FILE_CUSTOM_PREFIX}${parsed.folderPath || "file"}`;
	}

	protected isTemplatePropertyTypesEnabled(): boolean {
		return false;
	}
}
