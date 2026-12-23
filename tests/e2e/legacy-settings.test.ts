import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { POLL_OPTS } from "./uiHelpers";

// A vault last saved by QuickAdd 0.4.12 (2021), from before settings had versions
// or migrations: macros live in their own list, and choices use the settings of
// that time. See tests/fixtures/settings.
const getContext = createQuickAddE2EHarness("legacy-settings");

type LegacyData = { choices: IChoice[]; macros?: unknown; migrations: Record<string, boolean> };

it("runs the choices of a vault last saved by QuickAdd 0.4.12", async () => {
	const { obsidian, plugin, sandbox } = getContext();
	const root = sandbox.path("");
	const legacy = JSON.parse(
		readFileSync("tests/fixtures/settings/0.4.12.json", "utf8")
			.replace(/"(Templates|Meetings|Journal|Projects|Scripts)\b/g, `"${root.replace(/\/?$/, "/")}$1`),
	) as LegacyData;
	const idOf = (name: string) => legacy.choices.find((choice) => choice.name === name)?.id ?? "missing";
	const dashboard = await seedVaultFile(obsidian, sandbox, "Dashboard.md", "# Dashboard\n");
	await seedVaultFile(obsidian, sandbox, "Templates/Meeting.md", "# {{VALUE:topic}}\n");
	await seedVaultFile(obsidian, sandbox, "Templates/Daily.md", "# {{title}}\n\n## Log\n- woke up\n\n## Notes\n");
	await seedVaultFile(obsidian, sandbox, "Scripts/collectTasks.js",
		"module.exports = async (params, settings) => { window.qaLegacyFolder = settings.Folder; };\n");
	await plugin.data<LegacyData>().patch((data) => {
		for (const key of Object.keys(data)) delete data[key as keyof LegacyData];
		Object.assign(data, legacy);
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.exec("dev:errors", { clear: true });

	const open = (path: string) => obsidian.dev.evalJsonAsync(
		`app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(${JSON.stringify(path)})).then(() => true)`,
	);
	const run = (id: string, values: Record<string, string>) =>
		obsidian.execJson<{ ok: boolean; error?: string }>("quickadd:run", { id, ...values });
	const { week, day } = await obsidian.dev.evalJson<{ week: string; day: string }>(
		'({ week: moment().format("gggg-[W]WW"), day: moment().format("YYYY-MM-DD") })',
	);

	// `incrementFileName` still numbers a second note, and `appendLink: true` still links it.
	for (const file of [`Meetings/${week} Roadmap.md`, `Meetings/${week} Roadmap1.md`]) {
		await open(dashboard);
		expect(await run(idOf("Meeting"), { "value-topic": "Roadmap" })).toMatchObject({ ok: true });
		expect(await sandbox.read(file)).toBe("# Roadmap\n");
	}
	await expect.poll(() => sandbox.read("Dashboard.md"), POLL_OPTS).toContain(`[[${week} Roadmap1]]`);
	expect(await sandbox.read("Dashboard.md")).toContain(`[[${week} Roadmap]]`);

	// The macro came from the separate list: its script and settings, a choice it
	// refers to by id, and a choice it holds itself.
	expect(await run(idOf("Weekly review"), { "value-value": "reviewed", "value-topic": "Retro" })).toMatchObject({ ok: true });
	expect(await obsidian.dev.evalJson("window.qaLegacyFolder")).toBe(sandbox.path("Projects"));
	expect(await sandbox.read(`Journal/${day}.md`)).toMatch(
		new RegExp(`^# ${day}\\n\\n## Log\\n- woke up\\n- \\d\\d:\\d\\d reviewed\\n\\n## Notes\\n$`),
	);
	expect(await sandbox.read(`Meetings/${week} Retro.md`)).toBe("# Retro\n");

	// Commands keep the ids hotkeys were assigned to.
	expect(await obsidian.dev.evalJson<string[]>(
		'Object.keys(app.commands.commands).filter((id) => id.startsWith("quickadd:choice:")).sort()',
	)).toEqual(["Meeting", "Inbox", "Weekly review"].map((name) => `quickadd:choice:${idOf(name)}`).sort());
	const saved = await plugin.data<LegacyData>().read();
	expect(saved.macros).toBeUndefined();
	expect(Object.values(saved.migrations).every(Boolean)).toBe(true);
	expect((await obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
});
