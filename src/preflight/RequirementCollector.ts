import type { App } from "obsidian";
import { NAME_VALUE_REGEX } from "src/constants";
import { answerWriter } from "src/formatters/fileNameDisplayFormatter";
import { protectUserText } from "src/formatters/helpers/userText";
import { type InputToken, isMathAnswer, reusedAnswerKey, type StoredInputToken } from "src/formatters/inputTokens";
import { isPathScope, type PromptScopeKind, writesVaultPath } from "src/formatters/promptScope";
import { IncludeOutput, type TokenPlace, TokenPipeline } from "src/formatters/tokenPipeline";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import { log } from "src/logger/logManager";
import type { RunClocks } from "src/types/dateOrigin";
import type { SettingsProvider } from "src/types/pluginContext";
import type { ValueInputType } from "src/utils/valueSyntaxTypes";
import { currentSelection } from "src/utils/currentFile";
import { fieldLinks } from "src/utils/fieldSuggestions";
import { normalizeVaultPath } from "src/utils/pathUtils";
import { getTemplateFile } from "src/utils/templateFolderUtils";
import { hasTemplatePathSyntax } from "src/utils/templatePathSyntax";
import { AnswerMarks, hasMark, placesOf, UNKNOWN, withAnswer, withoutMarks, withoutPartsOfMarks, withoutPlaces } from "./answerMarks";
import { answersWaitingField, type FieldRequirement } from "./fieldRequirements";
import { type InputContext, repeatRequirement, requirementFor } from "./inputRequirements";

/** Whether an answer stands in the options of a pick list, or in their labels. */
const listHoldsAnswer = (token: InputToken) =>
	token.kind === "variable" && [token.parsed.variableName, ...(token.parsed.displayValues ?? [])].some(hasMark);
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

type AnswerWriter = ReturnType<typeof answerWriter>;

/**
 * Finds what a run will ask by formatting its texts the way the run does, with a
 * field recorded wherever the run would ask. {@link TokenPipeline} decides which
 * placeholders there are and in which order they ask. This class only says which
 * field each one becomes. It runs no macro, script or inline JavaScript.
 */
export class RequirementCollector extends TokenPipeline {
	readonly requirements: Map<string, FieldRequirement>;
	private readonly marks: AnswerMarks;
	/** The later placeholders that share the answer of a field with `dependsOn`, by its id. */
	private readonly reuses: Map<string, InputToken[]>;
	/** Each included template's result, and the depth it was read at. Without it a dense include graph fans out exponentially. */
	private readonly includes: Map<string, IncludeOutput>;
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
		this.marks = includer?.marks ?? new AnswerMarks();
		this.reuses = includer?.reuses ?? new Map();
		this.includes = includer?.includes ?? new Map();
		this.variables = executor?.variables ?? this.variables;
		this.dayIsUnknown = options.clocks === "unknown";
		if (options.clocks !== "unknown") this.clocks = options.clocks;
		this.isLater = options.isLater ?? false;
		this.known = includer?.known ?? new Map<string, unknown>([...this.variables, ...(options.earlier ?? [])]);
		this.writeAnswer = includer?.writeAnswer ?? options.writeAnswer ?? answerWriter(app, plugin, this.variables);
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
		for (const id of this.marks.idsIn(output)) {
			const requirement = this.requirements.get(id);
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
		return this.record(withoutPlaces(token)) ?? "";
	}

	protected override async fillInput(found: InputToken, { before }: TokenPlace): Promise<string> {
		const inside = placesOf(found.raw);
		const token = withoutPlaces(found);
		const id = this.record(token);
		// A placeholder around an answer the run already has is read with that answer in it.
		if (this.isAnswered(token)) {
			return this.userText(await this.writeAnswer(token.raw, writesVaultPath(this.promptScope, before))) + inside;
		}
		if (id === undefined) return UNKNOWN + inside;
		// A field comes before the ones inside it, unless it cannot be answered without them.
		const mark = this.marks.markFor(id, token);
		const whole = token.raw.includes(UNKNOWN) ? mark + UNKNOWN : mark;
		return this.requirements.get(id)?.dependsOn ? inside + whole : whole + inside;
	}

	/** The id of the field that asks for `written`, or undefined when no field does. */
	private record(written: InputToken): string | undefined {
		if (UNLISTED_ONCE_ANSWERED.has(written.kind) && this.isAnswered(written)) return undefined;
		const dependsOnAnswer = this.dependsOnAnswer(written);
		if (dependsOnAnswer && (written.kind === "file" || written.kind === "field") && !written.raw.includes(UNKNOWN)) {
			return this.recordDependent(written);
		}
		// The run knows this placeholder's key once the answer inside it is in, and asks then.
		if (hasMark(written.key)) return written.key.includes(UNKNOWN) ? this.listUnnamed(written) : undefined;
		// A blank label or default is none, but a blank list is no placeholder at all.
		const token = withAnswer(written, listHoldsAnswer(written) ? "…" : "");

		const id = reusedAnswerKey(token, this.known) ?? token.key;
		const known = this.requirements.get(id);
		// The run asks a prompt that depends on an answer after the form, when the answer is known.
		if (!known) return this.list({ ...requirementFor(token, this.inputContext()), id, ...(dependsOnAnswer ? { runtimeOnly: true } : {}) });
		if (dependsOnAnswer || known.runtimeOnly) return this.list(known);
		this.reuses.get(id)?.push(token);
		return this.list(repeatRequirement(known, token, this.inputContext()));
	}

	private list(requirement: FieldRequirement): string {
		const { id } = requirement;
		if (!this.requirements.has(id) && answersWaitingField(id, this.known, this.variables)) requirement.runtimeOnly = true;
		// One path usage disables image paste for every use of the answer.
		if (isPathScope(this.promptScope)) requirement.pathContext = true;
		this.requirements.set(id, requirement);
		// The step that asks first decides whether the form has the answer.
		this.known.set(id, this.known.get(id) ?? requirement);
		return id;
	}

	/** Lists a picker that offers something else for each answer inside its placeholder. */
	private recordDependent(written: InputToken): string {
		// Until the answers are in, the placeholder itself is what tells one picker from another.
		const id = reusedAnswerKey(written, this.known) ?? this.marks.asWritten(written.key);
		const context = this.inputContext();
		const token = withAnswer(written, "…");
		const known = this.requirements.get(id);
		if (known) {
			this.reuses.get(id)?.push(token);
			return this.list(known.dependsOn ? repeatRequirement(known, token, context) : known);
		}

		const reuses: InputToken[] = [];
		this.reuses.set(id, reuses);
		return this.list({
			...requirementFor(token, context),
			id,
			unnamed: hasMark(written.key) || undefined,
			dependsOn: {
				ids: this.marks.idsBehind(written.raw),
				resolve: (answers) => this.resolve(written, reuses, context, answers),
			},
		});
	}

	/** The first placeholder asks. The others only say whether its answer can be empty, custom or several. */
	private async resolve(
		written: InputToken,
		reuses: readonly InputToken[],
		context: InputContext,
		answers: Map<string, unknown>,
	): Promise<FieldRequirement | undefined> {
		const write = answerWriter(this.app, this.plugin, answers);
		// A {{VALUE:day}} is written in the format of the {{VDATE:day}} that asks for it, so that one is written first.
		for (const id of this.marks.idsBehind(written.raw)) {
			const date = [this.requirements.get(id), this.known.get(id) as FieldRequirement].find((asked) => asked?.type === "date");
			if (date && answers.has(id)) await write(`{{VDATE:${id},${date.reuseFormat ?? date.dateFormat}}}`, true);
		}
		const token = await this.marks.read(written, answers, write);
		if (!token) return undefined;
		const field = reuses.reduce((merged, reuse) => repeatRequirement(merged, reuse, context), requirementFor(token, context));
		return field.picksLink && token.kind === "field"
			? { ...field, options: await fieldLinks(this.app, token.specifier, context.activeFile) }
			: field;
	}

	/**
	 * Lists a placeholder whose name holds what no input can say up front, such as
	 * the clipboard. `quickadd:check` then reports that the run will ask.
	 */
	private listUnnamed(written: InputToken): string {
		const token = withAnswer(written, "…");
		this.requirements.set(token.key, { ...requirementFor(token, this.inputContext()), runtimeOnly: true, unnamed: true });
		return token.key;
	}

	/** Whether the prompt for `token`, such as its default, reads differently for different answers. The {{VALUE}}s of a text say it together. */
	private dependsOnAnswer(token: InputToken): boolean {
		if (token.kind === "value") {
			return hasMark(this.valuePromptContext?.defaultValue) || hasMark(this.valuePromptContext?.label);
		}
		if (!hasMark(token.raw)) return false;
		// One answer can hold several options, which turn a text field into a pick list.
		if (listHoldsAnswer(token)) return true;
		const promptFor = (answer: string) => JSON.stringify(requirementFor(withAnswer(token, answer), this.inputContext()));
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
		const inclusion = (this.templateInclusion ??= { visited: new Set<string>(), reached: new Set<string>() });
		const path = normalizeVaultPath(templatePath);
		// Read again for a path, so that its fields are marked as part of one.
		const usage = `${isPathScope(this.promptScope) ? "path" : "content"}:${path}`;
		const known = this.includes.get(usage)?.reuseIn(inclusion);
		if (known !== undefined) return known;

		const body = await this.readTemplate(path);
		const clocks = this.dayIsUnknown ? "unknown" : this.clocks;
		const include = new RequirementCollector(this.app, this.plugin, this.executor, { clocks, isLater: this.isLater }, this);
		include.defaultValueInputType = this.defaultValueInputType;
		const result = await IncludeOutput.record(inclusion, () => {
			include.setTemplateInclusionState({ ...inclusion, includer: this });
			return include.withPromptScope(this.promptScope, body, () => include.formatTokens(body));
		});
		this.includes.set(usage, result);
		return result.output;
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
