import type { TFile } from "obsidian";
import type { ChoiceEffect } from "../types/ChoiceOutcome";
import type { EditorCursorPlacement } from "../utils/editorCursorPlacement";

export interface CommittedCaptureDetails {
	effect: ChoiceEffect;
	captureIsNoOp: boolean;
	cursor: EditorCursorPlacement | null;
	marked: boolean;
	templaterCursors?: string[];
}

export type CaptureCommitOutcome =
	| ({ kind: "committed" } & CommittedCaptureDetails)
	| { kind: "markerOnly" }
	| { kind: "failed"; reason: string };

/**
 * Target-agnostic capture write ready to enter the shared commit, outcome,
 * no-op, and finish choreography. Canvas text cards and standard Markdown notes
 * each plug in their own preparation and I/O `commit` step while sharing every
 * post-format invariant.
 */
export type PreparedCapture =
	| { kind: "empty" }
	| { kind: "markerOnly"; file: TFile; wasNewFile: boolean }
	| {
			kind: "ready";
			file: TFile;
			wasNewFile: boolean;
			isCanvasTriggered: boolean;
			commit: (markCommitted: () => void) => Promise<CaptureCommitOutcome>;
	  };

export interface CaptureCommitLifecycleHooks {
	/** Marks the capture write as committed (idempotent). */
	onCommit: () => void;
	/** Runs immediately before `commit` for ready captures (e.g. latching resolved ordered heading). */
	onBeforeCommit: () => void;
	/** No file was created and no content existed to capture (marker-only before create). */
	onEmptyNoOp: () => void;
	/** Marker-only payload once a target file is known (unchanged or newly created). */
	onMarkerOnlyNoOp: (file: TFile, wasNewFile: boolean) => void;
	/** Non-throwing commit failure (e.g. missing active Markdown editor for cursor insertion). */
	onCommitFailure: (reason: string) => Promise<void>;
	/** Post-commit choreography: outcome success, notices, links, openFile, cursor, Templater flush. */
	onFinish: (
		file: TFile,
		committed: CommittedCaptureDetails,
		meta: { wasNewFile: boolean; isCanvasTriggered: boolean },
	) => Promise<void>;
}

/**
 * Executes the shared post-format / commit / outcome / no-op / finishCapture
 * choreography for both canvas text captures and standard note captures.
 */
export async function executeCaptureCommitLifecycle(
	prepared: PreparedCapture,
	hooks: CaptureCommitLifecycleHooks,
): Promise<void> {
	let committed = false;
	const markCommitted = () => {
		if (!committed) {
			committed = true;
			hooks.onCommit();
		}
	};

	if (prepared.kind === "empty") {
		hooks.onEmptyNoOp();
		return;
	}

	if (prepared.kind === "markerOnly") {
		if (prepared.wasNewFile) {
			markCommitted();
		}
		hooks.onMarkerOnlyNoOp(prepared.file, prepared.wasNewFile);
		return;
	}

	hooks.onBeforeCommit();
	const result = await prepared.commit(markCommitted);
	if (result.kind === "markerOnly") {
		if (prepared.wasNewFile) {
			markCommitted();
		}
		hooks.onMarkerOnlyNoOp(prepared.file, prepared.wasNewFile);
		return;
	}
	if (result.kind === "failed") {
		await hooks.onCommitFailure(result.reason);
		return;
	}

	// Ensure every committed outcome has marked commit before post-commit side effects run.
	markCommitted();
	await hooks.onFinish(
		prepared.file,
		{
			effect: result.effect,
			captureIsNoOp: result.captureIsNoOp,
			cursor: result.cursor,
			marked: result.marked,
			templaterCursors: result.templaterCursors,
		},
		{
			wasNewFile: prepared.wasNewFile,
			isCanvasTriggered: prepared.isCanvasTriggered,
		},
	);
}
