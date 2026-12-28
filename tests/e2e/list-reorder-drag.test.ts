import { expect, it } from "vitest";
import { createMacroChoice, createTemplateChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createWaitCommand } from "../../src/types/macros/createCommand";
import { createQuickAddE2EHarness } from "./e2eVault";
import { centerWhenStill, clickWhenStill, dragMouse, leaveSettingsPage, POLL_OPTS } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("list-reorder-drag");

function macroWithSteps() {
	const choice = createMacroChoice("Reorder macro");
	choice.macro.commands = ["First", "Second", "Third"].map((name, index) => ({ ...createWaitCommand(index), name }));
	return choice;
}

function templateWithFolders() {
	const choice = createTemplateChoice("Reorder template");
	choice.folder = { ...choice.folder, enabled: true, folders: ["First", "Second", "Third"] };
	return choice;
}

it.each([
	{ list: "a macro's steps", create: macroWithSteps, zone: ".quickAddCommandList", saved: "macro.commands.map((command) => command.name)" },
	{ list: "a template's folders", create: templateWithFolders, zone: ".qa-folder-list", saved: "folder.folders" },
])("saves the new order when the last of $list is dragged to the top by its handle", async ({ create, zone, saved }) => {
	const { obsidian, plugin } = getContext();
	const choice = create();
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = [choice];
	});
	await plugin.reload({ waitUntilReady: true });
	const handle = (row: string) => `${zone} > ${row} .qa-drag-handle`;
	const savedOrder = () => obsidian.dev.evalJson<string[]>(`app.plugins.plugins.quickadd.settings.choices[0].${saved}`);
	let released = true;
	let end = { x: 0, y: 0 };
	try {
		await obsidian.dev.evalJson("app.setting.open(), app.setting.openTabById('quickadd'), true");
		await clickWhenStill(obsidian, `[aria-label="Configure ${choice.name}"]`);
		end = await centerWhenStill(obsidian, handle(":first-child"));
		const start = await centerWhenStill(obsidian, handle(":last-child"));
		await dragMouse(obsidian, "mouseMoved", start.x, start.y, false);
		await dragMouse(obsidian, "mousePressed", start.x, start.y, true);
		released = false;
		for (const step of [0.1, 0.4, 0.7, 1]) {
			await dragMouse(obsidian, "mouseMoved", end.x, start.y + (end.y - start.y) * step, true);
		}
		await expect.poll(() => obsidian.dev.evalJson<number>(
			`[...document.querySelector(${JSON.stringify(zone)}).children].findIndex((row) => row.textContent.includes("Third"))`,
		), POLL_OPTS).toBe(0);
		await dragMouse(obsidian, "mouseReleased", end.x, end.y, false);
		released = true;
		// The handle disarms, so the next press on a row does not drag it.
		await expect.poll(() => obsidian.dev.evalJson<number>(
			`document.querySelectorAll(${JSON.stringify(`${zone} .qa-drag-handle-active, #dnd-action-dragged-el`)}).length`,
		), POLL_OPTS).toBe(0);
		await leaveSettingsPage(obsidian);
		await expect.poll(savedOrder, POLL_OPTS).toEqual(["Third", "First", "Second"]);
	} finally {
		if (!released) await dragMouse(obsidian, "mouseReleased", end.x, end.y, false);
		await obsidian.dev.evalJson("app.setting.close(), true");
	}
});
