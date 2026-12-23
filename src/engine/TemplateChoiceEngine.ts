import { appendLinkDestinationError, insertChoiceFileLink, copyChoiceFileLink, openChoiceFile } from "./choiceFileActions";
import type { App, WorkspaceLeaf } from "obsidian";
import { Notice, TFile } from "obsidian";
import invariant from "src/utils/invariant";
import { VALUE_SYNTAX } from "../constants";
import { isMarkdownTemplatePath } from "./applyTemplateToActiveNote";
import GenericSuggester from "../gui/GenericSuggester/genericSuggester";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { log } from "../logger/logManager";
import type { ChoiceRuntimePlugin } from "../types/pluginContext";
import type { FormatterExecutionRuntime } from "../formatters/formatterRuntime";
import {
	getFileExistsMode,
	getExistingNoteAction,
	type TemplateExistingNoteAction,
	getPromptModes,
	resolveCreateNewCollisionFilePath,
	type FileExistsModeId,
} from "../template/fileExistsPolicy";
import { promptForTemplateNoteDiscovery } from "./promptForTemplateNoteDiscovery";
import { resolveTemplateNoteSelection } from "src/utils/templateNoteDiscovery";
import { shouldRunTemplateNoteDiscovery } from "src/utils/templateNoteDiscoveryEligibility";
import { getPreparedTemplateNoteSelection } from "src/preflight/preparedChoiceInputs";
import type ITemplateChoice from "../types/choices/ITemplateChoice";
import type { ChoiceEffect } from "../types/ChoiceOutcome";
import { routePrompt } from "../interactive/routePrompt";
import { promptEngineChoice } from "../interactive/engineChoice";
import {
	normalizeAppendLinkOptions,
} from "../types/linkPlacement";
import { getAllFolderPathsInVault } from "../utils/vaultQueries";
import { jumpToNextTemplaterCursorIfPossible } from "../utils/templaterIntegration";
import { getMarkdownEditorViewForFile } from "../utils/editorInsertion";
import { currentFile } from "../utils/currentFile";
import { reportError } from "../utils/errorUtils";
import {
	ChoiceOutcomeRecorder,
	failureReason,
} from "./choiceOutcomeRecorder";
import {
	orderFolderPathsByConfiguredRoots,
	sortFolderPathsByTree,
} from "../utils/folder-sorting";
import { normalizeGeneratedFilePath } from "../utils/generatedFilePath";
import { InputPromptDraftStore } from "../utils/InputPromptDraftStore";
import { TemplateEngine } from "./TemplateEngine";
import { TemplateInsertEngine } from "./TemplateInsertEngine";
import type { ChoiceChain } from "./choiceChain";
import { MacroAbortError } from "../errors/MacroAbortError";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { handleMacroAbort } from "../utils/macroAbortHandler";
import { parentFolderPath } from "../utils/pathUtils";
import { type EditorTextMutationObserver, mapEditorCursorPlacement } from "../utils/editorCursorPlacement";
import type { LinkToCurrentFileBehavior } from "../formatters/formatter";
import { getTemplateFile } from "../utils/templateFolderUtils";
import { deriveFolderMode, type FolderMode } from "../utils/folderMode";
import { canonicalFolderPath, chooseFolder } from "./folderSelection";

type NormalizedAppendLinkOptions = ReturnType<typeof normalizeAppendLinkOptions>;

/** The note a run created, changed or kept. */
interface WrittenNote {
	file: TFile;
	effect: ChoiceEffect;
	opens: boolean;
	/** Said when nothing else shows the note. */
	quietNotice?: string;
}

/** A link that may be skipped lets current-note tokens be empty too. */
function linkBehavior(options: NormalizedAppendLinkOptions): LinkToCurrentFileBehavior {
	return options.enabled && !options.requireActiveFile ? "optional" : "required";
}

export class TemplateChoiceEngine extends TemplateEngine {
	public choice: ITemplateChoice;
	private readonly choiceExecutor: IChoiceExecutor;
	private readonly outcome: ChoiceOutcomeRecorder;

	constructor(
		app: App,
		plugin: ChoiceRuntimePlugin,
		runtime: FormatterExecutionRuntime,
		choice: ITemplateChoice,
		choiceExecutor: IChoiceExecutor,
		private readonly originLeaf: WorkspaceLeaf | null = null,
		private readonly chain: ChoiceChain = [choice],
	) {
		super(app, plugin, runtime, choiceExecutor);
		this.choiceExecutor = choiceExecutor;
		this.outcome = new ChoiceOutcomeRecorder(choiceExecutor);
		this.choice = choice;
		this.formatter.setPromptRunContext({
			draftScopeId: choice.id,
			choiceName: choice.name,
		});
		this.formatter.choiceChain = chain;
	}

	public async run(): Promise<void> {
		this.cursorPlacement = null;
		let restoreValue: (() => void) | null = null;

		try {
			invariant(
				this.choice.templatePath,
				`Invalid template path for ${this.choice.name}. Template path is empty.`,
			);
			const linkOptions = normalizeAppendLinkOptions(this.choice.appendLink);
			this.setLinkToCurrentFileBehavior(linkBehavior(linkOptions));

			const format = this.choice.fileNameFormat.enabled ? this.choice.fileNameFormat.format : VALUE_SYNTAX;
			const discovered = await this.discoverNote(format);
			if (discovered?.kind === "open") {
				await this.openNote(discovered.file, { forceFocus: true });
				this.outcome.success(discovered.file, "unchanged");
				return;
			}
			if (discovered) {
				restoreValue = this.setTemporaryValueVariable(
					discovered.kind === "update" ? discovered.file.basename : discovered.title,
				);
				await this.choiceExecutor.resolveDateOrigin?.(this.choice);
			}

			const linkDestinationError = appendLinkDestinationError(this.app, linkOptions);
			if (linkDestinationError) {
				this.outcome.fail(linkDestinationError);
				return;
			}

			// Open-only discovery returns before evaluating the template source.
			const templatePath = await this.resolveTemplateSourcePath(this.choice.templatePath);
			const written = discovered?.kind === "update"
				? await this.updateDiscoveredNote(discovered.file, discovered.mode, templatePath, linkOptions)
				: await this.writeNote(
						await this.resolveNewNotePath({
							templatePath,
							format,
							discoveryVaultRelativePath: discovered?.vaultRelativePath ?? null,
						}),
						templatePath,
						linkOptions,
					);
			if (written) await this.finishRun(written, linkOptions);
		} catch (err) {
			if (
				handleMacroAbort(err, {
					logPrefix: "Template execution aborted",
					noticePrefix: "Template execution aborted",
					defaultReason: "Template execution aborted",
				})
			) {
				this.choiceExecutor.signalAbort?.(err);
				return;
			}
			InputPromptDraftStore.getInstance().markExecutionScopeFailed();
			// Record before reporting so the notice and the caller's reason agree.
			this.outcome.failure(failureReason(err));
			reportError(err, `Error running template choice "${this.choice.name}"`);
		} finally {
			restoreValue?.();
		}
	}

	/** What to do with the note or title picked in the search, or null when the choice does not search first. */
	private async discoverNote(format: string): Promise<
		| { kind: "open"; file: TFile }
		| { kind: "update"; file: TFile; mode: Exclude<TemplateExistingNoteAction, "open"> }
		| { kind: "create"; title: string; vaultRelativePath?: string }
		| null
	> {
		const { app, choice, choiceExecutor } = this;
		if (!shouldRunTemplateNoteDiscovery(choice, format, choiceExecutor.variables.get("value"))) return null;
		const prepared = getPreparedTemplateNoteSelection(choiceExecutor, choice.id);
		const note = prepared
			? resolveTemplateNoteSelection(app, prepared)
			: await promptForTemplateNoteDiscovery(app, choice, choiceExecutor);
		if (note.kind === "create") return note;
		const action = getExistingNoteAction(choice.existingNoteAction);
		return action === "open"
			? { kind: "open", file: note.file }
			: { kind: "update", file: note.file, mode: action };
	}

	/** Null when it failed, with the outcome recorded. */
	private async updateDiscoveredNote(
		file: TFile,
		mode: Exclude<TemplateExistingNoteAction, "open">,
		templatePath: string,
		linkOptions: NormalizedAppendLinkOptions,
	): Promise<WrittenNote | null> {
		if (getTemplateFile(this.app, templatePath)?.path === file.path) {
			throw new ChoiceAbortError("Cannot apply a template to its own template source.");
		}
		if (!isMarkdownTemplatePath(templatePath)) {
			throw new ChoiceAbortError("Only Markdown templates can be applied to a selected note.");
		}
		const updated = await this.applyExistingFileUpdate(mode, file, templatePath, linkOptions);
		if (!updated) return this.failWrite(`Could not apply template to '${file.path}'.`);
		return { file: updated, effect: "changed", opens: this.choice.openFile };
	}

	/** Creates the note, or does what the choice says when it exists. Null when it failed, with the outcome recorded. */
	private async writeNote(
		path: string,
		templatePath: string,
		linkOptions: NormalizedAppendLinkOptions,
	): Promise<WrittenNote | null> {
		const { openFile } = this.choice;
		if (!(await this.app.vault.adapter.exists(path))) {
			const file = await this.createFileWithTemplate(path, templatePath);
			if (!file) return this.failWrite(`Could not create file '${path}'.`);
			return { file, effect: "created", opens: openFile, quietNotice: `Created '${file.basename}'.` };
		}

		const mode = getFileExistsMode(await this.getSelectedFileExistsMode());
		if (mode.resolutionKind === "createNew") {
			const nextPath = await resolveCreateNewCollisionFilePath(path, mode.id, (candidate) =>
				this.app.vault.adapter.exists(candidate),
			);
			const file = await this.createFileWithTemplate(nextPath, templatePath);
			if (!file) return this.failWrite();
			// A collision forced a different name. If the file won't be opened,
			// the user otherwise gets no signal which name was actually used and
			// may re-run, accumulating "Plan (1)", "Plan (2)", … clutter.
			if (nextPath !== path && !openFile) new Notice(`Created '${file.basename}'.`);
			return { file, effect: "created", opens: openFile };
		}

		const existing = this.findExistingFile(path);
		if (!existing || !["md", "canvas", "base"].includes(existing.extension)) {
			this.outcome.fail(
				`'${path}' already exists but could not be resolved as a markdown, canvas, or base file.`,
			);
			return null;
		}
		if (mode.resolutionKind === "reuseExisting") {
			return {
				file: existing,
				effect: "unchanged",
				opens: mode.opensExistingFile,
				quietNotice: `'${existing.basename}' already exists.`,
			};
		}
		const updated = await this.applyExistingFileUpdate(mode.id, existing, templatePath, linkOptions);
		if (!updated) return this.failWrite();
		// `changed` can over-report identical bytes, the harmless direction.
		return { file: updated, effect: "changed", opens: openFile };
	}

	/** Records a failure the write helper has already shown, so it is not shown twice. */
	private failWrite(fallback = "Could not write the note."): null {
		this.outcome.fail(this.lastTemplateFileFailure ?? fallback, "none");
		return null;
	}

	/** Everything after the note is written: outcome, links, opening it and placing the cursor. */
	private async finishRun(
		{ file, effect, opens, quietNotice }: WrittenNote,
		linkOptions: NormalizedAppendLinkOptions,
	): Promise<void> {
		// The commit point. Record success before the append-link and open-file steps,
		// so a later failure cannot make automation callers retry and duplicate the
		// Template side effect.
		this.outcome.success(file, effect);
		const cursorBeforeLink = this.cursorPlacement;
		const { copyLinkToClipboard } = this.choice;

		if (linkOptions.enabled) await this.insertLink(file, linkOptions);
		if (copyLinkToClipboard) await copyChoiceFileLink(file);
		if (opens) await this.openNote(file);

		if (opens || (this.cursorPlacement && getMarkdownEditorViewForFile(this.app, file))) {
			if (!this.templaterCursorHandled && !(await jumpToNextTemplaterCursorIfPossible(this.app, file))) {
				this.placeCursor(file, cursorBeforeLink);
			}
		} else if (quietNotice && !linkOptions.enabled && !copyLinkToClipboard) {
			// Nothing else surfaces the note (not opened, no link appended, not
			// copied to clipboard). Say what happened so the run isn't silent -
			// mirroring Capture's success notice.
			new Notice(quietNotice);
		}
	}

	/**
	 * The note is already written. A link failure here - most commonly strict
	 * "Link to created file" with no active Markdown view - must not surface as
	 * "Error running template choice", which implies the run failed and tempts a
	 * duplicate re-run, so it is a warning that names the created file.
	 */
	private async insertLink(file: TFile, linkOptions: NormalizedAppendLinkOptions): Promise<void> {
		const moveCursor: EditorTextMutationObserver = (mutation) => {
			if (this.cursorPlacement && mutation.filePath === file.path) {
				this.cursorPlacement = mapEditorCursorPlacement(this.cursorPlacement, mutation);
			}
		};
		try {
			await insertChoiceFileLink(
				this.app, file, linkOptions, this.choiceExecutor,
				this.cursorPlacement ? moveCursor : undefined,
			);
		} catch (error) {
			// An abort propagating through the link step still aborts the run.
			if (error instanceof MacroAbortError) throw error;
			log.logWarning(
				`Created '${file.basename}' but could not insert the link: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	private async openNote(file: TFile, options: { forceFocus?: true } = {}): Promise<void> {
		await openChoiceFile({
			app: this.app, file, opening: this.choice.fileOpening, originLeaf: this.originLeaf, ...options,
		});
	}

	private async resolveNewNotePath({ templatePath, format, discoveryVaultRelativePath }: {
		templatePath: string;
		format: string;
		discoveryVaultRelativePath: string | null;
	}): Promise<string> {
		const folderMode = deriveFolderMode(this.choice.folder);
		let folderPath = "";

		if (discoveryVaultRelativePath) {
			folderPath = parentFolderPath(discoveryVaultRelativePath);
		} else if (folderMode === "obsidian-default") {
			// Respect Obsidian's "Default location for new notes" setting
			const parent = this.app.fileManager.getNewFileParent(
				currentFile(this.app, this.choiceExecutor)?.path ?? "",
			);
			folderPath = parent === this.app.vault.getRoot() ? "" : parent.path;
		} else {
			folderPath = await this.getFolderPath(folderMode);
		}

		// Make the resolved folder available to {{FOLDER}} in the file name.
		this.formatter.setTargetFolderPath(folderPath);
		// The title prompt below can say where the note will be created only
		// when a folder is actually configured. With folder settings off the
		// formatted name can reroute the note from the vault root
		// (shouldTreatFormattedNameAsVaultRelativePath returns false as soon
		// as folderEnabled), and the answer that reroutes it is the very one
		// being typed - so Obsidian's default location is not something this
		// prompt can promise.
		if (folderMode !== "obsidian-default") {
			this.formatter.setPromptRunContext({
				destination: folderPath,
				destinationKind: "folder",
			});
		}

		const formattedName = discoveryVaultRelativePath
			? discoveryVaultRelativePath
			: await this.formatter.formatFileName(format, "noteTitle");
		const routedName = normalizeGeneratedFilePath(formattedName, "File name");
		const { fileName, strippedPrefix } = discoveryVaultRelativePath
			? { fileName: routedName, strippedPrefix: false }
			: this.stripDuplicateFolderPrefix(
				routedName,
				folderPath,
			);
		const treatAsVaultRelativePath =
			this.shouldTreatFormattedNameAsVaultRelativePath(
				routedName,
				strippedPrefix,
				folderMode !== "obsidian-default",
			);

		return this.normalizeTemplateFilePath(
			discoveryVaultRelativePath || treatAsVaultRelativePath ? "" : folderPath,
			fileName,
			templatePath,
		);
	}

	private setTemporaryValueVariable(value: string): () => void {
		const variables = this.choiceExecutor.variables;
		const hadPreviousValue = variables.has("value");
		const previousValue = variables.get("value");

		variables.set("value", value);

		return () => {
			if (hadPreviousValue) {
				variables.set("value", previousValue);
				return;
			}
			variables.delete("value");
		};
	}

	private async getSelectedFileExistsMode(): Promise<FileExistsModeId> {
		this.choice.fileExistsBehavior ??= { kind: "prompt" };

		if (this.choice.fileExistsBehavior.kind === "apply") {
			return this.choice.fileExistsBehavior.mode;
		}

		const promptModes = getPromptModes();
		const placeholder = "If the target file already exists";

		return (await routePrompt(this.choiceExecutor, {
			remote: (provider) =>
				promptEngineChoice(provider, {
					items: promptModes.map((mode) => ({
						value: mode.id,
						title: mode.label,
					})),
					placeholder,
					what: 'the "file already exists" chooser',
				}),
			// Non-interactive run: nobody can answer. This is the default for new
			// Template choices, so it is the most common non-interactive hang.
			headless: () => {
				throw new ChoiceAbortError(
					`'${this.choice.name}' needs to ask what to do because a note with that name already exists, but this run is non-interactive. ` +
						`Set the choice's "If the file already exists" behaviour to a specific action (e.g. Increment, Overwrite), or re-run with the ui flag.`,
				);
			},
			app: () =>
				GenericSuggester.Suggest(
					this.app,
					promptModes.map((mode) => mode.label),
					promptModes.map((mode) => mode.id),
					placeholder,
				),
		})) as FileExistsModeId;
	}

	private async applyExistingFileUpdate(
		modeId: "appendTop" | "appendBottom" | "overwrite",
		existingFile: TFile,
		templatePath: string,
		linkOptions: NormalizedAppendLinkOptions,
	): Promise<TFile | null> {
		return modeId === "overwrite"
			? this.overwriteFileWithTemplate(existingFile, templatePath)
			: this.appendToExistingFileWithTemplate(existingFile, templatePath,
				modeId === "appendTop" ? "top" : "bottom", linkOptions);
	}

	private async appendToExistingFileWithTemplate(
		existingFile: TFile,
		resolvedTemplatePath: string,
		position: "top" | "bottom",
		linkOptions: NormalizedAppendLinkOptions,
	): Promise<TFile | null> {
		if (
			existingFile.extension === "canvas" ||
			existingFile.extension === "base"
		) {
			// Appending raw text to canvas/base JSON would corrupt it; only Overwrite
			// is safe. Recorded so a caller who cannot see notices gets this
			// actionable sentence.
			this.lastTemplateFileFailure = `Cannot append to '${existingFile.path}': appending a template to a ${existingFile.extension} file would corrupt it. Use the "Overwrite" file-exists option instead.`;
			InputPromptDraftStore.getInstance().markExecutionScopeFailed();
			log.logError(this.lastTemplateFileFailure);
			return null;
		}

		const insertEngine = new TemplateInsertEngine(
			this.app,
			this.plugin,
			this.runtime,
			existingFile,
			resolvedTemplatePath,
			position,
			this.choiceExecutor,
			resolvedTemplatePath,
		);
		// This engine owns its own formatter, so hand over the run context or every
		// prompt raised while appending loses the choice name, destination and
		// draft scope.
		insertEngine.setPromptRunContext({
			draftScopeId: this.choice.id,
			choiceName: this.choice.name,
			destination: existingFile.path,
			destinationKind: "file",
		});
		insertEngine.choiceChain = this.chain;
		insertEngine.setLinkToCurrentFileBehavior(linkBehavior(linkOptions));

		const file = await this.withAnonymousValueForInsertEngine(() =>
			insertEngine.apply()
		);
		this.cursorPlacement = insertEngine.getCursorPlacement();
		return file;
	}

	private async withAnonymousValueForInsertEngine<T>(
		work: () => Promise<T>,
	): Promise<T> {
		const anonymousValue = this.formatter.getAnonymousValue();
		const variables = this.choiceExecutor.variables;
		const shouldSeedValue =
			anonymousValue !== undefined && !variables.has("value");

		if (!shouldSeedValue) {
			return await work();
		}

		const restore = this.setTemporaryValueVariable(anonymousValue);
		try {
			return await work();
		} finally {
			restore();
		}
	}

	/**
	 * Resolve an existing file by path with a case-insensitive fallback.
	 *
	 * Obsidian's in-memory file index is case-sensitive, but on
	 * case-insensitive filesystems adapter.exists can still return true.
	 * If a direct lookup fails, scan the vault for a single case-insensitive
	 * match. Multiple matches are treated as ambiguous and return null.
	 */
	private findExistingFile(filePath: string): TFile | null {
		const direct = this.app.vault.getAbstractFileByPath(filePath);
		if (direct instanceof TFile) return direct;
		if (direct) return null;

		const lowerPath = filePath.toLowerCase();
		const matches = this.app.vault
			.getFiles()
			.filter((file) => file.path.toLowerCase() === lowerPath);

		if (matches.length === 1) return matches[0];
		if (matches.length > 1) {
			const matchList = matches.map((match) => match.path).join(", ");
			log.logError(
				`Multiple files match '${filePath}' when ignoring case: ${matchList}`,
			);
		}

		return null;
	}

	// Sequential, not Promise.all: these passes share one formatter, and
	// overlapping passes interleave its per-pass prompt scope (and would stack
	// several prompt modals at once if a folder definition contained {{VALUE}}).
	private async formatFolderPaths(folders: string[]) {
		const folderPaths: string[] = [];
		for (const folder of folders) {
			folderPaths.push(await this.formatter.formatFolderPath(folder));
		}

		return folderPaths;
	}

	/** The folder a configured mode resolves to; the mode comes from deriveFolderMode. */
	private async getFolderPath(mode: Exclude<FolderMode, "obsidian-default">) {
		const config = this.choice.folder;
		const currentFolder = currentFile(this.app, this.choiceExecutor)?.parent?.path;
		const choose = (destinations: string[], allowedRoots?: string[]) =>
			chooseFolder(this.app, destinations, {
				allowCreate: true, allowedRoots, currentFolder, executor: this.choiceExecutor,
			});

		switch (mode) {
			// The picker offers the vault's folders, so configured folders are not
			// formatted at all: a token in an unused folder must not prompt or fail.
			case "prompt":
				return choose(sortFolderPathsByTree(getAllFolderPathsInVault(this.app)));
			case "active-file":
				if (currentFolder === undefined) {
					log.logWarning(
						"No active file or active file has no parent. Cannot create file in same folder as active file. Creating in root folder.",
					);
					return "";
				}
				return choose([currentFolder]);
			case "specified": {
				// Configured folders are matched against vault paths below (subfolder
				// ordering, allowed roots), so they are canonicalized before any of
				// that, not only when a selection is resolved.
				const folders = (await this.formatFolderPaths([...config.folders])).map(canonicalFolderPath);
				// Configured root order wins; descendants are tree-sorted within each root.
				const destinations = config.chooseFromSubfolders
					? orderFolderPathsByConfiguredRoots(sortFolderPathsByTree(getAllFolderPathsInVault(this.app)), folders)
					: folders;
				return choose(destinations, folders);
			}
		}
	}
}
