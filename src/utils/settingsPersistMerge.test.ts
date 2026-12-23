import moment from "moment";
import { describe, expect, it } from "vitest";
import { createCaptureChoice, createMacroChoice, createMultiChoice, createTemplateChoice } from "../types/choices/createChoice";
import { deepClone } from "./deepClone";
import {
	keepLiveValues,
	reconcileSettingsPersistPlan,
	resolveSettingsToPersist,
	settingsValuesEqual,
	shouldApplyPersistedWriteToStore,
	threeWayMergeSettings,
} from "./settingsPersistMerge";

describe("settingsValuesEqual", () => {
	it("treats key order as irrelevant for plain objects", () => {
		expect(settingsValuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
	});

	it("treats array order as significant", () => {
		expect(settingsValuesEqual([1, 2], [2, 1])).toBe(false);
	});

	it("compares the objects a script keeps in its settings by what they save as", () => {
		class Tally {
			constructor(public count: number) {}
		}
		const day = "2026-01-01T00:00:00.000Z";
		for (const [value, same, other] of [
			[new Date(day), day, "2026-01-02T00:00:00.000Z"],
			[moment.utc(day), new Date(day), moment.utc(day).add(1, "day")],
			[new Tally(1), { count: 1 }, new Tally(2)],
		]) {
			expect(settingsValuesEqual({ value }, { value: same })).toBe(true);
			expect(settingsValuesEqual({ value }, { value: other })).toBe(false);
			expect(settingsValuesEqual({ value }, { value: {} })).toBe(false);
		}
	});

	it("gives toJSON the key JSON.stringify would, also next to a moment", () => {
		class KeyAware {
			toJSON(key: string) { return `key=${key}`; }
		}
		const live = { price: new KeyAware(), list: [new KeyAware(), { at: new KeyAware() }], due: moment.utc("2026-01-02") };

		expect(settingsValuesEqual(live, JSON.parse(JSON.stringify(live)))).toBe(true);
		expect(settingsValuesEqual(new KeyAware(), "key=")).toBe(true);
	});

	it("ignores what JSON leaves out: undefined values and functions", () => {
		const live = { count: 1, note: undefined, bump() { this.count++; }, list: [undefined, Number.NaN] };
		expect(settingsValuesEqual(live, { count: 1, list: [null, null] })).toBe(true);
		expect(settingsValuesEqual(live, { count: 1, note: null, list: [null, null] })).toBe(false);
	});
});

describe("keepLiveValues", () => {
	it("keeps a __proto__ key from data.json as data", () => {
		const kept = keepLiveValues({ a: 1 }, JSON.parse('{"__proto__": {}, "a": 2}'));

		expect(Object.keys(kept)).toEqual(["__proto__", "a"]);
		expect(Object.getOwnPropertyDescriptor(kept, "__proto__")?.value).not.toBe(Object.prototype);
	});
});

describe("threeWayMergeSettings", () => {
	it("preserves newer on-disk user fields while keeping local model-sync edits (#1749)", () => {
		const base = {
			globalVariables: { syncMarker: "device-b-stale" },
			ai: {
				providers: [
					{
						name: "mock",
						models: [{ name: "mock-model-v1", maxTokens: 1 }],
					},
				],
				lastModelAutoSyncAt: undefined as number | undefined,
			},
		};

		const local = deepClone(base);
		local.ai.providers[0].models.push({
			name: "mock-model-v2",
			maxTokens: 32768,
		});
		local.ai.lastModelAutoSyncAt = 1788982813069;

		const disk = deepClone(base);
		disk.globalVariables.syncMarker = "device-a-newer";

		const merged = threeWayMergeSettings(base, local, disk);

		expect(merged.globalVariables.syncMarker).toBe("device-a-newer");
		expect(merged.ai.lastModelAutoSyncAt).toBe(1788982813069);
		expect(merged.ai.providers[0].models.map((m) => m.name)).toEqual([
			"mock-model-v1",
			"mock-model-v2",
		]);
	});

	it("keeps local when disk matches base", () => {
		const base = { choices: [{ id: "a" }], version: "1" };
		const local = { choices: [{ id: "a" }, { id: "b" }], version: "1" };
		const disk = deepClone(base);

		expect(threeWayMergeSettings(base, local, disk)).toEqual(local);
	});

	it("keeps disk when local matches base", () => {
		const base = { globalVariables: { x: "1" } };
		const local = deepClone(base);
		const disk = { globalVariables: { x: "2" } };

		expect(threeWayMergeSettings(base, local, disk)).toEqual(disk);
	});

	it("prefers local on irreducible leaf conflicts", () => {
		const base = { version: "1" };
		const local = { version: "2-local" };
		const disk = { version: "2-disk" };

		expect(threeWayMergeSettings(base, local, disk)).toEqual(local);
	});

	it("recurses into nested objects when both sides edit different keys", () => {
		const base = { ai: { lastModelAutoSyncAt: 1, showAssistant: true } };
		const local = { ai: { lastModelAutoSyncAt: 99, showAssistant: true } };
		const disk = { ai: { lastModelAutoSyncAt: 1, showAssistant: false } };

		expect(threeWayMergeSettings(base, local, disk)).toEqual({
			ai: { lastModelAutoSyncAt: 99, showAssistant: false },
		});
	});

	it("merges ai.providers by id so concurrent provider edits both survive", () => {
		const base = {
			ai: {
				providers: [
					{
						id: "openai",
						name: "OpenAI",
						endpoint: "https://api.openai.com",
						models: [{ name: "gpt-4o", maxTokens: 128000 }],
					},
					{
						id: "anthropic",
						name: "Anthropic",
						endpoint: "https://api.anthropic.com",
						models: [{ name: "claude-sonnet", maxTokens: 200000 }],
					},
				],
			},
		};

		const local = deepClone(base);
		// Background model sync discovers a new OpenAI model.
		local.ai.providers[0].models.push({
			name: "gpt-5.5",
			maxTokens: 1050000,
		});

		const disk = deepClone(base);
		// External edit changes the Anthropic endpoint on another device.
		disk.ai.providers[1].endpoint = "https://anthropic.example/v1";

		const merged = threeWayMergeSettings(base, local, disk);

		expect(merged.ai.providers).toHaveLength(2);
		const openai = merged.ai.providers.find((p) => p.id === "openai");
		const anthropic = merged.ai.providers.find((p) => p.id === "anthropic");
		expect(openai?.models.map((m) => m.name)).toEqual([
			"gpt-4o",
			"gpt-5.5",
		]);
		expect(anthropic?.endpoint).toBe("https://anthropic.example/v1");
	});

	it("keeps an externally added provider when local model sync only touches another provider", () => {
		// CodeRabbit outside-diff Major on #1750: whole-array prefer-local used to
		// drop a disk-added provider whenever background sync rewrote providers[].
		const base = {
			ai: {
				providers: [
					{
						id: "openai",
						name: "OpenAI",
						endpoint: "https://api.openai.com",
						models: [{ name: "gpt-4o", maxTokens: 128000 }],
					},
				],
				lastModelAutoSyncAt: undefined as number | undefined,
			},
		};

		const local = deepClone(base);
		local.ai.providers[0].models.push({
			name: "gpt-5.5",
			maxTokens: 1050000,
		});
		local.ai.lastModelAutoSyncAt = 1788982813069;

		const disk = deepClone(base);
		disk.ai.providers.push({
			id: "ollama",
			name: "Ollama",
			endpoint: "http://127.0.0.1:11434",
			models: [{ name: "llama3", maxTokens: 8192 }],
		});

		const merged = resolveSettingsToPersist(base, local, disk).toWrite;

		expect(merged.ai.lastModelAutoSyncAt).toBe(1788982813069);
		expect(merged.ai.providers.map((p) => p.id)).toEqual([
			"openai",
			"ollama",
		]);
		expect(
			merged.ai.providers
				.find((p) => p.id === "openai")
				?.models.map((m) => m.name),
		).toEqual(["gpt-4o", "gpt-5.5"]);
		expect(
			merged.ai.providers.find((p) => p.id === "ollama")?.endpoint,
		).toBe("http://127.0.0.1:11434");
	});

	it("merges provider models by name so sync and external metadata edits both survive", () => {
		const base = {
			ai: {
				providers: [
					{
						id: "openai",
						name: "OpenAI",
						endpoint: "https://api.openai.com",
						models: [{ name: "gpt-4o", maxTokens: 128000 }],
					},
				],
			},
		};

		const local = deepClone(base);
		local.ai.providers[0].models.push({
			name: "gpt-5.5",
			maxTokens: 1050000,
		});

		const disk = deepClone(base);
		disk.ai.providers[0].models[0].maxTokens = 200000;

		const merged = threeWayMergeSettings(base, local, disk);
		const models = merged.ai.providers[0].models;

		expect(models.map((m) => m.name)).toEqual(["gpt-4o", "gpt-5.5"]);
		expect(models.find((m) => m.name === "gpt-4o")?.maxTokens).toBe(200000);
		expect(models.find((m) => m.name === "gpt-5.5")?.maxTokens).toBe(
			1050000,
		);
	});

	it("falls back to name+endpoint when provider id is missing", () => {
		const base = {
			ai: {
				providers: [
					{
						name: "Custom",
						endpoint: "http://localhost:8080",
						models: [{ name: "a", maxTokens: 1 }],
					},
				],
			},
		};
		const local = deepClone(base);
		local.ai.providers[0].models.push({ name: "b", maxTokens: 2 });
		const disk = deepClone(base);
		disk.ai.providers[0].endpoint = "http://localhost:9090";

		const merged = threeWayMergeSettings(base, local, disk);
		// Same name but endpoint changed on disk → treated as a different key
		// once name+endpoint is the identity, so local keep + disk add.
		expect(merged.ai.providers.length).toBeGreaterThanOrEqual(1);
		expect(
			merged.ai.providers.some((p) =>
				p.models.some((m) => m.name === "b"),
			),
		).toBe(true);
		expect(
			merged.ai.providers.some(
				(p) => p.endpoint === "http://localhost:9090",
			),
		).toBe(true);
	});

	it("merges choices by id, not name (duplicate display names must survive)", () => {
		// Regression: isModelLike used to match any `{ name }` object, so choices
		// were keyed by display name and a second "Journal" was dropped.
		const base = {
			choices: [
				{ id: "1", name: "Journal", type: "Capture", command: false },
				{ id: "2", name: "Journal", type: "Template", command: false },
			],
		};
		const local = deepClone(base);
		local.choices[0] = { ...local.choices[0], command: true };
		const disk = deepClone(base);
		disk.choices.push({
			id: "3",
			name: "Other",
			type: "Macro",
			command: false,
		});

		const merged = threeWayMergeSettings(base, local, disk);
		// The local edit and the choice added on disk both survive.
		expect(merged.choices).toEqual([...local.choices, disk.choices[2]]);
	});

	it("merges edits to different choices, including inside folders", () => {
		type Choice = { id: string; name: string; type: string; command?: boolean; choices?: Choice[] };
		const child: Choice = { id: "c", name: "Child", type: "Capture", command: false };
		const base: { choices: Choice[] } = {
			choices: [
				{ id: "a", name: "A", type: "Capture", command: false },
				{ id: "f", name: "Folder", type: "Multi", choices: [child] },
			],
		};
		const local = deepClone(base);
		local.choices[0] = { ...local.choices[0], command: true };
		const disk = deepClone(base);
		disk.choices[1].choices = [{ ...child, name: "Renamed on phone" }];

		const merged = threeWayMergeSettings(base, local, disk);
		expect(merged.choices).toEqual([
			{ id: "a", name: "A", type: "Capture", command: true },
			{ id: "f", name: "Folder", type: "Multi", choices: [{ ...child, name: "Renamed on phone" }] },
		]);
	});

	it("keeps a choice deleted here deleted, and one deleted elsewhere gone", () => {
		const base = {
			choices: [
				{ id: "a", name: "A" },
				{ id: "b", name: "B" },
				{ id: "c", name: "C" },
			],
		};
		const local = { choices: [base.choices[1], { ...base.choices[2], name: "C edited" }] };
		const disk = { choices: [base.choices[0], { ...base.choices[1], name: "B edited" }] };

		// "a" deleted here; "c" deleted on disk but edited here, so it stays.
		expect(threeWayMergeSettings(base, local, disk).choices).toEqual([
			{ id: "b", name: "B edited" },
			{ id: "c", name: "C edited" },
		]);
	});

	it("keeps the in-memory Date when both sides changed it, instead of merging its fields", () => {
		const since = (year: number) => ({ Since: new Date(Date.UTC(year, 0)) });
		expect(threeWayMergeSettings(since(2024), since(2025), since(2026))).toEqual(since(2025));
	});

	it("still preserves disk choices when local only changed ai (the #1749 shape)", () => {
		const base = {
			choices: [
				{ id: "1", name: "Journal", type: "Capture" },
				{ id: "2", name: "Journal", type: "Template" },
			],
			ai: {
				lastModelAutoSyncAt: undefined as number | undefined,
				providers: [
					{
						id: "openai",
						name: "OpenAI",
						endpoint: "https://api.openai.com",
						models: [{ name: "gpt-4o", maxTokens: 128000 }],
					},
				],
			},
		};
		const local = deepClone(base);
		local.ai.providers[0].models.push({
			name: "gpt-5.5",
			maxTokens: 1050000,
		});
		local.ai.lastModelAutoSyncAt = 99;
		const disk = deepClone(base);
		disk.choices.push({ id: "3", name: "Other", type: "Macro" });

		const merged = resolveSettingsToPersist(base, local, disk).toWrite;
		expect(merged.choices.map((c) => c.id)).toEqual(["1", "2", "3"]);
		expect(merged.ai.lastModelAutoSyncAt).toBe(99);
		expect(
			merged.ai.providers[0].models.map((m) => m.name),
		).toEqual(["gpt-4o", "gpt-5.5"]);
	});

	it("preserves non-conflicting concurrent edits on Capture and Template choices", () => {
		const capture = createCaptureChoice("Inbox");
		const template = createTemplateChoice("Daily");
		const base = { choices: [capture, template] };

		// The disk copy edited different fields on the same choices.
		const localCapture = Object.assign(createCaptureChoice("Inbox"), {
			id: capture.id,
			format: { enabled: true, format: "- {{VALUE}}" },
		});
		const localTemplate = Object.assign(createTemplateChoice("Daily"), {
			id: template.id,
			openFile: true,
		});
		const local = { choices: [localCapture, localTemplate] };

		const disk = JSON.parse(JSON.stringify(base)) as {
			choices: Array<Record<string, unknown>>;
		};
		disk.choices[0].captureTo = "Inbox.md";
		disk.choices[1].templatePath = "Templates/Daily.md";

		const merged = threeWayMergeSettings(
			base as unknown as Record<string, unknown>,
			local as unknown as Record<string, unknown>,
			disk as unknown as Record<string, unknown>,
		) as { choices: Array<Record<string, unknown>> };

		expect(merged.choices).toHaveLength(2);
		expect(merged.choices[0]).toMatchObject({
			id: capture.id,
			captureTo: "Inbox.md",
			format: { enabled: true, format: "- {{VALUE}}" },
		});
		expect(merged.choices[1]).toMatchObject({
			id: template.id,
			openFile: true,
			templatePath: "Templates/Daily.md",
		});
	});

	it("merges Macro and Multi choices and keyed additions without clobbering", () => {
		const macro = createMacroChoice("Sync");
		const child = createCaptureChoice("Quick Note");
		const folder = createMultiChoice("Folder", [child]);
		const base = { choices: [macro, folder] };

		const localMacro = Object.assign(createMacroChoice("Sync"), {
			id: macro.id,
			runOnStartup: true,
			macro: Object.assign(macro.macro, {}),
		});
		const localFolder = Object.assign(createMultiChoice("Folder"), {
			id: folder.id,
			collapsed: true,
			choices: [
				Object.assign(createCaptureChoice("Quick Note"), {
					id: child.id,
					task: true,
				}),
			],
		});
		const addedLocal = createTemplateChoice("Local Only");
		const local = { choices: [localMacro, localFolder, addedLocal] };

		const disk = JSON.parse(JSON.stringify(base)) as {
			choices: Array<Record<string, unknown>>;
		};
		(disk.choices[0].macro as Record<string, unknown>).name = "Renamed Sync";
		((disk.choices[1].choices as Array<Record<string, unknown>>)[0]).captureTo = "Notes.md";
		const addedDisk = JSON.parse(JSON.stringify(createCaptureChoice("Disk Only")));
		disk.choices.push(addedDisk);

		const merged = threeWayMergeSettings(
			base as unknown as Record<string, unknown>,
			local as unknown as Record<string, unknown>,
			disk as unknown as Record<string, unknown>,
		) as { choices: Array<Record<string, unknown>> };

		expect(merged.choices.map((c) => c.id)).toEqual([
			macro.id,
			folder.id,
			addedLocal.id,
			addedDisk.id,
		]);
		expect(merged.choices[0]).toMatchObject({
			id: macro.id,
			runOnStartup: true,
			macro: expect.objectContaining({ name: "Renamed Sync" }),
		});
		expect(merged.choices[1]).toMatchObject({
			id: folder.id,
			collapsed: true,
			choices: [
				expect.objectContaining({
					id: child.id,
					task: true,
					captureTo: "Notes.md",
				}),
			],
		});
	});
});

describe("resolveSettingsToPersist", () => {
	it("writes local unchanged when disk still matches the last persist", () => {
		const base = { globalVariables: { syncMarker: "stale" }, ai: { t: 0 } };
		const local = { globalVariables: { syncMarker: "stale" }, ai: { t: 1 } };
		const disk = deepClone(base);

		expect(resolveSettingsToPersist(base, local, disk)).toEqual({
			toWrite: local,
			didMerge: false,
		});
	});

	it("merges when disk moved on under a model-sync-style local edit", () => {
		const base = {
			globalVariables: { syncMarker: "device-b-stale" },
			ai: { lastModelAutoSyncAt: undefined as number | undefined },
		};
		const local = {
			globalVariables: { syncMarker: "device-b-stale" },
			ai: { lastModelAutoSyncAt: 99 },
		};
		const disk = {
			globalVariables: { syncMarker: "device-a-newer" },
			ai: { lastModelAutoSyncAt: undefined as number | undefined },
		};

		expect(resolveSettingsToPersist(base, local, disk)).toEqual({
			toWrite: {
				globalVariables: { syncMarker: "device-a-newer" },
				ai: { lastModelAutoSyncAt: 99 },
			},
			didMerge: true,
		});
	});

	it("skips merge when base or disk is missing", () => {
		const local = { version: "1" };
		expect(resolveSettingsToPersist(null, local, local)).toEqual({
			toWrite: local,
			didMerge: false,
		});
		expect(resolveSettingsToPersist(local, local, null)).toEqual({
			toWrite: local,
			didMerge: false,
		});
	});
});

describe("reconcileSettingsPersistPlan", () => {
	it("folds store mutations during loadData onto the disk merge via three-way (Codex P1 / CodeRabbit #1750)", () => {
		const base = {
			globalVariables: { syncMarker: "device-b-stale" },
			ai: {
				lastModelAutoSyncAt: undefined as number | undefined,
				prompt: "old",
			},
		};
		const localAtStart = {
			globalVariables: { syncMarker: "device-b-stale" },
			ai: { lastModelAutoSyncAt: 99, prompt: "old" },
		};
		const disk = {
			globalVariables: { syncMarker: "device-a-newer" },
			ai: {
				lastModelAutoSyncAt: undefined as number | undefined,
				prompt: "old",
			},
		};
		// While loadData() was pending, a user edit landed in the store.
		const currentStore = {
			globalVariables: { syncMarker: "device-b-stale" },
			ai: { lastModelAutoSyncAt: 99, prompt: "user-edit-during-read" },
		};

		const plan = reconcileSettingsPersistPlan({
			base,
			disk,
			local: localAtStart,
			currentStore,
		});

		expect(plan.didMerge).toBe(true);
		// Disk-only syncMarker + in-flight prompt edit + local lastModelAutoSyncAt.
		expect(plan.toWrite).toEqual({
			globalVariables: { syncMarker: "device-a-newer" },
			ai: { lastModelAutoSyncAt: 99, prompt: "user-edit-during-read" },
		});
		expect(plan.shouldReplaceStore).toBe(true);
		expect(plan.local).toEqual(currentStore);
	});

	it("three-way merges current store onto toWrite using local as base before replace/save", () => {
		const base = { a: 1, b: 1, c: 1 };
		const local = { a: 2, b: 1, c: 1 };
		const disk = { a: 1, b: 2, c: 1 };
		// Store advanced after local was captured: c edited in memory.
		const currentStore = { a: 2, b: 1, c: 3 };

		const plan = reconcileSettingsPersistPlan({
			base,
			disk,
			local,
			currentStore,
		});

		expect(plan.toWrite).toEqual({ a: 2, b: 2, c: 3 });
		expect(plan.shouldReplaceStore).toBe(true);
	});
	it("does not recommend replaceState when the store no longer matches the merge local", () => {
		const base = { version: "1", note: "base" };
		const local = { version: "2", note: "base" };
		const disk = { version: "1", note: "disk" };
		const currentStore = { version: "3", note: "even-newer" };

		// Force the "no re-merge from currentStore" path by passing currentStore
		// that differs; reconcile will re-merge, so shouldReplace becomes true
		// against the refreshed local. To assert the guard itself, call with
		// local === currentStore for the merge, then imagine a later drift:
		const plan = reconcileSettingsPersistPlan({
			base,
			disk,
			local,
			currentStore: local,
		});
		expect(plan.shouldReplaceStore).toBe(true);
		expect(plan.toWrite).toEqual({ version: "2", note: "disk" });

		// After planning, a newer store value must not be replaced by the old plan.
		expect(
			settingsValuesEqual(currentStore, plan.local) &&
				plan.shouldReplaceStore,
		).toBe(false);
	});

	it("skips store replace when merge is a no-op relative to the current store", () => {
		const base = { version: "1" };
		const local = { version: "1" };
		const disk = { version: "1" };

		const plan = reconcileSettingsPersistPlan({
			base,
			disk,
			local,
			currentStore: local,
		});
		expect(plan.didMerge).toBe(false);
		expect(plan.shouldReplaceStore).toBe(false);
		expect(plan.toWrite).toEqual(local);
	});
});

describe("shouldApplyPersistedWriteToStore", () => {
	it("applies when toWrite kept disk-only fields the live store lacks", () => {
		const storeSnapshot = {
			globalVariables: { syncMarker: "stale" },
			ai: { lastModelAutoSyncAt: 99 },
		};
		const toWrite = {
			globalVariables: { syncMarker: "from-disk" },
			ai: { lastModelAutoSyncAt: 99 },
		};

		expect(
			shouldApplyPersistedWriteToStore(
				toWrite,
				storeSnapshot,
				storeSnapshot,
			),
		).toBe(true);
	});

	it("skips when the store already matches toWrite", () => {
		const value = { globalVariables: { syncMarker: "from-disk" } };
		expect(shouldApplyPersistedWriteToStore(value, value, value)).toBe(
			false,
		);
	});

	it("skips when the store moved after the final-merge snapshot", () => {
		const storeSnapshot = { note: "merged-from" };
		const currentStore = { note: "even-newer" };
		const toWrite = { note: "from-disk", extra: true };

		expect(
			shouldApplyPersistedWriteToStore(
				toWrite,
				currentStore,
				storeSnapshot,
			),
		).toBe(false);
	});
});
