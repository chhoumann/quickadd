import { expect, it } from "vitest";
import { createCaptureChoice, createMultiChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness } from "./e2eVault";
import { dragMouse, jsLiteral, waitForElement } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("settings-open-transitions");

const CONTROLS = ".checkbox-container, .qa-icon-button, .choiceList";

/** Runs `open`, waits for `ready` to show, and returns the transitions that started on QuickAdd's controls since. */
async function transitionsWhile(open: string, ready: string): Promise<string[]> {
	const { obsidian } = getContext();
	await obsidian.dev.evalJson(`(() => {
		window.__qaTransitions = [];
		window.__qaOnTransition = (event) => {
			const el = event.target.closest(${jsLiteral(CONTROLS)});
			if (el) window.__qaTransitions.push((el.getAttribute("aria-label") ?? el.className) + event.pseudoElement + " " + event.propertyName);
		};
		document.addEventListener("transitionrun", window.__qaOnTransition, true);
		${open};
		return true;
	})()`);
	await waitForElement(obsidian, ready);
	return obsidian.dev.evalJsonAsync<string[]>(`(async () => {
		// A transition starts, and its event fires, in the frame after the style change.
		for (let frame = 0; frame < 3; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
		document.removeEventListener("transitionrun", window.__qaOnTransition, true);
		return window.__qaTransitions;
	})()`);
}

it("shows the choice list and a choice's toggles in their saved state, without animating into it", async () => {
	const { obsidian, plugin } = getContext();
	const choice = createCaptureChoice("Saved state");
	choice.command = true;
	choice.task = true;
	choice.format = { enabled: true, format: "{{VALUE}}" };
	const folder = createMultiChoice("Folder", [createCaptureChoice("Nested")]);
	folder.command = true;
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = [choice, folder, createMultiChoice("Empty")];
	});
	await plugin.reload({ waitUntilReady: true });
	try {
		// Off the rows, whose buttons fade in on hover.
		await dragMouse(obsidian, "mouseMoved", 1, 1, false);
		const pressed = ".choiceList .qa-icon-button.is-pressed";
		expect(await transitionsWhile("app.setting.open(), app.setting.openTabById('quickadd')", pressed)).toEqual([]);
		expect(await obsidian.dev.evalJson<number>(`document.querySelectorAll(${jsLiteral(pressed)}).length`)).toBe(2);

		const on = ".captureChoiceBuilder .checkbox-container.is-enabled";
		expect(await transitionsWhile(
			`document.querySelector('[aria-label="Configure Saved state"]').click()`, on,
		)).toEqual([]);
		expect(await obsidian.dev.evalJson<number>(`document.querySelectorAll(${jsLiteral(on)}).length`)).toBeGreaterThanOrEqual(2);

		// The knob does slide when the user flips it, so the recorder sees transitions.
		expect(await transitionsWhile(`document.querySelector(${jsLiteral(on)}).click()`, ".captureChoiceBuilder"))
			.toEqual(expect.arrayContaining([expect.stringContaining("::after transform")]));
	} finally {
		await obsidian.dev.evalJson(`(() => {
			document.removeEventListener("transitionrun", window.__qaOnTransition, true);
			delete window.__qaOnTransition;
			delete window.__qaTransitions;
			app.setting.close();
			return true;
		})()`);
	}
});
