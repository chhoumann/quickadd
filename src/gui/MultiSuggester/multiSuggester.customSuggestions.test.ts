// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal, type App } from "obsidian";

// The Modal stub calls titleEl.setText and subclasses call super.onClose().
(HTMLElement.prototype as unknown as { setText?: unknown }).setText ??= function (
	this: HTMLElement,
	text: string,
) {
	this.textContent = text;
};
(Modal.prototype as unknown as { onClose?: unknown }).onClose ??= function () {};

const MultiSuggester = (await import("./multiSuggester")).default;

const app = {
	dom: { appContainerEl: document.body },
	keymap: { pushScope: vi.fn(), popScope: vi.fn() },
} as unknown as App;

/** Types into the custom-value field and returns the names its list suggests. */
async function suggestionsFor(typed: string, customValueSuggestions?: string[]) {
	const suggester = new MultiSuggester(app, ["Books"], ["Books.md"], {
		allowCustomValue: true,
		customValueSuggestions,
	});
	document.body.appendChild(suggester.contentEl);
	const input = suggester.contentEl.querySelector<HTMLInputElement>(".qa-multi-custom-input");
	if (!input) throw new Error("custom-value field not found");
	input.focus();
	input.value = typed;
	input.dispatchEvent(new Event("input", { bubbles: true }));
	await vi.waitFor(() => {
		if (customValueSuggestions && !document.querySelector(".suggestion-item")) throw new Error("no list yet");
	});
	return [...document.querySelectorAll(".suggestion-item")].map((row) => row.textContent);
}

describe("MultiSuggester custom-value suggestions", () => {
	afterEach(() => document.body.replaceChildren());

	it("suggests the given names that match what is typed", async () => {
		expect(await suggestionsFor("ted", ["Ted Chiang", "Ursula K. Le Guin", "Ted"])).toEqual(["Ted", "Ted Chiang"]);
	});

	it("suggests nothing when no names are given", async () => {
		expect(await suggestionsFor("ted")).toEqual([]);
	});
});
