import type { Hotkey } from "obsidian";

/** One of QuickAdd's commands, as the Hotkey Preset Assistant presents it. */
export interface HotkeyCommandDef {
	/** Group id; commands sharing a `block` render in the same table. */
	block: string;
	/** Local command id (unqualified). Used as-is when `fullId` is not set. */
	id: string;
	/** Display name for the Command column. */
	name: string;
	/** Hotkey this plugin recommends, or null to leave it out of "Apply recommended". */
	recommended: Hotkey | null;
	/** Full command id, for a command this plugin does not own. Defaults to `${PLUGIN_ID}:${id}`. */
	fullId?: string;
}

export interface HotkeyGroupDef {
	block: string;
	heading: string;
	defaultOpen: boolean;
	commands: HotkeyCommandDef[];
}

/**
 * A hotkey a command lost because applying a recommended hotkey took it away.
 * `hotkey` is recorded in baked form (e.g. `Meta`, never the literal `Mod`),
 * so it can be handed straight back to `HotkeyManager.setHotkeys`.
 */
export interface DisplacedCommand {
	fullId: string;
	commandName: string;
	hotkey: Hotkey;
	byCommandId: string;
	byCommandName: string;
}

export type HotkeyAction = "set" | "override" | "done" | "none";

export interface HotkeyConflict {
	fullId: string;
	name: string;
}

export type HotkeyStatusKind =
	| "set"
	| "custom"
	| "available"
	| "used-multi"
	| "used-single"
	| "conflict1"
	| "conflict2"
	| "none";

export interface HotkeyStatus {
	kind: HotkeyStatusKind;
	action: HotkeyAction;
	conflicts: HotkeyConflict[];
}
