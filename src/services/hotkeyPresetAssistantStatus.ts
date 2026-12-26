import type { Hotkey, Modifier } from "obsidian";
import type { HotkeyConflict, HotkeyStatus } from "../types/hotkeyPresetAssistant";

/** `HotkeyManager.bakedIds`/`bakedHotkeys`: parallel arrays, one entry per bound hotkey. */
export interface BakedHotkeys {
	bakedIds: string[];
	bakedHotkeys: { modifiers: string; key: string }[];
}

const MODIFIER_ORDER: Modifier[] = ["Mod", "Ctrl", "Alt", "Shift", "Meta"];

/** Baked modifiers are a comma-joined string; `recommended` modifiers are already an array. */
export function splitModifiers(modifiers: string): Modifier[] {
	if (!modifiers) return [];
	return modifiers
		.split(",")
		.map((modifier) => modifier.trim())
		.filter(Boolean) as Modifier[];
}

export function sortModifiers(modifiers: readonly Modifier[]): Modifier[] {
	return [...modifiers].sort(
		(a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b),
	);
}

/** A hotkey's identity for comparison and Map keys. Modifiers must already be resolved (no literal `Mod`). */
export function hotkeyKey(modifiers: readonly Modifier[], key: string): string {
	return [...sortModifiers(modifiers), key].join("+");
}

/** Resolves `Mod` to the platform's real modifier; every other modifier passes through unchanged. */
export function resolveModifier(modifier: Modifier, isMacOS: boolean): Modifier {
	return modifier === "Mod" ? (isMacOS ? "Meta" : "Ctrl") : modifier;
}

export function resolveHotkey(hotkey: Hotkey, isMacOS: boolean): Hotkey {
	return {
		modifiers: hotkey.modifiers.map((modifier) => resolveModifier(modifier, isMacOS)),
		key: hotkey.key,
	};
}

/** Every hotkey `commandId` currently holds, from baked data (already platform-resolved). */
export function effectiveHotkeys(data: BakedHotkeys, commandId: string): Hotkey[] {
	const result: Hotkey[] = [];
	data.bakedIds.forEach((id, index) => {
		if (id !== commandId) return;
		const baked = data.bakedHotkeys[index];
		if (baked) result.push({ modifiers: splitModifiers(baked.modifiers), key: baked.key });
	});
	return result;
}

/** Reverse index: a hotkey's identity to every command id currently bound to it. */
export function buildReverseMap(data: BakedHotkeys): Map<string, Set<string>> {
	const map = new Map<string, Set<string>>();
	data.bakedIds.forEach((commandId, index) => {
		const baked = data.bakedHotkeys[index];
		if (!baked) return;
		const key = hotkeyKey(splitModifiers(baked.modifiers), baked.key);
		let holders = map.get(key);
		if (!holders) {
			holders = new Set();
			map.set(key, holders);
		}
		holders.add(commandId);
	});
	return map;
}

export interface StatusContext {
	data: BakedHotkeys;
	reverseMap: Map<string, Set<string>>;
	/** Ids a conflict is allowed to name: excludes leftovers from a since-disabled plugin. */
	knownCommandIds: ReadonlySet<string>;
	commandNameOf: (commandId: string) => string;
	isMacOS: boolean;
}

function holdersOf(ctx: StatusContext, key: string, excludeId: string): string[] {
	const holders = ctx.reverseMap.get(key);
	if (!holders) return [];
	return [...holders].filter((id) => id !== excludeId && ctx.knownCommandIds.has(id));
}

function conflictsOn(ctx: StatusContext, hotkeys: Hotkey[], ownId: string): string[] {
	const ids = new Set<string>();
	for (const hotkey of hotkeys) {
		for (const id of holdersOf(ctx, hotkeyKey(hotkey.modifiers, hotkey.key), ownId)) ids.add(id);
	}
	return [...ids];
}

function toConflicts(ctx: StatusContext, ids: string[]): HotkeyConflict[] {
	return ids.map((id) => ({ fullId: id, name: ctx.commandNameOf(id) }));
}

/**
 * The command's Status column and Individual button, from its recommended
 * hotkey (if any) and what it currently holds:
 * - No recommendation, or the recommendation is already assigned: `done`/`none`.
 * - The recommendation is free: `set`.
 * - Exactly one other command holds it: `override` ("Used"; "multi" if that
 *   command has other hotkeys too, so losing this one won't leave it bare).
 * - Several other commands hold it: `override` ("Conflict", both named).
 * - The command holds something else that conflicts with another command:
 *   `done` ("Conflict"), regardless of its recommendation.
 */
export function computeHotkeyStatus(
	ctx: StatusContext,
	commandId: string,
	recommended: Hotkey | null,
): HotkeyStatus {
	const current = effectiveHotkeys(ctx.data, commandId);

	if (!recommended) {
		if (current.length === 0) return { kind: "none", action: "none", conflicts: [] };
		const conflicting = conflictsOn(ctx, current, commandId);
		if (conflicting.length > 0) {
			return { kind: "conflict1", action: "done", conflicts: toConflicts(ctx, conflicting) };
		}
		return { kind: "custom", action: "done", conflicts: [] };
	}

	const resolvedRecommended = resolveHotkey(recommended, ctx.isMacOS);
	const recommendedKey = hotkeyKey(resolvedRecommended.modifiers, resolvedRecommended.key);
	const holdsRecommended = current.some(
		(hotkey) => hotkeyKey(hotkey.modifiers, hotkey.key) === recommendedKey,
	);

	if (holdsRecommended) {
		const conflicting = conflictsOn(ctx, current, commandId);
		if (conflicting.length > 0) {
			return { kind: "conflict1", action: "done", conflicts: toConflicts(ctx, conflicting) };
		}
		return { kind: "set", action: "done", conflicts: [] };
	}

	if (current.length > 0) {
		const conflicting = conflictsOn(ctx, current, commandId);
		if (conflicting.length > 0) {
			return { kind: "conflict1", action: "done", conflicts: toConflicts(ctx, conflicting) };
		}
		return { kind: "custom", action: "done", conflicts: [] };
	}

	const holders = holdersOf(ctx, recommendedKey, commandId);
	if (holders.length === 0) return { kind: "available", action: "set", conflicts: [] };
	if (holders.length >= 2) {
		return { kind: "conflict2", action: "override", conflicts: toConflicts(ctx, holders) };
	}
	const holderHotkeyCount = effectiveHotkeys(ctx.data, holders[0]).length;
	return {
		kind: holderHotkeyCount >= 2 ? "used-multi" : "used-single",
		action: "override",
		conflicts: toConflicts(ctx, holders),
	};
}
