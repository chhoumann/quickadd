import type ICaptureChoice from "../types/choices/ICaptureChoice";
import type { PropertyCapture } from "../types/choices/ICaptureChoice";

export type CaptureAction =
	| "top"
	| "bottom"
	| "insertAfter"
	| "insertBefore"
	| "currentLine"
	| "newLineAbove"
	| "newLineBelow"
	| "activeFileTop";

export type WritePosition =
	| "property"
	| "after"
	| "before"
	| "newLineAbove"
	| "newLineBelow"
	| "activeTop"
	| "bottom"
	| "top";

export type CliWritePosition =
	| "property"
	| "after"
	| "before"
	| "newLineAbove"
	| "newLineBelow"
	| "cursor"
	| "bottom"
	| "top";

/**
 * Resolved write-position decision for a non-property Capture choice.
 */
export type CaptureTextWritePosition =
	| { kind: "top"; activeFile: boolean }
	| { kind: "bottom" }
	| { kind: "currentLine" }
	| { kind: "newLine"; direction: "above" | "below" }
	| { kind: "insertAfter"; insertAfter: ICaptureChoice["insertAfter"] }
	| { kind: "insertBefore"; insertBefore: NonNullable<ICaptureChoice["insertBefore"]> };

/**
 * Single authoritative write-position decision for a Capture choice.
 *
 * Every consumer — `CaptureChoiceFormatter` (runtime placement),
 * `CaptureChoiceEngine` (dispatch, notices, canvas guards, heading picker),
 * `WritePositionSetting.svelte` (builder dropdown, subfields, canvas notice),
 * and CLI inspection (`quickadd:list` / `currentNoteUse`) — derives its
 * behavior from this resolver so flag precedence can never drift.
 */
export type CaptureWritePosition =
	| { kind: "property"; propertyCapture: PropertyCapture }
	| CaptureTextWritePosition;

/**
 * Resolves where a non-property Capture writes:
 *
 * - On the active file without a line target, the cursor-side settings win: a
 *   new-line capture, then the active-file position, then legacy `prepend`
 *   (which always meant the bottom).
 * - Everywhere else a bottom write beats a line target, and insert-after beats
 *   insert-before.
 */
export function resolveCaptureTextWritePosition(choice: ICaptureChoice): CaptureTextWritePosition {
	const insertAfter = choice.insertAfter;
	const insertBefore = choice.insertBefore;
	const lineTarget = !!insertAfter?.enabled || !!insertBefore?.enabled;
	if (choice.captureToActiveFile && !lineTarget) {
		if (choice.newLineCapture?.enabled) {
			return {
				kind: "newLine",
				direction: choice.newLineCapture.direction === "above" ? "above" : "below",
			};
		}
		if (choice.activeFileWritePosition === "top") {
			return { kind: "top", activeFile: true };
		}
		if (choice.activeFileWritePosition === "bottom" || choice.prepend) {
			return { kind: "bottom" };
		}
		return { kind: "currentLine" };
	}
	if (choice.prepend || (choice.captureToActiveFile && choice.activeFileWritePosition === "bottom")) {
		return { kind: "bottom" };
	}
	if (insertAfter?.enabled) {
		return { kind: "insertAfter", insertAfter };
	}
	if (insertBefore?.enabled) {
		return { kind: "insertBefore", insertBefore };
	}
	return { kind: "top", activeFile: false };
}

/**
 * Resolves the authoritative write position of a Capture choice, including
 * property capture precedence and hand-edited or imported flag combinations.
 */
export function resolveCaptureWritePosition(choice: ICaptureChoice): CaptureWritePosition {
	if (choice.propertyCapture) {
		return { kind: "property", propertyCapture: choice.propertyCapture };
	}
	return resolveCaptureTextWritePosition(choice);
}

/** Maps a resolved text write position to its `CaptureAction` tag. */
export function toCaptureAction(position: CaptureTextWritePosition): CaptureAction {
	switch (position.kind) {
		case "top":
			return position.activeFile ? "activeFileTop" : "top";
		case "bottom":
			return "bottom";
		case "currentLine":
			return "currentLine";
		case "newLine":
			return position.direction === "above" ? "newLineAbove" : "newLineBelow";
		case "insertAfter":
			return "insertAfter";
		case "insertBefore":
			return "insertBefore";
	}
}

/**
 * Maps a resolved write position to the choice builder's Write position
 * dropdown value. `top` means the top of the target file, or the cursor when
 * capturing to the active file.
 */
export function toWritePosition(position: CaptureWritePosition): WritePosition {
	switch (position.kind) {
		case "property":
			return "property";
		case "top":
			return position.activeFile ? "activeTop" : "top";
		case "bottom":
			return "bottom";
		case "currentLine":
			return "top";
		case "newLine":
			return position.direction === "above" ? "newLineAbove" : "newLineBelow";
		case "insertAfter":
			return "after";
		case "insertBefore":
			return "before";
	}
}

/**
 * Maps a resolved write position to the CLI `quickadd:list` position label,
 * keeping `cursor` distinct from `top` without re-reading choice flags.
 */
export function toCliWritePosition(position: CaptureWritePosition): CliWritePosition {
	switch (position.kind) {
		case "property":
			return "property";
		case "top":
			return "top";
		case "bottom":
			return "bottom";
		case "currentLine":
			return "cursor";
		case "newLine":
			return position.direction === "above" ? "newLineAbove" : "newLineBelow";
		case "insertAfter":
			return "after";
		case "insertBefore":
			return "before";
	}
}

/** Whether a resolved write position writes through the current note's editor at its cursor. */
export function isCursorWritePosition(
	position: CaptureWritePosition,
): position is Extract<CaptureTextWritePosition, { kind: "currentLine" | "newLine" }> {
	return position.kind === "currentLine" || position.kind === "newLine";
}

/**
 * The choice with its cursor position replaced by the position its other
 * settings give: the bottom when it captures to the bottom, else the top. Used
 * when no active editor shows the current note (a run that named it with
 * `current=`), so the capture is written through the vault instead of failing.
 */
export function withoutCursorPosition(choice: ICaptureChoice): ICaptureChoice {
	return {
		...choice,
		activeFileWritePosition:
			choice.prepend || choice.activeFileWritePosition === "bottom" ? "bottom" : "top",
		newLineCapture: { ...choice.newLineCapture, enabled: false },
	};
}

/** Whether a Capture's selected text answers its {{VALUE}}: its own setting, else the global one, on by default. */
export function usesSelectionAsCaptureValue(
	choice: Pick<ICaptureChoice, "useSelectionAsCaptureValue">,
	settings: { useSelectionAsCaptureValue?: boolean },
): boolean {
	return typeof choice.useSelectionAsCaptureValue === "boolean"
		? choice.useSelectionAsCaptureValue
		: settings.useSelectionAsCaptureValue ?? true;
}
