// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/svelte";
import Toggle from "./Toggle.svelte";

describe("Toggle", () => {
	it("flips and reports the new value via onchange on click", async () => {
		const onchange = vi.fn();
		const { container } = render(Toggle, {
			props: { checked: false, onchange },
		});
		const el = container.querySelector(".checkbox-container") as HTMLElement;
		expect(el.classList.contains("is-enabled")).toBe(false);
		await fireEvent.click(el);
		expect(onchange).toHaveBeenCalledWith(true);
		expect(el.classList.contains("is-enabled")).toBe(true);
	});

	// A class added after the element is in the page plays its CSS transition.
	it("is rendered with its classes, not given them after mounting", async () => {
		const target = document.body.createDiv();
		const observer = new MutationObserver(() => {});
		observer.observe(target, { attributes: true, attributeFilter: ["class"], subtree: true });
		render(Toggle, { target, props: { checked: true, disabled: true } });
		const el = target.querySelector(".checkbox-container") as HTMLElement;
		expect(el.classList.contains("is-enabled")).toBe(true);
		expect(el.classList.contains("is-disabled")).toBe(true);
		expect(observer.takeRecords()).toEqual([]);
	});

	// Obsidian keeps `mobile-tap` on a tapped toggle past the click that flips it.
	it("keeps a class Obsidian added when it flips", async () => {
		const { container } = render(Toggle, { props: { checked: false } });
		const el = container.querySelector(".checkbox-container") as HTMLElement;
		el.classList.add("mobile-tap");
		await fireEvent.click(el);
		expect(el.classList.contains("is-enabled")).toBe(true);
		expect(el.classList.contains("mobile-tap")).toBe(true);
	});

	it("does not flip when disabled", async () => {
		const onchange = vi.fn();
		const { container } = render(Toggle, {
			props: { checked: false, disabled: true, onchange },
		});
		const el = container.querySelector(".checkbox-container") as HTMLElement;
		await fireEvent.click(el);
		expect(onchange).not.toHaveBeenCalled();
		expect(el.classList.contains("is-enabled")).toBe(false);
	});
});
