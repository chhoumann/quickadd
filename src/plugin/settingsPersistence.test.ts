// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import moment from "moment";
import { App, type DataAdapter, Notice } from "obsidian";
import QuickAdd from "../main";
import { DEFAULT_SETTINGS, type QuickAddSettings } from "../settings";
import { settingsStore } from "../settingsStore";
import type IChoice from "../types/choices/IChoice";
import { log } from "../logger/logManager";
import { setQuickAddInstance } from "../quickAddInstance";
import { createMacroChoice } from "../types/choices/createChoice";
import { createUserScript } from "../types/macros/createCommand";
import { initializeUserScriptSettings } from "../utils/userScriptSettings";
import {
	createSettingsFileStorage,
	SETTINGS_BACKUP_FILE,
	SETTINGS_DATA_FILE,
	SETTINGS_TEMP_FILE,
	type SettingsFileStorage,
} from "./settingsFileStorage";
import { SettingsPersistence } from "./settingsPersistence";

const PLUGIN_DIR = ".obsidian/plugins/quickadd";
const DATA_PATH = `${PLUGIN_DIR}/${SETTINGS_DATA_FILE}`;
const BACKUP_PATH = `${PLUGIN_DIR}/${SETTINGS_BACKUP_FILE}`;
const TEMP_PATH = `${PLUGIN_DIR}/${SETTINGS_TEMP_FILE}`;

function makeChoices(count: number, prefix = "Choice"): IChoice[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `choice-${index + 1}`,
		name: `${prefix} ${index + 1}`,
		type: "Capture",
		command: false,
	})) as unknown as IChoice[];
}

function makeAllMigrationsDone(): QuickAddSettings["migrations"] {
	const flags = structuredClone(DEFAULT_SETTINGS.migrations);
	for (const key of Object.keys(flags) as (keyof QuickAddSettings["migrations"])[]) {
		flags[key] = true;
	}
	return flags;
}

function makeSavedSettings(
	overrides: Partial<QuickAddSettings> = {},
): QuickAddSettings {
	return {
		...structuredClone(DEFAULT_SETTINGS),
		version: "2.34.1",
		migrations: makeAllMigrationsDone(),
		...overrides,
	};
}

interface MemoryAdapterOptions {
	failRenameWhenTargetExists?: boolean;
	failAllRenames?: boolean;
	onWrite?: (path: string, data: string, files: Map<string, string>) => Promise<void> | void;
	onRename?: (from: string, to: string, files: Map<string, string>) => Promise<void> | void;
	onRemove?: (path: string, files: Map<string, string>) => Promise<void> | void;
}

/**
 * In-memory DataAdapter that mimics Obsidian's Plugin#loadData / Plugin#saveData
 * semantics (including loadData returning null on SyntaxError).
 */
function createMemoryVault(options: MemoryAdapterOptions = {}) {
	const files = new Map<string, string>();
	let activeWrites = 0;
	let maxConcurrentWrites = 0;

	const trackWrite = async (fn: () => Promise<void>) => {
		activeWrites++;
		maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
		try {
			await fn();
		} finally {
			activeWrites--;
		}
	};

	const adapter = {
		exists: vi.fn(async (path: string) => files.has(path)),
		read: vi.fn(async (path: string) => {
			const content = files.get(path);
			if (content === undefined) {
				throw new Error(`ENOENT: no such file ${path}`);
			}
			return content;
		}),
		write: vi.fn(async (path: string, data: string) => {
			await trackWrite(async () => {
				if (options.onWrite) {
					await options.onWrite(path, data, files);
					return;
				}
				files.set(path, data);
			});
		}),
		rename: vi.fn(async (from: string, to: string) => {
			await trackWrite(async () => {
				if (options.onRename) {
					await options.onRename(from, to, files);
					return;
				}
				if (options.failAllRenames) {
					throw new Error("EPERM: rename not supported");
				}
				const content = files.get(from);
				if (content === undefined) {
					throw new Error(`ENOENT: no such file ${from}`);
				}
				if (options.failRenameWhenTargetExists && files.has(to)) {
					throw new Error(`EEXIST: destination already exists ${to}`);
				}
				files.set(to, content);
				files.delete(from);
			});
		}),
		remove: vi.fn(async (path: string) => {
			if (options.onRemove) {
				await options.onRemove(path, files);
				return;
			}
			files.delete(path);
		}),
	};

	const loadData = vi.fn(async (): Promise<unknown> => {
		const raw = files.get(DATA_PATH);
		if (raw === undefined) return null;
		try {
			return JSON.parse(raw);
		} catch {
			// Mirrors Obsidian's Plugin#loadData catching SyntaxError and returning null.
			return null;
		}
	});

	const saveData = vi.fn(async (data: unknown): Promise<void> => {
		await adapter.write(DATA_PATH, JSON.stringify(data, null, 2));
	});

	const storage: SettingsFileStorage = {
		dataPath: DATA_PATH,
		backupPath: BACKUP_PATH,
		tempPath: TEMP_PATH,
		exists: (path) => adapter.exists(path),
		read: (path) => adapter.read(path),
		write: (path, data) => adapter.write(path, data),
		rename: (from, to) => adapter.rename(from, to),
		remove: (path) => adapter.remove(path),
	};

	return {
		files,
		adapter,
		storage,
		loadData,
		saveData,
		getMaxConcurrentWrites: () => maxConcurrentWrites,
	};
}

function createHarness(options: MemoryAdapterOptions = {}) {
	const vault = createMemoryVault(options);
	let settings: QuickAddSettings = structuredClone(DEFAULT_SETTINGS);
	const notices: { message: string; timeoutMs?: number }[] = [];
	const onChoicesReplacedFromDisk = vi.fn();

	const persistence = new SettingsPersistence({
		loadData: () => vault.loadData(),
		saveData: (data) => vault.saveData(data),
		getSettings: () => settings,
		setSettings: (next) => {
			settings = next;
		},
		isUnloaded: () => false,
		onChoicesReplacedFromDisk,
		getFileStorage: () => vault.storage,
		notify: (message, timeoutMs) => {
			notices.push({ message, timeoutMs });
		},
	});

	return {
		vault,
		persistence,
		notices,
		onChoicesReplacedFromDisk,
		getSettings: () => settings,
		setSettings: (next: QuickAddSettings) => {
			settings = next;
		},
	};
}

const noticeInstances = (): unknown[] =>
	(Notice as unknown as { instances: unknown[] }).instances;

describe("SettingsPersistence crash-safety and corrupt-load recovery", () => {
	beforeEach(() => {
		noticeInstances().length = 0;
		settingsStore.replaceState(structuredClone(DEFAULT_SETTINGS));
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		log.clear();
		setQuickAddInstance(undefined);
	});

	describe("fresh install and normal load/save", () => {
		it("treats a missing data.json with no backup as a fresh install", async () => {
			const { vault, persistence, notices, getSettings } = createHarness();

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(getSettings().choices).toEqual([]);
			expect(notices).toEqual([]);
			expect(vault.files.size).toBe(0);

			// Subsequent save writes both data.json.bak and data.json cleanly with no temp leftover.
			const updated = makeSavedSettings({ choices: makeChoices(2) });
			persistence.onStoreChange(updated);
			await persistence.saveNow();

			expect(vault.files.has(DATA_PATH)).toBe(true);
			expect(vault.files.has(BACKUP_PATH)).toBe(true);
			expect(vault.files.has(TEMP_PATH)).toBe(false);
			expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(2);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(2);
		});

		it("loads valid data.json, seeds a single backup if missing, and keeps the plugin dir tidy on saves", async () => {
			const { vault, persistence, notices, getSettings } = createHarness();
			const initial = makeSavedSettings({ choices: makeChoices(5) });
			vault.files.set(DATA_PATH, JSON.stringify(initial, null, 2));

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(notices).toEqual([]);
			expect(getSettings().choices).toHaveLength(5);
			// Initial backup seeded once from the valid data.json.
			expect(vault.files.has(BACKUP_PATH)).toBe(true);
			expect(vault.files.has(TEMP_PATH)).toBe(false);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(5);

			// Save an updated choice list: backup is written before data.json and temp is removed.
			const callOrder: string[] = [];
			vault.adapter.write.mockImplementation(async (path: string, data: string) => {
				callOrder.push(`write:${path}`);
				vault.files.set(path, data);
			});
			vault.adapter.rename.mockImplementation(async (from: string, to: string) => {
				callOrder.push(`rename:${from}->${to}`);
				vault.files.set(to, vault.files.get(from)!);
				vault.files.delete(from);
			});

			persistence.onStoreChange(makeSavedSettings({ choices: makeChoices(6) }));
			await persistence.saveNow();

			expect(callOrder).toEqual([
				`write:${TEMP_PATH}`,
				`rename:${TEMP_PATH}->${BACKUP_PATH}`,
				`write:${DATA_PATH}`,
			]);
			expect([...vault.files.keys()].sort()).toEqual([DATA_PATH, BACKUP_PATH]);
			expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(6);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(6);
		});
	});

	describe("objects a user script keeps in its settings", () => {
		class Tally {
			constructor(public count: number) {}
		}
		class Price {
			constructor(private cents: number) {}
			raise() { this.cents += 100; }
			toJSON() { return this.cents / 100; }
		}
		class Streak {
			#days = 1;
			extend() { this.#days++; }
			toJSON() { return this.#days; }
		}

		/** Run a macro once: its script gets `defaultValue` as its setting, and QuickAdd saves it. */
		async function saveScriptDefault(defaultValue: unknown) {
			const { vault, persistence, getSettings, onChoicesReplacedFromDisk } = createHarness();
			const macro = createMacroChoice("Review");
			const script = createUserScript("review", "review.js");
			macro.macro.commands = [script];
			vault.files.set(DATA_PATH, JSON.stringify(makeSavedSettings({ choices: [macro] })));
			await persistence.load();

			const readDisk = () => JSON.parse(vault.files.get(DATA_PATH)!);
			const macroIn = (settings: QuickAddSettings) =>
				settings.choices.find((choice) => choice.id === macro.id) as typeof macro;
			const settingsIn = (settings: QuickAddSettings) =>
				(macroIn(settings).macro.commands[0] as typeof script).settings;
			initializeUserScriptSettings(settingsIn(getSettings()), {
				options: { Value: { type: "text", defaultValue: defaultValue as never } },
			});
			const save = async () => {
				persistence.onStoreChange(getSettings());
				await persistence.saveNow();
			};
			await save();

			return {
				vault,
				persistence,
				onChoicesReplacedFromDisk,
				save,
				live: () => macroIn(getSettings()),
				/** What the script finds in its settings on its next run. */
				liveValue: () => settingsIn(getSettings()).Value,
				saved: () => settingsIn(readDisk()).Value,
				/** What a sync tool does: write data.json without telling QuickAdd. */
				sync: (edit: (data: QuickAddSettings, scriptSettings: Record<string, unknown>) => void) => {
					const data = readDisk();
					edit(data, settingsIn(data));
					vault.files.set(DATA_PATH, JSON.stringify(data));
				},
				readDisk,
			};
		}

		const jan = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
		const KINDS = [
			{ kind: "Date", make: () => new Date(jan(1)), change: (v: Date) => v.setUTCDate(v.getUTCDate() + 1), before: jan(1), after: jan(2), later: jan(3), synced: jan(9) },
			{ kind: "moment", make: () => moment.utc(jan(1)), change: (v: moment.Moment) => v.add(1, "day"), before: jan(1), after: jan(2), later: jan(3), synced: jan(9) },
			{ kind: "class instance", make: () => new Tally(1), change: (v: Tally) => v.count++, before: { count: 1 }, after: { count: 2 }, later: { count: 3 }, synced: { count: 9 } },
			{ kind: "class instance with toJSON", make: () => new Price(250), change: (v: Price) => v.raise(), before: 2.5, after: 3.5, later: 4.5, synced: 9.5 },
			{ kind: "class instance with a private field", make: () => new Streak(), change: (v: Streak) => v.extend(), before: 1, after: 2, later: 3, synced: 9 },
		];

		it.each(KINDS)("saves a $kind the script changed in place", async ({ make, change, before, after }) => {
			const value = make();
			const { save, saved } = await saveScriptDefault(value);
			expect(saved()).toEqual(before);

			change(value as never);
			await save();
			expect(saved()).toEqual(after);
		});

		it.each(KINDS)("saves a changed $kind next to another device's edit", async ({ make, change, after }) => {
			const value = make();
			const { save, saved, sync, readDisk } = await saveScriptDefault(value);

			change(value as never);
			sync((data) => { data.showCaptureNotification = !DEFAULT_SETTINGS.showCaptureNotification; });
			await save();
			expect(saved()).toEqual(after);
			expect(readDisk().showCaptureNotification).toBe(!DEFAULT_SETTINGS.showCaptureNotification);
		});

		it.each(KINDS)("saves a $kind the script changes while a save is reading data.json", async ({ make, change, after, later }) => {
			const value = make();
			const { vault, save, saved } = await saveScriptDefault(value);
			const read = vault.loadData.getMockImplementation()!;
			// A save reads data.json, plans its write, then reads it once more.
			vault.loadData.mockImplementationOnce(read).mockImplementationOnce(() => {
				change(value as never);
				return read();
			});

			await save();
			expect(saved()).toEqual(after);

			change(value as never);
			await save();
			expect(saved()).toEqual(later);
		});

		it.each(KINDS)("keeps another device's value for a $kind the script left alone when it saves", async ({ make, synced }) => {
			const { save, live, saved, sync, readDisk } = await saveScriptDefault(make());

			sync((_data, scriptSettings) => { scriptSettings.Value = synced; });
			live().name = "Weekly review";
			await save();
			expect(saved()).toEqual(synced);
			expect(readDisk().choices[0].name).toBe("Weekly review");
		});

		it.each(KINDS)("applies another device's value for a $kind the script left alone", async ({ make, synced }) => {
			const { persistence, live, sync } = await saveScriptDefault(make());

			sync((_data, scriptSettings) => { scriptSettings.Value = synced; });
			live().name = "Weekly review";
			await persistence.onExternalSettingsChange();
			expect(live()).toMatchObject({ name: "Weekly review", macro: { commands: [{ settings: { Value: synced } }] } });
			persistence.requestSave.cancel();
		});

		it.each(KINDS)("leaves a changed $kind in the live settings when a save merges another device's edit", async ({ make, change, after }) => {
			const value = make();
			const { save, saved, liveValue, sync, readDisk, onChoicesReplacedFromDisk } = await saveScriptDefault(value);

			change(value as never);
			sync((data) => { data.showCaptureNotification = !DEFAULT_SETTINGS.showCaptureNotification; });
			await save();
			expect(liveValue()).toBe(value);
			expect(onChoicesReplacedFromDisk).not.toHaveBeenCalled();
			expect(saved()).toEqual(after);
			expect(readDisk().showCaptureNotification).toBe(!DEFAULT_SETTINGS.showCaptureNotification);
		});

		it.each(KINDS)("leaves a $kind in the live settings when another device renames its macro and adds a copy", async ({ make, change, before, after }) => {
			const value = make();
			const { persistence, save, saved, live, liveValue, sync, readDisk } = await saveScriptDefault(value);

			sync((data) => {
				data.choices[0].name = "Weekly review";
				data.choices.unshift({ ...structuredClone(data.choices[0]), id: "copy" });
			});
			await persistence.onExternalSettingsChange();
			expect(live().name).toBe("Weekly review");
			expect(liveValue()).toBe(value);

			change(value as never);
			await save();
			expect(saved()).toEqual(after);
			expect(readDisk().choices[0]).toMatchObject({ id: "copy", macro: { commands: [{ settings: { Value: before } }] } });
		});

		it("leaves the other moments in a list alone when another device changes one", async () => {
			const dates = [moment.utc(jan(1)), moment.utc(jan(2))];
			const { persistence, liveValue, sync } = await saveScriptDefault(dates);

			sync((_data, scriptSettings) => { scriptSettings.Value = [jan(9), jan(2)]; });
			await persistence.onExternalSettingsChange();
			const live = liveValue() as unknown[];
			expect(live[0]).toBe(jan(9));
			expect(live[1]).toBe(dates[1]);
		});

		it("gives toJSON the key or index its value is saved under, also next to a moment", async () => {
			class KeyAware {
				toJSON(key: string) { return `key=${key}`; }
			}
			const [price, item] = [new KeyAware(), new KeyAware()];
			const { persistence, saved, liveValue, sync } = await saveScriptDefault({ price, list: [item, "a"], due: moment.utc(jan(2)) });
			expect(saved()).toEqual({ price: "key=price", list: ["key=0", "a"], due: jan(2) });

			sync((_data, scriptSettings) => { scriptSettings.Value = { price: "key=price", list: ["key=0", "synced"], due: jan(9) }; });
			await persistence.onExternalSettingsChange();
			const live = liveValue() as { price: unknown; list: unknown[]; due: unknown };
			expect(live.price).toBe(price);
			expect(live.list[0]).toBe(item);
			expect([live.list[1], live.due]).toEqual(["synced", jan(9)]);
		});
	});

	describe("corrupt or truncated data.json with a valid backup", () => {
		it("recovers all 303 choices from data.json.bak when data.json is truncated mid-write", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { vault, persistence, notices, getSettings } = createHarness();
			const good = makeSavedSettings({ choices: makeChoices(303, "Android Choice") });
			const fullJson = JSON.stringify(good, null, 2);
			// Replicate the real Android truncation: partial JSON with unterminated string.
			const truncatedJson = fullJson.slice(0, Math.min(45056, Math.floor(fullJson.length / 2)));

			vault.files.set(DATA_PATH, truncatedJson);
			vault.files.set(BACKUP_PATH, fullJson);

			const writeTargets: string[] = [];
			vault.adapter.write.mockImplementation(async (path: string, data: string) => {
				writeTargets.push(path);
				vault.files.set(path, data);
			});

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(getSettings().choices).toHaveLength(303);
			expect(getSettings().choices[302].name).toBe("Android Choice 303");
			// data.json was repaired without overwriting data.json.bak during recovery.
			expect(writeTargets).toEqual([DATA_PATH]);
			expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(303);
			expect(vault.files.get(BACKUP_PATH)).toBe(fullJson);
			// Clear user-facing Notice was shown.
			expect(notices).toHaveLength(1);
			expect(notices[0].message).toMatch(/recovered from data\.json\.bak/i);
		});

		it("recovers from data.json.bak when data.json was truncated to 0 bytes", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { vault, persistence, notices, getSettings } = createHarness();
			const good = makeSavedSettings({ choices: makeChoices(12) });
			vault.files.set(DATA_PATH, "");
			vault.files.set(BACKUP_PATH, JSON.stringify(good, null, 2));

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(getSettings().choices).toHaveLength(12);
			expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(12);
			expect(notices).toHaveLength(1);
			expect(notices[0].message).toMatch(/recovered from data\.json\.bak/i);
		});

		it("does not overwrite data.json with an older backup when inspection hits an I/O error", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { vault, persistence, notices, getSettings } = createHarness();
			const older = makeSavedSettings({ choices: makeChoices(3, "Old") });
			const newer = makeSavedSettings({ choices: makeChoices(8, "New") });
			const newerJson = JSON.stringify(newer, null, 2);
			vault.files.set(DATA_PATH, newerJson);
			vault.files.set(BACKUP_PATH, JSON.stringify(older, null, 2));
			vault.loadData.mockRejectedValueOnce(new Error("EBUSY: locked"));
			const realRead = vault.adapter.read.getMockImplementation()!;
			vault.adapter.read.mockImplementationOnce(async (path: string) => {
				if (path === DATA_PATH) throw new Error("EBUSY: locked");
				return realRead(path);
			});

			await persistence.load();

			// Loaded backup in memory for usability, but refused to overwrite data.json.
			expect(persistence.isCorruptLoad()).toBe(true);
			expect(getSettings().choices).toHaveLength(3);
			expect(vault.saveData).not.toHaveBeenCalled();
			expect(vault.files.get(DATA_PATH)).toBe(newerJson);
			expect(notices).toHaveLength(1);
			expect(notices[0].message).toMatch(/without overwriting data\.json/i);
		});

		it("prefers valid data.json over an older backup if loadData() fails transiently", async () => {
			const { vault, persistence, notices, getSettings } = createHarness();
			const older = makeSavedSettings({ choices: makeChoices(3, "Old") });
			const newer = makeSavedSettings({ choices: makeChoices(8, "New") });
			vault.files.set(DATA_PATH, JSON.stringify(newer, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(older, null, 2));
			vault.loadData.mockRejectedValueOnce(new Error("EBUSY: temporary lock"));

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(getSettings().choices).toHaveLength(8);
			expect(getSettings().choices[7].name).toBe("New 8");
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(8);
			expect(vault.saveData).not.toHaveBeenCalled();
			expect(notices).toEqual([]);
		});

		it("refreshes a stale data.json.bak on startup when data.json was updated externally", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { vault, persistence, getSettings } = createHarness();
			const older = makeSavedSettings({ choices: makeChoices(3, "Stale") });
			const newer = makeSavedSettings({ choices: makeChoices(8, "Synced") });
			vault.files.set(DATA_PATH, JSON.stringify(newer, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(older, null, 2));

			await persistence.load();

			expect(getSettings().choices).toHaveLength(8);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(8);
			expect(vault.files.has(TEMP_PATH)).toBe(false);

			// If data.json is later truncated, recovery restores the newer synced choices.
			const nextVault = createMemoryVault();
			nextVault.files.set(DATA_PATH, '{"choices": [');
			nextVault.files.set(BACKUP_PATH, vault.files.get(BACKUP_PATH)!);

			let recovered = structuredClone(DEFAULT_SETTINGS);
			const recoveryPersistence = new SettingsPersistence({
				loadData: () => nextVault.loadData(),
				saveData: (data) => nextVault.saveData(data),
				getSettings: () => recovered,
				setSettings: (next) => {
					recovered = next;
				},
				isUnloaded: () => false,
				onChoicesReplacedFromDisk: vi.fn(),
				getFileStorage: () => nextVault.storage,
			});

			await recoveryPersistence.load();

			expect(recoveryPersistence.isCorruptLoad()).toBe(false);
			expect(recovered.choices).toHaveLength(8);
			expect(recovered.choices[7].name).toBe("Synced 8");
			expect(JSON.parse(nextVault.files.get(DATA_PATH)!).choices).toHaveLength(8);
		});

		it("refreshes data.json.bak on external settings changes so later corruption recovers the newer choices", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { vault, persistence, getSettings } = createHarness();
			const initial = makeSavedSettings({ choices: makeChoices(3, "Old") });
			const synced = makeSavedSettings({ choices: makeChoices(7, "Synced") });
			vault.files.set(DATA_PATH, JSON.stringify(initial, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(initial, null, 2));

			await persistence.load();
			expect(getSettings().choices).toHaveLength(3);

			// Obsidian Sync or hand edit updates data.json while running.
			vault.files.set(DATA_PATH, JSON.stringify(synced, null, 2));
			await persistence.onExternalSettingsChange();

			expect(getSettings().choices).toHaveLength(7);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(7);
			expect(vault.files.has(TEMP_PATH)).toBe(false);

			// Subsequent truncation of data.json recovers the synced settings, not the stale backup.
			const nextVault = createMemoryVault();
			nextVault.files.set(DATA_PATH, '{"choices": [{"id": "choice-1"');
			nextVault.files.set(BACKUP_PATH, vault.files.get(BACKUP_PATH)!);

			let recovered = structuredClone(DEFAULT_SETTINGS);
			const recoveryPersistence = new SettingsPersistence({
				loadData: () => nextVault.loadData(),
				saveData: (data) => nextVault.saveData(data),
				getSettings: () => recovered,
				setSettings: (next) => {
					recovered = next;
				},
				isUnloaded: () => false,
				onChoicesReplacedFromDisk: vi.fn(),
				getFileStorage: () => nextVault.storage,
			});

			await recoveryPersistence.load();

			expect(recoveryPersistence.isCorruptLoad()).toBe(false);
			expect(recovered.choices).toHaveLength(7);
			expect(recovered.choices[6].name).toBe("Synced 7");
			expect(JSON.parse(nextVault.files.get(DATA_PATH)!).choices).toHaveLength(7);
		});

		it("refreshes data.json.bak immediately on external change even when local edits remain debounced", async () => {
			vi.useFakeTimers();
			const { vault, persistence } = createHarness();
			const initial = makeSavedSettings({ choices: makeChoices(2, "Old") });
			const synced = makeSavedSettings({ choices: makeChoices(6, "Synced") });
			vault.files.set(DATA_PATH, JSON.stringify(initial, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(initial, null, 2));

			await persistence.load();

			// Local unsaved edit is still waiting on the debounce timer.
			const localEdit = structuredClone(initial);
			localEdit.showCaptureNotification = !localEdit.showCaptureNotification;
			persistence.onStoreChange(localEdit);

			vault.files.set(DATA_PATH, JSON.stringify(synced, null, 2));
			await persistence.onExternalSettingsChange();

			// Backup already holds the newer synced disk snapshot before the debounced save runs.
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(6);
			expect(vault.saveData).not.toHaveBeenCalled();

			persistence.requestSave.cancel();
		});

		it("recovers from data.json.bak when data.json is missing", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { vault, persistence, notices, getSettings } = createHarness();
			const good = makeSavedSettings({ choices: makeChoices(7) });
			vault.files.set(BACKUP_PATH, JSON.stringify(good, null, 2));

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(getSettings().choices).toHaveLength(7);
			expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(7);
			expect(notices).toHaveLength(1);
			expect(notices[0].message).toMatch(/missing.*recovered from data\.json\.bak/i);
		});
	});

	describe("corrupt or truncated data.json with no valid backup", () => {
		it("keeps corrupt data.json intact, refuses default writes, and notifies the user", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { vault, persistence, notices, getSettings } = createHarness();
			const rawCorrupt = '{"choices": [{"id": "1", "name": "Unterminated';
			vault.files.set(DATA_PATH, rawCorrupt);

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(true);
			expect(getSettings().choices).toEqual([]);
			expect(notices).toHaveLength(1);
			expect(notices[0].message).toMatch(/could not parse data\.json/i);
			expect(notices[0].message).toMatch(/not be overwritten/i);

			// Attempt both store-triggered debounced save and explicit saveNow().
			persistence.onStoreChange(makeSavedSettings({ choices: makeChoices(1) }));
			expect(persistence.flushPendingSave()).toBeNull();
			await persistence.saveNow();

			expect(vault.saveData).not.toHaveBeenCalled();
			expect(vault.files.get(DATA_PATH)).toBe(rawCorrupt);
			expect(vault.files.has(BACKUP_PATH)).toBe(false);
		});

		it("also protects corrupt data.json when data.json.bak exists but is itself invalid JSON", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { vault, persistence, notices } = createHarness();
			const rawCorrupt = '{"choices": [{"id": "1"';
			vault.files.set(DATA_PATH, rawCorrupt);
			vault.files.set(BACKUP_PATH, "{broken-backup");

			await persistence.load();

			expect(persistence.isCorruptLoad()).toBe(true);
			expect(notices).toHaveLength(1);
			expect(vault.saveData).not.toHaveBeenCalled();
			expect(vault.files.get(DATA_PATH)).toBe(rawCorrupt);
		});

		it("does not overwrite corrupt data.json during full QuickAdd onload (migrations, announceUpdate, onunload)", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			vi.spyOn(console, "warn").mockImplementation(() => {});

			const vault = createMemoryVault();
			const rawCorrupt = '{"choices": [{"id": "keep-me", "name": "Truncated';
			vault.files.set(DATA_PATH, rawCorrupt);

			const plugin = new (QuickAdd as unknown as new () => QuickAdd)();
			const app = new App();
			app.vault.adapter = vault.adapter as unknown as DataAdapter;
			app.vault.on = vi.fn(() => ({})) as unknown as typeof app.vault.on;
			app.metadataCache.on = vi.fn(() => ({})) as unknown as typeof app.metadataCache.on;
			app.workspace.on = vi.fn(() => ({})) as unknown as typeof app.workspace.on;
			app.workspace.layoutReady = false;
			app.workspace.onLayoutReady = vi.fn();

			Object.assign(plugin, {
				app,
				manifest: {
					id: "quickadd",
					dir: PLUGIN_DIR,
					version: "2.35.0",
				},
				loadData: () => vault.loadData(),
				saveData: (data: unknown) => vault.saveData(data),
				register: vi.fn(),
				registerObsidianProtocolHandler: vi.fn(),
			});

			await plugin.onload();
			plugin.onunload();

			// Neither migrations nor announceUpdate nor onunload touched data.json.
			expect(vault.saveData).not.toHaveBeenCalled();
			expect(vault.files.get(DATA_PATH)).toBe(rawCorrupt);
			expect(vault.files.has(BACKUP_PATH)).toBe(false);
			expect(noticeInstances().length).toBeGreaterThanOrEqual(1);
		});

		it("recovers all choices during full QuickAdd onload when data.json is corrupt and data.json.bak is valid", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});

			const vault = createMemoryVault();
			const saved = makeSavedSettings({
				version: "2.35.0",
				choices: makeChoices(303, "Recovered"),
			});
			const fullJson = JSON.stringify(saved, null, 2);
			const truncatedJson = fullJson.slice(0, Math.floor(fullJson.length / 2));
			expect(() => JSON.parse(truncatedJson)).toThrow();
			vault.files.set(DATA_PATH, truncatedJson);
			vault.files.set(BACKUP_PATH, fullJson);

			const plugin = new (QuickAdd as unknown as new () => QuickAdd)();
			const app = new App();
			app.vault.adapter = vault.adapter as unknown as DataAdapter;
			app.vault.on = vi.fn(() => ({})) as unknown as typeof app.vault.on;
			app.metadataCache.on = vi.fn(() => ({})) as unknown as typeof app.metadataCache.on;
			app.workspace.on = vi.fn(() => ({})) as unknown as typeof app.workspace.on;
			app.workspace.layoutReady = false;
			app.workspace.onLayoutReady = vi.fn();

			Object.assign(plugin, {
				app,
				manifest: {
					id: "quickadd",
					dir: PLUGIN_DIR,
					version: "2.35.0",
				},
				loadData: () => vault.loadData(),
				saveData: (data: unknown) => vault.saveData(data),
				register: vi.fn(),
				registerObsidianProtocolHandler: vi.fn(),
			});

			await plugin.onload();
			try {
				expect(plugin.settings.choices).toHaveLength(303);
				expect(settingsStore.getState().choices).toHaveLength(303);
				expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(303);
				expect(noticeInstances().length).toBeGreaterThanOrEqual(1);
			} finally {
				plugin.onunload();
			}
		});

		it("resumes normal persistence when data.json is repaired externally", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { vault, persistence, getSettings, onChoicesReplacedFromDisk } =
				createHarness();
			vault.files.set(DATA_PATH, '{"choices": [');

			await persistence.load();
			expect(persistence.isCorruptLoad()).toBe(true);

			// User or Sync repairs data.json externally.
			const repaired = makeSavedSettings({ choices: makeChoices(4, "Repaired") });
			vault.files.set(DATA_PATH, JSON.stringify(repaired, null, 2));

			await persistence.onExternalSettingsChange();

			expect(persistence.isCorruptLoad()).toBe(false);
			expect(getSettings().choices).toHaveLength(4);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(4);
			expect(onChoicesReplacedFromDisk).toHaveBeenCalledTimes(1);

			// Saving works again after external repair.
			persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(5, "Repaired") }),
			);
			await persistence.saveNow();
			expect(JSON.parse(vault.files.get(DATA_PATH)!).choices).toHaveLength(5);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(5);
		});
	});

	describe("mid-write failure and crash simulation", () => {
		it("recovers the new edit from data.json.bak if Obsidian is killed mid-write of data.json", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const v1 = makeSavedSettings({ choices: makeChoices(20, "V1") });
			const v2 = makeSavedSettings({ choices: makeChoices(21, "V2") });

			const vault = createMemoryVault({
				onWrite: async (path, data, files) => {
					if (path === DATA_PATH) {
						// Simulate Android SIGKILL truncating data.json mid-write.
						files.set(DATA_PATH, data.slice(0, 128));
						throw new Error("Simulated process kill mid-write");
					}
					files.set(path, data);
				},
			});
			vault.files.set(DATA_PATH, JSON.stringify(v1, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(v1, null, 2));

			let liveSettings = structuredClone(v1);
			const persistence1 = new SettingsPersistence({
				loadData: () => vault.loadData(),
				saveData: (data) => vault.saveData(data),
				getSettings: () => liveSettings,
				setSettings: (next) => {
					liveSettings = next;
				},
				isUnloaded: () => false,
				onChoicesReplacedFromDisk: vi.fn(),
				getFileStorage: () => vault.storage,
			});

			await persistence1.load();
			persistence1.onStoreChange(v2);
			await expect(persistence1.saveNow()).rejects.toThrow("Simulated process kill");

			// data.json is now truncated, but data.json.bak already holds complete V2.
			expect(() => JSON.parse(vault.files.get(DATA_PATH)!)).toThrow();
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(21);

			// Next launch with a healthy adapter recovers V2 and repairs data.json.
			const nextVault = createMemoryVault();
			for (const [k, v] of vault.files) nextVault.files.set(k, v);

			let recoveredSettings = structuredClone(DEFAULT_SETTINGS);
			const notices: string[] = [];
			const persistence2 = new SettingsPersistence({
				loadData: () => nextVault.loadData(),
				saveData: (data) => nextVault.saveData(data),
				getSettings: () => recoveredSettings,
				setSettings: (next) => {
					recoveredSettings = next;
				},
				isUnloaded: () => false,
				onChoicesReplacedFromDisk: vi.fn(),
				getFileStorage: () => nextVault.storage,
				notify: (msg) => notices.push(msg),
			});

			await persistence2.load();

			expect(persistence2.isCorruptLoad()).toBe(false);
			expect(recoveredSettings.choices).toHaveLength(21);
			expect(recoveredSettings.choices[20].name).toBe("V2 21");
			expect(JSON.parse(nextVault.files.get(DATA_PATH)!).choices).toHaveLength(21);
			expect(notices).toHaveLength(1);
		});

		it("leaves data.json and data.json.bak untouched if writing data.json.tmp fails or truncates", async () => {
			const v1 = makeSavedSettings({ choices: makeChoices(10, "Safe") });
			const v1Json = JSON.stringify(v1, null, 2);

			const harness = createHarness({
				onWrite: async (path, data, files) => {
					if (path === TEMP_PATH) {
						// Simulate silent truncation of temp write before verification.
						files.set(TEMP_PATH, data.slice(0, 64));
						return;
					}
					files.set(path, data);
				},
			});
			harness.vault.files.set(DATA_PATH, v1Json);
			harness.vault.files.set(BACKUP_PATH, v1Json);

			await harness.persistence.load();
			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(11, "Unsaved") }),
			);

			await expect(harness.persistence.saveNow()).rejects.toThrow(
				/verification failed/i,
			);

			// Both data.json and data.json.bak remain intact at V1, and temp is cleaned up.
			expect(harness.vault.saveData).not.toHaveBeenCalled();
			expect(harness.vault.files.get(DATA_PATH)).toBe(v1Json);
			expect(harness.vault.files.get(BACKUP_PATH)).toBe(v1Json);
			expect(harness.vault.files.has(TEMP_PATH)).toBe(false);
		});

		it("aborts save when pre-save loadData() rejects instead of overwriting disk with stale settings", async () => {
			const { vault, persistence } = createHarness();
			const initial = makeSavedSettings({ choices: makeChoices(5, "Initial") });
			const external = makeSavedSettings({ choices: makeChoices(9, "External") });
			vault.files.set(DATA_PATH, JSON.stringify(initial, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(initial, null, 2));

			await persistence.load();

			// External writer updates data.json, then pre-save read hits an I/O error.
			const externalJson = JSON.stringify(external, null, 2);
			vault.files.set(DATA_PATH, externalJson);
			vault.loadData.mockRejectedValueOnce(new Error("EIO: disk busy"));

			persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(6, "StaleLocal") }),
			);
			await expect(persistence.saveNow()).rejects.toThrow("EIO: disk busy");

			expect(vault.saveData).not.toHaveBeenCalled();
			expect(vault.files.get(DATA_PATH)).toBe(externalJson);
			expect(JSON.parse(vault.files.get(BACKUP_PATH)!).choices).toHaveLength(5);
		});

		it("does not wipe unedited choices when data.json is temporarily unreadable during a save", async () => {
			const { vault, persistence } = createHarness();
			const initial = makeSavedSettings({ choices: makeChoices(15, "Keep") });
			vault.files.set(DATA_PATH, JSON.stringify(initial, null, 2));
			vault.files.set(BACKUP_PATH, JSON.stringify(initial, null, 2));

			await persistence.load();

			// Simulate Sync temporarily leaving a half-written data.json while an edit saves.
			vault.files.set(DATA_PATH, '{"choices": [');

			const edited = structuredClone(initial);
			edited.showCaptureNotification = !edited.showCaptureNotification;
			persistence.onStoreChange(edited);
			await persistence.saveNow();

			const saved = JSON.parse(vault.files.get(DATA_PATH)!) as QuickAddSettings;
			expect(saved.choices).toHaveLength(15);
			expect(saved.showCaptureNotification).toBe(edited.showCaptureNotification);
		});
	});

	describe("reloading QuickAdd", () => {
		async function loadPlugin(
			Plugin: typeof QuickAdd,
			vault: ReturnType<typeof createMemoryVault>,
		): Promise<QuickAdd> {
			const plugin = new (Plugin as unknown as new () => QuickAdd)();
			const app = new App();
			app.vault.adapter = vault.adapter as unknown as DataAdapter;
			app.vault.on = vi.fn(() => ({})) as unknown as typeof app.vault.on;
			app.metadataCache.on = vi.fn(() => ({})) as unknown as typeof app.metadataCache.on;
			app.workspace.on = vi.fn(() => ({})) as unknown as typeof app.workspace.on;
			app.workspace.layoutReady = false;
			app.workspace.onLayoutReady = vi.fn();
			Object.assign(plugin, {
				app,
				manifest: { id: "quickadd", dir: PLUGIN_DIR, version: "2.34.1" },
				loadData: () => vault.loadData(),
				saveData: (data: unknown) => vault.saveData(data),
				register: vi.fn(),
				registerObsidianProtocolHandler: vi.fn(),
			});
			await plugin.onload();
			return plugin;
		}

		it("loads the edit that unload is still writing, instead of the data.json it replaces", async () => {
			// Holds data.json writes while set, as a slow disk would.
			let dataWriteGate: Promise<void> | null = null;
			const vault = createMemoryVault({
				onWrite: async (path, data, files) => {
					if (path === DATA_PATH) await dataWriteGate;
					files.set(path, data);
				},
			});
			vault.files.set(
				DATA_PATH,
				JSON.stringify(makeSavedSettings({ choices: makeChoices(1, "Inbox") }), null, 2),
			);
			const first = await loadPlugin(QuickAdd, vault);
			// An edit whose debounced write is still pending.
			settingsStore.setState((state) => ({
				choices: [{ ...state.choices[0], name: "Inbox (renamed)" }],
			}));

			// Obsidian unloads without waiting for the write unload starts, then
			// loads the next instance from a fresh run of main.js while that
			// write is still on its way to disk.
			let releaseDataWrite!: () => void;
			dataWriteGate = new Promise((resolve) => {
				releaseDataWrite = resolve;
			});
			first.onunload();
			vi.resetModules();
			const { default: NextQuickAdd } = await import("../main");
			const loading = loadPlugin(NextQuickAdd, vault);
			await new Promise((resolve) => setTimeout(resolve, 0));
			releaseDataWrite();
			const next = await loading;
			try {
				expect(next.settings.choices[0].name).toBe("Inbox (renamed)");
			} finally {
				next.onunload();
			}
		});
	});

	describe("concurrent and debounced save serialization", () => {
		it("serializes overlapping debounced and flushed writes so temp/backup/data never race", async () => {
			const gates: (() => void)[] = [];
			const harness = createHarness({
				onWrite: async (path, data, files) => {
					await new Promise<void>((resolve) => {
						gates.push(() => {
							files.set(path, data);
							resolve();
						});
					});
				},
			});
			const initial = makeSavedSettings({ choices: makeChoices(1, "Start") });
			harness.vault.files.set(DATA_PATH, JSON.stringify(initial, null, 2));
			harness.vault.files.set(BACKUP_PATH, JSON.stringify(initial, null, 2));

			await harness.persistence.load();

			// Simulate rapid PR #2314 builder edit flushes firing back-to-back while I/O is slow.
			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(2, "Edit") }),
			);
			const firstFlush = harness.persistence.flushPendingSave();
			expect(firstFlush).not.toBeNull();

			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(3, "Edit") }),
			);
			const secondFlush = harness.persistence.flushPendingSave();
			expect(secondFlush).not.toBeNull();

			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(4, "Final") }),
			);
			const thirdSave = harness.persistence.saveNow();

			// Drain all gated async writes one by one.
			let safety = 0;
			let allDone = false;
			const settled = Promise.all([firstFlush, secondFlush, thirdSave]).then(() => {
				allDone = true;
			});
			while (!allDone && safety++ < 50) {
				await Promise.resolve();
				await new Promise((r) => setTimeout(r, 0));
				while (gates.length > 0) {
					gates.shift()!();
				}
			}
			await settled;

			// Never had two overlapping writes in flight at the same time.
			expect(harness.vault.getMaxConcurrentWrites()).toBe(1);
			expect(harness.vault.files.has(TEMP_PATH)).toBe(false);
			expect(JSON.parse(harness.vault.files.get(DATA_PATH)!).choices).toHaveLength(4);
			expect(JSON.parse(harness.vault.files.get(BACKUP_PATH)!).choices).toHaveLength(4);
			expect(JSON.parse(harness.vault.files.get(DATA_PATH)!).choices[3].name).toBe(
				"Final 4",
			);
		});
	});

	describe("adapter rename fallbacks", () => {
		it("removes old backup and retries rename when adapter rejects rename onto an existing target", async () => {
			const harness = createHarness({ failRenameWhenTargetExists: true });
			const v1 = makeSavedSettings({ choices: makeChoices(2, "V1") });
			const v2 = makeSavedSettings({ choices: makeChoices(3, "V2") });
			harness.vault.files.set(DATA_PATH, JSON.stringify(v1, null, 2));
			harness.vault.files.set(BACKUP_PATH, JSON.stringify(v1, null, 2));

			await harness.persistence.load();
			harness.persistence.onStoreChange(v2);
			await harness.persistence.saveNow();

			expect(harness.vault.adapter.rename).toHaveBeenCalledTimes(2);
			expect(harness.vault.adapter.remove).toHaveBeenCalledWith(BACKUP_PATH);
			expect(harness.vault.files.has(TEMP_PATH)).toBe(false);
			expect(JSON.parse(harness.vault.files.get(BACKUP_PATH)!).choices).toHaveLength(3);
			expect(JSON.parse(harness.vault.files.get(DATA_PATH)!).choices).toHaveLength(3);
		});

		it("falls back to verified direct write when adapter rename is unavailable", async () => {
			const harness = createHarness({ failAllRenames: true });
			const v1 = makeSavedSettings({ choices: makeChoices(2, "V1") });
			const v2 = makeSavedSettings({ choices: makeChoices(4, "Fallback") });
			harness.vault.files.set(DATA_PATH, JSON.stringify(v1, null, 2));
			harness.vault.files.set(BACKUP_PATH, JSON.stringify(v1, null, 2));

			await harness.persistence.load();
			harness.persistence.onStoreChange(v2);
			await harness.persistence.saveNow();

			expect(harness.vault.files.has(TEMP_PATH)).toBe(false);
			expect(JSON.parse(harness.vault.files.get(BACKUP_PATH)!).choices).toHaveLength(4);
			expect(JSON.parse(harness.vault.files.get(DATA_PATH)!).choices).toHaveLength(4);
		});

		it("preserves verified temp snapshot and aborts before saveData if fallback direct backup write truncates", async () => {
			const v1 = makeSavedSettings({ choices: makeChoices(2, "V1") });
			const v1Json = JSON.stringify(v1, null, 2);
			const harness = createHarness({
				failAllRenames: true,
				onWrite: async (path, data, files) => {
					if (path === BACKUP_PATH) {
						files.set(BACKUP_PATH, data.slice(0, 32));
						return;
					}
					files.set(path, data);
				},
			});
			harness.vault.files.set(DATA_PATH, v1Json);
			harness.vault.files.set(BACKUP_PATH, v1Json);

			await harness.persistence.load();
			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(5, "V2") }),
			);

			await expect(harness.persistence.saveNow()).rejects.toThrow(
				/fallback backup write/i,
			);
			expect(harness.vault.saveData).not.toHaveBeenCalled();
			expect(harness.vault.files.get(DATA_PATH)).toBe(v1Json);
			// Old backup was removed before fallback direct write failed, so the
			// verified temp file stays on disk and remains recoverable.
			expect(harness.vault.files.has(TEMP_PATH)).toBe(true);
			expect(JSON.parse(harness.vault.files.get(TEMP_PATH)!).choices).toHaveLength(5);

			// Verify recovery can read the preserved verified temp snapshot if data.json
			// is also truncated.
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const recoveryVault = createMemoryVault();
			recoveryVault.files.set(DATA_PATH, '{"choices": [');
			recoveryVault.files.set(BACKUP_PATH, harness.vault.files.get(BACKUP_PATH)!);
			recoveryVault.files.set(TEMP_PATH, harness.vault.files.get(TEMP_PATH)!);

			let recovered = structuredClone(DEFAULT_SETTINGS);
			const recoveryPersistence = new SettingsPersistence({
				loadData: () => recoveryVault.loadData(),
				saveData: (data) => recoveryVault.saveData(data),
				getSettings: () => recovered,
				setSettings: (next) => {
					recovered = next;
				},
				isUnloaded: () => false,
				onChoicesReplacedFromDisk: vi.fn(),
				getFileStorage: () => recoveryVault.storage,
			});

			await recoveryPersistence.load();
			expect(recoveryPersistence.isCorruptLoad()).toBe(false);
			expect(recovered.choices).toHaveLength(5);
		});

		it("preserves verified data.json.tmp and recovers when rename fails, remove throws, and fallback write truncates backup", async () => {
			const v1 = makeSavedSettings({ choices: makeChoices(2, "V1") });
			const v1Json = JSON.stringify(v1, null, 2);
			const harness = createHarness({
				failAllRenames: true,
				onRemove: async (path, files) => {
					if (path === BACKUP_PATH) {
						throw new Error("EPERM: cannot remove existing backup");
					}
					files.delete(path);
				},
				onWrite: async (path, data, files) => {
					if (path === BACKUP_PATH) {
						// Direct fallback write truncates the existing data.json.bak.
						files.set(BACKUP_PATH, data.slice(0, 32));
						return;
					}
					files.set(path, data);
				},
			});
			harness.vault.files.set(DATA_PATH, v1Json);
			harness.vault.files.set(BACKUP_PATH, v1Json);

			await harness.persistence.load();
			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(5, "V2") }),
			);

			await expect(harness.persistence.saveNow()).rejects.toThrow(
				/fallback backup write/i,
			);
			expect(harness.vault.saveData).not.toHaveBeenCalled();
			expect(() => JSON.parse(harness.vault.files.get(BACKUP_PATH)!)).toThrow();
			// Even though remove() threw, fallback write touched data.json.bak, so the
			// verified temp file must stay on disk for recovery.
			expect(harness.vault.files.has(TEMP_PATH)).toBe(true);
			expect(JSON.parse(harness.vault.files.get(TEMP_PATH)!).choices).toHaveLength(5);

			vi.spyOn(console, "warn").mockImplementation(() => {});
			const recoveryVault = createMemoryVault();
			recoveryVault.files.set(DATA_PATH, '{"choices": [');
			recoveryVault.files.set(BACKUP_PATH, harness.vault.files.get(BACKUP_PATH)!);
			recoveryVault.files.set(TEMP_PATH, harness.vault.files.get(TEMP_PATH)!);

			let recovered = structuredClone(DEFAULT_SETTINGS);
			const recoveryPersistence = new SettingsPersistence({
				loadData: () => recoveryVault.loadData(),
				saveData: (data) => recoveryVault.saveData(data),
				getSettings: () => recovered,
				setSettings: (next) => {
					recovered = next;
				},
				isUnloaded: () => false,
				onChoicesReplacedFromDisk: vi.fn(),
				getFileStorage: () => recoveryVault.storage,
			});

			await recoveryPersistence.load();
			expect(recoveryPersistence.isCorruptLoad()).toBe(false);
			expect(recovered.choices).toHaveLength(5);
			expect(recovered.choices[4].name).toBe("V2 5");
			expect(JSON.parse(recoveryVault.files.get(DATA_PATH)!).choices).toHaveLength(5);
		});

		it("preserves verified data.json.tmp when rename fails, remove throws, and fallback write throws after truncating backup", async () => {
			const v1 = makeSavedSettings({ choices: makeChoices(2, "V1") });
			const v1Json = JSON.stringify(v1, null, 2);
			let injectFailure = true;
			const harness = createHarness({
				onRename: async (from, to, files) => {
					if (injectFailure) {
						throw new Error("EPERM: rename not supported");
					}
					files.set(to, files.get(from)!);
					files.delete(from);
				},
				onRemove: async (path, files) => {
					if (injectFailure && path === BACKUP_PATH) {
						throw new Error("EPERM: cannot remove existing backup");
					}
					files.delete(path);
				},
				onWrite: async (path, data, files) => {
					if (injectFailure && path === BACKUP_PATH) {
						files.set(BACKUP_PATH, data.slice(0, 16));
						throw new Error("ENOSPC: disk full mid-write");
					}
					files.set(path, data);
				},
			});
			harness.vault.files.set(DATA_PATH, v1Json);
			harness.vault.files.set(BACKUP_PATH, v1Json);

			await harness.persistence.load();
			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(5, "V2") }),
			);

			await expect(harness.persistence.saveNow()).rejects.toThrow("ENOSPC");
			expect(harness.vault.saveData).not.toHaveBeenCalled();
			expect(harness.vault.files.has(TEMP_PATH)).toBe(true);
			expect(JSON.parse(harness.vault.files.get(TEMP_PATH)!).choices).toHaveLength(5);

			// Even after the transient disk error clears, a no-op external change event
			// (data.json unchanged from lastPersistedSettings) must not discard the
			// preserved temp snapshot.
			injectFailure = false;
			await harness.persistence.onExternalSettingsChange();
			expect(harness.vault.files.has(TEMP_PATH)).toBe(true);
			expect(JSON.parse(harness.vault.files.get(TEMP_PATH)!).choices).toHaveLength(5);
		});

		it("promotes a sole valid data.json.tmp to data.json.bak before reusing data.json.tmp on a later save", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			vi.spyOn(console, "error").mockImplementation(() => {});
			const soleGood = makeSavedSettings({ choices: makeChoices(6, "Sole") });
			const soleGoodJson = JSON.stringify(soleGood, null, 2);

			let failTempWrite = false;
			const harness = createHarness({
				onWrite: async (path, data, files) => {
					if (path === TEMP_PATH && failTempWrite) {
						throw new Error("ENOSPC: disk full during next save");
					}
					files.set(path, data);
				},
			});
			// Both data.json and data.json.bak are corrupt; only data.json.tmp is valid.
			harness.vault.files.set(DATA_PATH, '{"choices": [');
			harness.vault.files.set(BACKUP_PATH, "{broken");
			harness.vault.files.set(TEMP_PATH, soleGoodJson);
			// Repair during load fails.
			harness.vault.saveData.mockRejectedValueOnce(new Error("ENOSPC: repair failed"));

			await harness.persistence.load();
			expect(harness.getSettings().choices).toHaveLength(6);

			// Next save hits ENOSPC while writing data.json.tmp, AFTER sole valid temp was promoted to data.json.bak.
			failTempWrite = true;
			harness.persistence.onStoreChange(
				makeSavedSettings({ choices: makeChoices(7, "Next") }),
			);
			await expect(harness.persistence.saveNow()).rejects.toThrow("ENOSPC");

			// The previously sole valid snapshot was promoted safely to data.json.bak before temp was touched.
			expect(harness.vault.files.get(BACKUP_PATH)).toBe(soleGoodJson);
		});
	});

	describe("createSettingsFileStorage", () => {
		it("returns null when adapter or plugin dir is unavailable", () => {
			const app = new App();
			expect(createSettingsFileStorage(app, { dir: PLUGIN_DIR })).toBeNull();

			app.vault.adapter = createMemoryVault().adapter as unknown as DataAdapter;
			expect(createSettingsFileStorage(app, { dir: "" })).toBeNull();

			// Falls back to configDir + plugins + id when manifest.dir is absent.
			const storage = createSettingsFileStorage(app, { id: "quickadd" });
			expect(storage?.dataPath).toBe(".obsidian/plugins/quickadd/data.json");
			expect(storage?.backupPath).toBe(".obsidian/plugins/quickadd/data.json.bak");
			expect(storage?.tempPath).toBe(".obsidian/plugins/quickadd/data.json.tmp");
		});
	});
});
