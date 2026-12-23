import { readdirSync, readFileSync } from "node:fs";
import type { App } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeLoadedSettings } from "../plugin/settingsPersistence";
import type { QuickAddSettings } from "../settings";
import { settingsStore } from "../settingsStore";
import type { MigrationContext } from "../types/pluginContext";
import migrate from "./migrate";

/**
 * Settings of earlier releases. `<version>.json` is what the choice classes and
 * default settings at that release's tag write, with a few options set on top,
 * and `<version>.migrated.json` is what QuickAdd 2.36.0 made of it. A different
 * result is a different vault for someone who updates, so change an expected file
 * only when that is the point of the change.
 */
const FIXTURES = "tests/fixtures/settings";
const versions = readdirSync(FIXTURES)
	.filter((file) => !file.endsWith(".migrated.json"))
	.map((file) => file.replace(/\.json$/, ""));

const read = (name: string): unknown => JSON.parse(readFileSync(`${FIXTURES}/${name}.json`, "utf8"));

/** Loads settings the way the plugin does, as JSON on both sides. */
async function load(data: unknown) {
	const secrets = new Map<string, string>();
	const secretStorage = {
		getSecret: (name: string) => secrets.get(name) ?? null,
		setSecret: (name: string, value: string) => void secrets.set(name, value),
		listSecrets: () => [...secrets.keys()],
	};
	const settings = normalizeLoadedSettings(structuredClone(data));
	settingsStore.replaceState(settings);
	const plugin = { app: { secretStorage } as unknown as App, settings, manifest: { version: "2.36.0" }, saveSettings: vi.fn() };
	await migrate(plugin as unknown as MigrationContext);
	return { saved: JSON.parse(JSON.stringify(plugin.settings)) as QuickAddSettings, secrets };
}

/** What a user configured. The provider catalog and migration flags change with every release. */
function userData({ migrations: _migrations, ai: { providers: _providers, ...ai }, ...settings }: QuickAddSettings, source: unknown) {
	// Hotkeys and links name a choice by its id, so only a choice the migration had to make may get a new one.
	const known = JSON.stringify(source);
	return JSON.parse(JSON.stringify({ ...settings, ai }).replace(
		/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => known.includes(id) ? id : "<new id>",
	)) as Omit<QuickAddSettings, "migrations">;
}

describe.each(versions)("settings of QuickAdd %s", (version) => {
	const defaults = structuredClone(settingsStore.getState());
	beforeEach(() => settingsStore.replaceState(structuredClone(defaults)));

	it("load as they did in 2.36.0", async () => {
		const { saved } = await load(read(version));
		const { choices, ai, ...settings } = userData(saved, read(version));
		const expected = read(`${version}.migrated`) as ReturnType<typeof userData>;
		expect(choices).toEqual(expected.choices);
		expect(ai).toMatchObject(expected.ai);
		// A setting added since has its default, which is not in the fixture.
		expect({ ...settings, choices, ai }).toMatchObject(expected);
		expect(saved).not.toHaveProperty("macros");
	});

	it("are finished after one load", async () => {
		const { saved } = await load(read(version));
		const again = await load(saved);
		expect(again.saved).toEqual(saved);
		expect(Object.values(saved.migrations).every(Boolean)).toBe(true);
	});
});

it.each([["1.0.0", "sk-legacy-key"], ["2.9.4", "sk-provider-key"]])("moves the plaintext API key of %s out of data.json", async (version, key) => {
	const { saved, secrets } = await load(read(version));
	expect([...secrets.values()]).toEqual([key]);
	expect(JSON.stringify(saved)).not.toContain(key);
	expect(saved.ai.providers.find(({ name }) => name === "OpenAI")?.apiKeyRef).toBe([...secrets.keys()][0]);
});
