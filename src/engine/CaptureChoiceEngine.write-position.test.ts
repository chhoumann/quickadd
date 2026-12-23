import { beforeEach, describe, expect, it, vi } from "vitest";
import { Notice } from "obsidian";
import { captureRun } from "../../tests/helpers/captureRun";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import type ICaptureChoice from "../types/choices/ICaptureChoice";

// The real CaptureChoiceFormatter places the text, so the engine's notice and
// the formatter's placement are checked against each other.
vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));

const notices = (Notice as unknown as { instances: Array<{ message: string }> }).instances;

async function capture(configure: (choice: ICaptureChoice) => void) {
	const { run, read } = captureRun({
		notes: { "Inbox.md": "# Inbox\n## Log\n- old\n## Later\n" },
		choice: (choice) => {
			choice.prepend = false;
			choice.format = { enabled: true, format: "- new\n" };
			configure(choice);
		},
	});
	await run();
	return { written: read("Inbox.md"), notice: notices.at(-1)?.message };
}

describe("Capture write position", () => {
	beforeEach(() => {
		notices.length = 0;
	});

	// A hand-edited or imported choice can carry both flags. The notice must name
	// the position the formatter actually wrote to.
	it.each([
		["insert after", (choice: ICaptureChoice) => {
			choice.insertAfter.enabled = true;
			choice.insertAfter.after = "## Log";
		}],
		["insert before", (choice: ICaptureChoice) => {
			choice.insertBefore = { enabled: true, before: "## Later", createIfNotFound: false, createIfNotFoundLocation: "top" };
		}],
	])("reports the bottom write it makes when prepend and %s are both set", async (_label, lineTarget) => {
		const { written, notice } = await capture((choice) => {
			choice.prepend = true;
			lineTarget(choice);
		});

		expect(written).toBe("# Inbox\n## Log\n- old\n## Later\n- new\n");
		expect(notice).toBe("Captured to bottom of 'Inbox'");
	});

	it("reports an insert-after write under its heading", async () => {
		const { written, notice } = await capture((choice) => {
			choice.insertAfter.enabled = true;
			choice.insertAfter.after = "## Log";
		});

		expect(written).toBe("# Inbox\n## Log\n- old\n- new\n## Later\n");
		expect(notice).toBe("Captured to 'Inbox' under '## Log'");
	});

	it("writes under the heading picked at capture time and names it in the notice", async () => {
		const suggest = vi.spyOn(InputSuggester, "Suggest").mockResolvedValue("## Log");
		const { written, notice } = await capture((choice) => {
			choice.insertAfter.enabled = true;
			choice.insertAfter.promptHeading = true;
		});

		expect(suggest).toHaveBeenCalledOnce();
		expect(written).toBe("# Inbox\n## Log\n- old\n- new\n## Later\n");
		expect(notice).toBe("Captured to 'Inbox' under 'Log'");
	});

	it("skips the heading picker and writes to bottom when prepend overrides insertAfter.promptHeading", async () => {
		const { written, notice } = await capture((choice) => {
			choice.prepend = true;
			choice.insertAfter.enabled = true;
			choice.insertAfter.promptHeading = true;
			choice.insertAfter.after = "";
		});

		expect(written).toBe("# Inbox\n## Log\n- old\n## Later\n- new\n");
		expect(notice).toBe("Captured to bottom of 'Inbox'");
	});
});
