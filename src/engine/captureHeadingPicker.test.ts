import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { UserCancelError } from "../errors/UserCancelError";
import { pickCaptureHeading } from "./captureHeadingPicker";

const { suggest } = vi.hoisted(() => ({
	suggest: vi.fn<(app: App, labels: string[], lines: string[], options: { allowCustomValue: boolean; emptyStateText: string }) => Promise<string>>(),
}));
vi.mock("../gui/InputSuggester/inputSuggester", () => ({ default: { Suggest: suggest } }));

const HEADING_NOTE = "# Title\n\nintro\n\n## Tasks\n- a\n\n### Subtask\n- b\n\n## Notes\ntext";

function pick(content = HEADING_NOTE, { allowCreate = false, interactive = true } = {}) {
	return pickCaptureHeading({} as App, { ...createChoiceExecutor(), interactive }, {
		content,
		choiceName: "Log",
		allowCreate,
	});
}

/** The rows the picker showed: what a row reads, and the line it stands for. */
function offered() {
	const [, labels, lines] = suggest.mock.calls[0];
	return labels.map((label, index) => [label, lines[index]]);
}

describe("pickCaptureHeading (#738)", () => {
	beforeEach(() => {
		suggest.mockReset().mockResolvedValue("## Tasks");
	});

	it("stops when nothing was picked", async () => {
		suggest.mockResolvedValue("");
		await expect(pick()).rejects.toThrow("No heading selected for capture.");
	});

	it("offers each heading's own line, indented by level", async () => {
		await pick();
		expect(offered()).toEqual([
			["Title", "# Title"],
			["  Tasks", "## Tasks"],
			["    Subtask", "### Subtask"],
			["  Notes", "## Notes"],
		]);
	});

	it("offers only lines Obsidian reads as headings (#1987)", async () => {
		await pick([
			"---",
			"tags: log",
			"# owner: me",
			"---",
			"## Log",
			"```bash",
			"# comment",
			"```",
			"####### seven",
			"   ### Indented",
			"Setext",
			"======",
			"## Next",
		].join("\n"));
		// A setext heading's own line is its text, not a line a capture can be
		// inserted after without splitting the heading from its underline.
		// Without indentation: the insert-after search compares lines with their
		// leading whitespace trimmed.
		expect(offered()).toEqual([
			["  Log", "## Log"],
			["    Indented", "### Indented"],
			["  Next", "## Next"],
		]);
	});

	it("offers the headings of a CRLF note without the carriage return (#2022)", async () => {
		await pick("## Log\r\n- first\r\n### Sub\r\n- sub\r\n");
		expect(offered()).toEqual([["  Log", "## Log"], ["    Sub", "### Sub"]]);
	});

	it("returns the line to search for and the heading to name in the notice", async () => {
		expect(await pick()).toMatchObject({ line: "## Tasks", heading: "Tasks" });
	});

	it("takes a typed heading as both when the note has none", async () => {
		suggest.mockResolvedValue("## New Heading");
		expect(await pick("just body text\nmore", { allowCreate: true })).toEqual({
			line: "## New Heading",
			heading: "## New Heading",
		});
		expect(offered()).toEqual([]);
	});

	it.each([
		{ allowCreate: false, emptyState: "No headings found in the target note" },
		{ allowCreate: true, emptyState: "No headings found — type a heading to create" },
	])("invites a new heading only when it would be created: $allowCreate", async ({ allowCreate, emptyState }) => {
		await pick(HEADING_NOTE, { allowCreate });
		expect(suggest.mock.calls[0][3]).toMatchObject({ allowCustomValue: allowCreate, emptyStateText: emptyState });
	});

	it("aborts without opening the picker on a non-interactive run", async () => {
		await expect(pick(HEADING_NOTE, { interactive: false })).rejects.toBeInstanceOf(ChoiceAbortError);
		expect(suggest).not.toHaveBeenCalled();
	});

	it("reports a dismissed picker as a cancelled run", async () => {
		suggest.mockRejectedValue("no input given.");
		await expect(pick()).rejects.toBeInstanceOf(UserCancelError);
	});
});
