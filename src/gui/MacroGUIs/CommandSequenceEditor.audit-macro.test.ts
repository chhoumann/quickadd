// @vitest-environment jsdom
import { testApp } from "../../../tests/helpers/settings/modalApp";
import { collectUnhandledRejections } from "../../../tests/helpers/unhandledRejections";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Notice, prepareFuzzySearch, TextComponent, TFile } from "obsidian";
import { fireEvent } from "@testing-library/svelte";
import type QuickAdd from "../../main";
import type IChoice from "../../types/choices/IChoice";
import type { ICommand } from "../../types/macros/commands";
import { CommandSequenceEditor } from "./CommandSequenceEditor";
import { GenericTextSuggester } from "../suggesters/genericTextSuggester";
import InputSuggester from "../InputSuggester/inputSuggester";
import { promptCancelled } from "../../errors/UserCancelError";
import { log } from "../../logger/logManager";

type NoticeTestClass = typeof Notice & {
	instances: Array<{ message: string }>;
};
const noticeClass = Notice as unknown as NoticeTestClass;


function getInputByPlaceholder(
	container: HTMLElement,
	placeholder: string
): HTMLInputElement {
	const input = Array.from(
		container.querySelectorAll<HTMLInputElement>("input")
	).find((el) => el.placeholder === placeholder);
	if (!input) throw new Error(`Input "${placeholder}" not found`);
	return input;
}

/** Walk up from a control to the Setting wrapper that holds the "Add" button. */
function getAddButtonFor(input: HTMLInputElement): HTMLButtonElement {
	let node: HTMLElement | null = input.parentElement;
	while (node) {
		const button = Array.from(
			node.querySelectorAll<HTMLButtonElement>("button")
		).find((b) => b.textContent === "Add");
		if (button) return button;
		node = node.parentElement;
	}
	throw new Error("Add button not found");
}

describe("CommandSequenceEditor silent-add feedback", () => {
	beforeAll(() => {
		// The test obsidian stub's TextComponent lacks getValue(); back-fill it from
		// the underlying input element (harness gap, not a code bug).
		const textProto = TextComponent.prototype as unknown as {
			getValue?: () => string;
			inputEl: HTMLInputElement;
		};
		textProto.getValue ??= function getValue(this: {
			inputEl: HTMLInputElement;
		}) {
			return this.inputEl.value;
		};

		// vitest-setup back-fills addClass/removeClass but not toggleClass, which the
		// user-script row's onChange uses to show/hide the Add button.
		const elProto = HTMLElement.prototype as unknown as {
			toggleClass?: (classes: string | string[], value: boolean) => void;
		};
		elProto.toggleClass ??= function toggleClass(
			this: HTMLElement,
			classes: string | string[],
			value: boolean
		) {
			const list = Array.isArray(classes) ? classes : [classes];
			for (const cls of list) this.classList.toggle(cls, value);
		};
	});

	beforeEach(() => {
		noticeClass.instances.length = 0;
	});

	it("destroys its input suggesters with the editor", () => {
		const editor = new CommandSequenceEditor({
			app: testApp(),
			plugin: { settings: { choices: [] } } as unknown as QuickAdd,
			commands: [],
			choices: [],
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		editor.render(container);
		const destroy = vi.spyOn(GenericTextSuggester.prototype, "destroy");
		try {
			editor.destroy();

			// Obsidian command, user script and choice inputs.
			expect(destroy).toHaveBeenCalledTimes(3);
		} finally {
			destroy.mockRestore();
			container.remove();
		}
	});

	it("adds each kind of step it offers", async () => {
		const script = Object.assign(new TFile(), { path: "Scripts/tidy.js", name: "tidy.js", basename: "tidy", extension: "js" });
		const app = Object.assign(testApp(), { commands: { commands: { "app:go-back": { id: "app:go-back", name: "Navigate back" } } } });
		app.vault.getFiles = () => [script];
		const choices = [{ id: "c1", name: "Daily note", type: "Template", command: false } as IChoice];
		let commands: ICommand[] = [];
		const editor = new CommandSequenceEditor({
			app, plugin: { settings: { choices } } as unknown as QuickAdd, commands: [], choices,
			onCommandsChange: (next) => { commands = next; },
		});
		const container = document.body.appendChild(document.createElement("div"));
		editor.render(container);
		const addFrom = async (placeholder: string, value: string) => {
			const input = getInputByPlaceholder(container, placeholder);
			await fireEvent.input(input, { target: { value } });
			await fireEvent.click(getAddButtonFor(input));
		};
		const press = (text: string) => fireEvent.click([...container.querySelectorAll("button")].find((button) => button.textContent === text) as HTMLElement);

		await addFrom("Obsidian command", "Navigate back");
		await addFrom("Start typing script name...", "tidy");
		await addFrom("Choice", "Daily note");
		await press("Capture");
		await press("Template");
		const editorCommands = container.querySelector("select") as HTMLSelectElement;
		await fireEvent.change(editorCommands, { target: { value: "Copy" } });
		await fireEvent.click(getAddButtonFor(editorCommands as unknown as HTMLInputElement));

		await vi.waitFor(() => expect(commands).toHaveLength(6));
		expect(commands).toMatchObject([
			{ type: "Obsidian", name: "Navigate back", commandId: "app:go-back" },
			{ type: "UserScript", name: "tidy", path: "Scripts/tidy.js" },
			{ type: "Choice", name: "Daily note", choiceId: "c1" },
			{ type: "NestedChoice", choice: { type: "Capture", name: "Untitled Capture Choice" } },
			{ type: "NestedChoice", choice: { type: "Template", name: "Untitled Template Choice" } },
			{ type: "EditorCommand", editorCommandType: "Copy" },
		]);
		editor.destroy();
		container.remove();
	});

	it("warns when adding a choice name that matches no existing choice", async () => {
		const choices: IChoice[] = [
			{
				id: "c1",
				name: "Real Choice",
				type: "Template",
				command: false,
			} as IChoice,
		];

		const onCommandsChange = vi.fn();
		const editor = new CommandSequenceEditor({
			app: testApp(),
			plugin: { settings: { choices } } as unknown as QuickAdd,
			commands: [],
			choices,
			onCommandsChange,
		});

		const container = document.createElement("div");
		document.body.appendChild(container);
		editor.render(container);

		const input = getInputByPlaceholder(container, "Choice");

		await fireEvent.input(input, { target: { value: "Nonexistent" } });
		await fireEvent.click(getAddButtonFor(input));

		// No command added, and the user is told why.
		expect(onCommandsChange).not.toHaveBeenCalled();
		expect(
			noticeClass.instances.some((n) => n.message.includes("Nonexistent"))
		).toBe(true);

		editor.destroy();
	});

	// #2122: the first-macro walkthrough says "Add an Editor commands entry and
	// choose ...", so Add is often clicked before anything is chosen.
	it("does nothing when Add is clicked with nothing chosen", async () => {
		const logError = vi.spyOn(log, "logError").mockImplementation(() => {});
		const onCommandsChange = vi.fn();
		const editor = new CommandSequenceEditor({
			app: testApp(),
			plugin: { settings: { choices: [] } } as unknown as QuickAdd,
			commands: [],
			choices: [],
			onCommandsChange,
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		editor.render(container);

		const editorCommands = container.querySelector("select");
		if (!editorCommands) throw new Error("Editor commands dropdown not found");
		for (const control of [
			getInputByPlaceholder(container, "Obsidian command"),
			editorCommands,
			getInputByPlaceholder(container, "Choice"),
		]) {
			getAddButtonFor(control as HTMLInputElement).click();
		}

		expect(onCommandsChange).not.toHaveBeenCalled();
		expect(noticeClass.instances).toEqual([]);
		expect(logError).not.toHaveBeenCalled();

		editor.destroy();
		logError.mockRestore();
	});

	it("warns when adding a user-script name that resolves to nothing", async () => {
		const onCommandsChange = vi.fn();
		const editor = new CommandSequenceEditor({
			app: testApp(),
			plugin: { settings: { choices: [] } } as unknown as QuickAdd,
			commands: [],
			choices: [],
			onCommandsChange,
		});

		const container = document.createElement("div");
		document.body.appendChild(container);
		editor.render(container);

		const input = getInputByPlaceholder(
			container,
			"Start typing script name..."
		);

		await fireEvent.input(input, {
			target: { value: "missingScript" },
		});

		await fireEvent.click(getAddButtonFor(input));
		// addUserScriptFromInput is async; flush microtasks.
		await Promise.resolve();
		await Promise.resolve();

		expect(onCommandsChange).not.toHaveBeenCalled();
		expect(
			noticeClass.instances.some((n) => n.message.includes("missingScript"))
		).toBe(true);

		editor.destroy();
	});
});

/**
 * Obsidian drops a Setting button's click promise, so pressing Escape in the script
 * picker used to be an unhandled rejection that Obsidian's dev:errors listed as
 * `MacroAbortError: Input cancelled by user`.
 */
describe("CommandSequenceEditor script picker (Browse)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function renderEditor() {
		const app = testApp();
		const script = new TFile();
		script.path = "Scripts/ask.js";
		script.name = "ask.js";
		script.basename = "ask";
		script.extension = "js";
		app.vault.getFiles = () => [script];

		const onCommandsChange = vi.fn();
		const editor = new CommandSequenceEditor({
			app,
			plugin: { settings: { choices: [] } } as unknown as QuickAdd,
			commands: [],
			choices: [],
			onCommandsChange,
		});
		const container = document.createElement("div");
		document.body.appendChild(container);
		editor.render(container);

		const browse = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent === "Browse",
		);
		if (!browse) throw new Error("Browse button not found");
		return { editor, browse, onCommandsChange };
	}

	it("stays quiet when the user dismisses the picker", async () => {
		const suggest = vi
			.spyOn(InputSuggester, "Suggest")
			.mockRejectedValue(promptCancelled());
		const logError = vi.spyOn(log, "logError").mockImplementation(() => {});
		const { editor, browse, onCommandsChange } = renderEditor();

		const unhandled = await collectUnhandledRejections(() => fireEvent.click(browse));

		expect(suggest).toHaveBeenCalledTimes(1);
		expect(unhandled).toEqual([]);
		expect(logError).not.toHaveBeenCalled();
		expect(onCommandsChange).not.toHaveBeenCalled();
		editor.destroy();
	});

	it("reports a real failure with context instead of leaving it unhandled", async () => {
		vi.spyOn(InputSuggester, "Suggest").mockRejectedValue(new Error("picker broke"));
		const logError = vi.spyOn(log, "logError").mockImplementation(() => {});
		const { editor, browse } = renderEditor();

		const unhandled = await collectUnhandledRejections(() => fireEvent.click(browse));

		expect(unhandled).toEqual([]);
		expect(logError).toHaveBeenCalledTimes(1);
		expect((logError.mock.calls[0][0] as Error).message).toBe(
			"Couldn't add that script: picker broke",
		);
		editor.destroy();
	});

	it("adds a script typed into the picker by its vault path", async () => {
		vi.spyOn(InputSuggester, "Suggest").mockResolvedValue("Scripts/ask.js");
		const { editor, browse, onCommandsChange } = renderEditor();

		await fireEvent.click(browse);
		await vi.waitFor(() => expect(onCommandsChange).toHaveBeenCalledTimes(1));

		expect(onCommandsChange.mock.calls[0][0]).toMatchObject([
			{ name: "ask", path: "Scripts/ask.js" },
		]);
		editor.destroy();
	});

	// #942: several `view.js` files in different folders all rendered as "view".
	// Picking one must save that file, named by its path.
	it("tells same-named scripts apart by path", async () => {
		const app = testApp();
		const files = ["bins/views/books/view.js", "bins/views/progress-bar/view.js"].map((path) => {
			const file = new TFile();
			file.path = path;
			file.name = "view.js";
			file.basename = "view";
			file.extension = "js";
			return file;
		});
		app.vault.getFiles = () => files;
		app.vault.getAbstractFileByPath = (path: string) => files.find((file) => file.path === path) ?? null;
		let picker: InputSuggester | undefined;
		vi.spyOn(InputSuggester, "Suggest").mockImplementation((...args) => {
			picker = new InputSuggester(...args);
			return picker.promise;
		});
		const onCommandsChange = vi.fn();
		const editor = new CommandSequenceEditor({
			app,
			plugin: { settings: { choices: [] } } as unknown as QuickAdd,
			commands: [],
			choices: [],
			onCommandsChange,
		});
		const container = document.createElement("div");
		editor.render(container);
		const browse = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent === "Browse",
		);
		if (!browse) throw new Error("Browse button not found");

		await fireEvent.click(browse);
		if (!picker) throw new Error("Script picker did not open");

		const rows = picker.getSuggestions("").map((suggestion) => {
			const el = document.createElement("div");
			picker?.renderSuggestion(suggestion, el);
			return el.textContent;
		});
		expect(new Set(rows).size).toBe(2);
		expect(rows.some((row) => row?.includes("bins/views/progress-bar"))).toBe(true);

		picker.inputEl.value = "progress";
		const matches = picker.getSuggestions("progress");
		expect(matches.map((match) => match.item)).toEqual([
			"bins/views/progress-bar/view.js",
		]);
		// The row highlights the match, here in its path. The test stub's modal
		// doesn't fuzzy-match, so match the row's search text with the scorer.
		const found = prepareFuzzySearch("progress")(picker.getItemText(matches[0].item));
		const row = document.createElement("div");
		picker.renderSuggestion({ item: matches[0].item, match: found ?? { score: 0, matches: [] } }, row);
		expect(Array.from(row.querySelectorAll(".suggestion-note .suggestion-highlight"), (span) => span.textContent))
			.toEqual(["progress"]);

		picker.selectSuggestion(matches[0], new MouseEvent("click"));
		await vi.waitFor(() => expect(onCommandsChange).toHaveBeenCalled());
		expect(onCommandsChange.mock.lastCall?.[0]).toEqual([
			expect.objectContaining({
				name: "bins/views/progress-bar/view.js",
				path: "bins/views/progress-bar/view.js",
			}),
		]);
		editor.destroy();
	});
});
