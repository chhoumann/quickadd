import { expect, it } from "vitest";
import { createCaptureChoice, createMultiChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness } from "./e2eVault";
import { dragMouse, POLL_OPTS, waitForElement } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("folder-drop-target");

// The drag library marks every folder as a drop target for the whole drag, and
// the previewed choice entering or leaving one switches the list's own classes.
it("keeps an empty folder marked as a drop target while a choice is dragged in, out and in again", async () => {
	const { obsidian, plugin } = getContext();
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		// Dragged from below the folder, so its row leaving does not move the folder.
		data.choices = [createMultiChoice("Folder"), createCaptureChoice("Stays"), createCaptureChoice("Dragged")];
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.dev.evalJson("app.setting.open(), app.setting.openTabById('quickadd'), true");
	const folderList = ".choiceList.qa-nested";
	await waitForElement(obsidian, folderList);
	const center = (selector: string) => obsidian.dev.evalJson<[number, number]>(`(() => {
		const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
		return [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)];
	})()`);
	const folder = () => obsidian.dev.evalJson<{ rows: number; own: string[]; ring: boolean; hint: boolean }>(`(() => {
		const list = document.querySelector(${JSON.stringify(folderList)});
		const accent = document.createElement("i");
		accent.style.color = "var(--interactive-accent)";
		document.body.append(accent);
		const accentColor = getComputedStyle(accent).color;
		accent.remove();
		return {
			rows: list.children.length,
			own: [...list.classList].filter((name) => name.startsWith("qa-")).sort(),
			ring: getComputedStyle(list, "::before").borderTopColor === accentColor,
			hint: getComputedStyle(list, "::after").content !== "none",
		};
	})()`);
	const idle = { rows: 0, own: ["qa-empty", "qa-folder-empty", "qa-nested"], ring: false, hint: true };
	const over = { rows: 1, own: ["qa-folder-droptarget", "qa-folder-empty", "qa-nested"], ring: true, hint: false };
	const away = { rows: 0, own: ["qa-empty", "qa-folder-droptarget", "qa-folder-empty", "qa-nested"], ring: true, hint: true };

	let at = await center('[aria-label="Reorder Dragged"]');
	let pressed = false;
	// In one jump: on the way, the cursor would cross the folder's own row, where
	// the preview goes above the folder and pushes it away from under the target.
	const moveTo = async (target: [number, number]) => {
		await dragMouse(obsidian, "mouseMoved", ...target, true);
		at = target;
	};
	try {
		expect(await folder()).toEqual(idle);
		await dragMouse(obsidian, "mouseMoved", ...at, false);
		await dragMouse(obsidian, "mousePressed", ...at, true);
		pressed = true;
		await moveTo([at[0], at[1] - 8]);
		await expect.poll(folder, POLL_OPTS).toEqual(away);
		await moveTo(await center(folderList));
		await expect.poll(folder, POLL_OPTS).toEqual(over);
		await moveTo(await center('[aria-label="Reorder Stays"]'));
		await expect.poll(folder, POLL_OPTS).toEqual(away);
		await moveTo(await center(folderList));
		await expect.poll(folder, POLL_OPTS).toEqual(over);

		await dragMouse(obsidian, "mouseReleased", ...at, false);
		pressed = false;
		await expect.poll(folder, POLL_OPTS).toEqual({ rows: 1, own: ["qa-nested"], ring: false, hint: false });
		expect(await obsidian.dev.evalJson<unknown>(
			"app.plugins.plugins.quickadd.settings.choices.map((choice) => [choice.name, (choice.choices ?? []).map((child) => child.name)])",
		)).toEqual([["Folder", ["Dragged"]], ["Stays", []]]);
	} finally {
		if (pressed) await dragMouse(obsidian, "mouseReleased", ...at, false);
		await obsidian.dev.evalJson("app.setting.close(), true");
	}
});
