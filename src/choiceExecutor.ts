import { Notice, type App, type TFile, type WorkspaceLeaf } from "obsidian";
import { currentDispatch, enterChoice, type ChoiceChain } from "./engine/choiceChain";
import type { ChoiceRuntimePlugin } from "./types/pluginContext";
import type { FormatterExecutionRuntime } from "./formatters/formatterRuntime";
import { createFormatterExecutionRuntime } from "./engine/formatterRuntime";
import type IChoice from "./types/choices/IChoice";
import type ITemplateChoice from "./types/choices/ITemplateChoice";
import type ICaptureChoice from "./types/choices/ICaptureChoice";
import type IMacroChoice from "./types/choices/IMacroChoice";
import { TemplateChoiceEngine } from "./engine/TemplateChoiceEngine";
import { CaptureChoiceEngine } from "./engine/CaptureChoiceEngine";
import { MacroChoiceEngine } from "./engine/MacroChoiceEngine";
import type { IChoiceExecutor, RunChoiceOptions } from "./IChoiceExecutor";
import type { PromptProvider } from "./interactive/promptProvider";
import type IMultiChoice from "./types/choices/IMultiChoice";
import ChoiceSuggester from "./gui/suggesters/choiceSuggester";
import { emptyFolderNoticeText } from "./utils/choiceNotices";
import { settingsStore } from "./settingsStore";
import { runOnePagePreflight } from "./preflight/runOnePagePreflight";
import { MacroAbortError } from "./errors/MacroAbortError";
import { ChoiceAbortError } from "./errors/ChoiceAbortError";
import { UserCancelError } from "./errors/UserCancelError";
import { isCancellationError, reportError } from "./utils/errorUtils";
import { getOpenFileOriginLeaf } from "./utils/fileOpening";
import { InputPromptDraftStore } from "./utils/InputPromptDraftStore";
import type { ChoiceOutcome } from "./types/ChoiceOutcome";
import {
	getFocusedPropertyTarget,
	type FrontmatterPropertyTarget,
} from "./utils/frontmatterPropertyLinks";
import type { QuickAddTriggerContext } from "./types/QuickAddTriggerContext";
import type { CallerDay, RunClocks } from "./types/dateOrigin";
import { childChoicesOf } from "./utils/choiceUtils";
import { QA_INTERNAL_DATE_ORIGIN, VALUE_SYNTAX } from "./constants";
import VDateInputPrompt from "./gui/VDateInputPrompt/VDateInputPrompt";
import {
	planDateOrigin,
	dateFromStoredValue,
	dateOriginInput,
} from "./utils/resolveDateOrigin";
import { log } from "./logger/logManager";
import type { ICommand } from "./types/macros/commands";
import type { LoadedUserScript } from "./utils/userScript";
import { withPreparedChoiceInputs, clearPreparedChoiceInputs, createPreparedChoiceInputState } from "./preflight/preparedChoiceInputs";
import { isTemplateChoice } from "./types/choices/choiceGuards";
import { shouldRunTemplateNoteDiscovery } from "./utils/templateNoteDiscoveryEligibility";

/**
 * Only an involuntary abort (e.g. a non-interactive prompt guard) says why. A
 * dismissal keeps its stable "cancelled by user" text and leaks no internals.
 */
function cancelledOutcome(abort: MacroAbortError): ChoiceOutcome {
	return abort instanceof UserCancelError
		? { status: "cancelled", cancelKind: "user" }
		: { status: "cancelled", cancelKind: "aborted", reason: abort.message };
}

export class ChoiceExecutor implements IChoiceExecutor {
	public variables: Map<string, unknown> = new Map<string, LoadedUserScript>();
	public readonly preparedInputs = createPreparedChoiceInputState();
	public interactive = true;
	public promptProvider?: PromptProvider;
	public readonly preloadedUserScripts = new Map<string, LoadedUserScript>();
	public focusedProperty: FrontmatterPropertyTarget | null = null;
	public triggerContext: QuickAddTriggerContext | null = null;
	public clocks?: RunClocks;
	public callerDay?: CallerDay;
	private pendingAbort: MacroAbortError | null = null;
	private pendingResult: ChoiceOutcome | null = null;
	private executionDepth = 0;
	/**
	 * Ancestry of a run started without one: the dispatching run's chain when
	 * this executor was built inside a command dispatch, otherwise empty.
	 */
	private readonly dispatchAncestry: ChoiceChain;
	private macroOnePageInput: IChoice["onePageInput"];
	private focusedPropertyOverride: FrontmatterPropertyTarget | null | undefined;
	private triggerContextOverride: QuickAddTriggerContext | null | undefined;

	private readonly formatterRuntime: FormatterExecutionRuntime;

	constructor(private app: App, private plugin: ChoiceRuntimePlugin) {
		this.formatterRuntime = createFormatterExecutionRuntime(app, plugin);
		const dispatch = currentDispatch();
		this.dispatchAncestry = dispatch.chain;
		if (dispatch.currentNote !== undefined) this.setCurrentFile(dispatch.currentNote);
	}

	signalAbort(error: MacroAbortError) {
		this.pendingAbort = error;
	}

	consumeAbortSignal(): MacroAbortError | null {
		const abort = this.pendingAbort;
		this.pendingAbort = null;
		return abort ?? null;
	}

	recordExecutionResult(result: ChoiceOutcome) {
		this.pendingResult = result;
	}

	/**
	 * Names the run's current note up front (the CLI's `current=`). The live
	 * context is set too, so the input collection that runs before execute()
	 * (`quickadd:check`, a non-interactive run) reads the same note. The note
	 * applies to the next outermost run only.
	 */
	setCurrentFile(file: TFile | null): void {
		this.triggerContext = { activeFile: file, named: true };
		this.triggerContextOverride = this.triggerContext;
	}

	/** Returns the enclosing choice's clocks for {@link endExecutionContext} to restore. */
	private beginExecutionContext(): RunClocks | undefined {
		const enclosingClocks = this.clocks;
		if (this.executionDepth === 0) {
			this.focusedProperty =
				this.focusedPropertyOverride !== undefined
					? this.focusedPropertyOverride
					: getFocusedPropertyTarget(this.app);
			// Snapshot the trigger-time editor context at the outermost boundary, so
			// nested runs keep the original trigger note for `|default-from:active`.
			// The active leaf is unchanged by the launching modal.
			this.triggerContext =
				this.triggerContextOverride !== undefined
					? this.triggerContextOverride
					: { activeFile: this.app.workspace.getActiveFile() };
			this.clocks = { now: new Date() };
		}
		this.executionDepth++;
		return enclosingClocks;
	}

	private endExecutionContext(enclosingClocks: RunClocks | undefined): void {
		this.executionDepth = Math.max(0, this.executionDepth - 1);
		if (this.executionDepth > 0) {
			// A choice's Which day covers the choice and what it runs, not the steps after it.
			this.clocks = enclosingClocks;
		} else {
			this.focusedProperty = null;
			this.triggerContext = null;
			// A note named with setCurrentFile belongs to the run it was named for,
			// not to a later run on this executor (a script that kept its quickAddApi).
			this.triggerContextOverride = undefined;
			this.clocks = undefined;
			this.callerDay = undefined;
			// Preloaded modules are scoped to one outermost run, so a later trigger
			// never consumes a module loaded before the user's latest edits. Cleared at
			// the end so the CLI's collect-then-execute handoff still works.
			this.preloadedUserScripts.clear();
			clearPreparedChoiceInputs(this);
		}
	}

	async runChoice<T>(
		choice: IChoice,
		work: (chain: ChoiceChain) => Promise<T>,
		options: RunChoiceOptions = {},
	): Promise<T> {
		this.pendingAbort = null;
		if (
			options.triggerContext !== undefined &&
			this.executionDepth === 0 &&
			this.triggerContextOverride === undefined
		) {
			this.triggerContextOverride = options.triggerContext;
		}
		const enclosingClocks = this.beginExecutionContext();
		const promptDraftStore = InputPromptDraftStore.getInstance();
		const draftScope = promptDraftStore.beginExecutionScope();
		try {
			// Inside the envelope, so a self-call caught here still ends the run and
			// clears a note named for it.
			const chain = enterChoice(choice, options.ancestry ?? this.dispatchAncestry);
			await this.runOnePagePreflightIfEnabled(choice);
			return await withPreparedChoiceInputs(this, choice.id, async () => {
				await this.applyDateOrigin(choice);
				const result = await work(chain);
				if (this.pendingAbort) {
					promptDraftStore.rollbackExecutionScope(draftScope);
				} else {
					promptDraftStore.commitExecutionScope(draftScope);
				}
				return result;
			});
		} catch (error) {
			promptDraftStore.rollbackExecutionScope(draftScope);
			throw error;
		} finally {
			this.endExecutionContext(enclosingClocks);
		}
	}

	async execute(
		choice: IChoice,
		ancestry: ChoiceChain = this.dispatchAncestry,
	): Promise<void> {
		// Snapshot and restore pendingResult so a nested choice's result never
		// leaks into an enclosing executeWithOutcome().
		const savedResult = this.pendingResult;
		const originLeaf = getOpenFileOriginLeaf(this.app);
		try {
			await this.runChoice(
				choice,
				(chain) => this.runEngine(choice, originLeaf, chain),
				{ ancestry },
			);
		} finally {
			this.pendingResult = savedResult;
		}
	}

	private async runEngine(
		choice: IChoice,
		originLeaf: WorkspaceLeaf | null,
		chain: ChoiceChain,
	): Promise<void> {
		const { app, plugin, formatterRuntime } = this;
		switch (choice.type) {
			case "Template":
				await new TemplateChoiceEngine(app, plugin, formatterRuntime, choice, this, originLeaf, chain).run();
				break;
			case "Capture":
				await new CaptureChoiceEngine(app, plugin, formatterRuntime, choice, this, originLeaf, chain).run();
				break;
			case "Macro":
				await this.runMacro(choice, originLeaf, chain);
				break;
			case "Multi":
				await this.pickFromFolder(choice, chain);
				break;
		}
	}

	async executeWithFocusedProperty(
		choice: IChoice,
		focusedProperty: FrontmatterPropertyTarget | null,
		triggerContext?: QuickAddTriggerContext | null,
		ancestry?: ChoiceChain,
	): Promise<void> {
		const previousFocusedOverride = this.focusedPropertyOverride;
		this.focusedPropertyOverride = focusedProperty;
		// `triggerContext` is `undefined` only when the caller didn't capture one;
		// leave the override unset so the executor reads it live. A captured value
		// (including `null` for "no active note at trigger time") IS injected.
		// Not restored afterwards: only an outermost run reads it, and its end
		// clears it.
		this.triggerContextOverride = triggerContext;
		try {
			await this.execute(choice, ancestry);
		} finally {
			this.focusedPropertyOverride = previousFocusedOverride;
		}
	}

	/**
	 * Nesting-safe: Template/Capture never run nested choices through this
	 * executor. An engine that finished without recording success or aborting
	 * swallowed a failure, which reports as `error`.
	 */
	async executeWithOutcome(
		choice: ITemplateChoice | ICaptureChoice,
	): Promise<ChoiceOutcome> {
		this.pendingResult = null;
		const originLeaf = getOpenFileOriginLeaf(this.app);
		try {
			await this.runChoice(choice, (chain) => this.runEngine(choice, originLeaf, chain));
		} catch (error) {
			if (error instanceof MacroAbortError) return cancelledOutcome(error);
			reportError(error, "Error executing choice from URI");
			return {
				status: "error",
				reason: error instanceof Error ? error.message : String(error),
			};
		}

		const abort = this.consumeAbortSignal();
		if (abort) return cancelledOutcome(abort);

		const result = this.pendingResult;
		this.pendingResult = null;
		// No success recorded and no abort => the engine swallowed a failure.
		return result ?? { status: "error" };
	}

	private async applyDateOrigin(choice: IChoice): Promise<void> {
		// A folder has no Which day, so the caller's day waits for the picked choice.
		if (choice.type === "Multi") return;
		if (
			isTemplateChoice(choice) &&
			shouldRunTemplateNoteDiscovery(
				choice,
				choice.fileNameFormat.enabled ? choice.fileNameFormat.format : VALUE_SYNTAX,
				this.variables.get("value"),
			)
		) {
			// The note picker needs no date, and opening an existing note uses none,
			// so TemplateChoiceEngine resolves it after the picker.
			return;
		}
		await this.resolveDateOrigin(choice);
	}

	async resolveDateOrigin(choice: IChoice): Promise<void> {
		const { setting, clocks } = dateOriginInput(choice, this);
		// The caller's day answers this choice's Which day, not the ones it runs.
		this.callerDay = undefined;
		const reservedSeed =
			setting?.kind === "ask"
				? this.variables.get(QA_INTERNAL_DATE_ORIGIN)
				: undefined;
		// One answer per ask, so a later ask in the run still prompts.
		if (setting?.kind === "ask") this.variables.delete(QA_INTERNAL_DATE_ORIGIN);
		const plan = planDateOrigin({
			setting,
			clocks,
			variables: this.variables,
			reservedSeed,
		});

		if (plan.status === "inherit") {
			this.clocks = clocks;
			return;
		}

		if (plan.status === "error") {
			log.logError(plan.message);
			throw new ChoiceAbortError(plan.message);
		}

		if (plan.status === "set") {
			this.clocks = {
				now: this.clocks?.now ?? new Date(),
				date: plan.date,
			};
			return;
		}

		if (this.interactive === false && !this.promptProvider) {
			throw new ChoiceAbortError(
				`"${choice.name}" needs a date. Re-run with date= or the ui flag.`,
			);
		}

		const header = `Date for ${choice.name}`;
		try {
			const raw = this.promptProvider
				? await this.promptProvider.datePrompt(header, {
						defaultValue: plan.defaultValue,
						dateFormat: "YYYY-MM-DD",
					})
				: await VDateInputPrompt.Prompt(
						this.app,
						header,
						undefined,
						plan.defaultValue,
						"YYYY-MM-DD",
					);
			const date = dateFromStoredValue(raw);
			if (!date) {
				throw new ChoiceAbortError("Could not parse the date origin.");
			}
			this.clocks = {
				now: this.clocks?.now ?? new Date(),
				date,
			};
		} catch (error) {
			if (isCancellationError(error)) {
				throw new UserCancelError("Date origin cancelled by user");
			}
			throw error;
		}
	}

	async prepareMacroInputs(choice: IMacroChoice, commands: ICommand[]): Promise<void> {
		if (commands.length === 0) return;
		const remainingChoice: IMacroChoice = {
			...choice,
			macro: { ...choice.macro, commands },
		};
		await this.runOnePagePreflightIfEnabled(remainingChoice);
	}

	private async runOnePagePreflightIfEnabled(choice: IChoice): Promise<void> {
		if (choice.type !== "Template" && choice.type !== "Capture" && choice.type !== "Macro") return;
		// A remote run has no in-app fallback, so it collects declared inputs up
		// front regardless of the one-page setting.
		const byDefault = settingsStore.getState().onePageInputEnabled || this.promptProvider != null;
		const setting = choice.onePageInput ?? this.macroOnePageInput;
		if (setting === "never" || (setting !== "always" && !byDefault)) return;

		try {
			await runOnePagePreflight(this.app, this.plugin, this, choice);
		} catch (error) {
			if (isCancellationError(error)) throw new UserCancelError("One-page input cancelled by user");
			throw error;
		}
	}

	private async runMacro(choice: IMacroChoice, originLeaf: WorkspaceLeaf | null, chain: ChoiceChain): Promise<void> {
		const engine = new MacroChoiceEngine(this.app, this.plugin, this.formatterRuntime, choice, this, this.variables, {
			preloadedUserScripts: this.preloadedUserScripts,
			originLeaf,
			chain,
		});
		// The macro's one-page setting is the default of the choices it runs.
		const enclosingOnePageInput = this.macroOnePageInput;
		this.macroOnePageInput = choice.onePageInput ?? enclosingOnePageInput;
		try {
			await engine.run();
		} finally {
			this.macroOnePageInput = enclosingOnePageInput;
		}
	}

	private async pickFromFolder(folder: IMultiChoice, chain: ChoiceChain): Promise<void> {
		// Read through the accessor, not `.length`: a non-array such as `{}` has an
		// undefined length and would slip past a bare `=== 0` check.
		const children = childChoicesOf(folder);

		// Nobody in front of the Obsidian window could answer the folder picker, so
		// refuse. Signalled rather than thrown so the CLI serializes the same
		// aborted frame as the engine guards.
		if (this.promptProvider || this.interactive === false) {
			// The remedy differs per arm: a remote session has no ui flag to offer.
			const remedy = this.promptProvider
				? "Run one of its choices directly."
				: "Run one of its choices directly, or re-run with the ui flag.";
			this.signalAbort(
				new ChoiceAbortError(
					children.length === 0
						? emptyFolderNoticeText(folder)
						: `"${folder.name}" is a folder of choices, and picking from it needs someone at the window. ${remedy}`,
				),
			);
			return;
		}

		// An empty folder would open a dead picker that reads as a broken command.
		if (children.length === 0) {
			new Notice(emptyFolderNoticeText(folder));
			return;
		}

		// Settles when the picked leaf finishes or fails, or when the picker is
		// dismissed, so a macro's later steps run after the picked child and a
		// dismissal cancels the run.
		await new Promise<void>((resolve, reject) => {
			ChoiceSuggester.Open(this.plugin, children, {
				choiceExecutor: this,
				focusedProperty: this.focusedProperty,
				triggerContext: this.triggerContext,
				// Falls back to the folder name, matching the picker drill-down.
				placeholder: folder.placeholder?.trim() || folder.name,
				ancestry: chain,
				completion: (error) =>
					error === undefined ? resolve() : reject(error),
			});
		});
	}
}
