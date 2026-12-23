import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
import { showInEditor } from "../../tests/helpers/captureRun";
import { createTemplateChoice } from "../types/choices/createChoice";
import type ITemplateChoice from "../types/choices/ITemplateChoice";
import { insertFileLinkToCurrentNote, setMarkdownCursorsAtOffsets } from "../utils/editorInsertion";
import { TemplateChoiceEngine } from "./TemplateChoiceEngine";

vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));
vi.mock("../utils/editorInsertion", async (importOriginal) => ({
	...(await importOriginal<object>()),
	insertFileLinkToCurrentNote: vi.fn(),
	setMarkdownCursorsAtOffsets: vi.fn(() => true),
}));

function templateRun(template: string, configure: (choice: ITemplateChoice) => void, notes: Record<string, string> = {}) {
	const memory = createMemoryApp({ "Template.md": template, ...notes });
	const choice = createTemplateChoice("New note");
	choice.templatePath = "Template.md";
	choice.fileNameFormat = { enabled: true, format: "Inbox" };
	configure(choice);
	const outcome = vi.fn();
	const executor = Object.assign(createChoiceExecutor(), { interactive: true, recordExecutionResult: outcome, signalAbort: vi.fn() });
	const plugin = { settings: { globalVariables: {}, choices: [] } } as never;
	return { ...memory, outcome, run: () => new TemplateChoiceEngine(memory.app, plugin, testFormatterRuntime(memory.app, plugin), choice, executor).run() };
}

beforeEach(() => {
	vi.mocked(insertFileLinkToCurrentNote).mockReset().mockResolvedValue(true);
	vi.mocked(setMarkdownCursorsAtOffsets).mockClear();
});

it.each([
	["may be empty when the link does not require an active note", false, "From ."],
	["stops the run when the link requires one", true, undefined],
])("{{LINKCURRENT}} without an active note %s", async (_what, requireActiveFile, written) => {
	const run = templateRun("From {{LINKCURRENT}}.", (choice) => {
		choice.appendLink = { enabled: true, requireActiveFile, placement: "replaceSelection" };
	});
	await run.run();
	expect(run.read("Inbox.md")).toBe(written);
});

describe("the cursor after a template that sets it", () => {
	// The template is added to the note in the editor, so the note stays open.
	const appendToOpenNote = (choice: ITemplateChoice) => {
		choice.fileExistsBehavior = { kind: "apply", mode: "appendBottom" };
	};
	const cursors = () => vi.mocked(setMarkdownCursorsAtOffsets).mock.calls.map(([, , offsets, content]) => [offsets, content]);

	it("goes to the marker", async () => {
		const run = templateRun("Dear {{CURSOR}},", appendToOpenNote, { "Inbox.md": "old\n" });
		showInEditor(run);
		await run.run();
		expect(run.read("Inbox.md")).toBe("old\n\nDear ,");
		expect(cursors()).toEqual([[["old\n\nDear ".length], "old\n\nDear ,"]]);
	});

	it("moves along with a link added above it", async () => {
		const run = templateRun("Dear {{CURSOR}},", (choice) => {
			appendToOpenNote(choice);
			choice.appendLink = true;
		}, { "Inbox.md": "old\n" });
		showInEditor(run);
		vi.mocked(insertFileLinkToCurrentNote).mockImplementation(async (_app, _file, _current, _options, onMutation) => {
			const before = run.read("Inbox.md") ?? "";
			run.write("Inbox.md", `[[Inbox]]${before}`);
			onMutation?.({ filePath: "Inbox.md", before, after: `[[Inbox]]${before}`, edits: [{ from: 0, to: 0, text: "[[Inbox]]" }] });
			return true;
		});
		await run.run();
		expect(cursors()).toEqual([[["[[Inbox]]old\n\nDear ".length], "[[Inbox]]old\n\nDear ,"]]);
	});
});
