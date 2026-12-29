// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeFakeApp } from "../../../tests/helpers/prompts/app";
import "../../../tests/helpers/prompts/dom";
import { UserCancelError } from "../../errors/UserCancelError";
import type QuickAdd from "../../main";
import { setQuickAddInstance } from "../../quickAddInstance";
import { settingsStore } from "../../settingsStore";
import type { InputPromptOptions } from "../../types/inputPrompt";
import { InputPromptDraftStore } from "../../utils/InputPromptDraftStore";
import { PromptPeekSession } from "../promptPeek/PromptPeekSession";
import ListInputPrompt from "./ListInputPrompt";

const app = makeFakeApp("picked in the note");

const open = (defaults: string[] = [], options?: InputPromptOptions) => {
	const answer = ListInputPrompt.Prompt(app as never, "aliases", defaults, options);
	answer.catch(() => {});
	return answer;
};
const box = () => document.querySelector<HTMLInputElement>(".qaInputPrompt .qa-chip-input__input")!;
const chips = () => Array.from(document.querySelectorAll(".qa-chip-input__chip-label"), (el) => el.textContent);
const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".qaInputPrompt button"))
	.find((el) => el.textContent === label || el.getAttribute("aria-label") === label)!;
const type = (text: string) => {
	box().value = text;
	box().dispatchEvent(new Event("input", { bubbles: true }));
};
const press = (key: string, init: KeyboardEventInit = {}) =>
	box().dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, ...init }));
const enter = (text: string) => {
	type(text);
	press("Enter");
};

beforeEach(() => {
	setQuickAddInstance({ app, registerEvent: () => {} } as unknown as QuickAdd);
	InputPromptDraftStore.getInstance().clearAll();
	settingsStore.setState({ persistInputPromptDrafts: true });
});

afterEach(() => {
	PromptPeekSession.discard();
	for (const el of Array.from(document.body.children)) el.remove();
});

describe("ListInputPrompt", () => {
	it("turns each entry into a chip on Enter, and submits on Enter in the empty box", async () => {
		const answer = open();
		expect(box().placeholder).toBe("Type a value and press Enter");
		enter("Doe, Jane");
		expect(chips()).toEqual(["Doe, Jane"]);
		expect(box().value).toBe("");
		enter("  Second alias ");
		expect(chips()).toEqual(["Doe, Jane", "Second alias"]);

		press("Enter");
		await expect(answer).resolves.toEqual(["Doe, Jane", "Second alias"]);
	});

	it.each([
		["Ok", () => button("Ok").click()],
		["Mod+Enter", () => press("Enter", { ctrlKey: true })],
	])("takes the text still in the box on %s", async (_name, submit) => {
		const answer = open();
		enter("First");
		type("Second");
		submit();
		await expect(answer).resolves.toEqual(["First", "Second"]);
	});

	it("removes chips with their button and with Backspace in the empty box", async () => {
		const answer = open(["One", "Two", "Three"]);
		button("Remove One").click();
		expect(chips()).toEqual(["Two", "Three"]);
		expect(document.activeElement).toBe(box());

		type("x");
		press("Backspace");
		expect(chips()).toEqual(["Two", "Three"]);
		type("");
		press("Backspace");
		expect(chips()).toEqual(["Two"]);

		press("Enter");
		await expect(answer).resolves.toEqual(["Two"]);
	});

	it("holds an entry once, but keeps entries that differ in case", async () => {
		const answer = open();
		for (const text of ["NASA", "NASA", "Nasa"]) enter(text);
		expect(chips()).toEqual(["NASA", "Nasa"]);
		expect(box().value).toBe("");
		press("Enter");
		await expect(answer).resolves.toEqual(["NASA", "Nasa"]);
	});

	it("does not submit while the Enter that added a chip is held", async () => {
		const answer = open();
		enter("One");
		press("Enter", { repeat: true });
		expect(box()).not.toBeNull();
		enter("Two");
		press("Enter");
		await expect(answer).resolves.toEqual(["One", "Two"]);
	});

	it("leaves an Enter that commits an IME composition alone", async () => {
		const answer = open();
		type("にほん");
		press("Enter", { isComposing: true });
		expect(chips()).toEqual([]);
		expect(box().value).toBe("にほん");
		button("Cancel").click();
		await expect(answer).rejects.toBeInstanceOf(UserCancelError);
	});

	it("answers with no entries when it is skipped, whatever was given", async () => {
		const answer = open(["One"], { optional: true });
		type("Two");
		button("Skip and leave empty").click();
		await expect(answer).resolves.toEqual([]);
	});

	it("starts again with the entries of a cancelled prompt, and the unfinished one", async () => {
		const cancelled = open(["One"]);
		enter("Doe, Jane");
		type("Unfin");
		button("Cancel").click();
		await expect(cancelled).rejects.toBeInstanceOf(UserCancelError);

		const answer = open(["One"]);
		expect(chips()).toEqual(["One", "Doe, Jane", "Unfin"]);
		press("Enter");
		await expect(answer).resolves.toEqual(["One", "Doe, Jane", "Unfin"]);
	});

	it("keeps its chips across a peek, and puts the note's selection in the box", async () => {
		const answer = open(["One"], { allowPeek: true });
		button("Peek at the note. Your draft stays.").click();
		PromptPeekSession.getActive()?.insertSelectionAndResume();
		expect(chips()).toEqual(["One"]);
		expect(box().value).toBe("picked in the note");
		press("Enter", { ctrlKey: true });
		await expect(answer).resolves.toEqual(["One", "picked in the note"]);
	});
});
