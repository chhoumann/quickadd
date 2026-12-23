// @vitest-environment jsdom
import { prepareFuzzySearch } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
import { QA_INTERNAL_CAPTURE_TARGET_FILE_PATH } from "../constants";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { CaptureChoiceFormatter } from "../formatters/captureChoiceFormatter";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import type { PromptProvider } from "../interactive/promptProvider";
import { createCaptureChoice } from "../types/choices/createChoice";
import { CaptureTarget } from "./CaptureTarget";

vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));

interface Setup {
	/** What "Capture to" says. Null captures to the active file. */
	captureTo: string | null;
	notes?: Record<string, string> | string[];
	/** "Create file if it doesn't exist". */
	create?: boolean;
	/** A target picked before the run, through the variable the form and the CLI use. */
	preselected?: string;
	executor?: Partial<IChoiceExecutor>;
}

function setup({ captureTo, notes = {}, create = false, preselected, executor: overrides }: Setup) {
	const memory = createMemoryApp(Array.isArray(notes) ? Object.fromEntries(notes.map((path) => [path, ""])) : notes);
	const choice = createCaptureChoice("Log");
	choice.captureTo = captureTo ?? "";
	choice.captureToActiveFile = captureTo === null;
	choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: create };
	const executor = Object.assign(createChoiceExecutor(), { interactive: true }, overrides);
	if (preselected !== undefined) executor.variables.set(QA_INTERNAL_CAPTURE_TARGET_FILE_PATH, preselected);
	const plugin = { settings: { globalVariables: {}, choices: [] } } as never;
	const formatter = new CaptureChoiceFormatter(memory.app, plugin, executor, testFormatterRuntime(memory.app, plugin));
	return { ...memory, target: new CaptureTarget(memory.app, choice, formatter, executor) };
}

const resolve = (options: Setup) => setup(options).target.resolvePath();

type PickerArguments = Parameters<typeof InputSuggester.Suggest>;

/** Answers the picker with `answer` and returns what the picker was shown. */
function picker(answer: string | Error) {
	const suggest = vi.spyOn(InputSuggester, "Suggest").mockImplementation(async () => {
		if (answer instanceof Error) throw answer;
		return answer;
	});
	return {
		suggest,
		get labels() { return (suggest.mock.calls[0] as PickerArguments)[1]; },
		get paths() { return (suggest.mock.calls[0] as PickerArguments)[2]; },
		get options() { return (suggest.mock.calls[0] as PickerArguments)[3] ?? {}; },
	};
}

afterEach(() => vi.restoreAllMocks());

describe("CaptureTarget with a fixed note", () => {
	it.each([
		["Inbox", "Inbox.md"],
		["Inbox.md", "Inbox.md"],
		["/Notes/Inbox", "Notes/Inbox.md"],
		["Issue\n221", "Issue 221.md"],
		["Boards/Map.canvas", "Boards/Map.canvas"],
		["Boards/Map.CANVAS", "Boards/Map.CANVAS"],
	])("resolves %j to %s without asking", async (captureTo, expected) => {
		const { suggest } = picker("unused");
		expect(await resolve({ captureTo })).toBe(expected);
		expect(suggest).not.toHaveBeenCalled();
	});

	it("resolves to the active note", async () => {
		const { target, spies, file } = setup({ captureTo: null, notes: ["Daily/Today.md"] });
		spies.workspace.getActiveFile.mockReturnValue(file("Daily/Today.md"));
		expect(await target.resolvePath()).toBe("Daily/Today.md");
	});

	it("says so when there is no active note", async () => {
		await expect(resolve({ captureTo: null })).rejects.toThrow("no active file");
	});

	it("refuses a .base file and a name that comes out empty", async () => {
		await expect(resolve({ captureTo: "Boards/Kanban.base" })).rejects.toThrow(ChoiceAbortError);
		await expect(resolve({ captureTo: "notes/.md" })).rejects.toThrow("file name is empty after formatting");
	});

	// On Windows, even looking for such a path would reach outside the vault.
	// A leading slash is not one of these: it means the vault root.
	it.each(["C:/secret.md", "C:\\secret.md"])("refuses %s before looking for it", async (captureTo) => {
		const { target, spies } = setup({ captureTo });
		await expect(target.resolvePath()).rejects.toThrow("outside the vault");
		expect(spies.vault.adapter.exists).not.toHaveBeenCalled();
	});

	it("formats a path without treating it as a folder to pick from", async () => {
		const { target } = setup({ captureTo: "Boards/", notes: ["Boards/Map.canvas"] });
		expect(await target.formatPath("Boards/Map.canvas")).toBe("Boards/Map.canvas");
	});
});

describe("CaptureTarget with a folder, tag or property", () => {
	const PROJECTS = {
		"Work/A.md": "---\ntype: draft\n---\n#work\n",
		"Work/B.md": "#work/later\n",
		"Archive/Existing.md": "nothing\n",
	};

	it.each([
		["a folder", "Work/", ["Work/A.md", "Work/B.md"]],
		["a folder with a line break in its name", "Work\n/", ["Work/A.md", "Work/B.md"]],
		["an existing folder without a slash", "Work", ["Work/A.md", "Work/B.md"]],
		["the whole vault", "", ["Archive/Existing.md", "Work/A.md", "Work/B.md"]],
		["a tag, with the tags nested under it", "#work", ["Work/A.md", "Work/B.md"]],
		["a property", "property:type=draft", ["Work/A.md"]],
	])("asks which note of %s", async (_scope, captureTo, offered) => {
		const shown = picker("Work/A.md");
		expect(await resolve({ captureTo, notes: PROJECTS })).toBe("Work/A.md");
		expect([...shown.paths].sort()).toEqual(offered);
	});

	it("lists recently opened notes first, then by name, and searches title and path", async () => {
		const shown = picker("Inbox/Apple.md");
		const { target, spies } = setup({ captureTo: "Inbox/", notes: ["Inbox/Apple.md", "Inbox/Zebra.md", "Inbox/Mango.md"] });
		spies.workspace.getLastOpenFiles.mockReturnValue(["Inbox/Zebra.md"]);
		await target.resolvePath();

		expect(shown.paths).toEqual(["Inbox/Zebra.md", "Inbox/Apple.md", "Inbox/Mango.md"]);
		expect(shown.labels).toEqual(["Zebra", "Apple", "Mango"]);
		expect(shown.options.searchItems).toEqual(["Zebra Inbox/Zebra.md", "Apple Inbox/Apple.md", "Mango Inbox/Mango.md"]);
	});

	it("highlights a match in a titled note's file name on its path line", async () => {
		const path = "People/Thomas Anderson.md";
		const shown = picker(path);
		await resolve({ captureTo: "People/", notes: { [path]: "---\ntitle: The Matrix\n---\n" } });

		const el = document.createElement("div");
		const found = prepareFuzzySearch("thomas")(shown.options.searchItems?.[0] ?? "");
		shown.options.renderItem?.(path, el, found?.matches ?? []);
		expect(el.querySelector(".suggestion-title")?.textContent).toBe("The Matrix");
		expect([...el.querySelectorAll(".suggestion-highlight")].map((span) => span.textContent)).toEqual(["Thomas"]);
	});

	it.each([
		["Inbox/", "note", "Inbox/note.md"],
		["Inbox/", "Inbox/note", "Inbox/note.md"],
		["#empty", "note", "note.md"],
		["property:type=draft", "note", "note.md"],
	])("creates the name typed for an empty %s", async (captureTo, typed, expected) => {
		const shown = picker(typed);
		expect(await resolve({ captureTo, create: true })).toBe(expected);
		expect(shown.paths).toEqual([]);
		expect(shown.options).toMatchObject({
			allowCustomValue: true,
			placeholder: "Choose a note or type to create one",
			emptyStateText: "Type a note name to create it",
		});
		expect(shown.options.customValueLabel?.("note")).toBe("Create new note: note");
	});

	it.each([
		["Inbox/", "Folder Inbox/ is empty."],
		["#empty", "No files matched the capture target filters."],
		["property:type=draft", "No notes with property type=draft."],
	])("stops for an empty %s when it may not create a note", async (captureTo, message) => {
		const { suggest } = picker("unused");
		await expect(resolve({ captureTo })).rejects.toThrow(message);
		expect(suggest).not.toHaveBeenCalled();
	});

	it("stops when nothing was picked", async () => {
		picker("");
		await expect(resolve({ captureTo: "Work/", notes: PROJECTS })).rejects.toThrow("No file selected for capture.");
	});

	it("offers no new name when it may not create a note", async () => {
		const shown = picker("Work/A.md");
		await resolve({ captureTo: "Work/", notes: PROJECTS });
		expect(shown.options.allowCustomValue).toBe(false);
	});

	it("does not offer to create a name that already is a note", async () => {
		const folder = picker("Inbox/Apple.md");
		await resolve({ captureTo: "Inbox/", create: true, notes: { "Inbox/Apple.md": "---\naliases: [Pomme]\n---\n", "Inbox/Line Break.md": "" } });
		// A typed name is compared the way it would be written.
		for (const taken of ["Apple", "pomme", "Line\nBreak"]) expect(folder.options.valueExists?.(taken), taken).toBe(true);
		expect(folder.options.valueExists?.("Pear")).toBe(false);
		vi.restoreAllMocks();

		// A tag or property has no folder of its own, so a name is taken anywhere in the vault.
		const property = picker("Fresh");
		await resolve({ captureTo: "property:type=draft", create: true, notes: PROJECTS });
		expect(property.options.valueExists?.("Existing")).toBe(true);
		expect(property.options.valueExists?.("Fresh")).toBe(false);
	});

	describe("from a remote client", () => {
		const remote = (reply: string) => ({
			promptProvider: { suggester: vi.fn(async () => reply) } as unknown as PromptProvider,
		});

		// The client matches titles only: "neo" arrives as a new name.
		it("captures to the note whose alias was typed instead of creating one (#2062)", async () => {
			expect(await resolve({
				captureTo: "People/", create: true, executor: remote("neo"),
				notes: { "People/Thomas Anderson.md": "---\naliases: [Neo, The One]\n---\n" },
			})).toBe("People/Thomas Anderson.md");
		});

		it("refuses an existing note the picker did not offer", async () => {
			await expect(resolve({ captureTo: "#work", create: true, notes: PROJECTS, executor: remote("Existing") }))
				.rejects.toThrow("is not one of the notes this capture targets");
		});
	});

	it("stops a run that cannot ask", async () => {
		await expect(resolve({ captureTo: "Work/", notes: PROJECTS, executor: { interactive: false } }))
			.rejects.toThrow("this run is non-interactive");
	});
});

// The variable can be set by an obsidian:// link, the CLI or a {{VALUE:...}} token,
// so it must not send a capture to a note its choice would never offer.
describe("CaptureTarget with a target picked before the run", () => {
	const VAULT = { "Work/A.md": "#work\n", "Secrets/Payload.md": "", "Archive/Daily.md": "" };

	it.each([
		["Inbox.md", "Inbox.md"],
		["Notes/Daily.md", "Notes/Daily.md"],
	])("ignores it for the fixed note %s", async (captureTo, expected) => {
		expect(await resolve({ captureTo, notes: VAULT, preselected: "Secrets/Payload.md" })).toBe(expected);
	});

	it("ignores it for the active note", async () => {
		const { target, spies, file } = setup({ captureTo: null, notes: VAULT, preselected: "Secrets/Payload.md" });
		spies.workspace.getActiveFile.mockReturnValue(file("Work/A.md"));
		expect(await target.resolvePath()).toBe("Work/A.md");
	});

	it.each([
		["a note in the folder", { captureTo: "Inbox/" }, "Inbox/Picked.md", "Inbox/Picked.md"],
		["a path outside the folder, put back in it", { captureTo: "Inbox/" }, "Outside/Note.md", "Inbox/Outside/Note.md"],
		["any note for the whole vault", { captureTo: "" }, "Anywhere/Picked.md", "Anywhere/Picked.md"],
		["a note with the tag", { captureTo: "#work" }, "Work/A.md", "Work/A.md"],
		["a new note for a tag", { captureTo: "#work", create: true }, "Work/Fresh.md", "Work/Fresh.md"],
	])("uses %s", async (_what, options, preselected, expected) => {
		const { suggest } = picker("unused");
		expect(await resolve({ ...options, notes: VAULT, preselected })).toBe(expected);
		expect(suggest).not.toHaveBeenCalled();
	});

	it.each([
		["a note without the tag", { captureTo: "#work" }, "Secrets/Payload.md"],
		["a note without the tag when it may create one", { captureTo: "#work", create: true }, "Secrets/Payload.md"],
		["that note with a trailing space", { captureTo: "#work", create: true }, "Secrets/Payload.md "],
		["the bare name of a note elsewhere", { captureTo: "#work", create: true }, "Daily"],
	])("asks instead of using %s", async (_what, options, preselected) => {
		const { suggest } = picker("Work/A.md");
		expect(await resolve({ ...options, notes: VAULT, preselected })).toBe("Work/A.md");
		expect(suggest).toHaveBeenCalledOnce();
	});

	it("still refuses a .base file", async () => {
		await expect(resolve({ captureTo: "", preselected: "Boards/Kanban.base" })).rejects.toThrow(ChoiceAbortError);
	});
});
