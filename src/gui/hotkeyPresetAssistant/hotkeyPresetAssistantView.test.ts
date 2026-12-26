// @vitest-environment jsdom
import type { App, Hotkey } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../settings";
import { settingsStore } from "../../settingsStore";
import { deepClone } from "../../utils/deepClone";
import { renderHotkeyPresetAssistant } from "./hotkeyPresetAssistantView";

const PLUGIN_ID = "quickadd";

/** A minimal, in-memory stand-in for `app.hotkeyManager`, keyed by command id. */
function createFakeHotkeyManager(initial: Record<string, Hotkey[]> = {}) {
	const entries = new Map(Object.entries(initial).map(([id, hotkeys]) => [id, [...hotkeys]]));
	return {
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
		_hotkeysOf: (id: string) => entries.get(id) ?? [],
	};
}

function fakeApp(hotkeyManager: ReturnType<typeof createFakeHotkeyManager>, otherCommandNames: Record<string, string> = {}) {
	return {
		setting: { open: vi.fn(), openTabById: vi.fn() },
		hotkeyManager,
		commands: { commands: Object.fromEntries(Object.entries(otherCommandNames).map(([id, name]) => [id, { id, name }])) },
	} as unknown as App;
}

function runButton(container: HTMLElement, selector: string): void {
	const button = container.querySelector<HTMLButtonElement>(selector);
	if (!button) throw new Error(`No element matching ${selector}`);
	button.click();
}

describe("renderHotkeyPresetAssistant", () => {
	beforeEach(() => {
		settingsStore.replaceState(deepClone(DEFAULT_SETTINGS));
	});

	it("shows an unavailable message when the hotkey manager is missing", () => {
		const container = document.createElement("div");
		renderHotkeyPresetAssistant(container, fakeApp(undefined as unknown as ReturnType<typeof createFakeHotkeyManager>), PLUGIN_ID);
		expect(container.querySelector(".qa-hpa-unavailable")).not.toBeNull();
		expect(container.querySelector("table")).toBeNull();
	});

	it("shows every command with no current hotkey as Available (recommended) or — (not)", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager();
		renderHotkeyPresetAssistant(container, fakeApp(hm), PLUGIN_ID);

		const rows = Array.from(container.querySelectorAll("table:not(.qa-hpa-displaced) tbody tr"));
		expect(rows).toHaveLength(7);
		const statuses = rows.map((row) => row.querySelectorAll("td")[3]?.textContent);
		expect(statuses).toEqual([
			"🔵Available",
			"🔵Available",
			"🔵Available",
			"—",
			"—",
			"—",
			"—",
		]);
	});

	it("displays the Recommended Hotkey chip with Mod sorted first, not resolved to Meta before display", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager();
		renderHotkeyPresetAssistant(container, fakeApp(hm), PLUGIN_ID);

		const firstRowRecommended = container.querySelector(
			"table:not(.qa-hpa-displaced) tbody tr:first-child td:nth-child(2)",
		);
		// Mod+Shift+A: resolving Mod to Meta before formatting would sort it
		// after Shift instead ("⇧⌘"), which is what the real app's hotkeyManager
		// caught (Meta sorts last; Mod sorts first).
		expect(firstRowRecommended?.textContent).toBe("⌘⇧ A");
	});

	it("assigns the recommended hotkey on Set, saves, and re-renders as Set", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager();
		renderHotkeyPresetAssistant(container, fakeApp(hm), PLUGIN_ID);

		runButton(container, "tbody tr:first-child .qa-hpa-individual-cell button");

		expect(hm.setHotkeys).toHaveBeenCalledWith(`${PLUGIN_ID}:runQuickAdd`, [{ modifiers: ["Meta", "Shift"], key: "A" }]);
		expect(hm.save).toHaveBeenCalledOnce();
		expect(container.querySelector("tbody tr:first-child td:nth-child(4)")?.textContent).toBe("✅Set");
	});

	it("overrides a command that would be left with no hotkey, and records it as displaced", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager({ "other:plugin": [{ modifiers: ["Meta", "Shift"], key: "N" }] });
		renderHotkeyPresetAssistant(container, fakeApp(hm, { "other:plugin": "Other plugin command" }), PLUGIN_ID);

		// "New note from template" is the second row, recommended Mod+Shift+N,
		// currently held solely by "other:plugin" -> 🟡Used / Override.
		const secondRowStatus = container.querySelector("tbody tr:nth-child(2) td:nth-child(4)");
		expect(secondRowStatus?.textContent).toBe("🟡Used: Other plugin command");

		runButton(container, "tbody tr:nth-child(2) .qa-hpa-individual-cell button");

		expect(hm._hotkeysOf("other:plugin")).toEqual([]);
		expect(hm._hotkeysOf(`${PLUGIN_ID}:runTemplateFromFolder`)).toEqual([{ modifiers: ["Meta", "Shift"], key: "N" }]);

		const displaced = settingsStore.getState().hotkeyPresetAssistant.displaced;
		expect(displaced).toHaveLength(1);
		expect(displaced[0]).toMatchObject({
			fullId: "other:plugin",
			byCommandId: "runTemplateFromFolder",
		});

		// The Displaced commands table now lists it, with a Restore button.
		expect(container.querySelector(".qa-hpa-displaced td")?.textContent).toBe("Other plugin command");
	});

	it("restores a displaced hotkey and removes the record", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager({ "other:plugin": [{ modifiers: ["Meta", "Shift"], key: "N" }] });
		renderHotkeyPresetAssistant(container, fakeApp(hm, { "other:plugin": "Other plugin command" }), PLUGIN_ID);
		runButton(container, "tbody tr:nth-child(2) .qa-hpa-individual-cell button"); // Override

		const restoreButton = Array.from(container.querySelectorAll(".qa-hpa-displaced button")).find(
			(button) => button.textContent === "Restore",
		) as HTMLButtonElement;
		restoreButton.click();

		expect(hm._hotkeysOf("other:plugin")).toEqual([{ modifiers: ["Meta", "Shift"], key: "N" }]);
		expect(hm._hotkeysOf(`${PLUGIN_ID}:runTemplateFromFolder`)).toEqual([]);
		expect(settingsStore.getState().hotkeyPresetAssistant.displaced).toEqual([]);
		expect(container.querySelector(".qa-hpa-displaced td")?.textContent).toBe("No displaced commands.");
	});

	it("Apply recommended assigns every pending command in the group at once", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager();
		renderHotkeyPresetAssistant(container, fakeApp(hm), PLUGIN_ID);

		runButton(container, ".qa-hpa-apply");

		expect(hm._hotkeysOf(`${PLUGIN_ID}:runQuickAdd`)).toEqual([{ modifiers: ["Meta", "Shift"], key: "A" }]);
		expect(hm._hotkeysOf(`${PLUGIN_ID}:runTemplateFromFolder`)).toEqual([{ modifiers: ["Meta", "Shift"], key: "N" }]);
		expect(hm._hotkeysOf(`${PLUGIN_ID}:applyTemplateToActiveFile`)).toEqual([{ modifiers: ["Meta", "Alt"], key: "N" }]);
		expect(hm.save).toHaveBeenCalledOnce();
		expect(container.querySelector(".qa-hpa-apply")?.hasAttribute("disabled")).toBe(true);
	});

	it("collapses a group's table on toggle, persisting the state", () => {
		const container = document.createElement("div");
		const hm = createFakeHotkeyManager();
		renderHotkeyPresetAssistant(container, fakeApp(hm), PLUGIN_ID);

		// Two tables start visible: the command group's, and the (always-open,
		// always-rendered) Displaced commands table.
		expect(container.querySelectorAll("table")).toHaveLength(2);
		runButton(container, ".qa-hpa-toggle");
		expect(container.querySelectorAll("table")).toHaveLength(1);
		expect(settingsStore.getState().hotkeyPresetAssistant.groupOpen.quickadd).toBe(false);
	});
});
