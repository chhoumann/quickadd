// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "obsidian";
import type QuickAdd from "../main";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { makeFakeApp } from "../../tests/helpers/prompts/app";
import "../../tests/helpers/prompts/dom";
import { requestInputs } from "../api/requestInputs";
import type { StringRequestInputSpec } from "../api/requestInputOptions";
import { PromptPeekSession } from "../gui/promptPeek/PromptPeekSession";
import { setQuickAddInstance } from "../quickAddInstance";
import type { TextFieldOptions } from "../types/inputPrompt";

type Scope = { trigger(key: string, event?: Partial<KeyboardEvent>): unknown };

/** The app's keymap: only the scope on top is asked for a key. */
const scopes: Scope[] = [];
let app: App;

const makeApp = (selection?: string) => Object.assign(new App(), {
	...makeFakeApp(selection),
	keymap: {
		pushScope: (scope: Scope) => scopes.push(scope),
		popScope: (scope: Scope) => {
			const index = scopes.lastIndexOf(scope);
			if (index !== -1) scopes.splice(index, 1);
		},
	},
	metadataCache: { ...makeFakeApp().metadataCache, getTags: () => ({ "#vault-tag": 1 }) },
}) as unknown as App;

beforeEach(() => {
	app = makeApp();
	setQuickAddInstance({ app, registerEvent: () => {} } as unknown as QuickAdd);
});
afterEach(() => {
	PromptPeekSession.discard();
	clickButton("Cancel");
	document.body.replaceChildren();
	scopes.length = 0;
});

/** Lets the promise chain of a suggestion or preview update finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

function clickButton(label: string) {
	[...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith(label))?.click();
}

/** Opens a form as a script does, with `line` and a plain `other` field after it. */
function open(type: "text" | "textarea", options: Partial<StringRequestInputSpec> = {}) {
	const outcome = vi.fn();
	void requestInputs(app, createChoiceExecutor(), [
		{ id: "line", type, ...options },
		{ id: "other", type: "text" },
	]).then(outcome, () => outcome("cancelled"));
	const [line, other] = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
	return { outcome, line, other };
}

async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	input.focus();
	input.value = value;
	input.setSelectionRange(value.length, value.length);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await settle();
}

const rows = () => [...document.querySelectorAll(".suggestion-item")].map((row) => row.textContent);
const previews = () => [...document.querySelectorAll(".qa-prompt-preview")].map((el) => el.textContent);

const suggest: TextFieldOptions["suggest"] = ({ matchBefore }) => {
	const topic = matchBefore(/#(\w*)/);
	return topic && ["bills", "budget"].filter((name) => name.startsWith(topic[1]))
		.map((name) => ({ label: name, insertText: `#${name} `, replace: topic }));
};
const preview: TextFieldOptions["preview"] = ({ value }) => value && `Creates ${value}`;

describe.each(["text", "textarea"] as const)("a %s field in a requestInputs form", (fieldType) => {
	it("offers the script's suggestions in its own field and QuickAdd's in the next", async () => {
		const { line, other } = open(fieldType, { suggest });
		await type(line, "rent #bi");
		expect(rows()).toEqual(["bills"]);
		await type(other, "rent #bi");
		expect(rows()).toEqual([]);
		await type(other, "#vault");
		expect(rows()).toEqual(["#vault-tag"]);
	});

	it("picks with Enter, updates the preview and submits the picked text", async () => {
		const { line, outcome } = open(fieldType, { suggest, preview, defaultValue: "rent" });
		await settle();
		expect(previews()).toEqual(["Creates rent"]);
		await type(line, "rent #bi");
		expect(scopes.at(-1)!.trigger("Enter")).toBe(false);
		await settle();
		expect(line.value).toBe("rent #bills ");
		expect(previews()).toEqual(["Creates rent #bills "]);
		expect(outcome).not.toHaveBeenCalled();
		clickButton("Submit");
		await settle();
		expect(outcome).toHaveBeenCalledWith({ line: "rent #bills ", other: "" });
	});

	it("falls back to QuickAdd's tags on an empty array, unless they are off", async () => {
		const { line } = open(fieldType, { suggest: () => [] });
		await type(line, "#vault");
		expect(rows()).toEqual(["#vault-tag"]);
		clickButton("Cancel");
		const off = open(fieldType, { suggest: () => [], builtinSuggestions: false });
		await type(off.line, "#vault");
		expect(rows()).toEqual([]);
	});

	it("is a plain text field when nothing suggests", () => {
		const { line, other } = open(fieldType, { builtinSuggestions: false });
		expect([line.getAttribute("role"), other.getAttribute("role")]).toEqual([null, "combobox"]);
	});

	it("passes the keys its open list has no use for on to the form", async () => {
		const { line } = open(fieldType, { suggest });
		await type(line, "#b");
		expect(rows()).toHaveLength(2);
		// The form's Peek shortcut stands in for Mod+Enter, which the stub's scopes can't tell from Enter.
		scopes.at(-1)!.trigger("E");
		expect(PromptPeekSession.isPeeking()).toBe(true);
	});

	it("shows text inserted from the note in the preview", async () => {
		app = makeApp("selected text");
		const { line } = open(fieldType, { preview, defaultValue: "a " });
		await settle();
		expect(previews()).toEqual(["Creates a "]);
		line.focus();
		line.setSelectionRange(2, 2);
		clickButton("Peek at note");
		clickButton("Insert");
		await settle();
		expect(previews()).toEqual(["Creates a selected text"]);
	});

	it("leaves the preview alone once the form is closed", async () => {
		let answer!: (text: string) => void;
		open(fieldType, { preview: () => new Promise((resolve) => (answer = resolve)) });
		await settle();
		const region = document.querySelector(".qa-prompt-preview")!;
		clickButton("Cancel");
		answer("late");
		await settle();
		expect(region.textContent).toBe("");
	});
});
