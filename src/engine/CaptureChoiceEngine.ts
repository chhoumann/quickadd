import { captureTemplaterCursors, hasOnlyCapturedCursors } from "../utils/templaterCursor";
import { prepareCapture, type CaptureCursor } from "../utils/capturePlacement";
import { restoreUserText, restoreUserTextInCapture } from "../formatters/helpers/userText";
import { insertCaptureInEditor, setMarkdownCursorsAtOffsets, appendToCurrentLine, insertOnNewLineAbove, insertOnNewLineBelow, setMarkdownCursorAtOffset } from "../utils/editorInsertion";
import { mapEditorCursorPlacement, type EditorCursorPlacement, type EditorTextMutationObserver } from "../utils/editorCursorPlacement";
import { getAppendLinkDestinationFile } from "../utils/fileLinks";
import { appendLinkDestinationError, insertChoiceFileLink, copyChoiceFileLink, openChoiceFile } from "./choiceFileActions";
import {
	Notice,
	TFile,
	type App,
	type WorkspaceLeaf,
} from "obsidian";
import { getActiveMarkdownEditorView } from "src/utils/activeMarkdownEditor";
import { flushNote, processNote, readNote, writeNote } from "../utils/noteContent";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { CANVAS_FILE_EXTENSION_REGEX, CREATE_IF_NOT_FOUND_ORDERED, VALUE_SYNTAX } from "../constants";
import { CaptureChoiceFormatter } from "../formatters/captureChoiceFormatter";
import { log } from "../logger/logManager";
import type { ChoiceRuntimePlugin } from "../types/pluginContext";
import type { FormatterExecutionRuntime } from "../formatters/formatterRuntime";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import { parsePropertyCapture } from "../types/choices/ICaptureChoice";
import { warnDeprecatedOnce } from "../utils/templaterRerunDeprecation";
import {
	normalizeAppendLinkOptions,
	placementSupportsFrontmatter,
	type AppendLinkOptions,
} from "../types/linkPlacement";
import {
	createNoteAfterTemplaterTrigger,
	finishTemplaterExecution,
	hasPendingTemplaterExecution,
	jumpToNextTemplaterCursorIfPossible,
	overwriteTemplaterOnce,
	templaterParseTemplate,
} from "../utils/templaterIntegration";
import { reportError } from "../utils/errorUtils";
import {
	ChoiceOutcomeRecorder,
	failureReason,
} from "./choiceOutcomeRecorder";
import type { ChoiceEffect } from "../types/ChoiceOutcome";
import { InputPromptDraftStore } from "../utils/InputPromptDraftStore";
import { basenameWithoutMdOrCanvas } from "../utils/pathUtils";
import { CaptureTarget } from "./CaptureTarget";
import { pickCaptureHeading } from "./captureHeadingPicker";
import { capturedNotice, nothingCapturedNotice } from "./captureNotices";
import { captureToProperty, type PropertyCaptureResult } from "./capturePropertyWrite";
import { postProcessFrontMatter, shouldPostProcessFrontMatter } from "./helpers/frontmatterPostProcessor";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { assertCreatableFilePath } from "./assertCreatableFilePath";
import { SingleTemplateEngine } from "./SingleTemplateEngine";
import {
	isCursorWritePosition,
	resolveCaptureWritePosition,
	toCaptureAction,
	usesSelectionAsCaptureValue,
	withoutCursorPosition,
	type CaptureAction,
	type CaptureWritePosition,
} from "../utils/captureAction";
import { createFileWithInput, getFileByPath } from "./vaultFiles";
import { hasCursorMarker, isCaptureContentEmpty, isCursorMarkerOnly } from "../utils/capturePlacement";
import { currentEditorView, currentFile, namesCurrentNote } from "../utils/currentFile";
import {
	getCanvasTextCaptureContent,
	resolveActiveCanvasCaptureTarget,
	resolveConfiguredCanvasCaptureTarget,
	setCanvasTextCaptureContent,
	type CanvasTextCaptureTarget,
	type ConfiguredCanvasCaptureTarget,
} from "./canvasCapture";
import { handleMacroAbort } from "../utils/macroAbortHandler";
import type { ChoiceChain } from "./choiceChain";
import {
	getPeriodicNoteSettings,
	type Period,
	type PeriodicNoteSettings,
	readPeriodicNoteTemplate,
	renderPeriodicNoteTemplate,
} from "../utils/periodicNotes";

const DEFAULT_NOTICE_DURATION = 4000;

const MULTI_SELECT_TOKEN_REGEX =
	/\{\{(?:VALUE|FILE|FIELD):[^}]*\|\s*multi\s*(?=[:}|]|$)[^}]*\}\}/gi;
const EXPLICIT_MULTI_FORMAT_REGEX =
	/\|\s*format\s*:\s*(?:inline|spaced|yaml|markdown)\s*(?=\||}})/i;

function hasContextualMultiSelectToken(input: string): boolean {
	return Array.from(input.matchAll(MULTI_SELECT_TOKEN_REGEX)).some(
		(match) => !EXPLICIT_MULTI_FORMAT_REGEX.test(match[0]),
	);
}

type NormalizedAppendLinkOptions = ReturnType<typeof normalizeAppendLinkOptions>;

/** Where a formatted capture goes in a note, ready to be written. */
type CaptureWriteResult = {
	file: TFile;
	newFileContent: string;
	captureContent: string;
	/**
	 * The text `newFileContent` was computed from. Whether the capture changed the
	 * note is decided from this: an empty payload can still create a note, and a
	 * non-empty one can leave it untouched.
	 */
	priorContent: string;
	cursor: CaptureCursor;
	markerOnly?: boolean;
	templaterCursors?: string[];
};

interface CommittedCapture {
	kind: "committed";
	effect: ChoiceEffect;
	captureIsNoOp: boolean;
	/** Where a `{{CURSOR}}` marker (`marked`) or the insertion left the cursor. */
	cursor: EditorCursorPlacement | null;
	marked: boolean;
	templaterCursors?: string[];
}

/** A capture into a note or a Canvas text card, formatted and with every prompt answered. */
type PreparedCapture =
	/** Nothing to capture, and no note was created for it. */
	| { kind: "empty" }
	/** The capture is only a `{{CURSOR}}` marker. */
	| { kind: "markerOnly"; file: TFile; wasNewFile: boolean }
	| {
			kind: "ready";
			file: TFile;
			wasNewFile: boolean;
			isCanvasTriggered: boolean;
			/** Calls `onCommit` itself only when it can still fail once the target holds the capture. */
			write: (onCommit: () => void) => Promise<
				CommittedCapture | { kind: "markerOnly" } | { kind: "failed"; reason: string }
			>;
	  };

export class CaptureChoiceEngine {
	private readonly formatter: CaptureChoiceFormatter;
	private readonly target: CaptureTarget;
	private readonly capturePropertyVars = new Map<string, unknown>();
	// True when the capture lands in a note body rather than becoming the file's
	// own front matter. Collection is then suppressed so containers are not
	// stranded as "[]" placeholders.
	private suppressFrontmatterCollection = false;
	// Heading text (without `#`) picked by "Choose heading when capturing", for the notice.
	private pickedHeading: string | null = null;
	private readonly outcome: ChoiceOutcomeRecorder;

	constructor(
		private readonly app: App,
		private readonly plugin: ChoiceRuntimePlugin,
		private readonly runtime: FormatterExecutionRuntime,
		private choice: ICaptureChoice,
		private readonly choiceExecutor: IChoiceExecutor,
		private readonly originLeaf: WorkspaceLeaf | null = null,
		private readonly chain: ChoiceChain = [choice],
	) {
		this.outcome = new ChoiceOutcomeRecorder(choiceExecutor);
		this.formatter = new CaptureChoiceFormatter(app, plugin, choiceExecutor, runtime);
		this.formatter.choiceChain = chain;
		this.formatter.setPromptRunContext({
			draftScopeId: choice.id,
			choiceName: choice.name,
		});
		this.target = new CaptureTarget(app, choice, this.formatter, choiceExecutor);
	}

	private notify(message: string): void {
		if (this.plugin.settings.showCaptureNotification) new Notice(message, DEFAULT_NOTICE_DURATION);
	}

	/** A note named with `current=` is Markdown but no active editor shows it: a cursor write cannot land, a vault write can. */
	private namedNoteHasNoEditor(): boolean {
		return namesCurrentNote(this.choiceExecutor)
			&& currentFile(this.app, this.choiceExecutor)?.extension === "md"
			&& !currentEditorView(this.app, this.choiceExecutor);
	}

	private async insertCaptureLink(
		file: TFile,
		linkOptions: AppendLinkOptions,
		{ isCanvasTriggered, onEditorTextMutation }: { isCanvasTriggered: boolean; onEditorTextMutation?: EditorTextMutationObserver },
	): Promise<void> {
		if (!linkOptions.enabled) return;
		const requiresEditor = linkOptions.requireActiveFile &&
			linkOptions.destination?.type !== "specifiedFile" &&
			!placementSupportsFrontmatter(linkOptions.placement);
		const hasEditor = !!currentFile(this.app, this.choiceExecutor) && !!getActiveMarkdownEditorView(this.app);
		if (isCanvasTriggered && requiresEditor && !hasEditor) {
			this.notify("Canvas capture skipped link insertion because no Markdown editor is focused.");
			return;
		}
		await insertChoiceFileLink(this.app, file, linkOptions, this.choiceExecutor, onEditorTextMutation);
	}

	private configureFormatter(linkOptions: NormalizedAppendLinkOptions): void {
		this.formatter.setLinkToCurrentFileBehavior(
			linkOptions.enabled && !linkOptions.requireActiveFile
				? "optional"
				: "required",
		);
		this.formatter.setUseSelectionAsCaptureValue(usesSelectionAsCaptureValue(this.choice, this.plugin.settings));
	}

	/**
	 * Where this run writes: a Canvas text card, or a note path (a Canvas file
	 * card's note, the active note, or the formatted Capture to path). Aborts on a
	 * target the capture cannot write to.
	 */
	private async resolveWriteTarget(
		position: CaptureWritePosition,
	): Promise<
		| { kind: "canvasText"; canvas: CanvasTextCaptureTarget }
		| { kind: "note"; filePath: string; isCanvasTriggered: boolean }
	> {
		const isPropertyCapture = position.kind === "property";
		const canvasAction: CaptureAction =
			position.kind === "property" ? "bottom" : toCaptureAction(position);
		// A Canvas is JSON, so a capture into it lands on a selected card or not at
		// all: with Capture to active file and a Canvas as the current note, that
		// Canvas must be the active view. A configured target exists only without it.
		const current = currentFile(this.app, this.choiceExecutor);
		const currentCanvas = this.choice.captureToActiveFile && current?.extension === "canvas" ? current : null;
		const canvasTarget = currentCanvas
			? resolveActiveCanvasCaptureTarget(this.app, canvasAction, currentCanvas)
			: await this.resolveConfiguredCanvasTarget(canvasAction);
		if (currentCanvas && !canvasTarget) {
			throw new ChoiceAbortError(
				`Cannot capture to Canvas '${currentCanvas.path}' - it is not the active view. Open it and select one card.`,
			);
		}

		if (canvasTarget?.kind === "text") {
			if (isPropertyCapture) {
				throw new ChoiceAbortError("Property capture requires a Markdown note. Canvas text cards do not have note properties.");
			}
			return { kind: "canvasText", canvas: canvasTarget };
		}

		if (
			!isPropertyCapture &&
			canvasTarget?.kind === "file" &&
			this.createsMissingLineTargetAtCursor(position)
		) {
			throw new ChoiceAbortError(
				"Canvas file cards do not support creating missing line targets at cursor. Use top or bottom.",
			);
		}

		const filePath =
			canvasTarget?.kind === "file"
				? canvasTarget.source === "configured"
					? canvasTarget.targetFile?.path ?? canvasTarget.targetPath
					: canvasTarget.targetFile.path
				: await this.target.resolvePath();

		if (
			!canvasTarget &&
			!this.choice.captureToActiveFile &&
			CANVAS_FILE_EXTENSION_REGEX.test(filePath)
		) {
			throw new ChoiceAbortError(
				"Capture to a .canvas file requires a target canvas node id.",
			);
		}

		return { kind: "note", filePath, isCanvasTriggered: !!canvasTarget };
	}

	private createsMissingLineTargetAtCursor(position: CaptureWritePosition): boolean {
		if (position.kind === "insertAfter") {
			return !!position.insertAfter.createIfNotFound && position.insertAfter.createIfNotFoundLocation === "cursor";
		}
		if (position.kind === "insertBefore") {
			return !!position.insertBefore.createIfNotFound && position.insertBefore.createIfNotFoundLocation === "cursor";
		}
		return false;
	}

	/**
	 * Readies a capture into a note before anything is formatted or written: asks
	 * for the heading in heading-picker mode, decides whether the capture's front
	 * matter is collected, and aborts on a missing note that is not to be created.
	 */
	private async prepareNoteWrite(
		filePath: string,
		fileAlreadyExists: boolean,
		position: CaptureWritePosition,
	): Promise<void> {
		// Canvas text cards pick their heading in prepareCanvasTextCapture.
		if (!CANVAS_FILE_EXTENSION_REGEX.test(filePath)) {
			await this.pickHeading(position, async () => {
				const file = fileAlreadyExists ? this.app.vault.getAbstractFileByPath(filePath) : null;
				return file instanceof TFile ? readNote(this.app, file) : "";
			});
		}

		// Collect property types only when the capture becomes a new file's own
		// front matter. In a body, collection would strand a "[]" placeholder and
		// write the values to the wrong note.
		const captureBecomesOwnFrontmatter =
			!fileAlreadyExists &&
			!!this.choice.createFileIfItDoesntExist?.enabled &&
			!this.choice.createFileIfItDoesntExist.createWithTemplate &&
			// A periodic note created from its template has that template's front matter.
			!this.periodicNoteFor(filePath)?.settings.template;
		this.suppressFrontmatterCollection = !captureBecomesOwnFrontmatter;

		// |multi only yields a YAML list in the new note's own front matter;
		// elsewhere it degrades to a comma-joined string, so warn.
		if (
			this.suppressFrontmatterCollection &&
			hasContextualMultiSelectToken(this.choice.format?.format ?? "")
		) {
			log.logWarning(
				"QuickAdd: {{VALUE:…|multi}}, {{FILE:…|multi}} and {{FIELD:…|multi}} in this capture write comma-separated strings by default. Add |format:yaml, |format:markdown, |format:inline or |format:spaced to choose the output explicitly.",
			);
		}

		if (!fileAlreadyExists && !this.choice.createFileIfItDoesntExist?.enabled) {
			throw new ChoiceAbortError(
				`Target file missing: ${filePath}. Enable "Create file if it doesn't exist" or choose an existing file.`,
			);
		}
	}

	async run(): Promise<void> {
		let contentCommitted = false;
		try {
			this.capturePropertyVars.clear();
			const linkOptions = normalizeAppendLinkOptions(this.choice.appendLink);
			this.configureFormatter(linkOptions);
			const linkDestinationError = appendLinkDestinationError(this.app, linkOptions);
			if (linkDestinationError) {
				this.outcome.fail(linkDestinationError);
				return;
			}

			const propertyCapture = this.choice.propertyCapture === undefined
				? undefined
				: parsePropertyCapture(this.choice.propertyCapture);
			let position = resolveCaptureWritePosition(
				propertyCapture ? { ...this.choice, propertyCapture } : this.choice,
			);
			if (isCursorWritePosition(position) && this.namedNoteHasNoEditor()) {
				this.choice = withoutCursorPosition(this.choice);
				position = resolveCaptureWritePosition(this.choice);
			}
			const target = await this.resolveWriteTarget(position);
			let prepared: PreparedCapture;
			if (target.kind === "canvasText") {
				prepared = await this.prepareCanvasTextCapture(target.canvas, position);
			} else {
				const { filePath, isCanvasTriggered } = target;
				const fileAlreadyExists = await this.app.vault.adapter.exists(filePath);

				// Refuse an impossible name before the heading picker asks about a note
				// that cannot be created. An existing file with a colon (legal outside
				// Obsidian on macOS/Linux) keeps working.
				if (!fileAlreadyExists && this.choice.createFileIfItDoesntExist?.enabled) {
					assertCreatableFilePath(filePath);
				}
				if (position.kind === "property") {
					const result = await captureToProperty({
						app: this.app, choice: this.choice, config: position.propertyCapture,
						formatter: this.formatter, executor: this.choiceExecutor,
						filePath, fileAlreadyExists,
						renderNewNote: () => this.renderNewNote(filePath, linkOptions, false),
						onCommit: () => { contentCommitted = true; },
					});
					await this.finishPropertyCapture(result, { linkOptions, isCanvasTriggered });
					return;
				}

				prepared = await this.prepareNoteCapture({
					filePath,
					fileAlreadyExists,
					position,
					linkOptions,
					isCanvasTriggered,
				});
			}

			await this.commitCapture(prepared, {
				position,
				linkOptions,
				onCommit: () => { contentCommitted = true; },
			});
		} catch (err) {
			if (!contentCommitted) {
				await this.cleanupCreatedClipboardAttachments();
			}
			if (
				handleMacroAbort(err, {
					logPrefix: "Capture execution aborted",
					noticePrefix: "Capture execution aborted",
					defaultReason: "Capture aborted",
				})
			) {
				this.choiceExecutor.signalAbort?.(err);
				return;
			}
			InputPromptDraftStore.getInstance().markExecutionScopeFailed();
			// Record before reporting so the notice and the caller's reason agree. A
			// no-op once the capture committed, so a post-commit failure cannot make
			// an automation retry and write the capture twice.
			this.outcome.failure(failureReason(err));
			reportError(err, `Error running capture choice "${this.choice.name}"`);
		} finally {
			if (contentCommitted) {
				this.formatter.consumeCreatedClipboardAttachmentPaths();
			}
			await finishTemplaterExecution(this.app, {
				trigger: contentCommitted,
				owner: this.formatter,
			});
		}
	}

	/** Writes a prepared capture and records what it did. */
	private async commitCapture(prepared: PreparedCapture, { position, linkOptions, onCommit }: {
		position: CaptureWritePosition;
		linkOptions: NormalizedAppendLinkOptions;
		onCommit: () => void;
	}): Promise<void> {
		if (prepared.kind === "empty") {
			this.notify("Nothing to capture (no content)");
			this.outcome.success(undefined, "unchanged");
			return;
		}

		const { file, wasNewFile } = prepared;
		const result = prepared.kind === "ready" ? await prepared.write(onCommit) : prepared;
		switch (result.kind) {
			case "markerOnly":
				if (wasNewFile) onCommit();
				this.notify(nothingCapturedNotice(file, wasNewFile));
				this.outcome.success(file, wasNewFile ? "created" : "unchanged");
				return;
			case "failed":
				await this.cleanupCreatedClipboardAttachments();
				this.outcome.fail(result.reason);
				return;
			case "committed":
				// In one place for every kind of write, so no later step runs uncommitted.
				onCommit();
				await this.finishCapture(file, {
					...result,
					position,
					wasNewFile,
					linkOptions,
					isCanvasTriggered: prepared.kind === "ready" && prepared.isCanvasTriggered,
				});
		}
	}

	/**
	 * Everything after the capture is written, for a note and a Canvas text card:
	 * record the outcome, tell the user, copy and insert the link, open the file
	 * and place the cursor.
	 */
	private async finishCapture(file: TFile, result: CommittedCapture & {
		position: CaptureWritePosition;
		wasNewFile: boolean;
		linkOptions: NormalizedAppendLinkOptions;
		isCanvasTriggered: boolean;
	}): Promise<void> {
		const { captureIsNoOp, marked, position, wasNewFile, linkOptions, isCanvasTriggered } = result;
		let cursor = result.cursor;
		// Commit success before links/navigation so later failures cannot invite duplicate writes.
		this.outcome.success(file, result.effect);

		// An ordered capture's heading is known only once it is placed; name it
		// instead of the raw `{{DATE:…}}` token.
		const orderedHeading = position.kind === "insertAfter" &&
			position.insertAfter.createIfNotFoundLocation === CREATE_IF_NOT_FOUND_ORDERED
			? this.formatter.getResolvedInsertAfterHeading()
			: null;
		this.notify(
			captureIsNoOp
				? nothingCapturedNotice(file, wasNewFile)
				: capturedNotice(file, { position, wasNewFile, heading: orderedHeading || this.pickedHeading }),
		);

		let templaterHandled = false;
		let failure: { error: unknown } | null = null;
		try {
			if (cursor && linkOptions.enabled) {
				const rewriteTarget = linkOptions.destination.type === "specifiedFile"
					? getAppendLinkDestinationFile(this.app, linkOptions.destination)
					: placementSupportsFrontmatter(linkOptions.placement)
						? currentFile(this.app, this.choiceExecutor)
						: this.choiceExecutor.focusedProperty?.file;
				if (rewriteTarget?.path === file.path) cursor = null;
			}
			const openedWithFocus = await this.linkAndOpen(file, linkOptions, {
				isCanvasTriggered,
				onEditorTextMutation: marked && cursor && !placementSupportsFrontmatter(linkOptions.placement) ? mutation => {
					if (marked && cursor && mutation.filePath === file.path) cursor = mapEditorCursorPlacement(cursor, mutation);
				} : undefined,
			});
			const view = getActiveMarkdownEditorView(this.app);
			const activeDestination = view?.file?.path === file.path;
			if (this.choice.openFile || (activeDestination && !captureIsNoOp)) {
				const { templaterCursors } = result;
				if (wasNewFile || (
					templaterCursors && activeDestination &&
					hasOnlyCapturedCursors(view.editor.getValue(), templaterCursors)
				)) {
					templaterHandled = await jumpToNextTemplaterCursorIfPossible(this.app, file);
				}
				if (!templaterHandled && cursor && (openedWithFocus || (marked && activeDestination))) {
					if (cursor.offsets.length === 1) setMarkdownCursorAtOffset(this.app, file, cursor.offsets[0], cursor.content);
					else setMarkdownCursorsAtOffsets(this.app, file, cursor.offsets, cursor.content);
				}
			}
		} catch (error) {
			failure = { error };
		}
		if (hasPendingTemplaterExecution(this.app, this.formatter)) {
			if ((isCursorWritePosition(position) && !captureIsNoOp) || templaterHandled) {
				try {
					await flushNote(this.app, file);
				} catch (flushErr) {
					await finishTemplaterExecution(this.app, {
						trigger: false,
						owner: this.formatter,
					});
					throw failure ? failure.error : flushErr;
				}
			}
			await finishTemplaterExecution(this.app, { owner: this.formatter });
		}
		if (failure) throw failure.error;
	}

	private async prepareNoteCapture(args: {
		filePath: string;
		fileAlreadyExists: boolean;
		position: CaptureWritePosition;
		linkOptions: NormalizedAppendLinkOptions;
		isCanvasTriggered: boolean;
	}): Promise<PreparedCapture> {
		const { filePath, fileAlreadyExists, position, linkOptions, isCanvasTriggered } = args;
		const content = this.getCaptureContent();
		await this.prepareNoteWrite(filePath, fileAlreadyExists, position);

		const write = fileAlreadyExists
			? await this.prepareExistingNote(filePath, content, isCursorWritePosition(position))
			: await this.prepareNewNote(filePath, content, linkOptions);
		if (write === null) {
			return { kind: "empty" };
		}
		if (write.markerOnly) {
			return { kind: "markerOnly", file: write.file, wasNewFile: !fileAlreadyExists };
		}
		return {
			kind: "ready",
			file: write.file,
			wasNewFile: !fileAlreadyExists,
			isCanvasTriggered,
			write: (onCommit) => this.writeNoteCapture(write, { position, fileAlreadyExists, onCommit }),
		};
	}

	private async writeNoteCapture(write: CaptureWriteResult, options: {
		position: CaptureWritePosition;
		fileAlreadyExists: boolean;
		onCommit: () => void;
	}): ReturnType<Extract<PreparedCapture, { kind: "ready" }>["write"]> {
		const { file, captureContent, newFileContent, priorContent, cursor: placement } = write;
		let captureIsNoOp = isCaptureContentEmpty(captureContent);
		const { position } = options;
		if (isCursorWritePosition(position)) {
			const parsed = captureIsNoOp
				? captureContent
				: await templaterParseTemplate(this.app, captureContent, file, this.formatter);
			const templaterCursors = captureTemplaterCursors(parsed, priorContent);
			const payload = restoreUserTextInCapture(prepareCapture(parsed));
			if (payload.cursor.kind === "none" && hasCursorMarker(parsed)) {
				return { kind: "markerOnly" };
			}
			captureIsNoOp = isCaptureContentEmpty(payload.content);
			const marked = payload.cursor.kind === "offset" && payload.cursor.source === "marker";
			let cursor: EditorCursorPlacement | null = null;
			if (!captureIsNoOp) {
				const action = toCaptureAction(position);
				const insert = position.kind === "currentLine" ? appendToCurrentLine
					: position.direction === "above" ? insertOnNewLineAbove : insertOnNewLineBelow;
				const inserted = marked ? (cursor = insertCaptureInEditor(payload, this.app, file, action)) !== null
					: insert(payload.content, this.app, file);
				if (!inserted) {
					return {
						kind: "failed",
						reason: `Capture "${this.choice.name}": no active Markdown editor to insert into.`,
					};
				}
			}
			return {
				kind: "committed",
				effect: captureIsNoOp ? "unchanged" : "changed",
				captureIsNoOp,
				cursor,
				marked,
				templaterCursors,
			};
		}

		const { content: written, merged } = await writeNote(this.app, file, priorContent, newFileContent);
		// Reading the note back below can fail, and the capture is already in it.
		options.onCommit();
		const wholeFileTemplater = this.choice.templater?.afterCapture === "wholeFile";
		if (wholeFileTemplater) {
			warnDeprecatedOnce(
				`templater-whole-file:${this.choice.id}`,
				`'${this.choice.name}' uses "Run Templater on entire destination file after capture", which is deprecated and will be removed in a future release. QuickAdd already runs Templater in what it captures. Turn the option off in the Capture's settings.`,
			);
			await overwriteTemplaterOnce(this.app, file, { owner: this.formatter });
		}
		const postProcessed = await this.applyCapturePropertyVars(file);
		// Only a pass that actually rewrote the note invalidates the cursor offsets.
		const rewritten = (wholeFileTemplater || postProcessed) && await this.app.vault.read(file) !== written;
		const effect: ChoiceEffect = !options.fileAlreadyExists ? "created"
			: newFileContent !== priorContent || rewritten ? "changed" : "unchanged";
		const cursor = !merged && !rewritten && placement.kind === "offset"
			? { offsets: [placement.value], content: newFileContent } : null;
		return {
			kind: "committed",
			effect,
			captureIsNoOp,
			cursor,
			marked: placement.kind === "offset" && placement.source === "marker",
			templaterCursors: write.templaterCursors,
		};
	}

	private async finishPropertyCapture(result: PropertyCaptureResult, options: {
		linkOptions: NormalizedAppendLinkOptions;
		isCanvasTriggered: boolean;
	}): Promise<void> {
		switch (result.kind) {
			case "nothingToAdd":
				this.outcome.success(result.file, "unchanged");
				return;
			case "createdWithoutCapture":
				this.notify(nothingCapturedNotice(result.file, true));
				this.outcome.success(result.file, "created");
				return;
			case "written": {
				const { file, key, effect } = result;
				this.outcome.success(file, effect);
				this.notify(`Captured to '${key}' in '${file.basename}'`);
				await this.linkAndOpen(file, options.linkOptions, { isCanvasTriggered: options.isCanvasTriggered });
			}
		}
	}

	/**
	 * What the choice asks for once a file is captured to: its link copied, its
	 * link inserted, the file opened. Whether it took focus, or null when it stays
	 * closed.
	 */
	private async linkAndOpen(
		file: TFile,
		linkOptions: AppendLinkOptions,
		insert: { isCanvasTriggered: boolean; onEditorTextMutation?: EditorTextMutationObserver },
	): Promise<boolean | null> {
		if (this.choice.copyLinkToClipboard) await copyChoiceFileLink(file);
		await this.insertCaptureLink(file, linkOptions, insert);
		if (!this.choice.openFile) return null;
		return openChoiceFile({
			app: this.app, file, opening: this.choice.fileOpening, originLeaf: this.originLeaf,
		});
	}

	private async cleanupCreatedClipboardAttachments(): Promise<void> {
		const paths = this.formatter.consumeCreatedClipboardAttachmentPaths();
		for (const path of paths) {
			try {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile) {
					await this.app.fileManager.trashFile(file);
				}
			} catch (error) {
				log.logWarning(
					`QuickAdd: failed to clean up clipboard attachment '${path}': ${String(error)}`,
				);
			}
		}
	}

	private async prepareCanvasTextCapture(
		target: CanvasTextCaptureTarget,
		position: CaptureWritePosition,
	): Promise<PreparedCapture> {
		if (isCursorWritePosition(position)) {
			throw new ChoiceAbortError(
				"Canvas text cards support top, bottom, insert-after, and insert-before positions only.",
			);
		}

		if (this.createsMissingLineTargetAtCursor(position)) {
			throw new ChoiceAbortError(
				"Canvas text cards do not support creating missing line targets at cursor. Use top or bottom.",
			);
		}

		const file = target.canvasFile;
		this.formatter.setTitle(basenameWithoutMdOrCanvas(file.basename));
		this.formatter.setDestinationFile(file);

		const captureTemplate = this.getCaptureContent();
		const existingText = getCanvasTextCaptureContent(target);

		// Heading mode on a canvas text card picks from the card's own text, or the
		// formatter would abort on an empty `after`.
		await this.pickHeading(position, async () => existingText);

		const { content: nextText, markerOnly } = await this.formatter.formatContentWithFile(
			captureTemplate,
			this.choice,
			existingText,
			file,
		);

		if (markerOnly) {
			return { kind: "markerOnly", file, wasNewFile: false };
		}

		return {
			kind: "ready",
			file,
			wasNewFile: false,
			isCanvasTriggered: true,
			write: async () => {
				// A blank capture leaves the card text unchanged. Checked before the
				// write because re-serialising the .canvas JSON can change its bytes
				// even when the card text is identical.
				const captureIsNoOp = nextText === existingText;
				if (!captureIsNoOp) {
					await setCanvasTextCaptureContent(this.app, target, nextText);
				}
				return {
					kind: "committed",
					effect: captureIsNoOp ? "unchanged" : "changed",
					captureIsNoOp,
					cursor: null,
					marked: false,
				};
			},
		};
	}

	private async resolveConfiguredCanvasTarget(
		action: CaptureAction,
	): Promise<ConfiguredCanvasCaptureTarget | null> {
		if (this.choice.captureToActiveFile) {
			return null;
		}

		const rawCaptureTo = this.choice.captureTo?.trim() ?? "";
		const nodeId = this.choice.captureToCanvasNodeId?.trim() ?? "";

		if (!rawCaptureTo || !nodeId) {
			return null;
		}

		const targetPath = await this.target.formatPath(rawCaptureTo);
		if (!CANVAS_FILE_EXTENSION_REGEX.test(targetPath)) {
			return null;
		}

		return await resolveConfiguredCanvasCaptureTarget(
			this.app,
			targetPath,
			nodeId,
			action,
		);
	}

	/** With "Choose heading when capturing", asks which heading of the target to insert after. */
	private async pickHeading(
		position: CaptureWritePosition,
		readTarget: () => Promise<string>,
	): Promise<void> {
		if (position.kind !== "insertAfter" || !position.insertAfter.promptHeading) return;
		const { line, heading } = await pickCaptureHeading(this.app, this.choiceExecutor, {
			content: await readTarget(),
			choiceName: this.choice.name,
			allowCreate: !!position.insertAfter.createIfNotFound,
		});
		this.formatter.setInsertAfterTargetOverride(line);
		this.pickedHeading = heading;
	}

	private getCaptureContent(): string {
		const { enabled, format } = this.choice.format;
		const content = enabled ? format : VALUE_SYNTAX;
		return this.choice.task ? `- [ ] ${content}\n` : content;
	}

	private async prepareExistingNote(
		filePath: string,
		content: string,
		editorInsertion = false,
	): Promise<CaptureWriteResult> {
		const file = getFileByPath(this.app, filePath);
		this.formatter.setTitle(file.basename);
		this.formatter.setDestinationFile(file);

		const formatted = await this.formatCapture(() =>
			this.formatter.formatContentOnly(content, { eachLine: this.choice.eachLine }),
		);
		const priorContent = await readNote(this.app, file);
		const unplaced = { file, newFileContent: priorContent, priorContent, cursor: { kind: "none" } as const };
		if (isCursorMarkerOnly(formatted)) return { ...unplaced, captureContent: "", markerOnly: true };
		if (editorInsertion) return { ...unplaced, captureContent: formatted };

		// The first pass ran every prompt before the note was read, so placement
		// starts from the note's current content. This step only runs Templater
		// and places the text; it does not format it again.
		const placement = await this.formatCapture(() =>
			this.formatter.insertFormattedContent(formatted, this.choice, priorContent, file),
		);
		const { captureContent, cursor } = placement;
		if (placement.markerOnly) return { ...unplaced, captureContent, cursor, markerOnly: true };
		// writeNote merges any edits made to the note while the capture was being formatted.
		return {
			file,
			newFileContent: placement.content,
			captureContent,
			priorContent,
			cursor,
			templaterCursors: placement.templaterCursors,
		};
	}

	/**
	 * The period and its settings when the capture creates the periodic note
	 * ({{DAILY}}, {{WEEKLY}}, ...) that Capture to named, or null.
	 */
	private periodicNoteFor(filePath: string): { period: Period; settings: PeriodicNoteSettings } | null {
		if (this.choice.captureToActiveFile || this.choice.createFileIfItDoesntExist.createWithTemplate) return null;
		const target = this.formatter.periodicNoteTarget;
		if (!target || `${target.path}.md` !== filePath) return null;
		return { period: target.period, settings: getPeriodicNoteSettings(this.app, target.period) };
	}

	/** The missing periodic note's first content: its template, filled the way its plugin fills it. */
	private async periodicNoteContent(filePath: string): Promise<string | null> {
		const note = this.periodicNoteFor(filePath);
		if (!note) return null;
		const template = await readPeriodicNoteTemplate(this.app, note.settings, note.period);
		if (template === null) return null;
		const clocks = this.choiceExecutor.clocks;
		return renderPeriodicNoteTemplate(template, note.settings, note.period,
			window.moment(clocks?.date ?? clocks?.now), window.moment(clocks?.now));
	}

	/**
	 * Renders the "Create file with template" body of a note this capture creates.
	 * The template engine has its own formatter, so it is given the destination
	 * and run context. Its draft scope is the template's own, so its {{VALUE}}
	 * prompt does not share the capture body prompt's draft key.
	 */
	private async renderCreateTemplate(
		filePath: string,
		linkOptions: AppendLinkOptions,
		keepUserTextProtected: boolean,
	): Promise<{ content: string; templateVars: Map<string, unknown> }> {
		const templatePath = this.choice.createFileIfItDoesntExist.template;
		const engine = new SingleTemplateEngine(this.app, this.plugin, this.runtime, templatePath, this.choiceExecutor);
		if (linkOptions.enabled && !linkOptions.requireActiveFile) engine.setLinkToCurrentFileBehavior("optional");
		engine.setDestinationPath(filePath);
		engine.setPromptRunContext({
			draftScopeId: `${this.choice.id}#${templatePath}`,
			choiceName: this.choice.name, destination: filePath, destinationKind: "file",
		});
		engine.choiceChain = this.chain;
		engine.setKeepUserTextProtected(keepUserTextProtected);
		const content = await engine.run();
		return { content, templateVars: engine.getAndClearTemplatePropertyVars() };
	}

	/** What a note this capture creates holds before the capture is placed in it. */
	private async renderNewNote(
		filePath: string,
		linkOptions: AppendLinkOptions,
		keepUserTextProtected: boolean,
	): Promise<{ content: string; templateVars: Map<string, unknown> }> {
		if (this.choice.createFileIfItDoesntExist.createWithTemplate) {
			return this.renderCreateTemplate(filePath, linkOptions, keepUserTextProtected);
		}
		return { content: await this.periodicNoteContent(filePath) ?? "", templateVars: new Map() };
	}

	/** Creates the note and places the capture in it, or returns null when there is nothing to capture. */
	private async prepareNewNote(
		filePath: string,
		content: string,
		linkOptions: AppendLinkOptions,
	): Promise<CaptureWriteResult | null> {
		// Re-asserted at the one function that creates the file.
		assertCreatableFilePath(filePath);
		this.formatter.setTitle(basenameWithoutMdOrCanvas(filePath));
		this.formatter.setDestinationSourcePath(filePath);

		// Format before the file exists so Templater never runs before `{{VALUE}}`
		// is substituted.
		const formatted = await this.formatCapture(() =>
			this.formatter.formatContentOnly(content, { eachLine: this.choice.eachLine }),
		);
		if (isCursorMarkerOnly(formatted)) return null;

		// Answers to the template's prompts stay marked until Templater has run.
		const { content: noteContent, templateVars } = await this.renderNewNote(filePath, linkOptions, true);

		// With a QuickAdd template, Templater's new-file trigger is suppressed and
		// the template is rendered below; without one, the trigger may fill the note
		// first, so the capture is placed once it is done.
		const { createWithTemplate } = this.choice.createFileIfItDoesntExist;
		const create = () => createFileWithInput(this.app, filePath, noteContent, {
			suppressTemplaterOnCreate: createWithTemplate,
		});
		const file = createWithTemplate
			? await create()
			: await createNoteAfterTemplaterTrigger(this.app, filePath, create);

		try {
			if (shouldPostProcessFrontMatter(file, templateVars)) {
				await postProcessFrontMatter(this.app, file, templateVars);
			}
			if (createWithTemplate && noteContent) {
				await overwriteTemplaterOnce(this.app, file, { owner: this.formatter });
			}
		} finally {
			if (noteContent) await this.restoreUserTextInNote(file);
		}

		// Read fresh: Templater may have rewritten the new file.
		const priorContent = await this.app.vault.read(file);
		const placement = await this.formatCapture(() =>
			this.formatter.insertFormattedContent(formatted, this.choice, priorContent, file),
		);
		return {
			file,
			newFileContent: placement.content,
			captureContent: placement.captureContent,
			priorContent,
			cursor: placement.cursor,
			markerOnly: placement.markerOnly,
		};
	}

	private async restoreUserTextInNote(file: TFile): Promise<void> {
		const content = await this.app.vault.read(file);
		if (restoreUserText(content) !== content) {
			await processNote(this.app, file, restoreUserText);
		}
	}

	/**
	 * Runs a format pass and keeps the structured front matter values it collects
	 * for {@link applyCapturePropertyVars}. With collection suppressed (the capture
	 * is not the note's own front matter) a value is written inline as text, so
	 * nothing is left stranded as a placeholder.
	 */
	private async formatCapture<T>(work: () => Promise<T>): Promise<T> {
		const result = this.suppressFrontmatterCollection
			? await work()
			: await this.formatter.withTemplatePropertyCollection(work);
		for (const [key, value] of this.formatter.getAndClearTemplatePropertyVars()) {
			this.capturePropertyVars.set(key, value);
		}
		return result;
	}

	/** Whether the note's front matter was rewritten. */
	private async applyCapturePropertyVars(file: TFile): Promise<boolean> {
		const vars = new Map(this.capturePropertyVars);
		this.capturePropertyVars.clear();
		if (!shouldPostProcessFrontMatter(file, vars)) return false;
		await postProcessFrontMatter(this.app, file, vars);
		return true;
	}
}
