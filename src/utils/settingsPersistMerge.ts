import { deepClone } from "./deepClone";
import { isPlainObject } from "./isRecord";

/**
 * What data.json holds for settings once they are saved: JSON that shares
 * nothing with them. A moment a user script keeps in its own is a string there.
 */
export function savedForm<T extends object>(settings: T): T {
	return JSON.parse(JSON.stringify(settings)) as T;
}

/**
 * Whether two settings values save as the same JSON. Key order does not matter;
 * array order does. Used to decide which side of a 3-way merge "changed", so a
 * moment in the live settings equals the ISO string on disk. `key` is where the
 * values are saved, which a class's toJSON is given.
 */
export function settingsValuesEqual(a: unknown, b: unknown, key = ""): boolean {
	if (Object.is(a, b)) return true;
	const [jsonA, jsonB] = [a, b].map((value) => JSON.stringify({ [key]: value }));
	if (jsonA === jsonB) return true;
	// Another key order leaves the length as it is, so most changes show in it.
	return jsonA.length === jsonB.length && jsonEqual(JSON.parse(jsonA), JSON.parse(jsonB));
}

function jsonEqual(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));
	}
	if (!isPlainObject(a) || !isPlainObject(b)) return a === b;

	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && jsonEqual(a[key], b[key]))
	);
}

/**
 * `next`, except that each part of `live` that saves the same stays the object
 * it is. Settings read from disk are plain JSON, so without this a sync would
 * take the methods off every moment and class instance a user script holds.
 */
export function keepLiveValues<T>(live: T, next: T, key?: string): T {
	if (settingsValuesEqual(live, next, key)) return live;
	if (Array.isArray(live) && Array.isArray(next)) {
		return next.map((item, index) =>
			keepLiveValues(liveItem(live, item, index), item, String(index))) as T;
	}
	if (isPlainObject(live) && isPlainObject(next)) {
		const own = new Map(Object.entries(live));
		return Object.fromEntries(
			Object.entries(next).map(([name, child]) => [name, keepLiveValues(own.get(name), child, name)]),
		) as T;
	}
	return next;
}

/** What `item` was in `live`: the choice or macro step with its id, or else the item in its place. */
function liveItem(live: unknown[], item: unknown, index: number): unknown {
	const idOf = (value: unknown) => (isPlainObject(value) ? value.id : undefined);
	const isSame = (other: unknown) => idOf(other) === idOf(item);
	return isSame(live[index]) ? live[index] : live.find(isSame);
}

/** Provider-shaped entries carry a `models` list (see `AIProvider`). */
function isProviderLike(value: unknown): value is Record<string, unknown> {
	return (
		isPlainObject(value) &&
		typeof value.name === "string" &&
		Array.isArray(value.models)
	);
}

/**
 * Model-shaped entries look like `Model`: a name, and a numeric maxTokens when
 * the context window is known. Choices also have `name`, but carry an `id` and
 * must not be merged by display name during conflict saves.
 */
function isModelLike(value: unknown): value is Record<string, unknown> {
	return (
		isPlainObject(value) &&
		typeof value.name === "string" &&
		(value.maxTokens === undefined || typeof value.maxTokens === "number") &&
		value.id === undefined &&
		!Array.isArray(value.models)
	);
}

function providerMergeKey(provider: Record<string, unknown>): string {
	if (typeof provider.id === "string" && provider.id.trim().length > 0) {
		return `id:${provider.id.trim().toLowerCase()}`;
	}
	const name = String(provider.name ?? "")
		.trim()
		.toLowerCase();
	const endpoint = String(provider.endpoint ?? "")
		.trim()
		.toLowerCase()
		.replace(/\/+$/, "");
	return `name:${name}\u0000${endpoint}`;
}

/** Choices (and a folder's children) carry a unique `id`. */
function hasChoiceId(value: unknown): value is Record<string, unknown> {
	return isPlainObject(value) && typeof value.id === "string" && value.id.trim().length > 0;
}

function choiceMergeKey(choice: Record<string, unknown>): string {
	return `id:${String(choice.id).trim()}`;
}

function modelMergeKey(model: Record<string, unknown>): string {
	return String(model.name ?? "")
		.trim()
		.toLowerCase();
}

function indexByKey(
	items: unknown[],
	keyOf: (item: Record<string, unknown>) => string,
): Map<string, Record<string, unknown>> {
	const map = new Map<string, Record<string, unknown>>();
	for (const item of items) {
		if (!isPlainObject(item)) continue;
		const key = keyOf(item);
		if (!key || key === "id:" || key === "name:\u0000") continue;
		if (!map.has(key)) map.set(key, item);
	}
	return map;
}

/**
 * Three-way merge of object arrays keyed by identity. Local order is preserved;
 * disk-only additions are appended. Local deletions win over disk-only edits of
 * the same key (same prefer-local conflict policy as leaf merges).
 */
function threeWayMergeKeyedArray(
	base: unknown[] | undefined,
	local: unknown[],
	disk: unknown[],
	keyOf: (item: Record<string, unknown>) => string,
	path: readonly string[],
): unknown[] {
	const baseMap = indexByKey(base ?? [], keyOf);
	const diskMap = indexByKey(disk, keyOf);
	const result: unknown[] = [];
	const seen = new Set<string>();

	for (const item of local) {
		if (!isPlainObject(item)) {
			result.push(deepClone(item));
			continue;
		}
		const key = keyOf(item);
		if (seen.has(key)) continue;
		seen.add(key);

		const baseItem = baseMap.get(key);
		const diskItem = diskMap.get(key);

		if (!diskMap.has(key)) {
			if (!baseMap.has(key) || !settingsValuesEqual(item, baseItem)) {
				// Keep local additions and local edits that conflict with disk deletion.
				result.push(deepClone(item));
			}
			// else: unchanged locally and deleted on disk → drop.
			continue;
		}

		result.push(
			threeWayMergeSettings(
				baseItem,
				item,
				diskItem,
				path,
			),
		);
	}

	for (const item of disk) {
		if (!isPlainObject(item)) continue;
		const key = keyOf(item);
		if (seen.has(key)) continue;
		seen.add(key);

		// Local keys were already marked seen. Only disk-only additions survive;
		// keys present in base but absent locally were deliberately deleted.
		if (!baseMap.has(key)) result.push(deepClone(item));
	}

	return result;
}

/**
 * Three-way merge for QuickAdd settings (and nested JSON-like values).
 *
 * - If local is unchanged from base, take disk (preserves external edits).
 * - If disk is unchanged from base, take local (preserves in-memory edits).
 * - If both changed the same plain object, recurse per key.
 * - Arrays under an `providers` path merge by `AIProvider.id` (fallback:
 *   name+endpoint); arrays under a `models` path merge by `Model.name`;
 *   arrays under a `choices` path (the root list and folders' children) merge
 *   by choice `id`. Path context matters: choice objects also have `name` and
 *   must not use model-name identity.
 * - Other irreducible array/leaf conflicts prefer local.
 *
 * A background write must not clobber newer on-disk fields it never touched.
 */
export function threeWayMergeSettings<T>(
	base: T,
	local: T,
	disk: T,
	path: readonly string[] = [],
): T {
	if (settingsValuesEqual(local, disk)) return deepClone(local);
	if (settingsValuesEqual(local, base)) return deepClone(disk);
	if (settingsValuesEqual(disk, base)) return deepClone(local);

	if (isPlainObject(base) && isPlainObject(local) && isPlainObject(disk)) {
		const keys = new Set([
			...Object.keys(base),
			...Object.keys(local),
			...Object.keys(disk),
		]);
		const merged: Record<string, unknown> = {};
		for (const key of keys) {
			merged[key] = threeWayMergeSettings(
				base[key],
				local[key],
				disk[key],
				[...path, key],
			);
		}
		return merged as T;
	}

	const baseArr = Array.isArray(base) ? base : undefined;
	const localArr = Array.isArray(local) ? local : undefined;
	const diskArr = Array.isArray(disk) ? disk : undefined;

	if (localArr && diskArr) {
		const leaf = path[path.length - 1];
		const sample = [...localArr, ...diskArr, ...(baseArr ?? [])];
		// Keyed merges are path-gated. Shape checks alone are not enough:
		// choices also have `name`, and two can share one, so they merge by id.
		const keyOf = leaf === "providers" && sample.every(isProviderLike)
			? providerMergeKey
			: leaf === "models" && sample.every(isModelLike)
				? modelMergeKey
				: leaf === "choices" && sample.every(hasChoiceId)
					? choiceMergeKey
					: undefined;
		if (keyOf) {
			return threeWayMergeKeyedArray(baseArr, localArr, diskArr, keyOf, path) as T;
		}
	}

	// Other arrays and primitives: both sides diverged — keep the in-memory edit.
	return deepClone(local);
}

/**
 * Decide what to write for a whole-file settings save.
 *
 * `base` is the last snapshot QuickAdd successfully loaded or wrote. When the
 * on-disk file still matches that snapshot, the in-memory `local` value is
 * written as-is. When disk has moved on (sync / external edit), local changes
 * are three-way-merged onto disk so untouched fields are not clobbered.
 */
export function resolveSettingsToPersist<T>(
	base: T | null | undefined,
	local: T,
	disk: T | null | undefined,
): { toWrite: T; didMerge: boolean } {
	if (base == null || disk == null || settingsValuesEqual(base, disk)) {
		return { toWrite: local, didMerge: false };
	}
	return {
		toWrite: threeWayMergeSettings(base, local, disk),
		didMerge: true,
	};
}

/**
 * Finalize a persist plan after an async disk read.
 *
 * `local` is the in-memory snapshot the disk-aware merge used. If `currentStore`
 * has moved on since that snapshot (another edit while `loadData()` was in
 * flight), fold those edits onto `toWrite` with a three-way merge that treats
 * `local` as the base, so disk-only fields in `toWrite` survive while newer
 * store fields win.
 *
 * `shouldReplaceStore` is true only when publishing `toWrite` back into the
 * store would not clobber a concurrent update still equal to `local`.
 */
export function reconcileSettingsPersistPlan<T>(options: {
	base: T | null | undefined;
	disk: T | null | undefined;
	local: T;
	currentStore: T;
}): {
	toWrite: T;
	didMerge: boolean;
	/** Local leg actually used for `toWrite` (may be `currentStore` after fold). */
	local: T;
	shouldReplaceStore: boolean;
} {
	let local = options.local;
	let { toWrite, didMerge } = resolveSettingsToPersist(
		options.base,
		local,
		options.disk,
	);

	if (!settingsValuesEqual(options.currentStore, local)) {
		toWrite = threeWayMergeSettings(
			local,
			options.currentStore,
			toWrite,
		);
		local = options.currentStore;
		didMerge = true;
	}

	const shouldReplaceStore =
		didMerge &&
		settingsValuesEqual(options.currentStore, local) &&
		!settingsValuesEqual(toWrite, options.currentStore);

	return { toWrite, didMerge, local, shouldReplaceStore };
}

/**
 * Whether the live settings store should be replaced with the value about to be
 * written to disk. True when `toWrite` differs from the store (e.g. it still
 * carries disk-only fields from a merge) and the store has not moved past the
 * snapshot used to compute that write. Skipping the replace would leave the
 * store stale so the next save treats those disk-only fields as local deletions.
 */
export function shouldApplyPersistedWriteToStore<T>(
	toWrite: T,
	currentStore: T,
	storeSnapshotUsedForMerge: T,
): boolean {
	return (
		!settingsValuesEqual(toWrite, currentStore) &&
		settingsValuesEqual(currentStore, storeSnapshotUsedForMerge)
	);
}
