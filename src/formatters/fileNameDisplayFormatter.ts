import { stripCursorMarkers } from "../utils/capturePlacement";
import { PreviewFormatter } from "./previewFormatter";
import { findInlineScriptSpans, hasUnterminatedInlineScriptFence } from "../utils/inlineScriptSpans";
import { describePreviewFailure, type PreviewDiagnostic } from "./previewDiagnostics";
import type { App } from "obsidian";
import { TFile, TFolder } from "obsidian";
import type { IDateParser } from "../parsers/IDateParser";
import { NLDParser } from "../parsers/NLDParser";
import type { RunClocks } from "../types/dateOrigin";
import { getSuggestionPreview, fileNameSafeStandIn } from "./helpers/previewHelpers";
import { protectUserText } from "./helpers/userText";
import { formatUnknownValue } from "../utils/conditionalHelpers";
import {
	describeIllegalFilePathChars,
	findIllegalFilePathChars,
	previewGeneratedFilePath,
} from "../utils/generatedFilePath";

import type { FormatterPluginContext } from "../types/pluginContext";

/** Detect an unfinished token with linear scans; preview input may include an entire template. */
function hasUnterminatedToken(input: string): boolean {
	const lastOpen = input.lastIndexOf("{{");
	if (lastOpen === -1) return false;
	return input.indexOf("}}", lastOpen + 2) === -1;
}

/** Excludes script source from filename diagnostics without executing it. */
function textOutsideScriptSpans(text: string): string {
	const spans = findInlineScriptSpans(text);
	if (spans.length === 0) return text;

	let output = "";
	let index = 0;
	for (const span of spans) {
		output += text.slice(index, span.start);
		index = span.end;
	}
	return output + text.slice(index);
}

/** What a format names the note, with the reasons the run would not create it. */
export interface FileNamePreview {
	text: string;
	diagnostics: readonly PreviewDiagnostic[];
}

/** Shown for `{{FOLDER}}` until the run decides the folder. */
export const TARGET_FOLDER_PLACEHOLDER = "Folder/Name";

/**
 * Previews a file name for a host: the builder's field, or the one-page form.
 * Everything that changes the name is an argument, and the problems come back
 * with the text, so a host cannot leave one out.
 */
export async function previewFileName(
	app: App,
	plugin: FormatterPluginContext,
	format: string,
	context: {
		/**
		 * The folder `{{FOLDER}}` names. `null` when the name is not created into
		 * one (a Capture target), so `{{FOLDER}}` is empty as at run time. Blank or
		 * undefined shows a neutral placeholder until the run picks the folder.
		 */
		targetFolderPath: string | null | undefined;
		/** The answers the run already has, so the name is the one about to be written. */
		answers?: Readonly<Record<string, unknown>>;
		/** The run's Which day, so `{{DATE}}` is the day about to be written. */
		clocks?: RunClocks;
	},
): Promise<FileNamePreview> {
	// A fresh formatter per pass: it carries per-pass diagnostics and a variables
	// cache that would otherwise preview stale values.
	const formatter = new FileNameDisplayFormatter(app, plugin);
	const { targetFolderPath } = context;
	formatter.setTargetFolderPath(
		targetFolderPath === null
			? null
			: targetFolderPath?.trim() ? targetFolderPath : TARGET_FOLDER_PLACEHOLDER,
	);
	formatter.setRunClocks(context.clocks);
	if (context.answers) formatter.seedAnswers(context.answers);
	const text = await formatter.format(format);
	return { text, diagnostics: formatter.diagnostics.list() };
}

/**
 * What the run writes for each placeholder it already has the answer to, without
 * asking for anything or running code. In a path, a link is its note's name.
 * `answers` is read once, when the first placeholder is written.
 */
export function answerWriter(
	app: App,
	plugin: FormatterPluginContext,
	answers: ReadonlyMap<string, unknown>,
): (placeholder: string, inPath: boolean) => Promise<string> {
	let formatter: AnswerFormatter | undefined;
	return (placeholder, inPath) => {
		if (!formatter) {
			formatter = new AnswerFormatter(app, plugin);
			// The preview shows an example for an answer that is not text, so turn one into its text first.
			formatter.seedAnswers(Object.fromEntries([...answers].map(([key, answer]) =>
				[key, Array.isArray(answer) ? answer : formatUnknownValue(answer)])));
		}
		return formatter.formatFileName(placeholder, inPath ? "filePath" : "generic");
	};
}

/**
 * The run's `formatFileName` with stand-ins where the run would prompt or run
 * code. It holds no pass order of its own: which tokens a file name resolves,
 * and in what order, is `Formatter.formatFileName`, which the run calls too.
 */
export class FileNameDisplayFormatter extends PreviewFormatter {
	protected readonly showsTokenHints = false;

	constructor(
		app: App,
		protected readonly plugin?: FormatterPluginContext,
		dateParser?: IDateParser,
	) {
		super(app);
		this.dateParser = dateParser || NLDParser;
	}

	/**
	 * The run's calendar origin. Without it a `Daily/{{DATE}}` preview shows
	 * today while the run, aimed at yesterday by Which day, writes another file.
	 */
	public setRunClocks(clocks: RunClocks | undefined): void {
		this.clocks = clocks;
	}

	public async format(input: string): Promise<string> {
		let output: string = input;
		this.beginPreviewPass();

		try {
			output = await this.formatFileName(input);
		} catch (error) {
			const described = describePreviewFailure(error);
			if (described) this.diagnostics.add("error", described);
			return stripCursorMarkers(input);
		}

		// Every generated name goes through this normalizer at run time, so the
		// preview must too. Non-throwing: incomplete input on each keystroke becomes
		// diagnostics instead of aborts.
		const normalized = previewGeneratedFilePath(output);
		for (const problem of normalized.problems) {
			this.diagnostics.add("error", problem, "path");
		}
		// On `output`: the normalizer collapses the line breaks that delimit an
		// inline script fence, and cannot add or remove an illegal character.
		this.reportIllegalChars(input, output);
		return normalized.path;
	}

	/**
	 * A title cycle is a formatting error, not a path error that capture-target
	 * previews may discard. Reported rather than thrown, so the row still shows
	 * the rest of the name.
	 */
	protected override rejectCircularTitle(): void {
		this.reportProblem(
			"A file name cannot contain {{title}}, because the title is derived from the file name itself - so this choice would fail at run time.",
		);
	}

	/** Answers are data to the run, so a token typed into one stays as typed here too. */
	protected override userText(text: string): string {
		return protectUserText(text);
	}

	/** Validate the finished name so illegal characters introduced by expansion are included. */
	private reportIllegalChars(input: string, name: string): void {
		// A pass that already failed said something better, and every
		// `[QuickAdd: ...]` placeholder contains a colon.
		if (this.diagnostics.hasError) return;

		// Mid-token or mid-script: until the closing `}}` or backticks are typed,
		// a colon marks the caret, not a mistake.
		if (hasUnterminatedToken(input) || hasUnterminatedInlineScriptFence(input)) {
			return;
		}

		const illegal = findIllegalFilePathChars(textOutsideScriptSpans(name));
		if (illegal.length === 0) return;

		// An existing file is never created, so Obsidian never judges its name.
		// `:` is legal on macOS/Linux, and captures into such a note work.
		if (this.existsInVault(name)) return;

		this.diagnostics.add("error", describeIllegalFilePathChars(illegal), "path");
	}

	/** Recognize existing vault targets before rejecting filename characters; tolerate partially initialized preview apps. */
	private existsInVault(name: string): boolean {
		const vault = this.app?.vault;
		// Runs outside format()'s try/catch, and a preview must never throw out of
		// a keystroke.
		if (typeof vault?.getAbstractFileByPath !== "function") return false;
		// The run looks a name up without its leading slash (normalizeMarkdownFilePath).
		const trimmed = name.trim().replace(/^\/+/, "");
		if (!trimmed) return false;

		if (trimmed.endsWith("/")) {
			return (
				vault.getAbstractFileByPath(trimmed.slice(0, -1)) instanceof TFolder
			);
		}

		if (vault.getAbstractFileByPath(trimmed) instanceof TFile) return true;
		const withExtension = vault.getAbstractFileByPath(`${trimmed}.md`);
		if (withExtension instanceof TFile) return true;
		// As classifyCaptureTargetScope and resolveCaptureTarget read it: a bare
		// name that is an existing folder with no real note beside it is a folder
		// SCOPE, and the capture picks a file inside it - nothing asks Obsidian to
		// accept this string as a name.
		return vault.getAbstractFileByPath(trimmed) instanceof TFolder;
	}

	/**
	 * A prompt header, variable name or macro name is not part of the name at
	 * run time, so a stand-in built from one that could not be part of a file
	 * name shows `neutral` instead of a character the run would never produce.
	 */
	protected standIn(value: string, neutral: string): string {
		return fileNameSafeStandIn(value, neutral);
	}

	protected suggestForValue(
		suggestedValues: string[],
		allowCustomInput = false,
		_context?: { placeholder?: string; variableKey?: string },
	) {
		// The first option, without the body preview's " (N options)" count: the
		// run splices in exactly the option that gets picked, so the count would
		// be text in a file name that no created file can have.
		return suggestedValues[0] ?? getSuggestionPreview(suggestedValues);
	}

	/** An included body is note content, as in the run, which renders it through a content formatter. */
	protected async formatIncludedTemplate(body: string, templatePath: string): Promise<string> {
		const resolved = this.replaceContentFileTokens(await this.formatTokens(body));
		this.warnIfJoinedIntoOneLine(templatePath, resolved);
		return resolved;
	}

	/** The run has no title while it names the note, and the preview invents none. */
	protected override getTitle(): string {
		const title = this.variables.get("title");
		return typeof title === "string" ? title : "";
	}

	/** Warn when a multi-line include becomes a single-line name; trailing newlines alone are harmless. */
	private warnIfJoinedIntoOneLine(templatePath: string, resolved: string): void {
		const lines = resolved.split(/\r?\n/).filter((line) => line.trim());
		if (lines.length < 2) return;
		this.warn(
			`Template "${templatePath}" is ${lines.length} lines; a file name is one line, so they are joined with spaces.`,
		);
	}
}

/** Writes answers only, so the rest of a placeholder may still be open. */
class AnswerFormatter extends FileNameDisplayFormatter {
	protected override readonly isOpen = () => true;
}
