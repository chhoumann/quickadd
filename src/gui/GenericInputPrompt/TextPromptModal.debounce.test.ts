// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as ObsidianModule from "obsidian";
import type { App } from "obsidian";
import type QuickAdd from "../../main";
import { setQuickAddInstance } from "../../quickAddInstance";
import { InputPromptDraftStore } from "../../utils/InputPromptDraftStore";
import { makeFakeApp } from "../../../tests/helpers/prompts/app";
import "../../../tests/helpers/prompts/dom";

// Obsidian's debounce, which waits. The shared stub runs at once.
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<typeof ObsidianModule>()),
	debounce: (run: (...args: unknown[]) => unknown, wait: number) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let latest: unknown[] = [];
		return Object.assign((...args: unknown[]) => {
			latest = args;
			timer ??= setTimeout(() => {
				timer = undefined;
				run(...latest);
			}, wait);
		}, {
			cancel: () => {
				clearTimeout(timer);
				timer = undefined;
			},
		});
	},
}));

import GenericInputPrompt from "./GenericInputPrompt";

type Scope = { trigger(key: string): unknown };
const scopes: Scope[] = [];

beforeEach(() => {
	vi.useFakeTimers();
	InputPromptDraftStore.getInstance().clearAll();
});
afterEach(() => {
	vi.useRealTimers();
	document.body.replaceChildren();
	scopes.length = 0;
});

async function typeThenWait(input: HTMLInputElement, value: string, wait: number) {
	input.value = value;
	input.setSelectionRange(value.length, value.length);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await vi.advanceTimersByTimeAsync(wait);
}

it.each([
	{ next: "^tom", list: "the script's suggestions" },
	{ next: "^to #vault", list: "QuickAdd's tags" },
])("Escape right after typing $next does not let $list open", async ({ next }) => {
	const app = {
		...makeFakeApp(),
		keymap: {
			pushScope: (scope: Scope) => scopes.push(scope),
			popScope: (scope: Scope) => scopes.splice(scopes.indexOf(scope), 1),
		},
		metadataCache: { ...makeFakeApp().metadataCache, getTags: () => ({ "#vault-tag": 1 }) },
	} as unknown as App;
	setQuickAddInstance({ app, registerEvent: () => {} } as unknown as QuickAdd);
	GenericInputPrompt.Prompt(app, "Add task", "", "", undefined, {
		suggest: ({ value }) => !value.includes("#") && ["tomorrow"],
	}).catch(() => undefined);
	const input = document.querySelector("input")!;
	const lists = () => document.querySelectorAll(".suggestion-container").length;

	await typeThenWait(input, "^to", 100);
	expect(lists()).toBe(1);
	await typeThenWait(input, next, 10);
	scopes.at(-1)!.trigger("Escape");
	await vi.advanceTimersByTimeAsync(500);
	expect(lists()).toBe(0);
});
