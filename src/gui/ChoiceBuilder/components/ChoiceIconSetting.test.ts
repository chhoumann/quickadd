// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { App } from "obsidian";
import type * as Obsidian from "obsidian";
import ChoiceIconSetting from "./ChoiceIconSetting.svelte";

// Obsidian lists its Lucide icons with a prefix and its own icons without one.
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<typeof Obsidian>()),
	getIconIds: () => ["lucide-star", "star", "lucide-star-half", "lucide-folder", "search-large"],
}));

const suggestions = () => [...document.querySelectorAll(".suggestion-item")].map((item) => item.textContent);

async function type(text: string) {
	const app = Object.assign(new App(), { dom: { appContainerEl: document.body } });
	const { container } = render(ChoiceIconSetting, { props: { type: "Capture", app } });
	const input = container.querySelector<HTMLInputElement>(".qa-choice-icon-input");
	if (!input) throw new Error("no icon field");
	input.focus();
	input.value = text;
	await fireEvent.input(input);
	return { container, input };
}

describe("ChoiceIconSetting", () => {
	afterEach(cleanup);

	it("offers each icon Obsidian has once, by its short name", async () => {
		await type("star");
		await vi.waitFor(() => expect(suggestions()).toEqual(["star", "star-half"]));
	});

	it("offers Obsidian's own icons too", async () => {
		await type("search");
		await vi.waitFor(() => expect(suggestions()).toEqual(["search-large"]));
	});

	it("previews the icon that is picked", async () => {
		const { container, input } = await type("fold");
		await vi.waitFor(() => expect(suggestions()).toEqual(["folder"]));

		await fireEvent.click(document.querySelector(".suggestion-item") as HTMLElement);

		expect(input.value).toBe("folder");
		await vi.waitFor(() =>
			expect(container.querySelector(".qa-choice-icon-setting-preview svg")?.getAttribute("data-icon")).toBe("folder"));
	});
});
