import type { App, Hotkey } from "obsidian";
import { Platform } from "obsidian";
import { getHotkeyManager, type HotkeyManager } from "../utils/obsidianInternals";
import { hotkeyKey, resolveHotkey, splitModifiers } from "./hotkeyPresetAssistantStatus";

function hotkeysOf(hm: HotkeyManager, commandId: string): Hotkey[] {
	const ids = hm.bakedIds ?? [];
	const baked = hm.bakedHotkeys ?? [];
	const result: Hotkey[] = [];
	ids.forEach((id, index) => {
		if (id !== commandId) return;
		const hotkey = baked[index];
		if (hotkey) result.push({ modifiers: splitModifiers(hotkey.modifiers), key: hotkey.key });
	});
	return result;
}

/**
 * Removes the one hotkey on `commandId` matching `targetKey` (an already
 * platform-resolved key), returning it in baked form so a displaced record
 * never carries a literal `Mod`. No-op, returning null, if it holds no such key.
 */
function removeMatchingHotkey(
	hm: HotkeyManager,
	commandId: string,
	targetKey: string,
	isMacOS: boolean,
): Hotkey | null {
	let removed: Hotkey | null = null;
	const remaining = hotkeysOf(hm, commandId).filter((hotkey) => {
		if (removed) return true;
		if (hotkeyKey(resolveHotkey(hotkey, isMacOS).modifiers, hotkey.key) !== targetKey) return true;
		removed = hotkey;
		return false;
	});
	if (!removed) return null;
	hm.setHotkeys?.(commandId, remaining);
	return removed;
}

export interface ApplyHotkeyResult {
	displaced: { fullId: string; hotkey: Hotkey }[];
}

/**
 * Assigns `recommended` to `commandId`, first taking it away from every id in
 * `conflictingIds` (each keeps its other hotkeys). A conflicting command left
 * with none is reported as displaced, for the caller to persist. Leaves the
 * final `save()` to the caller: Apply recommended batches several calls to
 * this before saving once.
 */
export function applyHotkey(
	app: App,
	commandId: string,
	recommended: Hotkey,
	conflictingIds: readonly string[],
): ApplyHotkeyResult {
	const hm = getHotkeyManager(app);
	const displaced: { fullId: string; hotkey: Hotkey }[] = [];
	if (!hm?.setHotkeys || !hm.bake) return { displaced };

	const isMacOS = Platform.isMacOS;
	const resolvedTarget = resolveHotkey(recommended, isMacOS);
	const targetKey = hotkeyKey(resolvedTarget.modifiers, resolvedTarget.key);

	for (const otherId of conflictingIds) {
		const removed = removeMatchingHotkey(hm, otherId, targetKey, isMacOS);
		hm.bake();
		if (removed && hotkeysOf(hm, otherId).length === 0) {
			displaced.push({ fullId: otherId, hotkey: removed });
		}
	}

	// Appended alongside hotkeys read from baked data (already platform-resolved),
	// so `recommended` is resolved too: a literal `Mod` next to resolved siblings
	// in the same stored array would be an inconsistent write.
	hm.setHotkeys(commandId, [...hotkeysOf(hm, commandId), resolvedTarget]);
	hm.bake();
	return { displaced };
}

/** Puts a displaced hotkey back on its original command, taking it off the command that holds it now. */
export function restoreDisplacedHotkey(
	app: App,
	record: { fullId: string; hotkey: Hotkey; byCommandFullId: string },
): void {
	const hm = getHotkeyManager(app);
	if (!hm?.setHotkeys || !hm.bake) return;

	const isMacOS = Platform.isMacOS;
	const targetKey = hotkeyKey(resolveHotkey(record.hotkey, isMacOS).modifiers, record.hotkey.key);
	removeMatchingHotkey(hm, record.byCommandFullId, targetKey, isMacOS);
	hm.bake();
	hm.setHotkeys(record.fullId, [...hotkeysOf(hm, record.fullId), record.hotkey]);
	hm.bake();
}

/** Persists `hotkeys.json`. Called once after a batch of the functions above, never per-command. */
export function saveHotkeys(app: App): void {
	getHotkeyManager(app)?.save?.();
}
