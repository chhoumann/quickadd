import type { TFile } from "obsidian";
import type { CaptureWritePosition } from "../utils/captureAction";

/**
 * What the success notice says. `heading` is the heading the capture resolved to
 * at run time, named instead of the configured line.
 */
export function capturedNotice(
	file: TFile,
	{ position, wasNewFile, heading }: { position: CaptureWritePosition; wasNewFile: boolean; heading: string | null },
): string {
	const fileName = `'${file.basename}'`;
	if (wasNewFile) return `Created and captured to ${fileName}`;
	switch (position.kind) {
		case "currentLine":
			return `Captured to current line in ${fileName}`;
		case "newLine":
			return `Captured on a new line ${position.direction} cursor in ${fileName}`;
		case "top":
		case "bottom":
			return `Captured to ${position.kind} of ${fileName}`;
		case "insertAfter": {
			const line = heading ?? position.insertAfter.after;
			return `Captured to ${fileName}${line ? ` under '${line}'` : ""}`;
		}
		case "insertBefore": {
			const line = position.insertBefore.before;
			return `Captured to ${fileName}${line ? ` before '${line}'` : ""}`;
		}
		case "property":
			return `Captured to ${fileName}`;
	}
}

/** Said instead when the payload is blank. A note create-if-not-found made is still named. */
export function nothingCapturedNotice(file: TFile, wasNewFile: boolean): string {
	return wasNewFile
		? `Created '${file.basename}' — nothing to capture (no content)`
		: `Nothing to capture — '${file.basename}' unchanged`;
}
