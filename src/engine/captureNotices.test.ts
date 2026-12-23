import { TFile } from "obsidian";
import { expect, it } from "vitest";
import { createCaptureChoice } from "../types/choices/createChoice";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import { resolveCaptureWritePosition } from "../utils/captureAction";
import { capturedNotice, nothingCapturedNotice } from "./captureNotices";

const file = Object.assign(new TFile(), { path: "Log/Inbox.md", basename: "Inbox" });
const line = { insertAtEnd: false, considerSubsections: false, createIfNotFound: false, createIfNotFoundLocation: "" };

function noticeFor(configure: Partial<ICaptureChoice>, { wasNewFile = false, heading = null as string | null } = {}) {
	const choice = Object.assign(createCaptureChoice("Log"), configure);
	return capturedNotice(file, { position: resolveCaptureWritePosition(choice), wasNewFile, heading });
}

it.each<[string, Partial<ICaptureChoice>]>([
	["Captured to top of 'Inbox'", {}],
	["Captured to bottom of 'Inbox'", { prepend: true }],
	["Captured to current line in 'Inbox'", { captureToActiveFile: true }],
	["Captured on a new line above cursor in 'Inbox'", { captureToActiveFile: true, newLineCapture: { enabled: true, direction: "above" } }],
	["Captured to 'Inbox' under '## Log'", { insertAfter: { ...line, enabled: true, after: "## Log" } }],
	["Captured to 'Inbox' before '## Later'", { insertBefore: { ...line, enabled: true, before: "## Later" } }],
])("says %j", (expected, choice) => {
	expect(noticeFor(choice)).toBe(expected);
});

it("names the heading that was used instead of the one in the settings", () => {
	const insertAfter = { ...line, enabled: true, after: "## {{DATE}}" };
	expect(noticeFor({ insertAfter }, { heading: "## 2026-01-02" })).toBe("Captured to 'Inbox' under '## 2026-01-02'");
});

it("says a note was created, whatever the position", () => {
	expect(noticeFor({ insertAfter: { ...line, enabled: true, after: "## Log" } }, { wasNewFile: true })).toBe("Created and captured to 'Inbox'");
	expect(nothingCapturedNotice(file, true)).toBe("Created 'Inbox' — nothing to capture (no content)");
	expect(nothingCapturedNotice(file, false)).toBe("Nothing to capture — 'Inbox' unchanged");
});
