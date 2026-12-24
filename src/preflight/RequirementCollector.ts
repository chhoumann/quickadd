import type { App } from "obsidian";
import { NAME_VALUE_REGEX } from "src/constants";
import { pathAnswerWriter } from "src/formatters/fileNameDisplayFormatter";
import { protectUserText } from "src/formatters/helpers/userText";
import { type InputToken, inputTokensIn, isMathAnswer, reusedAnswerKey, type StoredInputToken } from "src/formatters/inputTokens";
import { isPathScope, type PromptScopeKind } from "src/formatters/promptScope";
import { TokenPipeline } from "src/formatters/tokenPipeline";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import { log } from "src/logger/logManager";
import type { RunClocks } from "src/types/dateOrigin";
import type { SettingsProvider } from "src/types/pluginContext";
import type { ValueInputType } from "src/utils/valueSyntaxTypes";
import { currentSelection } from "src/utils/currentFile";
import { normalizeVaultPath } from "src/utils/pathUtils";
import { getTemplateFile } from "src/utils/templateFolderUtils";
import { hasTemplatePathSyntax } from "src/utils/templatePathSyntax";
import { answersWaitingField, type FieldRequirement } from "./fieldRequirements";
import { type InputContext, repeatRequirement, requirementFor } from "./inputRequirements";

/**
 * A mark stands in the text where the run will write something the form does not
 * have yet: `U+FDD1 <field number> U+FDD2`, without a number when no field asks
 * for it. The marks come out in the order the text reads, and a placeholder with
 * a mark inside it depends on that answer. Both characters are Unicode
 * noncharacters, reserved for internal use like the one in helpers/userText.
 */
const MARK = /\uFDD1(\d*)\uFDD2/g;
const UNKNOWN = "\uFDD1\uFDD2";
const hasMark = (text: string | undefined) => text?.includes("\uFDD1") ?? false;
const withoutMarks = (text: string) => text.replace(MARK, "");
/** Whether an answer stands in the options of a pick list, or in their labels. */
const listHoldsAnswer = (token: InputToken) =>
	token.kind === "variable" && [token.parsed.variableName, ...(token.parsed.displayValues ?? [])].some(hasMark);
/** For an error's text, which can quote part of a mark. */
const withoutPartsOfMarks = (text: string) => text.replace(/\uFDD1\d*\uFDD2?|\d*\uFDD2/g, "");

/**
 * Kinds that are no input once the run has an answer. A named VALUE, a VDATE or a
 * FILE stays listed: `getUnresolvedRequirements` leaves it out of the form, and
 * `quickadd:check` counts it among the choice's inputs.
 */
const UNLISTED_ONCE_ANSWERED: ReadonlySet<InputToken["kind"]> = new Set(["value", "math", "field"]);

export interface CollectorOptions {
	/** The run's clocks, or "unknown" while an answer the form asks for decides the day. */
	clocks?: RunClocks | "unknown";
	/** What the macro steps before this one ask for, whose answers this one reuses. */
	earlier?: ReadonlyMap<string, FieldRequirement>;
	/** Whether a macro step runs first. It can change the current note, the selection and the vault. */
	isLater?: boolean;
	/** Writes the answers given up front. The steps of a macro share one, because a date keeps the format its first {{VDATE}} gives it. */
	writeAnswer?: AnswerWriter;
}

type AnswerWriter = ReturnType<typeof pathAnswerWriter>;

/**
 * Finds what a run will ask by formatting its texts the way the run does, with a
 * field recorded wherever the run would ask. {@link TokenPipeline} decides which
 * placeholders there are and in which order they ask. This class only says which
 * field each one becomes. It runs no macro, script or inline JavaScript.
 */
export class RequirementCollector extends TokenPipeline {
	readonly requirements: Map<string, FieldRequirement>;
	/** The field ids that marks stand for, by number. */
	private readonly markedIds: string[];
	/** Each included template's result, and the depth it was read at. Without it a dense include graph fans out exponentially. */
	private readonly includes: Map<string, { depth: number; output: string }>;
	protected override readonly isOpen = hasMark;
	private readonly dayIsUnknown: boolean;
	private readonly isLater: boolean;
	/** What the run has an answer for by now: names answered up front, by an earlier step, or by a field here. */
	private readonly known: Map<string, unknown>;
	/** Writes a placeholder whose answer the run already has. */
	private readonly writeAnswer: AnswerWriter;

	constructor(
		protected override readonly app: App,
		protected override readonly plugin: SettingsProvider,
		private readonly executor?: IChoiceExecutor,
		options: CollectorOptions = {},
		includer?: RequirementCollector,
	) {
		super(app);
		this.requirements = includer?.requirements ?? new Map();
		this.markedIds = includer?.markedIds ?? [];
		this.includes = includer?.includes ?? new Map();
		this.variables = executor?.variables ?? this.variables;
		this.dayIsUnknown = options.clocks === "unknown";
		if (options.clocks !== "unknown") this.clocks = options.clocks;
		this.isLater = options.isLater ?? false;
		this.known = includer?.known ?? new Map<string, unknown>([...this.variables, ...(options.earlier ?? [])]);
		this.writeAnswer = includer?.writeAnswer ?? options.writeAnswer ?? pathAnswerWriter(app, plugin, this.variables);
	}

	/**
	 * Records what `text` asks for, given what it becomes, and returns the text with
	 * its marks. The fields it adds are listed after those of earlier texts, in the
	 * order it reads. `valueType` is the {{VALUE}} prompt's type when the placeholder
	 * sets none.
	 */
	async collect(text: string, scope: PromptScopeKind = "generic", valueType?: ValueInputType): Promise<string> {
		const listed = new Set(this.requirements.keys());
		this.defaultValueInputType = valueType;
		const output = await this.withPromptScope(scope, text, async () =>
			this.formatScalarTokens(await this.expandFor(scope, text)),
		).catch((error: unknown) => {
			if (error instanceof Error) error.message = withoutPartsOfMarks(error.message);
			throw error;
		});
		for (const [, number] of output.matchAll(MARK)) {
			const id = this.markedIds[Number(number)];
			const requirement = number ? this.requirements.get(id) : undefined;
			if (!requirement || listed.has(id)) continue;
			listed.add(id);
			this.requirements.delete(id);
			this.requirements.set(id, requirement);
		}
		return output;
	}

	/** The passes that come before the placeholders are filled, which differ by what the text becomes. */
	private async expandFor(scope: PromptScopeKind, text: string): Promise<string> {
		if (scope === "templatePath") return this.expandTemplatePath(text);
		const isCaptureText = scope === "captureText" || scope === "lineTarget";
		return this.expandCodeAndIncludes(isCaptureText ? await this.expandCaptureText(text) : text);
	}

	/** Records what a template's content asks for. A path with placeholders names no template until the run fills them in. */
	async collectTemplateBody(templatePath: string): Promise<void> {
		if (hasTemplatePathSyntax(templatePath)) {
			log.logMessage(
				`Preflight: template path "${templatePath}" uses format syntax; its body's prompts are collected at run time, not in the one-page form.`,
			);
			return;
		}
		await this.collect(await this.readTemplate(templatePath), "noteBody");
	}

	protected override async settleInput(token: StoredInputToken): Promise<string> {
		return this.record(token) ?? "";
	}

	protected override async fillInput(token: InputToken): Promise<string> {
		const id = this.record(token);
		// The marks inside it keep their place after its own.
		const inside = token.raw.match(MARK)?.join("") ?? "";
		// A placeholder around an answer the run already has is read with that answer in it.
		if (this.isAnswered(token)) {
			return this.userText(await this.writeAnswer(token.raw)) + inside;
		}
		return (id === undefined ? UNKNOWN : this.mark(id)) + inside;
	}

	private mark(id: string): string {
		if (!this.markedIds.includes(id)) this.markedIds.push(id);
		return `\uFDD1${this.markedIds.indexOf(id)}\uFDD2`;
	}

	/** The id of the field that asks for `written`, or undefined when no field does. */
	private record(written: InputToken): string | undefined {
		// The run knows this placeholder's key once the answer inside it is in, and asks then.
		if (hasMark(written.key)) return written.key.includes(UNKNOWN) ? this.listUnnamed(written) : undefined;
		if (UNLISTED_ONCE_ANSWERED.has(written.kind) && this.isAnswered(written)) return undefined;
		const dependsOnAnswer = this.dependsOnAnswer(written);
		// A blank label or default is none, but a blank list is no placeholder at all.
		const token = this.withAnswer(written, listHoldsAnswer(written) ? "…" : "");

		const id = reusedAnswerKey(token, this.known) ?? token.key;
		let requirement = this.requirements.get(id);
		if (!requirement) {
			requirement = { ...requirementFor(token, this.inputContext()), id };
			// The run asks it after the form, when what it depends on is known.
			if (dependsOnAnswer || answersWaitingField(id, this.known, this.variables)) requirement.runtimeOnly = true;
		} else if (!dependsOnAnswer && !requirement.runtimeOnly) {
			requirement = repeatRequirement(requirement, token, this.inputContext());
		}
		// One path usage disables image paste for every use of the answer.
		if (isPathScope(this.promptScope)) requirement.pathContext = true;
		this.requirements.set(id, requirement);
		// The step that asks first decides whether the form has the answer.
		this.known.set(id, this.known.get(id) ?? requirement);
		return id;
	}

	/**
	 * Lists a placeholder whose name holds what no input can say up front, such as
	 * the clipboard. `quickadd:check` then reports that the run will ask.
	 */
	private listUnnamed(written: InputToken): string {
		const token = this.withAnswer(written, "…");
		this.requirements.set(token.key, { ...requirementFor(token, this.inputContext()), runtimeOnly: true, unnamed: true });
		return token.key;
	}

	/** `token` as it reads with `answer` where its marks stand, also when its labels then no longer match its list. */
	private withAnswer(token: InputToken, answer: string): InputToken {
		return hasMark(token.raw) ? inputTokensIn(token.raw.replace(MARK, answer), token.kind, () => true)[0] : token;
	}

	/** Whether the prompt for `token`, such as its default, reads differently for different answers. The {{VALUE}}s of a text say it together. */
	private dependsOnAnswer(token: InputToken): boolean {
		if (token.kind === "value") {
			return hasMark(this.valuePromptContext?.defaultValue) || hasMark(this.valuePromptContext?.label);
		}
		if (!hasMark(token.raw)) return false;
		// One answer can hold several options, which turn a text field into a pick list.
		if (listHoldsAnswer(token)) return true;
		const promptFor = (answer: string) => JSON.stringify(requirementFor(this.withAnswer(token, answer), this.inputContext()));
		return promptFor("1") !== promptFor("2");
	}

	/** Whether the answer is there before the form opens. The form asks a named input again when it is null. */
	private isAnswered(token: InputToken): boolean {
		const key = reusedAnswerKey(token, this.known);
		const answer = key === undefined ? undefined : this.variables.get(key);
		switch (token.kind) {
			case "value":
			case "field":
				return answer !== undefined;
			case "math":
				return isMathAnswer(answer);
			default:
				return answer != null;
		}
	}

	private inputContext(): InputContext {
		return {
			app: this.app,
			multilineByDefault: this.plugin.settings.inputPrompt === "multi-line",
			activeFile: this.executor?.triggerContext?.activeFile ?? null,
			scope: this.promptScope,
			soleValue: this.promptScopeSoleValue,
			value: {
				...this.valuePromptContext,
				label: withoutMarks(this.valuePromptContext?.label ?? "") || undefined,
				defaultValue: withoutMarks(this.valuePromptContext?.defaultValue ?? "") || undefined,
				inputTypeOverride: this.valuePromptContext?.inputTypeOverride ?? this.defaultValueInputType,
			},
		};
	}

	private async readTemplate(path: string): Promise<string> {
		const file = getTemplateFile(this.app, path);
		return file ? await this.app.vault.cachedRead(file) : "";
	}

	/**
	 * The run asks for {{VALUE}} again for each included template. The form asks
	 * once, in the words of the text that includes them.
	 */
	protected override async expandTemplateIncludes(input: string): Promise<string> {
		const askedEarlier = this.requirements.has("value");
		const output = await super.expandTemplateIncludes(input);
		const asksItself = NAME_VALUE_REGEX.test(await this.replaceGlobalVarInString(output));
		if (asksItself && !askedEarlier) this.requirements.delete("value");
		return output;
	}

	/** As in the run, an included template is read by a pipeline of its own, inside this one. */
	protected override async getTemplateContent(templatePath: string): Promise<string> {
		const { visited, depth } = this.templateInclusion ?? { visited: new Set<string>(), depth: 0 };
		const path = normalizeVaultPath(templatePath);
		// Read again for a path, so that its fields are marked as part of one.
		const usage = `${isPathScope(this.promptScope) ? "path" : "content"}:${path}`;
		const known = this.includes.get(usage);
		// A template met deeper down may have been cut off by the inclusion limit.
		if (known && known.depth <= depth) return known.output;

		const body = await this.readTemplate(path);
		const clocks = this.dayIsUnknown ? "unknown" : this.clocks;
		const include = new RequirementCollector(this.app, this.plugin, this.executor, { clocks, isLater: this.isLater }, this);
		include.defaultValueInputType = this.defaultValueInputType;
		include.setTemplateInclusionState({ visited, depth: depth + 1, includer: this });
		const output = await include.withPromptScope(this.promptScope, body, () => include.formatTokens(body));
		this.includes.set(usage, { depth, output });
		return output;
	}

	/** A day the form asks for is an answer like any other. */
	protected override dateText(text: string): string {
		return this.dayIsUnknown ? UNKNOWN : text;
	}

	protected override async getSelectedText(): Promise<string> {
		return this.isLater ? UNKNOWN : currentSelection(this.app, this.executor);
	}

	/** Not read before the run: a phone asks for permission each time. */
	protected override async getClipboardContent(): Promise<string> {
		return UNKNOWN;
	}

	protected override getMacroValue(): string {
		return UNKNOWN;
	}

	/** The run draws its own. */
	protected override randomString(): string {
		return UNKNOWN;
	}

	protected override userText(text: string): string {
		return protectUserText(text);
	}

	/** The run owns authoring warnings; this reads the same texts and would repeat them. */
	protected override warn(): void {}
	protected override reportProblem(): void {}
}
