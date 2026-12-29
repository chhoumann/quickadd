// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type QuickAdd from "../../main";
import type { InputPromptOptions } from "../../types/inputPrompt";
import { setQuickAddInstance } from "../../quickAddInstance";
import { InputPromptDraftStore } from "../../utils/InputPromptDraftStore";
import { makeFakeApp } from "../../../tests/helpers/prompts/app";
import "../../../tests/helpers/prompts/dom";

const logged = vi.hoisted(() => ({ logWarning: vi.fn(), logError: vi.fn(), logMessage: vi.fn() }));
vi.mock("src/logger/logManager", () => ({ log: logged }));

import GenericInputPrompt from "./GenericInputPrompt";
import GenericWideInputPrompt from "../GenericWideInputPrompt/GenericWideInputPrompt";

type Scope = { trigger(key: string, event?: Partial<KeyboardEvent>): unknown };

/** The app's keymap: only the scope on top sees a key, and `false` keeps it from the page. */
const scopes: Scope[] = [];
const makeApp = () => ({
	...makeFakeApp(),
	keymap: {
		pushScope: (scope: Scope) => scopes.push(scope),
		popScope: (scope: Scope) => {
			const index = scopes.lastIndexOf(scope);
			if (index !== -1) scopes.splice(index, 1);
		},
	},
	metadataCache: { ...makeFakeApp().metadataCache, getTags: () => ({ "#vault-tag": 1 }) },
}) as unknown as App;

/** Lets the promise chain of a suggestion or preview update finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

const prompts = [
	{ name: "inputPrompt", Prompt: GenericInputPrompt },
	{ name: "wideInputPrompt", Prompt: GenericWideInputPrompt },
];

function open(Prompt: typeof GenericInputPrompt | typeof GenericWideInputPrompt, options: InputPromptOptions, value = "") {
	const outcome = vi.fn();
	void Prompt.Prompt(app, "Add task", "", value, undefined, options).then(
		(answer) => outcome({ answer }),
		() => outcome("cancelled"),
	);
	return { outcome, input: document.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")! };
}

async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string, cursor = value.length) {
	input.value = value;
	input.setSelectionRange(cursor, cursor);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await settle();
}

async function press(input: HTMLElement, key: string, init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
	const plain = !init.ctrlKey && !init.metaKey && !init.shiftKey;
	if (!(plain && scopes.at(-1)?.trigger(key, event) === false)) input.dispatchEvent(event);
	await settle();
	return event;
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".suggestion-item")].map((row) =>
	row.matches(".qa-prompt-suggestion") ? [...row.children].map((part) => part.textContent).join(" | ") : row.textContent);
const selected = () => document.querySelector(".suggestion-item.is-selected")?.firstChild?.textContent;
const preview = () => document.querySelector<HTMLElement>(".qa-prompt-preview");
const deferred = <T>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
};

const dates: InputPromptOptions["suggest"] = ({ matchBefore }) => {
	const token = matchBefore(/\B\^([\w ]*)/);
	if (!token) return;
	return [
		{ label: "today", detail: "Sat 12/26" },
		{ label: "tomorrow", detail: "Sun 12/27" },
	].filter(({ label }) => label.startsWith(token[1])).map((date) => ({
		...date, insertText: `^${date.label} `, replace: token,
	}));
};

let app: App;
beforeEach(() => {
	InputPromptDraftStore.getInstance().clearAll();
	app = makeApp();
	Element.prototype.scrollIntoView ??= () => {};
	setQuickAddInstance({ app, registerEvent: () => {} } as unknown as QuickAdd);
});
afterEach(() => {
	for (const button of document.querySelectorAll("button")) if (button.textContent === "Cancel") button.click();
	document.body.replaceChildren();
	scopes.length = 0;
	vi.clearAllMocks();
});

describe.each(prompts)("$name suggestions", ({ Prompt }) => {
	it("completes the whole value from plain strings", async () => {
		const { input } = open(Prompt, { suggest: ({ value }) => ["Apples", "Apricots", "Bread"].filter((name) => name.startsWith(value)) });
		await type(input, "Ap");
		expect(rows()).toEqual(["Apples", "Apricots"]);
		await press(input, "Enter");
		expect(input.value).toBe("Apples");
	});

	it("completes the token at the cursor and keeps the text around it", async () => {
		const { input } = open(Prompt, { suggest: dates });
		await type(input, "pay rent ^to #bills", "pay rent ^to".length);
		expect(rows()).toEqual(["today | Sat 12/26", "tomorrow | Sun 12/27"]);
		await press(input, "ArrowDown");
		expect(selected()).toBe("tomorrow");
		await press(input, "Enter");
		expect(input.value).toBe("pay rent ^tomorrow  #bills");
		expect(input.selectionStart).toBe("pay rent ^tomorrow ".length);
		expect(rows()).toEqual([]);
	});

	it("puts the cursor at cursorOffset inside the inserted text", async () => {
		const { input } = open(Prompt, { suggest: () => [{ label: "link", insertText: "[]()", cursorOffset: 1 }] });
		await type(input, "l");
		await press(input, "Enter");
		expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["[]()", 1, 1]);
	});

	it.each([
		{ insertText: null, typed: "15 min" },
		{ insertText: 15, typed: "15" },
	])("types text when a script passes insertText: $insertText", async ({ insertText, typed }) => {
		const { input } = open(Prompt, { suggest: () => [{ label: "15 min", insertText: insertText as never }] });
		await type(input, "1");
		await press(input, "Enter");
		expect([input.value, input.selectionStart]).toEqual([typed, typed.length]);
		expect(rows()).toEqual([]);
	});

	it.each([
		{ why: "no end", item: { replace: { start: 5 } } },
		{ why: "an end before its start", item: { replace: { start: 6, end: 2 } } },
		{ why: "a NaN start", item: { replace: { start: Number.NaN, end: 6 } } },
		{ why: "an end past the text", item: { replace: { start: 0, end: 99 } } },
		{ why: "a NaN cursorOffset", item: { cursorOffset: Number.NaN } },
	])("reports $why once and leaves the text alone", async ({ item }) => {
		const { input } = open(Prompt, { suggest: () => [{ label: "today", ...item } as never] });
		await type(input, "rent ^");
		await type(input, "rent ^t");
		expect(rows()).toEqual([]);
		expect(input.value).toBe("rent ^t");
		expect(logged.logWarning).toHaveBeenCalledTimes(1);
	});

	it("tells the script where the selection is", async () => {
		const suggest = vi.fn();
		const { input } = open(Prompt, { suggest });
		input.value = "one two";
		input.setSelectionRange(4, 7);
		input.dispatchEvent(new Event("input"));
		expect(suggest).toHaveBeenLastCalledWith(expect.objectContaining({ value: "one two", selectionStart: 4, selectionEnd: 7 }));
		const { matchBefore } = suggest.mock.lastCall![0];
		expect(matchBefore(/(\w+) /)).toMatchObject({ 1: "one", start: 0, end: 7 });
		expect(matchBefore(/two/)).toBeNull();
	});

	it("asks again when the cursor moves to other text while the list is open", async () => {
		const { input } = open(Prompt, { suggest: dates });
		await type(input, "rent ^to");
		expect(rows()).toHaveLength(2);
		input.setSelectionRange(2, 2);
		document.dispatchEvent(new Event("selectionchange"));
		await settle();
		expect(rows()).toEqual([]);
	});

	it("keeps the highlight when typing reports its selection change late", async () => {
		const { input } = open(Prompt, { suggest: dates });
		await type(input, "^to");
		await press(input, "ArrowDown");
		document.dispatchEvent(new Event("selectionchange"));
		await settle();
		expect(selected()).toBe("tomorrow");
	});

	it("picks a clicked row without losing focus", async () => {
		const { input, outcome } = open(Prompt, { suggest: dates });
		await type(input, "^to");
		const row = document.querySelectorAll<HTMLElement>(".suggestion-item")[1];
		const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
		row.dispatchEvent(mousedown);
		expect(mousedown.defaultPrevented).toBe(true);
		row.click();
		expect(input.value).toBe("^tomorrow ");
		expect(outcome).not.toHaveBeenCalled();
	});

	it.each(["Enter", "Tab"])("accepts with %s without submitting or typing", async (key) => {
		const { input, outcome } = open(Prompt, { suggest: dates });
		await type(input, "^tod");
		await press(input, key);
		expect(input.value).toBe("^today ");
		expect(outcome).not.toHaveBeenCalled();
	});

	it("closes only the list on Escape", async () => {
		const { input, outcome } = open(Prompt, { suggest: dates });
		await type(input, "^to");
		const depth = scopes.length;
		const reachedPage = vi.fn();
		document.body.addEventListener("keydown", reachedPage);
		await press(input, "Escape");
		document.body.removeEventListener("keydown", reachedPage);
		expect(reachedPage).not.toHaveBeenCalled();
		expect(rows()).toEqual([]);
		expect(scopes).toHaveLength(depth - 1);
		expect(outcome).not.toHaveBeenCalled();
		expect(input.isConnected).toBe(true);
	});

	it.each([
		{ gives: "nothing", answer: undefined },
		{ gives: "null", answer: null },
		{ gives: "false", answer: false },
		{ gives: "an empty array", answer: [] },
		{ gives: "only empty items", answer: [false, null, undefined, ""] as never },
		{ gives: "a replace from a failed matchBefore", answer: [{ label: "x", replace: null }] },
	] as const)("offers QuickAdd's own tags when the script gives $gives", async ({ answer }) => {
		const { input, outcome } = open(Prompt, { suggest: () => answer });
		await type(input, "rent #vault");
		expect(rows()).toEqual(["#vault-tag"]);
		expect(document.querySelector("mark")?.textContent).toBe("vault");
		await press(input, "Tab");
		expect(input.value).toBe("rent #vault-tag");
		expect(outcome).not.toHaveBeenCalled();
		expect(logged.logWarning).not.toHaveBeenCalled();
	});

	it.each([
		{ how: "gives nothing", suggest: () => undefined, warnings: 0 },
		{ how: "gives an empty array", suggest: () => [], warnings: 0 },
		{ how: "throws", suggest: () => { throw new Error("broken script"); }, warnings: 1 },
		{ how: "rejects", suggest: () => Promise.reject(new Error("broken script")), warnings: 1 },
		{ how: "returns a string", suggest: () => "Rent" as never, warnings: 1 },
	])("keeps QuickAdd's tags off with builtinSuggestions: false when suggest $how", async ({ suggest, warnings }) => {
		const { input, outcome } = open(Prompt, { suggest, builtinSuggestions: false });
		await type(input, "#vault");
		expect(rows()).toEqual([]);
		expect(logged.logWarning).toHaveBeenCalledTimes(warnings);
		await press(input, "Enter", { ctrlKey: true });
		expect(outcome).toHaveBeenCalledWith({ answer: "#vault" });
	});

	it("still shows the script's own suggestions with builtinSuggestions: false", async () => {
		const { input } = open(Prompt, { suggest: dates, builtinSuggestions: false });
		await type(input, "^tod");
		await press(input, "Enter");
		expect(input.value).toBe("^today ");
	});

	it("is a plain text field when nothing suggests", async () => {
		const { input } = open(Prompt, { builtinSuggestions: false });
		await type(input, "#vault");
		expect(rows()).toEqual([]);
		expect(input.getAttribute("role")).toBeNull();
		expect(input.getAttribute("aria-haspopup")).toBeNull();
	});

	it.each([undefined, null, 0, "false"])("takes only false for off, not %j", async (builtinSuggestions) => {
		const { input } = open(Prompt, { builtinSuggestions: builtinSuggestions as never });
		await type(input, "#vault");
		expect(rows()).toEqual(["#vault-tag"]);
	});

	it("shows the script's suggestions instead of QuickAdd's, in the one list", async () => {
		const { input } = open(Prompt, { suggest: ({ value }) => value.startsWith("mine") && ["my row"] });
		await type(input, "#vault");
		expect(rows()).toEqual(["#vault-tag"]);
		// Enter before the list has caught up with the text picks from its new rows.
		input.value = "mine #vault";
		input.setSelectionRange(11, 11);
		await press(input, "Enter");
		expect(input.value).toBe("my row");
		expect(document.querySelectorAll(".suggestion-container")).toHaveLength(0);
	});

	it.each([
		{ item: 2024, shows: "2024" },
		{ item: { label: 2024 }, shows: "2024" },
		{ item: { label: "Rent", detail: false }, shows: "Rent" },
		{ item: { label: "Rent", detail: null }, shows: "Rent" },
		{ item: { label: "Rent", detail: 0 }, shows: "Rent | 0" },
		{ item: { label: "Rent", insertText: false }, shows: "Rent" },
		{ item: { label: "Rent", cursorOffset: null }, shows: "Rent" },
		{ item: { label: "Rent", cursorOffset: false }, shows: "Rent" },
	])("reads $item as $shows", async ({ item, shows }) => {
		const { input } = open(Prompt, { suggest: () => [item as never] });
		await type(input, "x");
		expect(rows()).toEqual([shows]);
		await press(input, "Enter");
		expect(input.value).toBe(shows.split(" | ")[0]);
		expect(input.selectionStart).toBe(input.value.length);
		expect(logged.logWarning).not.toHaveBeenCalled();
	});

	it.each([
		{ why: "an object without a label", bad: { name: "Rent" } },
		{ why: "a blank label", bad: { label: " " } },
	])("leaves out $why, reports it once, and keeps the rest", async ({ bad }) => {
		const { input } = open(Prompt, { suggest: () => [bad as never, "Rent"] });
		await type(input, "x");
		await type(input, "xy");
		expect(rows()).toEqual(["Rent"]);
		expect(logged.logWarning).toHaveBeenCalledTimes(1);
	});

	it("lets a suggestion draw its own row", async () => {
		const { input } = open(Prompt, {
			suggest: () => [{ label: "drawn", render: (el) => el.createEl("em", { text: "mine" }) }],
		});
		await type(input, "x");
		expect(document.querySelector(".suggestion-item")?.innerHTML).toBe("<em>mine</em>");
	});

	it.each([
		{ how: "throws", render: (el: HTMLElement) => { el.createSpan({ text: "half" }); throw new Error("broken script"); } },
		{ how: "draws nothing", render: () => {} },
	])("shows the label when render $how", async ({ render }) => {
		const { input } = open(Prompt, { suggest: () => [{ label: "Rent", detail: "Fri", render }] });
		await type(input, "x");
		expect(rows()).toEqual(["Rent | Fri"]);
	});

	it("shows the label when an async render rejects, and only while the row is there", async () => {
		const failures: Array<(reason: Error) => void> = [];
		const { input } = open(Prompt, {
			suggest: () => [{
				label: "Rent",
				render: async (el) => {
					el.createSpan({ text: "half" });
					await new Promise((_, reject) => failures.push(reject));
				},
			}],
		});
		await type(input, "x");
		await type(input, "xy");
		failures[0](new Error("a row that is gone"));
		await settle();
		expect(logged.logWarning).not.toHaveBeenCalled();
		expect(document.querySelector(".suggestion-item")?.textContent).toBe("half");
		failures[1](new Error("broken script"));
		await settle();
		expect(rows()).toEqual(["Rent"]);
		expect(logged.logWarning).toHaveBeenCalledTimes(1);
	});

	it("leaves Enter to an input method that is composing", async () => {
		const { input } = open(Prompt, { suggest: dates });
		await type(input, "^to");
		await press(input, "Enter", { isComposing: true });
		expect(input.value).toBe("^to");
		expect(rows()).toHaveLength(2);
	});

	it("matches before the cursor whatever the pattern's flags", async () => {
		const suggest = vi.fn();
		const { input } = open(Prompt, { suggest });
		await type(input, "one\ntwo #bi", "one\ntwo #bi".length);
		const { matchBefore } = suggest.mock.lastCall![0];
		for (const pattern of [/#(\w*)/, /#(\w*)$/, /#(\w*)/g, /#(\w*)/y, /#(\w*)/m]) {
			expect(matchBefore(pattern)?.[1], String(pattern)).toBe("bi");
		}
		expect(matchBefore(/one$/m)).toBeNull();
	});

	it("shows the answer for the latest text when answers arrive out of order", async () => {
		const answers: Record<string, ReturnType<typeof deferred<string[]>>> = { a: deferred(), ab: deferred() };
		const { input } = open(Prompt, { suggest: ({ value }) => answers[value].promise });
		await type(input, "a");
		await type(input, "ab");
		answers.ab.resolve(["for ab"]);
		await settle();
		answers.a.resolve(["for a"]);
		await settle();
		expect(rows()).toEqual(["for ab"]);
	});

	it("ignores a click on a row whose range belongs to older text", async () => {
		const { input } = open(Prompt, { suggest: (context) => (context.value === "^to" ? dates(context) : new Promise(() => {})) });
		await type(input, "^to");
		await type(input, "x ^to");
		document.querySelector<HTMLElement>(".suggestion-item")!.click();
		expect(input.value).toBe("x ^to");
	});

	it("ignores a pick after the cursor moved to another token", async () => {
		let asked = 0;
		const { input } = open(Prompt, { suggest: (context) => (asked++ ? new Promise(() => {}) : dates(context)) });
		await type(input, "^to and ^to");
		input.setSelectionRange(3, 3);
		await press(input, "Enter");
		expect(input.value).toBe("^to and ^to");
	});

	it("opens nothing when an answer arrives after the prompt closed", async () => {
		const late = deferred<string[]>();
		const latePreview = deferred<string>();
		const { input, outcome } = open(Prompt, { suggest: () => late.promise, preview: () => latePreview.promise });
		const region = preview()!;
		await type(input, "a");
		await press(input, "Enter", { ctrlKey: true });
		expect(outcome).toHaveBeenCalledWith({ answer: "a" });
		late.resolve(["late"]);
		latePreview.resolve("late");
		await settle();
		expect(document.querySelector(".suggestion-container")).toBeNull();
		expect(region.textContent).toBe("");
		expect(scopes).toEqual([]);
	});

	it.each([
		{ how: "throws", fail: () => { throw new Error("broken script"); } },
		{ how: "rejects", fail: () => Promise.reject(new Error("broken script")) },
		{ how: "returns a number", fail: () => 5 as never },
		{ how: "returns a string", fail: () => "Rent" as never },
	])("keeps the prompt working, and warns once, when suggest $how", async ({ fail }) => {
		const { input, outcome } = open(Prompt, { suggest: fail });
		await type(input, "a");
		await type(input, "#vault");
		expect(rows()).toEqual(["#vault-tag"]);
		await press(input, "Escape");
		await press(input, "Enter", { ctrlKey: true });
		expect(outcome).toHaveBeenCalledWith({ answer: "#vault" });
		expect(logged.logWarning).toHaveBeenCalledTimes(1);
		expect(logged.logError).not.toHaveBeenCalled();
	});

	it("stays quiet when a script cancels a request that no longer counts", async () => {
		const calls = { suggest: [] as Array<() => void>, preview: [] as Array<() => void> };
		// Like fetch with an AbortSignal: a newer call aborts the one before it.
		const request = (cancel: Array<() => void>) => () => new Promise<never>((_, reject) => {
			cancel.at(-1)?.();
			cancel.push(() => reject(new DOMException("aborted", "AbortError")));
		});
		const { input, outcome } = open(Prompt, { suggest: request(calls.suggest), preview: request(calls.preview) });
		await type(input, "a");
		await type(input, "ab");
		// Regaining focus asks again for the same text.
		input.dispatchEvent(new Event("focus"));
		await settle();
		expect(calls.suggest).toHaveLength(3);
		expect(calls.preview).toHaveLength(3);
		await press(input, "Enter", { ctrlKey: true });
		expect(outcome).toHaveBeenCalledWith({ answer: "ab" });
		for (const abort of [...calls.suggest, ...calls.preview]) abort();
		await settle();
		expect(logged.logWarning).not.toHaveBeenCalled();
	});

	it("does not report a bad suggestion in an answer that no longer counts", async () => {
		const late = deferred<never[]>();
		const { input } = open(Prompt, { suggest: ({ value }) => (value === "a" ? late.promise : ["Rent"]) });
		await type(input, "a");
		await type(input, "ab");
		late.resolve([{ name: "no label" }] as never);
		await settle();
		expect(rows()).toEqual(["Rent"]);
		expect(logged.logWarning).not.toHaveBeenCalled();
	});

	it("removes the open list and every listener when the prompt closes", async () => {
		const added = vi.spyOn(document, "addEventListener");
		const removed = vi.spyOn(document, "removeEventListener");
		const { input } = open(Prompt, { suggest: dates, preview: ({ value }) => value });
		await type(input, "^to");
		expect(rows()).toHaveLength(2);
		[...document.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click();
		await settle();
		expect(document.body.childElementCount).toBe(0);
		expect(scopes).toEqual([]);
		const calls = (spy: typeof added | typeof removed) => spy.mock.calls.map(([event]) => event).sort();
		expect(calls(added)).toContain("selectionchange");
		expect(calls(removed)).toEqual(calls(added));
	});
});

describe("keys while no list is open", () => {
	it("submits inputPrompt on Enter", async () => {
		const { input, outcome } = open(GenericInputPrompt, { suggest: dates });
		await type(input, "pay rent");
		await press(input, "Enter");
		expect(outcome).toHaveBeenCalledWith({ answer: "pay rent" });
	});

	it("leaves Enter and Tab to wideInputPrompt's text and submits on Ctrl+Enter", async () => {
		const { input, outcome } = open(GenericWideInputPrompt, { suggest: dates });
		await type(input, "pay rent");
		expect((await press(input, "Enter")).defaultPrevented).toBe(false);
		await press(input, "Tab");
		expect(input.value).toBe("pay rent\t");
		expect(outcome).not.toHaveBeenCalled();
		await press(input, "Enter", { ctrlKey: true });
		expect(outcome).toHaveBeenCalledWith({ answer: "pay rent\t" });
	});
});

describe.each(prompts)("$name preview", ({ Prompt }) => {
	it("describes the default value, then every change to it", async () => {
		const { input } = open(Prompt, { suggest: dates, preview: ({ value }) => `Creates ${value}` }, "a task");
		await settle();
		expect(preview()?.textContent).toBe("Creates a task");
		await type(input, "^tom");
		await press(input, "Enter");
		expect(preview()?.textContent).toBe("Creates ^tomorrow ");
	});

	it("shows an element, and is empty when the script returns nothing", async () => {
		const { input } = open(Prompt, {
			preview: ({ value }) => (value ? createEl("strong", { text: value }) : null),
		});
		await type(input, "rent");
		expect(preview()?.innerHTML).toBe("<strong>rent</strong>");
		await type(input, "");
		expect(preview()?.childNodes).toHaveLength(0);
	});

	it("shows the answer for the latest text when answers arrive out of order", async () => {
		const answers: Record<string, ReturnType<typeof deferred<string>>> = { "": deferred(), a: deferred(), ab: deferred() };
		const { input } = open(Prompt, { preview: ({ value }) => answers[value].promise });
		await type(input, "a");
		await type(input, "ab");
		answers.ab.resolve("for ab");
		await settle();
		answers.a.resolve("for a");
		await settle();
		expect(preview()?.textContent).toBe("for ab");
	});

	it.each([
		{ how: "throws", fail: () => { throw new Error("broken script"); } },
		{ how: "rejects", fail: () => Promise.reject(new Error("broken script")) },
	])("clears, warns once and still submits when it $how", async ({ fail }) => {
		const { input, outcome } = open(Prompt, { preview: ({ value }) => (value === "ok" ? "fine" : fail()) }, "ok");
		await settle();
		expect(preview()?.textContent).toBe("fine");
		await type(input, "bad");
		await type(input, "worse");
		expect(preview()?.textContent).toBe("");
		await press(input, "Enter", { ctrlKey: true });
		expect(outcome).toHaveBeenCalledWith({ answer: "worse" });
		expect(logged.logWarning).toHaveBeenCalledTimes(1);
	});

	it("keeps the newer answer when an older one fails late", async () => {
		const old = deferred<never>();
		const { input } = open(Prompt, {
			preview: ({ value }) => (value === "a" ? old.promise.then(() => { throw new Error("broken script"); }) : "newer"),
		});
		await type(input, "a");
		await type(input, "ab");
		old.resolve(undefined as never);
		await settle();
		expect(preview()?.textContent).toBe("newer");
	});

	it("follows text inserted from the note while peeking", async () => {
		app = { ...app, workspace: makeFakeApp("selected text").workspace } as unknown as App;
		const { input } = open(Prompt, { allowPeek: true, preview: ({ value }) => `Creates ${value}` }, "a ");
		await settle();
		expect(preview()?.textContent).toBe("Creates a ");
		input.setSelectionRange(2, 2);
		[...document.querySelectorAll("button")].find((button) => button.textContent === "Peek at note")!.click();
		[...document.querySelectorAll("button")].find((button) => /^Insert/.test(button.textContent ?? ""))!.click();
		await settle();
		expect(input.value).toBe("a selected text");
		expect(preview()?.textContent).toBe("Creates a selected text");
	});

	it("moves the open list along when its height moves the field", async () => {
		const answer = deferred<string>();
		let top = 300;
		const { input } = open(Prompt, { suggest: () => ["Rent"], preview: ({ value }) => value && answer.promise });
		input.getBoundingClientRect = () => new DOMRect(0, top, 400, 30);
		await type(input, "x");
		const list = document.querySelector<HTMLElement>(".suggestion-container")!;
		const before = parseFloat(list.style.top);
		top = 280;
		answer.resolve("A taller preview");
		await settle();
		expect(parseFloat(list.style.top)).toBe(before - 20);
	});

	it("adds nothing to a prompt that has none", () => {
		open(Prompt, {});
		expect(preview()).toBeNull();
	});
});
