import { expect, it } from "vitest";
import { createMacroChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createUserScript } from "../../src/types/macros/createCommand";
import type { IUserScript } from "../../src/types/macros/commands";
import type IMacroChoice from "../../src/types/choices/IMacroChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { POLL_OPTS } from "./uiHelpers";

// A script's setting can default to an object, which the script then changes in
// place on each run. QuickAdd writes it with the next settings save.
const getContext = createQuickAddE2EHarness("script-settings-save");

type QuickAddData = { choices: IChoice[]; showCaptureNotification: boolean };

const SCRIPT = `
class Tally {
	constructor(count) { this.count = count; }
	toJSON() { return this.count; }
}
module.exports = {
	entry: (params, settings) => {
		settings.Due.add(1, "day");
		settings.Runs.count++;
	},
	settings: {
		name: "Review",
		options: {
			Due: { type: "text", defaultValue: moment.utc("2026-01-01") },
			Runs: { type: "text", defaultValue: new Tally(0) },
		},
	},
};
`;

it("saves the moment and the counter a script changes in its settings on every run", async () => {
	const { obsidian, plugin, sandbox } = getContext();
	const macro = createMacroChoice("Review");
	macro.macro.commands = [createUserScript("review", await seedVaultFile(obsidian, sandbox, "review.js", SCRIPT))];
	await plugin.data<QuickAddData>().patch((data) => { data.choices = [macro]; });
	await plugin.reload({ waitUntilReady: true });

	const runThenSave = async () => {
		expect(await obsidian.execJson("quickadd:run", { id: macro.id })).toMatchObject({ ok: true });
		// Any settings edit writes the whole file; this is the settings toggle's own write path.
		const showCaptureNotification = !(await plugin.data<QuickAddData>().read()).showCaptureNotification;
		await obsidian.dev.evalJson(`(() => {
			app.setting.pluginTabs.find((t) => t.id === "quickadd")
				.setControlValue("showCaptureNotification", ${showCaptureNotification});
			return true;
		})()`);
		await expect.poll(async () => (await plugin.data<QuickAddData>().read()).showCaptureNotification, POLL_OPTS)
			.toBe(showCaptureNotification);
		const [saved] = (await plugin.data<QuickAddData>().read()).choices as IMacroChoice[];
		return (saved.macro.commands[0] as IUserScript).settings;
	};

	expect(await runThenSave()).toEqual({ Due: "2026-01-02T00:00:00.000Z", Runs: 1 });
	expect(await runThenSave()).toEqual({ Due: "2026-01-03T00:00:00.000Z", Runs: 2 });
	expect(await runThenSave()).toEqual({ Due: "2026-01-04T00:00:00.000Z", Runs: 3 });
	expect((await obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
});
