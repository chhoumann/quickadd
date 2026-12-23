import { expect, it } from "vitest";
import { createMacroChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createUserScript } from "../../src/types/macros/createCommand";
import type { IUserScript } from "../../src/types/macros/commands";
import type IMacroChoice from "../../src/types/choices/IMacroChoice";
import type { QuickAddPackage } from "../../src/types/packages/QuickAddPackage";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { clickWhenStill, closeOpenPrompts, jsLiteral, POLL_OPTS, setVaultConfig, typeInto } from "./uiHelpers";

// A script's setting can default to an object, which the script then changes in
// place on each run. QuickAdd writes it with the next settings save, and leaves
// the object itself in memory for the next run to change.
const getContext = createQuickAddE2EHarness("script-settings-save");

type QuickAddData = { choices: IChoice[]; showCaptureNotification: boolean; showInputCancellationNotification: boolean };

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

const settingsOf = (choices: IChoice[]) =>
	((choices.find((choice) => choice.name === "Review") as IMacroChoice).macro.commands[0] as IUserScript).settings;

/** A macro with one user script step, loaded from disk like after a restart. */
async function seedReviewMacro(script: string, settings: Record<string, unknown> = {}) {
	const { obsidian, plugin, sandbox } = getContext();
	const path = await seedVaultFile(obsidian, sandbox, "review.js", script);
	const macro = createMacroChoice("Review");
	macro.macro.commands = [{ ...createUserScript("review", path), settings }];
	const data = plugin.data<QuickAddData>();
	await data.patch((saved) => { saved.choices = [macro]; });
	await plugin.reload({ waitUntilReady: true });

	const run = async () => {
		const { ok, error } = await obsidian.execJson<{ ok: boolean; error?: string }>("quickadd:run", { id: macro.id });
		expect(error).toBeUndefined();
		expect(ok).toBe(true);
	};
	return {
		path,
		run,
		runThenSave: async () => {
			await run();
			// Any settings edit writes the whole file; this is the settings toggle's own write path.
			const showCaptureNotification = !(await data.read()).showCaptureNotification;
			await obsidian.dev.evalJson(`(() => {
				app.setting.pluginTabs.find((t) => t.id === "quickadd")
					.setControlValue("showCaptureNotification", ${showCaptureNotification});
				return true;
			})()`);
			await expect.poll(async () => (await data.read()).showCaptureNotification, POLL_OPTS).toBe(showCaptureNotification);
			return settingsOf((await data.read()).choices);
		},
		/** Another device changes a setting that has nothing to do with the script. */
		syncOtherSetting: async () => {
			const flag = !(await data.read()).showInputCancellationNotification;
			await data.patch((saved) => { saved.showInputCancellationNotification = flag; });
			await expect.poll(() => obsidian.dev.evalJson<boolean>(
				"app.plugins.plugins.quickadd.settings.showInputCancellationNotification",
			), POLL_OPTS).toBe(flag);
			return flag;
		},
	};
}

async function expectNoErrors() {
	expect((await getContext().obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
}

it("saves the moment and the counter a script changes in its settings on every run", async () => {
	const { runThenSave } = await seedReviewMacro(SCRIPT);

	expect(await runThenSave()).toEqual({ Due: "2026-01-02T00:00:00.000Z", Runs: 1 });
	expect(await runThenSave()).toEqual({ Due: "2026-01-03T00:00:00.000Z", Runs: 2 });
	expect(await runThenSave()).toEqual({ Due: "2026-01-04T00:00:00.000Z", Runs: 3 });
	await expectNoErrors();
});

it("still hands the script its moment and counter after another device's edit is merged in", async () => {
	const { run, runThenSave, syncOtherSetting } = await seedReviewMacro(SCRIPT);

	expect(await runThenSave()).toEqual({ Due: "2026-01-02T00:00:00.000Z", Runs: 1 });
	await syncOtherSetting();
	// This run's changes are only in memory when the next edit lands.
	await run();
	const flag = await syncOtherSetting();
	expect(await runThenSave()).toEqual({ Due: "2026-01-04T00:00:00.000Z", Runs: 3 });
	expect((await getContext().plugin.data<QuickAddData>().read()).showInputCancellationNotification).toBe(flag);
	await expectNoErrors();
});

async function importUnrelatedPackage() {
	const { obsidian, sandbox } = getContext();
	const choice = { id: "qa-e2e-unrelated", name: "Reading log", type: "Capture", captureTo: "Reading.md" };
	const pkg = await seedVaultFile(obsidian, sandbox, "reading.quickadd.json", JSON.stringify({
		schemaVersion: 1,
		quickAddVersion: "2.36.0",
		createdAt: "2026-12-01T00:00:00.000Z",
		rootChoiceIds: [choice.id],
		choices: [{ choice, pathHint: [choice.name], parentChoiceId: null }],
		assets: [],
	}));
	const { ok, error } = await obsidian.execJson<{ ok: boolean; error?: string }>("quickadd:package-import", { path: pkg });
	expect(error).toBeUndefined();
	expect(ok).toBe(true);
}

it("still hands the script its moment and counter after an unrelated package is imported", async () => {
	const { run, runThenSave } = await seedReviewMacro(SCRIPT);

	await run();
	await importUnrelatedPackage();
	expect(await runThenSave()).toEqual({ Due: "2026-01-03T00:00:00.000Z", Runs: 2 });
	await expectNoErrors();
});

it.each([
	["holds the app", `class Habit {
		constructor() { this.app = app; this.count = 0; }
		bump() { this.count++; }
		toJSON() { return { count: this.count }; }
	}`],
	["changes itself through an arrow function", "class Habit { count = 0; bump = () => { this.count++; }; }"],
])("imports a package next to a script whose setting %s, and saves its next change", async (_kind, source) => {
	const { runThenSave } = await seedReviewMacro(`${source}
module.exports = {
	entry: (params, settings) => settings.Habit.bump(),
	settings: { name: "Review", options: { Habit: { type: "text", defaultValue: new Habit() } } },
};
`);

	expect(await runThenSave()).toEqual({ Habit: { count: 1 } });
	await importUnrelatedPackage();
	expect(await runThenSave()).toEqual({ Habit: { count: 2 } });
	await expectNoErrors();
});

it("exports the date of a script that is gone from the vault, without its text settings", async () => {
	const { obsidian, sandbox } = getContext();
	const { path, run } = await seedReviewMacro(SCRIPT, { Token: "maybe-a-secret" });
	await run();
	await obsidian.dev.evalJsonAsync(`app.vault.adapter.remove(${jsLiteral(path)}).then(() => true)`);

	const output = sandbox.path("review.quickadd.json");
	const popout = await obsidian.dev.evalJson<boolean>("app.vault.getConfig('settingsPopoutWindow') ?? true");
	await obsidian.dev.evalJson(`${setVaultConfig("settingsPopoutWindow", false)}, true`);
	try {
		await obsidian.dev.evalJson(`(() => { app.setting.open(); app.setting.openTabById("quickadd"); return true; })()`);
		await expect.poll(() => obsidian.dev.evalJson<boolean>(`(() => {
			const button = Array.from(document.querySelectorAll(".vertical-tab-content button"))
				.find((el) => el.textContent.includes("Export package"));
			button?.click();
			return Boolean(button);
		})()`), POLL_OPTS).toBe(true);
		await clickWhenStill(obsidian, ".qa-export-controls button");
		await typeInto(obsidian, "#qa-export-path", output);
		await clickWhenStill(obsidian, ".qa-export-save button");
		await expect.poll(() => obsidian.dev.evalJsonAsync<boolean>(
			`app.vault.adapter.exists(${jsLiteral(output)})`,
		), POLL_OPTS).toBe(true);
	} finally {
		await closeOpenPrompts(obsidian);
		await obsidian.dev.evalJson("app.setting.close(); true");
		await obsidian.dev.evalJson(`${setVaultConfig("settingsPopoutWindow", popout)}, true`);
	}

	const exported = await obsidian.dev.evalJsonAsync<string>(`app.vault.adapter.read(${jsLiteral(output)})`);
	const pkg = JSON.parse(exported) as QuickAddPackage;
	expect(pkg.assets).toEqual([]);
	expect(settingsOf(pkg.choices.map((entry) => entry.choice))).toEqual({ Due: "2026-01-02T00:00:00.000Z", Runs: 1 });
	await expectNoErrors();
});

it("gives a class's toJSON the name or index it is saved under, next to a moment", async () => {
	const { runThenSave } = await seedReviewMacro(`
class KeyAware {
	toJSON(key) { return "key=" + key; }
}
module.exports = {
	entry: () => {},
	settings: {
		name: "Review",
		options: {
			Price: { type: "text", defaultValue: new KeyAware() },
			List: { type: "text", defaultValue: [new KeyAware()] },
			Due: { type: "text", defaultValue: moment.utc("2026-01-02") },
		},
	},
};
`);

	expect(await runThenSave()).toEqual({ Price: "key=Price", List: ["key=0"], Due: "2026-01-02T00:00:00.000Z" });
	await expectNoErrors();
});
