import { describe, expect, it } from "vitest";
import {
	buildReverseMap,
	computeHotkeyStatus,
	effectiveHotkeys,
	hotkeyKey,
	resolveHotkey,
	resolveModifier,
	sortModifiers,
	splitModifiers,
	type BakedHotkeys,
	type StatusContext,
} from "./hotkeyPresetAssistantStatus";

describe("splitModifiers", () => {
	it("splits a comma-joined modifier string", () => {
		expect(splitModifiers("Ctrl,Shift")).toEqual(["Ctrl", "Shift"]);
	});

	it("returns an empty array for no modifiers", () => {
		expect(splitModifiers("")).toEqual([]);
	});
});

describe("sortModifiers and hotkeyKey", () => {
	it("sorts modifiers into a canonical order regardless of input order", () => {
		expect(sortModifiers(["Shift", "Mod", "Alt"])).toEqual(["Mod", "Alt", "Shift"]);
	});

	it("builds the same key for the same hotkey however its modifiers were ordered", () => {
		expect(hotkeyKey(["Shift", "Ctrl"], "K")).toBe(hotkeyKey(["Ctrl", "Shift"], "K"));
	});
});

describe("resolveModifier / resolveHotkey", () => {
	it("resolves Mod to Meta on macOS and Ctrl elsewhere", () => {
		expect(resolveModifier("Mod", true)).toBe("Meta");
		expect(resolveModifier("Mod", false)).toBe("Ctrl");
	});

	it("leaves every other modifier untouched", () => {
		expect(resolveModifier("Shift", true)).toBe("Shift");
		expect(resolveModifier("Ctrl", false)).toBe("Ctrl");
	});

	it("resolves every modifier in a hotkey, keeping the key untouched", () => {
		expect(resolveHotkey({ modifiers: ["Mod", "Shift"], key: "A" }, true)).toEqual({
			modifiers: ["Meta", "Shift"],
			key: "A",
		});
	});
});

describe("effectiveHotkeys / buildReverseMap", () => {
	const data: BakedHotkeys = {
		bakedIds: ["plugin:a", "plugin:a", "plugin:b"],
		bakedHotkeys: [
			{ modifiers: "Ctrl", key: "K" },
			{ modifiers: "Ctrl,Shift", key: "L" },
			{ modifiers: "Ctrl", key: "K" },
		],
	};

	it("collects every hotkey a command holds", () => {
		expect(effectiveHotkeys(data, "plugin:a")).toEqual([
			{ modifiers: ["Ctrl"], key: "K" },
			{ modifiers: ["Ctrl", "Shift"], key: "L" },
		]);
	});

	it("returns nothing for a command with no baked hotkeys", () => {
		expect(effectiveHotkeys(data, "plugin:unknown")).toEqual([]);
	});

	it("indexes every hotkey to the commands currently holding it", () => {
		const reverseMap = buildReverseMap(data);
		expect(reverseMap.get(hotkeyKey(["Ctrl"], "K"))).toEqual(new Set(["plugin:a", "plugin:b"]));
		expect(reverseMap.get(hotkeyKey(["Ctrl", "Shift"], "L"))).toEqual(new Set(["plugin:a"]));
	});
});

/**
 * One command per status kind `computeHotkeyStatus` can produce, plus the
 * other commands its conflicts point at and one unregistered leftover
 * ("ghost") that must never be named or counted.
 */
function buildFixture(): StatusContext {
	const entries: { id: string; modifiers: string; key: string }[] = [
		{ id: "own-set", modifiers: "Ctrl", key: "A" },
		{ id: "own-custom", modifiers: "Ctrl", key: "Y" },
		{ id: "own-conflict-recommended", modifiers: "Ctrl", key: "C" },
		{ id: "other-conflict", modifiers: "Ctrl", key: "C" },
		{ id: "own-conflict-no-recommendation", modifiers: "Ctrl", key: "D" },
		{ id: "other-conflict-d", modifiers: "Ctrl", key: "D" },
		{ id: "own-custom-no-recommendation", modifiers: "Ctrl", key: "E" },
		{ id: "other-solo", modifiers: "Ctrl", key: "F" },
		{ id: "ghost", modifiers: "Ctrl", key: "F" },
		{ id: "other-multi", modifiers: "Ctrl", key: "G" },
		{ id: "other-multi", modifiers: "Ctrl", key: "X" },
		{ id: "other-h1", modifiers: "Ctrl", key: "H" },
		{ id: "other-h2", modifiers: "Ctrl", key: "H" },
	];
	const data: BakedHotkeys = {
		bakedIds: entries.map((e) => e.id),
		bakedHotkeys: entries.map((e) => ({ modifiers: e.modifiers, key: e.key })),
	};

	const names = new Map(
		[
			"own-set",
			"own-custom",
			"own-conflict-recommended",
			"other-conflict",
			"own-conflict-no-recommendation",
			"other-conflict-d",
			"own-custom-no-recommendation",
			"own-none",
			"own-available",
			"own-used-single",
			"other-solo",
			"own-used-multi",
			"other-multi",
			"own-conflict2",
			"other-h1",
			"other-h2",
		].map((id) => [id, id.replace(/-/g, " ")]),
	);

	return {
		data,
		reverseMap: buildReverseMap(data),
		knownCommandIds: new Set(names.keys()), // excludes "ghost"
		commandNameOf: (id) => names.get(id) ?? id,
		isMacOS: false,
	};
}

describe("computeHotkeyStatus", () => {
	const ctx = buildFixture();

	it("is set when the command already holds its recommendation, with no conflict", () => {
		expect(computeHotkeyStatus(ctx, "own-set", { modifiers: ["Ctrl"], key: "A" })).toEqual({
			kind: "set",
			action: "done",
			conflicts: [],
		});
	});

	it("is custom when the command holds something other than its (unclaimed) recommendation", () => {
		expect(computeHotkeyStatus(ctx, "own-custom", { modifiers: ["Ctrl"], key: "Z" })).toEqual({
			kind: "custom",
			action: "done",
			conflicts: [],
		});
	});

	it("is a conflict when the held recommendation is shared with another command", () => {
		expect(computeHotkeyStatus(ctx, "own-conflict-recommended", { modifiers: ["Ctrl"], key: "C" })).toEqual({
			kind: "conflict1",
			action: "done",
			conflicts: [{ fullId: "other-conflict", name: "other conflict" }],
		});
	});

	it("is a conflict from a shared hotkey even with no recommendation at all", () => {
		expect(computeHotkeyStatus(ctx, "own-conflict-no-recommendation", null)).toEqual({
			kind: "conflict1",
			action: "done",
			conflicts: [{ fullId: "other-conflict-d", name: "other conflict d" }],
		});
	});

	it("is custom when there is no recommendation and the held hotkey is not shared", () => {
		expect(computeHotkeyStatus(ctx, "own-custom-no-recommendation", null)).toEqual({
			kind: "custom",
			action: "done",
			conflicts: [],
		});
	});

	it("is none when there is no recommendation and no current hotkey", () => {
		expect(computeHotkeyStatus(ctx, "own-none", null)).toEqual({
			kind: "none",
			action: "none",
			conflicts: [],
		});
	});

	it("is available when the recommendation is held by nobody", () => {
		expect(computeHotkeyStatus(ctx, "own-available", { modifiers: ["Ctrl"], key: "Q" })).toEqual({
			kind: "available",
			action: "set",
			conflicts: [],
		});
	});

	it("is used-single when the sole holder would be left with no hotkey at all, excluding an unregistered leftover", () => {
		expect(computeHotkeyStatus(ctx, "own-used-single", { modifiers: ["Ctrl"], key: "F" })).toEqual({
			kind: "used-single",
			action: "override",
			conflicts: [{ fullId: "other-solo", name: "other solo" }],
		});
	});

	it("is used-multi when the sole holder would keep another hotkey", () => {
		expect(computeHotkeyStatus(ctx, "own-used-multi", { modifiers: ["Ctrl"], key: "G" })).toEqual({
			kind: "used-multi",
			action: "override",
			conflicts: [{ fullId: "other-multi", name: "other multi" }],
		});
	});

	it("is conflict2 when the recommendation is held by more than one command", () => {
		expect(computeHotkeyStatus(ctx, "own-conflict2", { modifiers: ["Ctrl"], key: "H" })).toEqual({
			kind: "conflict2",
			action: "override",
			conflicts: [
				{ fullId: "other-h1", name: "other h1" },
				{ fullId: "other-h2", name: "other h2" },
			],
		});
	});
});

describe("computeHotkeyStatus: Mod resolution", () => {
	it("matches a literal Mod recommendation against an already-resolved current hotkey", () => {
		const data: BakedHotkeys = { bakedIds: ["mine"], bakedHotkeys: [{ modifiers: "Meta", key: "K" }] };
		const ctx: StatusContext = {
			data,
			reverseMap: buildReverseMap(data),
			knownCommandIds: new Set(["mine"]),
			commandNameOf: (id) => id,
			isMacOS: true,
		};
		expect(computeHotkeyStatus(ctx, "mine", { modifiers: ["Mod"], key: "K" }).kind).toBe("set");
	});
});
