import type { App, Hotkey } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { applyHotkey, restoreDisplacedHotkey, saveHotkeys } from "./hotkeyPresetAssistantActions";

/** A minimal, in-memory stand-in for `app.hotkeyManager`, keyed by command id. */
function createFakeHotkeyManager(initial: Record<string, Hotkey[]>) {
	const entries = new Map(Object.entries(initial).map(([id, hotkeys]) => [id, [...hotkeys]]));
	const manager = {
		bake: vi.fn(),
		save: vi.fn(),
		setHotkeys: vi.fn((commandId: string, hotkeys: Hotkey[]) => {
			entries.set(commandId, [...hotkeys]);
		}),
		get bakedIds(): string[] {
			return [...entries.entries()].flatMap(([id, hotkeys]) => hotkeys.map(() => id));
		},
		get bakedHotkeys(): { modifiers: string; key: string }[] {
			return [...entries.values()].flatMap((hotkeys) =>
				hotkeys.map((hotkey) => ({ modifiers: hotkey.modifiers.join(","), key: hotkey.key })),
			);
		},
	};
	return { manager, hotkeysOf: (id: string) => entries.get(id) ?? [] };
}

function fakeApp(initial: Record<string, Hotkey[]>) {
	const { manager, hotkeysOf } = createFakeHotkeyManager(initial);
	return { app: { hotkeyManager: manager } as unknown as App, manager, hotkeysOf };
}

describe("applyHotkey", () => {
	it("assigns the hotkey outright when there is nothing to take it from", () => {
		const { app, hotkeysOf } = fakeApp({ mine: [] });
		const result = applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, []);
		expect(hotkeysOf("mine")).toEqual([{ modifiers: ["Ctrl"], key: "K" }]);
		expect(result.displaced).toEqual([]);
	});

	it("appends to, rather than replaces, the command's existing hotkeys", () => {
		const { app, hotkeysOf } = fakeApp({ mine: [{ modifiers: ["Alt"], key: "Z" }] });
		applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, []);
		expect(hotkeysOf("mine")).toEqual([
			{ modifiers: ["Alt"], key: "Z" },
			{ modifiers: ["Ctrl"], key: "K" },
		]);
	});

	it("reports a conflicting command as displaced when taking its only hotkey leaves it with none", () => {
		const { app, hotkeysOf } = fakeApp({
			mine: [],
			other: [{ modifiers: ["Ctrl"], key: "K" }],
		});
		const result = applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, ["other"]);
		expect(hotkeysOf("other")).toEqual([]);
		expect(hotkeysOf("mine")).toEqual([{ modifiers: ["Ctrl"], key: "K" }]);
		expect(result.displaced).toEqual([{ fullId: "other", hotkey: { modifiers: ["Ctrl"], key: "K" } }]);
	});

	it("does not report a conflicting command as displaced when it keeps another hotkey", () => {
		const { app, hotkeysOf } = fakeApp({
			mine: [],
			other: [
				{ modifiers: ["Ctrl"], key: "K" },
				{ modifiers: ["Ctrl"], key: "L" },
			],
		});
		const result = applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, ["other"]);
		expect(hotkeysOf("other")).toEqual([{ modifiers: ["Ctrl"], key: "L" }]);
		expect(result.displaced).toEqual([]);
	});

	it("judges each conflicting command independently", () => {
		const { app, hotkeysOf } = fakeApp({
			mine: [],
			soleHolder: [{ modifiers: ["Ctrl"], key: "K" }],
			multiHolder: [
				{ modifiers: ["Ctrl"], key: "K" },
				{ modifiers: ["Ctrl"], key: "M" },
			],
		});
		const result = applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, ["soleHolder", "multiHolder"]);
		expect(hotkeysOf("soleHolder")).toEqual([]);
		expect(hotkeysOf("multiHolder")).toEqual([{ modifiers: ["Ctrl"], key: "M" }]);
		expect(result.displaced).toEqual([{ fullId: "soleHolder", hotkey: { modifiers: ["Ctrl"], key: "K" } }]);
	});

	it("records the displaced hotkey in baked (resolved) form, not the literal recommendation", () => {
		const { app } = fakeApp({ mine: [], other: [{ modifiers: ["Meta"], key: "K" }] });
		const result = applyHotkey(app, "mine", { modifiers: ["Mod"], key: "K" }, ["other"]);
		expect(result.displaced).toEqual([{ fullId: "other", hotkey: { modifiers: ["Meta"], key: "K" } }]);
	});

	it("does nothing and reports no displacement when the hotkey manager is unavailable", () => {
		const app = { hotkeyManager: undefined } as unknown as App;
		expect(applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, ["other"]).displaced).toEqual([]);
	});

	it("never calls save itself: Apply recommended batches several calls before saving once", () => {
		const { app, manager } = fakeApp({ mine: [], other: [{ modifiers: ["Ctrl"], key: "K" }] });
		applyHotkey(app, "mine", { modifiers: ["Ctrl"], key: "K" }, ["other"]);
		expect(manager.save).not.toHaveBeenCalled();
	});
});

describe("restoreDisplacedHotkey", () => {
	it("puts the hotkey back on the original command and takes it off the one holding it now", () => {
		const { app, hotkeysOf } = fakeApp({
			original: [],
			holder: [{ modifiers: ["Ctrl"], key: "K" }],
		});
		restoreDisplacedHotkey(app, {
			fullId: "original",
			hotkey: { modifiers: ["Ctrl"], key: "K" },
			byCommandFullId: "holder",
		});
		expect(hotkeysOf("holder")).toEqual([]);
		expect(hotkeysOf("original")).toEqual([{ modifiers: ["Ctrl"], key: "K" }]);
	});

	it("leaves the holder's other hotkeys alone", () => {
		const { app, hotkeysOf } = fakeApp({
			original: [],
			holder: [
				{ modifiers: ["Ctrl"], key: "K" },
				{ modifiers: ["Ctrl"], key: "L" },
			],
		});
		restoreDisplacedHotkey(app, {
			fullId: "original",
			hotkey: { modifiers: ["Ctrl"], key: "K" },
			byCommandFullId: "holder",
		});
		expect(hotkeysOf("holder")).toEqual([{ modifiers: ["Ctrl"], key: "L" }]);
	});
});

describe("saveHotkeys", () => {
	it("persists through the hotkey manager's own save", () => {
		const { app, manager } = fakeApp({});
		saveHotkeys(app);
		expect(manager.save).toHaveBeenCalledOnce();
	});

	it("does nothing when the hotkey manager is unavailable", () => {
		expect(() => saveHotkeys({ hotkeyManager: undefined } as unknown as App)).not.toThrow();
	});
});
