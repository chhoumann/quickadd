import { expect, it } from "vitest";
import { createCaptureChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness } from "./e2eVault";
import { clickWhenStill, insertText, jsLiteral, leaveSettingsPage, POLL_OPTS, pressKey, typeInto, waitForElement } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("settings-field-suggestions");

const SUGGESTION = ".suggestion-container .suggestion-item";
const suggestions = () => getContext().obsidian.dev.evalJson<number>(`document.querySelectorAll(${jsLiteral(SUGGESTION)}).length`);

async function openSettings(choices: IChoice[], globalVariables: Record<string, string>) {
	const { obsidian, plugin } = getContext();
	await plugin.data<{ choices: IChoice[]; globalVariables: Record<string, string> }>().patch((data) => {
		data.choices = choices;
		data.globalVariables = globalVariables;
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.dev.evalJson("app.setting.open(), app.setting.openTabById('quickadd'), true");
}

it("previews and saves an icon picked from the choice icon suggestions", async () => {
	const { obsidian } = getContext();
	try {
		await openSettings([createCaptureChoice("Icon choice")], {});
		await clickWhenStill(obsidian, '[aria-label="Configure Icon choice"]');
		await waitForElement(obsidian, '[aria-label="Choice icon"]');
		await typeInto(obsidian, '[aria-label="Choice icon"]', "alarm-clock-chec");
		await waitForElement(obsidian, SUGGESTION);
		await pressKey(obsidian, "Enter");

		await waitForElement(obsidian, ".qa-choice-icon-setting-preview .lucide-alarm-clock-check");
		await expect.poll(suggestions, POLL_OPTS).toBe(0);
		await leaveSettingsPage(obsidian);
		expect(await obsidian.dev.evalJson("app.plugins.plugins.quickadd.settings.choices[0].icon")).toBe("alarm-clock-check");
	} finally {
		await obsidian.dev.evalJson("app.setting.close(), true");
	}
});

it("completes a format token in a global variable's value, then indents with Tab", async () => {
	const { obsidian } = getContext();
	const value = ".qa-gv textarea";
	try {
		await openSettings([], { Header: "" });
		// The variables are on the tab's Advanced page.
		await obsidian.waitFor(() => obsidian.dev.evalJson<boolean>(`(() => {
			const row = [...document.querySelectorAll(".vertical-tab-content .setting-item")]
				.find((el) => el.querySelector(".setting-item-name")?.textContent.trim() === "Advanced");
			row?.click();
			return Boolean(row);
		})()`), { message: "the Advanced row", timeoutMs: 10_000 });
		await waitForElement(obsidian, value);
		await typeInto(obsidian, value, "{{clipb");
		await waitForElement(obsidian, SUGGESTION);
		await pressKey(obsidian, "Enter");
		await expect.poll(suggestions, POLL_OPTS).toBe(0);
		await pressKey(obsidian, "Tab");
		await insertText(obsidian, "x");
		await expect.poll(() => obsidian.dev.evalJson<unknown>(
			`[document.querySelector(${jsLiteral(value)}).value, app.plugins.plugins.quickadd.settings.globalVariables.Header]`,
		), POLL_OPTS).toEqual(["{{CLIPBOARD}}\tx", "{{CLIPBOARD}}\tx"]);
	} finally {
		await obsidian.dev.evalJson("app.setting.close(), true");
	}
});
