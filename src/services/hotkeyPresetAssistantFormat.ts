import type { Hotkey, Modifier } from "obsidian";
import { sortModifiers } from "./hotkeyPresetAssistantStatus";

const MAC_MODIFIER_SYMBOLS: Partial<Record<Modifier, string>> = {
	Mod: "⌘",
	Meta: "⌘",
	Ctrl: "⌃",
	Alt: "⌥",
	Shift: "⇧",
};

const WIN_MODIFIER_WORDS: Partial<Record<Modifier, string>> = {
	Mod: "Ctrl",
	Ctrl: "Ctrl",
	Alt: "Alt",
	Shift: "Shift",
	Meta: "Win",
};

const ARROW_KEY_SYMBOLS: Record<string, string> = {
	ArrowUp: "↑",
	ArrowDown: "↓",
	ArrowLeft: "←",
	ArrowRight: "→",
};

/** macOS additionally renders these as symbols; elsewhere they show as the raw key name. */
const MAC_KEY_SYMBOLS: Record<string, string> = {
	...ARROW_KEY_SYMBOLS,
	Backspace: "⌫",
	Delete: "⌦",
};

/** A hotkey as a short display chip, e.g. `⌘⇧ A` on macOS or `Ctrl+Shift+A` elsewhere. */
export function formatHotkeyChip(hotkey: Hotkey, isMacOS: boolean): string {
	const modifiers = sortModifiers(hotkey.modifiers);
	if (isMacOS) {
		const modifierText = modifiers.map((modifier) => MAC_MODIFIER_SYMBOLS[modifier] ?? modifier).join("");
		const keyText = MAC_KEY_SYMBOLS[hotkey.key] ?? hotkey.key;
		return modifierText ? `${modifierText} ${keyText}` : keyText;
	}
	const modifierText = modifiers.map((modifier) => WIN_MODIFIER_WORDS[modifier] ?? modifier).join("+");
	const keyText = ARROW_KEY_SYMBOLS[hotkey.key] ?? hotkey.key;
	return modifierText ? `${modifierText}+${keyText}` : keyText;
}
