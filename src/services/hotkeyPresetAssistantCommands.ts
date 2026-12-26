import type { Hotkey } from "obsidian";
import { QUICK_ADD_COMMAND_LABELS } from "../commandLabels";
import type { HotkeyGroupDef } from "../types/hotkeyPresetAssistant";

function hotkey(modifiers: Hotkey["modifiers"], key: string): Hotkey {
	return { modifiers, key };
}

/**
 * QuickAdd's fixed commands, as the Hotkey Preset Assistant presents them.
 * Only the three used in everyday operation get a recommended hotkey: the
 * recovery command, the dev-only reload, and the two settings shortcuts have
 * no existing convention to mirror and aren't frequent enough to be worth
 * pushing a default into every install's bindings.
 */
export const HOTKEY_PRESET_GROUPS: HotkeyGroupDef[] = [
	{
		block: "quickadd",
		heading: "QuickAdd",
		defaultOpen: true,
		commands: [
			{
				block: "quickadd",
				id: "runQuickAdd",
				name: QUICK_ADD_COMMAND_LABELS.run,
				recommended: hotkey(["Mod", "Shift"], "A"),
			},
			{
				block: "quickadd",
				id: "runTemplateFromFolder",
				name: QUICK_ADD_COMMAND_LABELS.runTemplateFromFolder,
				recommended: hotkey(["Mod", "Shift"], "N"),
			},
			{
				block: "quickadd",
				id: "applyTemplateToActiveFile",
				name: QUICK_ADD_COMMAND_LABELS.applyTemplate,
				recommended: hotkey(["Mod", "Alt"], "N"),
			},
			{
				block: "quickadd",
				id: "resumePrompt",
				name: QUICK_ADD_COMMAND_LABELS.resumePrompt,
				recommended: null,
			},
			{
				block: "quickadd",
				id: "reloadQuickAdd",
				name: QUICK_ADD_COMMAND_LABELS.reloadDev,
				recommended: null,
			},
			{
				block: "quickadd",
				id: "openQuickAddSettings",
				name: QUICK_ADD_COMMAND_LABELS.openSettings,
				recommended: null,
			},
			{
				block: "quickadd",
				id: "openAIAssistantSettings",
				name: QUICK_ADD_COMMAND_LABELS.openAISettings,
				recommended: null,
			},
		],
	},
];

export function fullCommandId(pluginId: string, def: { id: string; fullId?: string }): string {
	return def.fullId ?? `${pluginId}:${def.id}`;
}
