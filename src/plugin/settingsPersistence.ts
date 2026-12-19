import { DEFAULT_SETTINGS, type QuickAddSettings } from "../settings";
import { settingsStore } from "../settingsStore";
import { log } from "../logger/logManager";
import { retireLeaveUnchangedKeepMode } from "../migrations/helpers/normalizeTemplateFileExistsBehavior";
import { isTemplateChoice } from "../types/choices/choiceGuards";
import { walkChoicesInSettings } from "../utils/choiceTraversal";
import { clearEmptyFormatFlag, dedupeChoicesById } from "../utils/choiceUtils";
import { deepClone } from "../utils/deepClone";
import {
	reconcileSettingsPersistPlan,
	settingsValuesEqual,
	shouldApplyPersistedWriteToStore,
	threeWayMergeSettings,
} from "../utils/settingsPersistMerge";

import {
	inspectDataFileOnLoadFailure,
	isSettingsObject,
	readValidBackup,
	safeExists,
	SETTINGS_BACKUP_FILE,
	type SettingsFileStorage,
	tryParseSettingsJson,
	writeBackupAtomically,
} from "./settingsFileStorage";

// The settingsStore subscriber fires on every store change — including high-frequency
// ones like folder collapse toggles. Coalesce those full-settings disk writes into one
// per burst (saveData rewrites the whole data.json); flushed on unload so nothing is lost.
const SETTINGS_SAVE_DEBOUNCE_MS = 1000;
const RECOVERY_NOTICE_TIMEOUT_MS = 15000;

// Obsidian unloads a plugin without waiting for it and loads the next instance
// right after, from a fresh run of main.js, so no module state carries over.
// The write unload starts can still be on its way to disk when that instance
// reads data.json, so unload leaves it here, on the global, for load to wait for.
const UNLOAD_SAVE = Symbol.for("quickadd.unloadSave");
type UnloadSaveSlot = { [UNLOAD_SAVE]?: Promise<void> };
const unloadSaveSlot = globalThis as UnloadSaveSlot;

/** The plugin side of settings persistence. */
export interface SettingsPersistenceHost {
	loadData(): Promise<unknown>;
	saveData(data: unknown): Promise<void>;
	/** The live settings, which the plugin exposes as `plugin.settings`. */
	getSettings(): QuickAddSettings;
	setSettings(settings: QuickAddSettings): void;
	isUnloaded(): boolean;
	/** Settings from disk replaced the live ones, and their choices differ from `previousChoices`. */
	onChoicesReplacedFromDisk(previousChoices: QuickAddSettings["choices"]): void;
	/** Optional file-level storage for `data.json` and its backup/temp files. */
	getFileStorage?: () => SettingsFileStorage | null;
	/** Show a user-facing notice (works during `onload` before `GuiLogger` is registered). */
	notify?: (message: string, timeoutMs?: number) => void;
}

/**
 * Normalize raw `data.json` into the in-memory settings shape. Shared by the
 * initial load and by conflict-aware saves so the 3-way-merge base/disk legs
 * use the same defaults / coerce / id-heal rules.
 */
export function normalizeLoadedSettings(loadedData: unknown): QuickAddSettings {
	const settings = Object.assign(
		{},
		DEFAULT_SETTINGS,
		loadedData ?? {},
	) as QuickAddSettings & {
		announceUpdates: QuickAddSettings["announceUpdates"] | boolean;
	};

	if (typeof settings.announceUpdates === "boolean") {
		settings.announceUpdates = settings.announceUpdates ? "all" : "none";
	}

	// Heal duplicate choice ids, which blank the settings tab's keyed {#each}.
	// Only touch a real array: a corrupt value stays as-is rather than becoming
	// a [] that a later save would persist.
	if (Array.isArray(settings.choices)) {
		settings.choices = dedupeChoicesById(settings.choices);
	}

	// Runs every load, not as a one-time migration: QuickAdd 2.29 still saves
	// this shape, so a downgrade and a later upgrade can bring it back.
	walkChoicesInSettings(settings, (choice) => {
		clearEmptyFormatFlag(choice);
		if (isTemplateChoice(choice)) retireLeaveUnchangedKeepMode(choice);
	});

	return settings;
}

/**
 * Loads and saves QuickAdd's settings (`data.json`): a debounced write for
 * store changes, an immediate one for callers that await it, a three-way merge
 * with whatever changed on disk since the last write, and applying settings
 * that changed outside this instance.
 */
export class SettingsPersistence {
	/**
	 * Settings as of the last successful load/save: the 3-way-merge base, so a
	 * whole-file write cannot clobber newer on-disk fields this instance never
	 * edited.
	 */
	private lastPersistedSettings: QuickAddSettings | null = null;
	/**
	 * When true, `data.json` existed on disk during `load()` but failed to parse
	 * and no valid backup was available. QuickAdd stays in memory with defaults
	 * and refuses to overwrite `data.json` so the user's file remains intact.
	 */
	private corruptDataOnDisk = false;
	/**
	 * When true, the settingsStore subscriber updates the live settings but does
	 * not schedule a disk write. Set while applying a conflict-merge result back
	 * into the store after that result has already been (or is about to be) saved.
	 */
	private suppressSettingsSave = false;
	/**
	 * Serialize persist calls so overlapping debounced/immediate saves cannot
	 * race. Null when nothing is queued, so quit can tell there is nothing to
	 * wait for.
	 */
	private persistChain: Promise<void> | null = null;
	// Debounced disk write for the store subscriber; saveNow() stays immediate and
	// cancels it. The async IIFE keeps a QuickAdd frame on a failed write's stack,
	// so the unhandled-rejection reporter sees it. `window` rather than Obsidian's
	// debounce, which schedules on the active window: closing a popout drops its
	// timer.
	private pendingSave: number | null = null;
	readonly requestSave = Object.assign(
		() => {
			this.pendingSave ??= window.setTimeout(
				() => this.requestSave.run(),
				SETTINGS_SAVE_DEBOUNCE_MS,
			);
		},
		{
			run: () => {
				if (this.pendingSave === null) return;
				this.requestSave.cancel();
				void (async () => {
					await this.persistSettings();
				})();
			},
			cancel: () => {
				if (this.pendingSave !== null) window.clearTimeout(this.pendingSave);
				this.pendingSave = null;
			},
		},
	);

	constructor(private readonly host: SettingsPersistenceHost) {}

	isCorruptLoad(): boolean {
		return this.corruptDataOnDisk;
	}

	async load(): Promise<void> {
		const run = async () => {
			await unloadSaveSlot[UNLOAD_SAVE];
			let loadedData: unknown = null;
			let loadError: unknown = null;
			try {
				loadedData = await this.host.loadData();
			} catch (err) {
				loadError = err;
			}

			const storage = this.host.getFileStorage?.() ?? null;

			if (isSettingsObject(loadedData)) {
				const settings = normalizeLoadedSettings(loadedData);
				this.host.setSettings(settings);
				// Deep-clone so later in-place store edits cannot mutate the merge base.
				this.lastPersistedSettings = deepClone(settings);
				this.corruptDataOnDisk = false;

				await this.syncBackupWithDiskData(
					storage,
					loadedData,
					"sync settings backup on load",
				);
				return;
			}

			if (!storage) {
				if (loadError) {
					console.warn(
						"[QuickAdd] Could not load settings:",
						loadError,
					);
				}
				const settings = normalizeLoadedSettings(null);
				this.host.setSettings(settings);
				this.lastPersistedSettings = deepClone(settings);
				this.corruptDataOnDisk = false;
				return;
			}

			const inspection = await inspectDataFileOnLoadFailure(storage);

			// If loadData() failed transiently but data.json on disk is actually
			// valid JSON, prefer the live data.json over an older backup.
			if (inspection.status === "valid") {
				const settings = normalizeLoadedSettings(inspection.data);
				this.host.setSettings(settings);
				this.lastPersistedSettings = deepClone(settings);
				this.corruptDataOnDisk = false;
				await this.syncBackupWithDiskData(
					storage,
					inspection.data,
					"sync settings backup on load",
				);
				return;
			}

			const backup = await readValidBackup(storage);

			if (inspection.status === "unreadable") {
				// data.json could not be read due to an I/O error; do not overwrite it
				// with either defaults or an older backup.
				this.corruptDataOnDisk = true;
				this.lastPersistedSettings = null;
				this.host.setSettings(normalizeLoadedSettings(backup));

				const notice = backup
					? `QuickAdd: Could not read data.json. Loaded ${SETTINGS_BACKUP_FILE} in memory without overwriting data.json.`
					: "QuickAdd: Could not read data.json and no valid backup was found. Settings will not be overwritten so your file stays intact.";
				if (loadError) {
					console.error(notice, loadError);
				} else {
					console.error(notice);
				}
				this.host.notify?.(notice, RECOVERY_NOTICE_TIMEOUT_MS);
				return;
			}

			if (backup) {
				const settings = normalizeLoadedSettings(backup);
				this.host.setSettings(settings);
				this.lastPersistedSettings = deepClone(settings);
				this.corruptDataOnDisk = false;

				// Repair data.json from the valid backup without touching data.json.bak
				// first, so a crash mid-repair still leaves the backup intact.
				try {
					await this.host.saveData(settings);
				} catch (err) {
					console.error(
						"[QuickAdd] Recovered settings from backup in memory, but could not repair data.json:",
						err,
					);
				}

				const reason =
					inspection.status === "missing"
						? "was missing"
						: "could not be parsed";
				const notice = `QuickAdd: data.json ${reason} and was automatically recovered from ${SETTINGS_BACKUP_FILE}.`;
				console.warn(notice);
				this.host.notify?.(notice, RECOVERY_NOTICE_TIMEOUT_MS);
				return;
			}

			if (inspection.status === "corrupt") {
				this.corruptDataOnDisk = true;
				this.lastPersistedSettings = null;
				this.host.setSettings(normalizeLoadedSettings(null));

				const notice =
					"QuickAdd: Could not parse data.json and no valid backup was found. Settings will not be overwritten so your file stays intact for recovery.";
				if (loadError) {
					console.error(notice, loadError);
				} else {
					console.error(notice);
				}
				this.host.notify?.(notice, RECOVERY_NOTICE_TIMEOUT_MS);
				return;
			}

			// Truly missing (fresh install) or empty file with no backup.
			const settings = normalizeLoadedSettings(null);
			this.host.setSettings(settings);
			this.lastPersistedSettings = deepClone(settings);
			this.corruptDataOnDisk = false;
		};

		await this.queuePersistRun(run);
	}

	/** The settingsStore subscriber: take the new settings and schedule their write. */
	onStoreChange(settings: QuickAddSettings): void {
		this.host.setSettings(settings);
		if (!this.suppressSettingsSave && !this.corruptDataOnDisk) {
			this.requestSave();
		}
	}

	/**
	 * Start the pending debounced settings write now. Returns the queued
	 * settings work, or null when there is none to wait for.
	 */
	flushPendingSave(): Promise<void> | null {
		this.requestSave.run();
		return this.persistChain;
	}

	/**
	 * Start the pending write on unload, and leave the settings work still
	 * running for the next instance's load to wait for. A failed write is
	 * reported where it started, and the next instance loads what is on disk.
	 */
	flushOnUnload(): void {
		unloadSaveSlot[UNLOAD_SAVE] = this.flushPendingSave()?.catch(() => undefined);
	}

	/** Immediate, awaitable write (migrations rely on this). */
	async saveNow(): Promise<void> {
		// Supersede any pending debounced write so the same settings aren't
		// redundantly rewritten after.
		this.requestSave.cancel();
		await this.persistSettings();
	}

	private queuePersistRun(run: () => Promise<void>): Promise<void> {
		const chain: Promise<void> = (this.persistChain ?? Promise.resolve())
			.then(run, run)
			.finally(() => {
				if (this.persistChain === chain) this.persistChain = null;
			});
		this.persistChain = chain;
		return chain;
	}

	/**
	 * Whole-file settings write with a disk-aware merge. If `data.json` changed
	 * since `lastPersistedSettings` (another device/sync, hand edit, …), local
	 * mutations are three-way-merged onto the on-disk value instead of replacing
	 * the file with a stale in-memory snapshot.
	 *
	 * Obsidian's `loadData` / `saveData` expose no compare-and-swap, file lock, or
	 * version token, so a TOCTOU window remains between the final re-read below
	 * and `saveData`. We narrow that window with a last-look revalidation; we
	 * cannot close it with the public Plugin API alone.
	 */
	private persistSettings(): Promise<void> {
		const run = async () => {
			if (this.corruptDataOnDisk) {
				console.warn(
					"[QuickAdd] Skipping settings save because data.json could not be parsed on load and no valid backup was found. Repair or remove data.json to resume saving.",
				);
				return;
			}

			const base = this.lastPersistedSettings;

			const readDisk = async (): Promise<QuickAddSettings | null> => {
				if (!base) return null;
				const raw = await this.host.loadData();
				// A missing or temporarily unparseable file (Obsidian returns null)
				// must not be normalized into empty defaults, or the 3-way merge
				// would treat every choice as deleted on disk. I/O rejections bubble
				// up so we abort instead of overwriting potentially newer disk data.
				if (!isSettingsObject(raw)) return null;
				return normalizeLoadedSettings(raw);
			};

			let disk = await readDisk();

			const buildPlan = (diskSnapshot: QuickAddSettings | null) => {
				// Capture local AFTER the disk read so updates that landed while
				// loadData() was in flight are included, then fold any further
				// live-store drift onto that plan.
				const local = deepClone(this.host.getSettings());
				return reconcileSettingsPersistPlan({
					base,
					disk: diskSnapshot,
					local,
					currentStore: this.host.getSettings(),
				});
			};

			const applyStoreReplace = (
				plan: ReturnType<typeof reconcileSettingsPersistPlan<QuickAddSettings>>,
			) => {
				if (
					plan.shouldReplaceStore &&
					settingsValuesEqual(this.host.getSettings(), plan.local)
				) {
					this.publishSettingsFromDisk(plan.toWrite);
				}
			};

			let plan = buildPlan(disk);

			if (plan.didMerge) {
				log.logMessage(
					"[Settings] data.json changed on disk since the last QuickAdd write; merged in-memory changes with on-disk settings before saving.",
				);
			}

			applyStoreReplace(plan);

			// Last-look disk revalidation before saveData. Still racy without CAS
			// (see method doc); this only shrinks the window after the first merge.
			if (base) {
				const freshDisk = await readDisk();
				if (
					freshDisk &&
					(!disk || !settingsValuesEqual(freshDisk, disk))
				) {
					log.logMessage(
						"[Settings] data.json changed again before save; re-merging with the fresher on-disk snapshot.",
					);
					disk = freshDisk;
					plan = buildPlan(disk);
					applyStoreReplace(plan);
				}
			}

			// Fold any last-moment store drift onto the planned write, using the
			// plan's local snapshot as the 3-way base so disk-only fields survive.
			const storeAtFinalMerge = deepClone(this.host.getSettings());
			let toWrite = plan.toWrite;
			if (!settingsValuesEqual(storeAtFinalMerge, plan.local)) {
				toWrite = threeWayMergeSettings(
					plan.local,
					storeAtFinalMerge,
					plan.toWrite,
				);
			}

			// Keep the live store aligned with what we persist, or disk-only fields
			// missing from it would read as a local deletion on the next save.
			if (
				shouldApplyPersistedWriteToStore(
					toWrite,
					this.host.getSettings(),
					storeAtFinalMerge,
				)
			) {
				this.publishSettingsFromDisk(toWrite);
			}

			const storage = this.host.getFileStorage?.() ?? null;
			if (storage) {
				const serialized = JSON.stringify(toWrite, null, 2);
				await writeBackupAtomically(storage, serialized);
			}

			await this.host.saveData(toWrite);
			this.lastPersistedSettings = deepClone(toWrite);
		};

		return this.queuePersistRun(run);
	}

	/**
	 * Obsidian calls this when `data.json` is newer than QuickAdd's last write:
	 * Sync or another sync tool delivered it, another instance on the same
	 * vault wrote it, or someone edited it by hand. Apply it now instead of at
	 * the next reload. Edits made here and not yet saved (the debounced save)
	 * are three-way merged on top, the same way a save merges. Queued
	 * with the saves so the two never interleave.
	 */
	async onExternalSettingsChange(): Promise<void> {
		const run = async () => {
			let loadedData: unknown;
			try {
				loadedData = await this.host.loadData();
			} catch (err) {
				// A sync client can leave a half-written file behind; the next
				// complete write triggers this again.
				log.logWarning(`QuickAdd could not read its changed settings: ${String(err)}`);
				return;
			}
			// A missing or unparseable file is not a request to reset every setting.
			if (!isSettingsObject(loadedData)) return;
			// The next instance reads the file itself. A save that unload flushed
			// is queued behind this run and merges with disk on its own.
			if (this.host.isUnloaded()) return;

			const storage = this.host.getFileStorage?.() ?? null;

			if (this.corruptDataOnDisk) {
				this.corruptDataOnDisk = false;
				const disk = normalizeLoadedSettings(loadedData);
				this.lastPersistedSettings = deepClone(disk);
				this.publishSettingsFromDisk(disk);
				this.requestSave.cancel();
				await this.syncBackupWithDiskData(
					storage,
					loadedData,
					"refresh settings backup after external repair",
				);
				log.logMessage(
					"[Settings] Reloaded settings after data.json was repaired externally.",
				);
				return;
			}

			const base = this.lastPersistedSettings;
			const disk = normalizeLoadedSettings(loadedData);
			if (base && settingsValuesEqual(disk, base)) return;

			const merged = base
				? threeWayMergeSettings(base, deepClone(this.host.getSettings()), disk)
				: disk;
			this.lastPersistedSettings = deepClone(disk);
			if (!settingsValuesEqual(merged, this.host.getSettings())) {
				this.publishSettingsFromDisk(merged);
			}
			if (settingsValuesEqual(merged, disk)) {
				// Everything this instance holds is on disk already.
				this.requestSave.cancel();
			} else {
				// Local edits were merged in; they still need writing.
				this.requestSave();
			}
			await this.syncBackupWithDiskData(
				storage,
				loadedData,
				"refresh settings backup after external change",
			);
			log.logMessage("[Settings] Applied settings that changed outside this Obsidian instance.");
		};

		await this.queuePersistRun(run);
	}

	/**
	 * Ensure `data.json.bak` matches the valid `data.json` just accepted from disk.
	 * Skips writing when the backup already holds equivalent data; otherwise writes
	 * atomically so Sync or hand edits cannot leave a stale backup that rolls back
	 * newer settings on a future corrupt load.
	 */
	private async syncBackupWithDiskData(
		storage: SettingsFileStorage | null,
		diskData: Record<string, unknown>,
		context: string,
	): Promise<void> {
		if (!storage || !(await safeExists(storage, storage.dataPath))) {
			return;
		}

		const serialized = JSON.stringify(diskData, null, 2);

		try {
			if (await storage.exists(storage.backupPath)) {
				const rawBackup = await storage.read(storage.backupPath);
				if (rawBackup === serialized) return;
				const parsedBackup = tryParseSettingsJson(rawBackup);
				if (parsedBackup && settingsValuesEqual(parsedBackup, diskData)) {
					return;
				}
			}
		} catch {
			// Backup could not be inspected; try refreshing it from valid data.json.
		}

		try {
			await writeBackupAtomically(storage, serialized);
		} catch (err) {
			console.warn(`[QuickAdd] Could not ${context}:`, err);
		}
	}

	/**
	 * Replace the live settings with values that came from disk, without
	 * scheduling a save of them, and tell the host when the choices changed:
	 * they may have been added, removed or renamed elsewhere.
	 */
	private publishSettingsFromDisk(next: QuickAddSettings): void {
		const previousChoices = this.host.getSettings().choices;
		this.suppressSettingsSave = true;
		try {
			settingsStore.replaceState(next);
			this.host.setSettings(next);
		} finally {
			this.suppressSettingsSave = false;
		}
		if (settingsValuesEqual(previousChoices, next.choices)) return;
		this.host.onChoicesReplacedFromDisk(previousChoices);
	}
}
