import type { App, DataAdapter, PluginManifest } from "obsidian";
import { normalizePath } from "obsidian";

export const SETTINGS_DATA_FILE = "data.json";
export const SETTINGS_BACKUP_FILE = "data.json.bak";
export const SETTINGS_TEMP_FILE = "data.json.tmp";

/**
 * Minimal file-level storage for QuickAdd's `data.json` and its single
 * last-known-good backup (`data.json.bak`) in the plugin directory.
 */
export interface SettingsFileStorage {
	readonly dataPath: string;
	readonly backupPath: string;
	readonly tempPath: string;
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	remove(path: string): Promise<void>;
}

export type LoadFailureInspection =
	| { status: "valid"; data: Record<string, unknown> }
	| { status: "missing" | "empty" | "corrupt" | "unreadable" };

type RequiredAdapterMethods = Pick<
	DataAdapter,
	"exists" | "read" | "write" | "rename" | "remove"
>;

function hasRequiredAdapterMethods(
	adapter: unknown,
): adapter is RequiredAdapterMethods {
	if (!adapter || typeof adapter !== "object") return false;
	const candidate = adapter as Partial<RequiredAdapterMethods>;
	return (
		typeof candidate.exists === "function" &&
		typeof candidate.read === "function" &&
		typeof candidate.write === "function" &&
		typeof candidate.rename === "function" &&
		typeof candidate.remove === "function"
	);
}

/**
 * Build a `SettingsFileStorage` backed by `app.vault.adapter` for this plugin's
 * directory, or `null` when running under a minimal test stub without an
 * adapter or plugin directory.
 */
export function createSettingsFileStorage(
	app: App | undefined,
	manifest: Partial<PluginManifest> | undefined,
): SettingsFileStorage | null {
	const adapter = app?.vault?.adapter;
	if (!hasRequiredAdapterMethods(adapter)) return null;

	const rawDir =
		manifest?.dir?.trim() ||
		(app?.vault?.configDir && manifest?.id
			? `${app.vault.configDir}/plugins/${manifest.id}`
			: "");
	if (!rawDir) return null;

	const dir = normalizePath(rawDir);
	return {
		dataPath: normalizePath(`${dir}/${SETTINGS_DATA_FILE}`),
		backupPath: normalizePath(`${dir}/${SETTINGS_BACKUP_FILE}`),
		tempPath: normalizePath(`${dir}/${SETTINGS_TEMP_FILE}`),
		exists: (path) => adapter.exists(path),
		read: (path) => adapter.read(path),
		write: (path, data) => adapter.write(path, data),
		rename: (from, to) => adapter.rename(from, to),
		remove: (path) => adapter.remove(path),
	};
}

/** True when `value` is a non-null, non-array JSON object (the shape of `data.json`). */
export function isSettingsObject(
	value: unknown,
): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse a JSON string as a settings object, returning `null` if malformed or not an object. */
export function tryParseSettingsJson(
	raw: string,
): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(raw);
		return isSettingsObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

export async function safeExists(
	storage: SettingsFileStorage,
	path: string,
): Promise<boolean> {
	try {
		return await storage.exists(path);
	} catch {
		return false;
	}
}

export async function removeQuietly(
	storage: SettingsFileStorage,
	path: string,
): Promise<void> {
	try {
		if (await storage.exists(path)) {
			await storage.remove(path);
		}
	} catch {
		// Best-effort cleanup of temp artifacts.
	}
}

/**
 * Inspect `data.json` on disk after `loadData()` returned a non-object value or
 * threw, so callers can tell a fresh install apart from a corrupt/truncated file
 * — and prefer `data.json` itself if a transient `loadData()` failure cleared.
 */
export async function inspectDataFileOnLoadFailure(
	storage: SettingsFileStorage,
): Promise<LoadFailureInspection> {
	try {
		const exists = await storage.exists(storage.dataPath);
		if (!exists) return { status: "missing" };
		const raw = await storage.read(storage.dataPath);
		if (raw.trim().length === 0) return { status: "empty" };
		const parsed = tryParseSettingsJson(raw);
		if (parsed) return { status: "valid", data: parsed };
		return { status: "corrupt" };
	} catch {
		// Distinguish an I/O error from confirmed corruption so callers never
		// overwrite a potentially valid, newer file with an older backup.
		return { status: "unreadable" };
	}
}

/**
 * Read and parse the best available backup (`data.json.bak`, or a verified
 * `data.json.tmp` left behind if backup promotion failed after removing an old
 * backup). Returns `null` when neither holds a valid settings object.
 */
export async function readValidBackup(
	storage: SettingsFileStorage,
): Promise<Record<string, unknown> | null> {
	for (const path of [storage.backupPath, storage.tempPath]) {
		try {
			if (!(await storage.exists(path))) continue;
			const raw = await storage.read(path);
			const parsed = tryParseSettingsJson(raw);
			if (parsed) return parsed;
		} catch {
			// Try the next candidate.
		}
	}
	return null;
}

async function hasValidSettingsFile(
	storage: SettingsFileStorage,
	path: string,
): Promise<boolean> {
	try {
		if (!(await storage.exists(path))) return false;
		return tryParseSettingsJson(await storage.read(path)) !== null;
	} catch {
		return false;
	}
}

async function promoteTempToBackup(
	storage: SettingsFileStorage,
	serialized: string,
): Promise<{ backupRemoved: boolean }> {
	let backupRemoved = false;

	try {
		await storage.rename(storage.tempPath, storage.backupPath);
		return { backupRemoved };
	} catch {
		// Some platforms/adapters reject rename when the destination already exists.
	}

	try {
		if (await storage.exists(storage.backupPath)) {
			await storage.remove(storage.backupPath);
			backupRemoved = true;
		}
		await storage.rename(storage.tempPath, storage.backupPath);
		return { backupRemoved };
	} catch {
		// Fall back to a direct verified write if the adapter cannot rename.
	}

	try {
		await storage.write(storage.backupPath, serialized);
		const fallbackWritten = await storage.read(storage.backupPath);
		if (fallbackWritten !== serialized) {
			throw new Error(
				"QuickAdd settings backup verification failed: fallback backup write did not match payload.",
			);
		}
	} catch (err) {
		if (err && typeof err === "object") {
			Object.assign(err, { backupRemoved });
		}
		throw err;
	}
	await removeQuietly(storage, storage.tempPath);
	return { backupRemoved };
}

/**
 * Write a verified last-known-good snapshot to `data.json.bak` before touching
 * `data.json`. Writes to `data.json.tmp` first, reads it back to confirm the
 * full payload landed, then promotes it to `data.json.bak` with cross-platform
 * fallbacks when `rename` onto an existing target is unsupported.
 */
export async function writeBackupAtomically(
	storage: SettingsFileStorage,
	serialized: string,
): Promise<void> {
	// If data.json.tmp is currently the sole valid snapshot (e.g. a previous
	// fallback promotion or startup repair failed), promote it to data.json.bak
	// before reusing data.json.tmp so a write failure cannot destroy it.
	if (
		(await hasValidSettingsFile(storage, storage.tempPath)) &&
		!(await hasValidSettingsFile(storage, storage.backupPath))
	) {
		const existingTemp = await storage.read(storage.tempPath);
		await promoteTempToBackup(storage, existingTemp);
	}

	let tempVerified = false;
	let backupRemoved = false;

	try {
		await storage.write(storage.tempPath, serialized);

		const written = await storage.read(storage.tempPath);
		if (written !== serialized) {
			throw new Error(
				"QuickAdd settings backup verification failed: temporary file contents did not match payload.",
			);
		}
		tempVerified = true;

		const result = await promoteTempToBackup(storage, serialized);
		backupRemoved = result.backupRemoved;
	} catch (err) {
		if (
			err &&
			typeof err === "object" &&
			"backupRemoved" in err &&
			(err as { backupRemoved?: boolean }).backupRemoved
		) {
			backupRemoved = true;
		}
		// If the old backup was already removed during fallback promotion, preserve
		// the verified temp file so recovery still has a complete snapshot on disk.
		if (!tempVerified || !backupRemoved) {
			await removeQuietly(storage, storage.tempPath);
		}
		throw err;
	}
}
