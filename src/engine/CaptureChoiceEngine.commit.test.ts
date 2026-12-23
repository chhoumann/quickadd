import { type MarkdownView, Notice } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureRun, copyImageToClipboard, showInEditor } from "../../tests/helpers/captureRun";
import { installTemplater } from "../../tests/helpers/memoryApp";
import { promptCancelled } from "../errors/UserCancelError";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import { InputPromptDraftHandler } from "../utils/InputPromptDraftHandler";
import { InputPromptDraftStore } from "../utils/InputPromptDraftStore";
import { insertFileLinkToCurrentNote } from "../utils/editorInsertion";
import type ICaptureChoice from "../types/choices/ICaptureChoice";

// What a Capture leaves behind when a step fails: once a note holds the capture,
// the run has happened, and a later failure must not undo or repeat it.

vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));
vi.mock("../utils/editorInsertion", async (importOriginal) => ({
	...(await importOriginal<object>()),
	insertFileLinkToCurrentNote: vi.fn(),
}));

const prompt = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock("../gui/InputPrompt", () => ({ default: class { factory() { return { Prompt: prompt }; } } }));

const notices = (Notice as unknown as { instances: Array<{ message: string }> }).instances;
const IMAGE = "Clipboard image 2026-01-02 03.04.05.png";
const createNote = (choice: ICaptureChoice) => { choice.createFileIfItDoesntExist.enabled = true; };
const createFromTemplate = (choice: ICaptureChoice) => {
	choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 2, 3, 4, 5) });
	notices.length = 0;
	prompt.mockReset();
	vi.mocked(insertFileLinkToCurrentNote).mockReset();
	InputPromptDraftStore.getInstance().clearAll();
	return () => { vi.useRealTimers(); vi.restoreAllMocks(); };
});

describe("an image pasted by a capture", () => {
	beforeEach(copyImageToClipboard);

	const pasteImage = (choice: ICaptureChoice) => {
		choice.format = { enabled: true, format: "{{CLIPBOARD}}" };
		choice.appendLink = true;
	};

	it.each([
		["a note", { "Inbox.md": "" }, () => {}],
		["a note it creates", {}, createNote],
	])("stays when a step after writing it to %s fails", async (_target, notes, configure) => {
		vi.mocked(insertFileLinkToCurrentNote).mockRejectedValue(new Error("No editor to insert the link in."));
		const capture = captureRun({ notes, choice: (choice) => { pasteImage(choice); configure(choice); } });

		await capture.run();

		expect(insertFileLinkToCurrentNote).toHaveBeenCalledOnce();
		expect(capture.read("Inbox.md")).toBe(`![[${IMAGE}]]`);
		expect(capture.trashed).toEqual([]);
		expect(capture.outcome.mock.calls).toEqual([[expect.objectContaining({ status: "success" })]]);
	});

	it.each([
		["the cursor", "{{CLIPBOARD}}", {}, `old![[${IMAGE}]]`],
		["the cursor, with {{CURSOR}} after it", "{{CLIPBOARD}}{{CURSOR}}", {}, `old![[${IMAGE}]]`],
		["a new line", "{{CLIPBOARD}}", { newLineCapture: { enabled: true, direction: "below" } }, `old\n![[${IMAGE}]]`],
	] as const)("stays when a step after inserting it at %s fails", async (_where, format, position, written) => {
		vi.mocked(insertFileLinkToCurrentNote).mockRejectedValue(new Error("The link could not be added."));
		const capture = captureRun({ notes: { "Inbox.md": "old" }, choice: (choice) => {
			pasteImage(choice);
			Object.assign(choice, { captureToActiveFile: true, prepend: false, format: { enabled: true, format } }, position);
		} });
		showInEditor(capture);

		await capture.run();

		expect(insertFileLinkToCurrentNote).toHaveBeenCalledOnce();
		expect(capture.read("Inbox.md")).toBe(written);
		expect(capture.trashed).toEqual([]);
		expect(capture.outcome.mock.calls).toEqual([[expect.objectContaining({ status: "success" })]]);
	});

	it("stays when the note cannot be read back after its properties are filled in", async () => {
		const capture = captureRun({ notes: {}, variables: { tags: ["a", "b"] }, choice: (choice) => {
			createNote(choice);
			choice.format = { enabled: true, format: "---\ntags: {{VALUE:tags}}\n---\n{{CLIPBOARD}}" };
		} });
		const { fileManager: { processFrontMatter }, vault } = capture.spies;
		const fillIn = processFrontMatter.getMockImplementation();
		processFrontMatter.mockImplementation(async (file, change) => {
			await fillIn?.(file, change);
			vault.read.mockRejectedValue(new Error("The disk is busy."));
		});

		await capture.run();

		expect(capture.read("Inbox.md")).toBe(`---\ntags:\n  - a\n  - b\n---\n![[${IMAGE}]]`);
		expect(capture.trashed).toEqual([]);
	});

	it.each([
		["a note", { "Inbox.md": "old\n" }, () => {}, "process"],
		["a note it creates", {}, createNote, "create"],
	] as const)("is removed when %s cannot be written", async (_target, notes, configure, write) => {
		const capture = captureRun({ notes, choice: (choice) => { pasteImage(choice); configure(choice); } });
		capture.spies.vault[write].mockRejectedValue(new Error("The disk is full."));

		await capture.run();

		expect(capture.read("Inbox.md")).toBe((notes as Record<string, string>)["Inbox.md"]);
		expect(capture.trashed).toEqual([IMAGE]);
		expect(capture.outcome.mock.calls).toEqual([[{ status: "error", reason: "The disk is full." }]]);
	});

	// The reason goes with the outcome, so a CLI caller is told too (#1603).
	it("is removed when there is no editor to insert it in", async () => {
		const capture = captureRun({ choice: (choice) => {
			pasteImage(choice);
			choice.captureToActiveFile = true;
			choice.prepend = false;
			choice.newLineCapture = { enabled: true, direction: "below" };
		} });
		capture.spies.workspace.getActiveFile.mockReturnValue(capture.file("Inbox.md"));

		await capture.run();

		expect(capture.trashed).toEqual([IMAGE]);
		expect(capture.outcome.mock.calls).toEqual([[{ status: "error", reason: expect.stringContaining("no active Markdown editor") }]]);
	});
});

it("reports a property capture once, as done, when a step after it fails", async () => {
	vi.mocked(insertFileLinkToCurrentNote).mockRejectedValue(new Error("No editor to insert the link in."));
	const capture = captureRun({ notes: { "Inbox.md": "Body\n" }, choice: (choice) => {
		choice.propertyCapture = { property: { kind: "named", format: "status" }, action: "set", createIfMissing: true, sort: "none" };
		choice.appendLink = true;
	} });

	await capture.run();

	expect(insertFileLinkToCurrentNote).toHaveBeenCalledOnce();
	expect(capture.read("Inbox.md")).toBe("---\nstatus: captured\n---\nBody\n");
	expect(notices[0].message).toBe("Captured to 'status' in 'Inbox'");
	expect(capture.outcome.mock.calls).toEqual([[{ status: "success", file: capture.file("Inbox.md"), effect: "changed" }]]);
});

describe("Templater after a capture", () => {
	const NOTHING = "<%* /* nothing */ %>";

	it("is announced for a note the capture created, even when nothing is left to capture", async () => {
		const capture = captureRun({
			notes: { "Template.md": "# Log\n" },
			choice: (choice) => {
				createFromTemplate(choice);
				choice.format = { enabled: true, format: `{{CURSOR}}${NOTHING}` };
			},
		});
		const templater = installTemplater(capture, (text) => text.replace(NOTHING, ""));

		await capture.run();

		expect(capture.read("Inbox.md")).toBe("# Log\n");
		expect(capture.outcome.mock.calls).toEqual([[{ status: "success", file: capture.file("Inbox.md"), effect: "created" }]]);
		expect(notices.map(({ message }) => message)).toEqual(["Created 'Inbox' — nothing to capture (no content)"]);
		expect(templater.announced()).toBe(true);
	});

	it("is not announced when nothing is left to capture in a note that was already there", async () => {
		const capture = captureRun({
			notes: { "Inbox.md": "old\n" },
			choice: (choice) => { choice.format = { enabled: true, format: `{{CURSOR}}${NOTHING}` }; },
		});
		const templater = installTemplater(capture, (text) => text.replace(NOTHING, ""));

		await capture.run();

		expect(capture.read("Inbox.md")).toBe("old\n");
		expect(capture.outcome.mock.calls).toEqual([[{ status: "success", file: capture.file("Inbox.md"), effect: "unchanged" }]]);
		expect(templater.announced()).toBe(false);
		expect(templater.teardown).toHaveBeenCalledOnce();
	});

	it("is not announced for a capture that had no editor to go in", async () => {
		const capture = captureRun({ choice: (choice) => {
			choice.captureToActiveFile = true;
			choice.prepend = false;
			choice.format = { enabled: true, format: "<% now %>" };
		} });
		const templater = installTemplater(capture, (text) => text.replace("<% now %>", "03:04"));
		capture.spies.workspace.getActiveFile.mockReturnValue(capture.file("Inbox.md"));

		await capture.run();

		expect(capture.outcome.mock.calls).toEqual([[{ status: "error", reason: expect.stringContaining("no active Markdown editor") }]]);
		expect(templater.announced()).toBe(false);
		expect(templater.teardown).toHaveBeenCalledOnce();
	});

	it("is announced for a written capture and not for one that could not be written", async () => {
		const choice = (choice: ICaptureChoice) => { choice.format = { enabled: true, format: "<% now %>" }; };
		const render = (text: string) => text.replace("<% now %>", "03:04");
		const written = captureRun({ choice });
		const templater = installTemplater(written, render);
		await written.run();
		expect(written.read("Inbox.md")).toBe("03:04");
		expect(templater.announced()).toBe(true);

		const failed = captureRun({ choice });
		const unused = installTemplater(failed, render);
		failed.spies.vault.process.mockRejectedValue(new Error("The disk is full."));
		await failed.run();
		expect(unused.announced()).toBe(false);
		expect(unused.teardown).toHaveBeenCalledOnce();
	});
});

describe("a note the capture creates", () => {
	it("gets the name in Capture to as its title, with line breaks folded", async () => {
		const capture = captureRun({ notes: {}, choice: (choice) => {
			createNote(choice);
			choice.captureTo = "Issues/Issue\n221";
			choice.format = { enabled: true, format: "# {{title}}" };
		} });
		await capture.run();
		expect(capture.read("Issues/Issue 221.md")).toBe("# Issue 221");
	});

	it("is not created for a capture that is only a cursor marker", async () => {
		const capture = captureRun({ notes: {}, choice: (choice) => {
			createNote(choice);
			choice.format = { enabled: true, format: "{{CURSOR}}" };
		} });
		await capture.run();
		expect(capture.spies.vault.create).not.toHaveBeenCalled();
		expect(notices.map(({ message }) => message)).toEqual(["Nothing to capture (no content)"]);
		expect(capture.outcome.mock.calls).toEqual([[{ status: "success", file: undefined, effect: "unchanged" }]]);
	});

	it("keeps the lists in its template's properties as lists", async () => {
		const capture = captureRun({
			notes: { "Template.md": "---\ntags: {{VALUE:tags}}\n---\n" }, variables: { tags: ["a", "b"] }, choice: createFromTemplate,
		});
		await capture.run();
		expect(capture.read("Inbox.md")).toBe("---\ntags:\n  - a\n  - b\n---\ncaptured");
	});

	it("holds an answer to its template as it was typed, even when nothing is captured into it", async () => {
		const NOTHING = "<%* /* nothing */ %>";
		const capture = captureRun({
			notes: { "Template.md": "# {{VALUE:topic}}\n" }, variables: { topic: "{{x}} <% y %>" },
			choice: (choice) => {
				createFromTemplate(choice);
				choice.format = { enabled: true, format: `{{CURSOR}}${NOTHING}` };
			},
		});
		installTemplater(capture, (text) => text.replace(NOTHING, ""));
		await capture.run();
		expect(capture.read("Inbox.md")).toBe("# {{x}} <% y %>\n");
	});

	it.each([
		[false, "From .\ncaptured"],
		[true, undefined],
	])("needs an active note for {{LINKCURRENT}} in its template when the link requires one: %s", async (requireActiveFile, written) => {
		const capture = captureRun({ notes: { "Template.md": "From {{LINKCURRENT}}.\n" }, choice: (choice) => {
			createFromTemplate(choice);
			choice.appendLink = { enabled: true, requireActiveFile, placement: "replaceSelection" };
		} });
		await capture.run();
		expect(capture.read("Inbox.md")).toBe(written);
	});

	// Nobody should answer prompts for a note that cannot be created (#1591).
	it("is refused for a name Obsidian rejects before anything is asked", async () => {
		const pickHeading = vi.spyOn(InputSuggester, "Suggest").mockResolvedValue("## Today");
		const capture = captureRun({ notes: {}, choice: (choice) => {
			createNote(choice);
			choice.captureTo = "Bad: Title.md";
			choice.format = { enabled: true, format: "{{VALUE}}" };
			choice.prepend = false;
			choice.insertAfter = { ...choice.insertAfter, enabled: true, promptHeading: true };
		} });

		await capture.run();

		expect(pickHeading).not.toHaveBeenCalled();
		expect(prompt).not.toHaveBeenCalled();
		expect(capture.spies.vault.create).not.toHaveBeenCalled();
		expect(capture.aborted).toHaveBeenCalledOnce();
	});

	// macOS and Linux allow such a name, so a note from outside Obsidian can have one.
	it("does not stop a capture into an existing note with such a name (#1591)", async () => {
		const capture = captureRun({ notes: { "Bad: Title.md": "old\n" }, choice: (choice) => {
			createNote(choice);
			choice.captureTo = "Bad: Title.md";
		} });
		await capture.run();
		expect(capture.read("Bad: Title.md")).toBe("old\ncaptured");
	});

	it("is not created when a prompt of its template is cancelled", async () => {
		copyImageToClipboard();
		prompt.mockRejectedValue(promptCancelled());
		const capture = captureRun({ notes: { "Template.md": "# {{VALUE:topic}}\n" }, choice: createFromTemplate });

		await capture.run();

		expect(prompt).toHaveBeenCalledOnce();
		expect(capture.spies.vault.create).not.toHaveBeenCalled();
		expect(capture.aborted).toHaveBeenCalledOnce();
		expect(capture.outcome).not.toHaveBeenCalled();
		expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
	});
});

it("keeps a submitted answer as a draft until its capture is written", async () => {
	const field = { kind: "single", header: "Log", placeholder: "" } as const;
	const offered: string[] = [];
	// What the real prompt does with its draft.
	prompt.mockImplementation(async () => {
		const draft = new InputPromptDraftHandler(field, () => true);
		offered.push(draft.hydrate(""));
		const answer = offered.at(-1) || "remember this";
		draft.markChanged();
		draft.persist(answer, true);
		return answer;
	});
	const store = InputPromptDraftStore.getInstance();
	const attempt = async (fail: boolean) => {
		const capture = captureRun({ choice: (choice) => { choice.format = { enabled: true, format: "{{VALUE}}" }; } });
		if (fail) capture.spies.vault.process.mockRejectedValue(new Error("The disk is full."));
		const scope = store.beginExecutionScope();
		await capture.run();
		store.commitExecutionScope(scope);
		return capture.read("Inbox.md");
	};

	expect(await attempt(true)).toBe("");
	expect(await attempt(false)).toBe("remember this");
	await attempt(false);
	expect(offered).toEqual(["", "remember this", ""]);
});

it("reads the selection as the value only when the choice or the settings say so", async () => {
	prompt.mockResolvedValue("typed");
	const captured = async (setting: boolean, override?: boolean) => {
		const capture = captureRun({
			settings: { useSelectionAsCaptureValue: setting },
			choice: (choice) => {
				choice.format = { enabled: true, format: "{{VALUE}}" };
				choice.useSelectionAsCaptureValue = override;
			},
		});
		const view = { editor: { getSelection: () => "selected" } } as unknown as MarkdownView;
		capture.spies.workspace.getActiveViewOfType.mockReturnValue(view);
		await capture.run();
		return capture.read("Inbox.md");
	};
	expect(await captured(false)).toBe("typed");
	expect(await captured(true)).toBe("selected");
	expect(await captured(true, false)).toBe("typed");
	expect(await captured(false, true)).toBe("selected");
});
