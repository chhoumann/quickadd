// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";

const mocks = vi.hoisted(() => ({
	collectFieldValuesProcessed: vi.fn(),
}));

vi.mock("src/utils/FieldValueCollector", () => ({
	collectFieldValuesProcessed: mocks.collectFieldValuesProcessed,
}));

import { FieldValueInputSuggest } from "./FieldValueInputSuggest";

describe("FieldValueInputSuggest", () => {
	beforeEach(() => {
		mocks.collectFieldValuesProcessed.mockReset();
	});

	it("reads the values once while the input has focus and again after it regains focus", async () => {
		mocks.collectFieldValuesProcessed
			.mockResolvedValueOnce(["ValueA"])
			.mockResolvedValueOnce(["ValueA", "ValueD"]);
		const input = document.createElement("input");
		document.body.appendChild(input);
		const app = {
			dom: { appContainerEl: document.body },
			keymap: { pushScope: vi.fn(), popScope: vi.fn() },
		} as unknown as App;
		const suggest = new FieldValueInputSuggest(app, input, "status");

		input.focus();
		await expect(suggest.getSuggestions("")).resolves.toEqual(["ValueA"]);
		await expect(suggest.getSuggestions("v")).resolves.toEqual(["ValueA"]);
		await expect(suggest.getSuggestions("va")).resolves.toEqual(["ValueA"]);
		expect(mocks.collectFieldValuesProcessed).toHaveBeenCalledTimes(1);

		input.blur();
		input.focus();
		await expect(suggest.getSuggestions("")).resolves.toEqual(["ValueA", "ValueD"]);
		expect(mocks.collectFieldValuesProcessed).toHaveBeenCalledTimes(2);

		suggest.destroy();
		input.remove();
	});

	it("offers every value of the field", async () => {
		mocks.collectFieldValuesProcessed.mockResolvedValue(Array.from({ length: 300 }, (_, i) => `v${i}`));
		const app = {
			dom: { appContainerEl: document.body },
			keymap: { pushScope: vi.fn(), popScope: vi.fn() },
		} as unknown as App;
		const suggest = new FieldValueInputSuggest(app, document.createElement("input"), "status");
		await expect(suggest.getSuggestions("v")).resolves.toHaveLength(300);
		suggest.destroy();
	});

	it("reads a |text field's links as the text they show", async () => {
		mocks.collectFieldValuesProcessed.mockResolvedValue([]);
		const input = document.createElement("input");
		const app = {
			dom: { appContainerEl: document.body },
			keymap: { pushScope: vi.fn(), popScope: vi.fn() },
		} as unknown as App;
		const read = async (field: string) => {
			mocks.collectFieldValuesProcessed.mockClear();
			const suggest = new FieldValueInputSuggest(app, input, field);
			await suggest.getSuggestions("");
			suggest.destroy();
			const mapValue = mocks.collectFieldValuesProcessed.mock.calls[0][3] as ((value: string) => string) | undefined;
			return mapValue ? mapValue("[[People/Ted Chiang|Chiang]]") : "[[People/Ted Chiang|Chiang]]";
		};

		expect(await read("author|text")).toBe("Chiang");
		expect(await read("author")).toBe("[[People/Ted Chiang|Chiang]]");
	});

	it("keeps the highlight ranges of the newest query when an older lookup resolves last", async () => {
		let resolveOld!: (values: string[]) => void;
		mocks.collectFieldValuesProcessed
			.mockReturnValueOnce(new Promise<string[]>((resolve) => { resolveOld = resolve; }))
			.mockResolvedValueOnce(["alpha", "beta"]);
		const input = document.createElement("input");
		document.body.appendChild(input);
		input.focus();
		const app = {
			dom: { appContainerEl: document.body },
			keymap: { pushScope: vi.fn(), popScope: vi.fn() },
		} as unknown as App;
		const suggest = new FieldValueInputSuggest(app, input, "status");

		input.value = "a";
		const old = suggest.onInputChanged();
		input.blur();
		input.focus();
		input.value = "b";
		await suggest.onInputChanged();
		resolveOld(["alpha", "beta"]);
		await old;

		const el = document.createElement("div");
		suggest.renderSuggestion("beta", el);
		expect(el.innerHTML).toBe('<mark class="qa-highlight">b</mark>eta');

		suggest.destroy();
		input.remove();
	});
});
