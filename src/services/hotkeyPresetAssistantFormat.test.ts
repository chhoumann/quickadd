import { describe, expect, it } from "vitest";
import { formatHotkeyChip } from "./hotkeyPresetAssistantFormat";

describe("formatHotkeyChip", () => {
	it("renders macOS modifiers as symbols with no separator, then a space, then the key", () => {
		expect(formatHotkeyChip({ modifiers: ["Mod", "Shift"], key: "A" }, true)).toBe("⌘⇧ A");
	});

	it("renders other platforms' modifiers as words joined with +", () => {
		expect(formatHotkeyChip({ modifiers: ["Mod", "Shift"], key: "A" }, false)).toBe("Ctrl+Shift+A");
	});

	it("sorts modifiers into a canonical order regardless of input order", () => {
		expect(formatHotkeyChip({ modifiers: ["Shift", "Mod"], key: "A" }, false)).toBe("Ctrl+Shift+A");
	});

	it("renders a bare key with no modifier text", () => {
		expect(formatHotkeyChip({ modifiers: [], key: "F1" }, true)).toBe("F1");
		expect(formatHotkeyChip({ modifiers: [], key: "F1" }, false)).toBe("F1");
	});

	it("renders arrow keys as symbols on both platforms", () => {
		expect(formatHotkeyChip({ modifiers: ["Alt"], key: "ArrowDown" }, true)).toBe("⌥ ↓");
		expect(formatHotkeyChip({ modifiers: ["Alt"], key: "ArrowDown" }, false)).toBe("Alt+↓");
	});

	it("renders Backspace and Delete as symbols on macOS only", () => {
		expect(formatHotkeyChip({ modifiers: [], key: "Backspace" }, true)).toBe("⌫");
		expect(formatHotkeyChip({ modifiers: [], key: "Backspace" }, false)).toBe("Backspace");
		expect(formatHotkeyChip({ modifiers: [], key: "Delete" }, true)).toBe("⌦");
	});

	it("renders Meta as Win on non-macOS, distinct from Ctrl", () => {
		expect(formatHotkeyChip({ modifiers: ["Meta"], key: "K" }, false)).toBe("Win+K");
	});
});
