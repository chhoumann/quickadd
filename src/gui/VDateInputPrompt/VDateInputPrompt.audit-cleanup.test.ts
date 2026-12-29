// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import realMoment from "moment";
import type QuickAdd from "../../main";
import type { InputPromptOptions } from "../../types/inputPrompt";
import { setQuickAddInstance } from "../../quickAddInstance";
import { settingsStore } from "../../settingsStore";
import { InputPromptDraftStore } from "../../utils/InputPromptDraftStore";
import VDateInputPrompt from "./VDateInputPrompt";

import { makeFakeApp } from "../../../tests/helpers/prompts/app";
import "../../../tests/helpers/prompts/dom";

interface PromptInternals {
	inputComponent: { inputEl: HTMLInputElement };
	transformInputOnSubmit(input: string): string;
}

describe("VDateInputPrompt restored-draft preview", () => {
	const draftStore = InputPromptDraftStore.getInstance();
	const header = "Pick a date";
	const placeholder = "";
	const draftKey = draftStore.makeKey({
		kind: "single",
		header,
		placeholder,
		linkSourcePath: "",
	});

	let fakeApp: ReturnType<typeof makeFakeApp>;

	beforeEach(() => {
		fakeApp = makeFakeApp();
		setQuickAddInstance({
			app: fakeApp,
			registerEvent: () => {},
		} as unknown as QuickAdd);
		settingsStore.setState({ persistInputPromptDrafts: true });
		draftStore.clearAll();
	});

	afterEach(() => {
		draftStore.clearAll();
		// Remove modal DOM the construction appended to the document body.
		for (const el of Array.from(document.body.children)) el.remove();
	});

	const preview = () => document.querySelector<HTMLElement>(".vdate-preview-text")!;

	async function construct(defaultValue: string, options?: InputPromptOptions): Promise<PromptInternals> {
		// Reach the protected constructor via a cast so we can inspect state
		// (Prompt() only hands back the close promise).
		const Ctor = VDateInputPrompt as unknown as new (
			...args: unknown[]
		) => VDateInputPrompt;
		const prompt = new Ctor(
			fakeApp,
			header,
			placeholder,
			defaultValue,
			"YYYY-MM-DD",
			options,
			false,
		);
		await Promise.resolve(); // The preview renders once the prompt is built.
		await Promise.resolve();
		return prompt as unknown as PromptInternals;
	}

	it("seeds the preview from a restored draft, not the defaultValue", async () => {
		// Default parses cleanly; draft is unparseable garbage. With the bug the
		// preview reflects the (parseable) default and shows no error; with the
		// fix it reflects the (unparseable) draft and shows the error state.
		draftStore.set(draftKey, "zzzz not a real date");

		const state = await construct("2025-01-15");

		expect(state.inputComponent.inputEl.value).toBe("zzzz not a real date");
		expect(preview().classList.contains("is-error")).toBe(true);
	});

	it("shows a kept submitted date as the date, and submits that exact date again", async () => {
		// A cancelled run keeps what this prompt submitted: `@date:<ISO>`.
		draftStore.set(draftKey, "@date:2026-09-30T10:00:00.000Z");
		const stubMoment = window.moment;
		window.moment = ((input?: string) => realMoment.utc(input)) as typeof window.moment;
		try {
			const state = await construct("");

			expect(state.inputComponent.inputEl.value).toBe("2026-09-30");
			expect(preview().textContent).toBe("2026-09-30");
			expect(state.transformInputOnSubmit(state.inputComponent.inputEl.value))
				.toBe("@date:2026-09-30T10:00:00.000Z");
		} finally {
			window.moment = stubMoment;
		}
	});

	it("leaves a kept @date: value that isn't a date in the field as it is", async () => {
		draftStore.set(draftKey, "@date:not-a-date-with-details");
		const stubMoment = window.moment;
		window.moment = ((input?: string) => realMoment.utc(input)) as typeof window.moment;
		try {
			const state = await construct("");

			expect(state.inputComponent.inputEl.value).toBe("@date:not-a-date-with-details");
			expect(state.transformInputOnSubmit(state.inputComponent.inputEl.value))
				.toBe("@date:not-a-date-with-details");
		} finally {
			window.moment = stubMoment;
		}
	});

	it("keeps the no-draft default path: preview reflects the defaultValue", async () => {
		// No draft stored: input + preview follow the parseable default.
		const state = await construct("2025-01-15");

		expect(state.inputComponent.inputEl.value).toBe("2025-01-15");
		expect(preview().classList.contains("is-error")).toBe(false);
	});

	it("submits the day picked in the calendar, or the text typed after it", async () => {
		const stubMoment = window.moment;
		window.moment = ((input?: string) => realMoment.utc(input)) as typeof window.moment;
		try {
			const state = await construct("");
			const day = [...document.querySelectorAll<HTMLElement>(".qa-date-picker button")]
				.find((button) => button.textContent === "15")!;
			day.click();
			await Promise.resolve();
			await Promise.resolve();

			const { inputEl } = state.inputComponent;
			expect(inputEl.value).toMatch(/-15$/);
			expect(preview().textContent).toBe(inputEl.value);
			expect(state.transformInputOnSubmit(inputEl.value)).toMatch(/^@date:/);

			inputEl.value = "zzzz not a real date";
			inputEl.dispatchEvent(new Event("input"));
			expect(state.transformInputOnSubmit(inputEl.value)).toBe("zzzz not a real date");
		} finally {
			window.moment = stubMoment;
		}
	});

	it.each([
		{ box: "a required one", defaultValue: "", optional: false, says: "Preview will appear here", submits: "" },
		{ box: "one with a default", defaultValue: "2025-01-15", optional: false, says: "2025-01-15", submits: "@date:2025-01-15" },
		{ box: "an optional one", defaultValue: "2025-01-15", optional: true, says: "Will be left empty", submits: "" },
	])("says what emptying $box means, and submits that", async ({ defaultValue, optional, says, submits }) => {
		const stubMoment = window.moment;
		window.moment = ((...args: Parameters<typeof realMoment.utc>) => realMoment.utc(...args)) as typeof window.moment;
		try {
			const state = await construct(defaultValue, { optional });
			const { inputEl } = state.inputComponent;
			inputEl.value = "";
			inputEl.dispatchEvent(new Event("input"));
			await vi.waitFor(() => expect(preview().textContent).toBe(says));
			expect(state.transformInputOnSubmit("").slice(0, submits.length || undefined)).toBe(submits);
		} finally {
			window.moment = stubMoment;
		}
	});
});
