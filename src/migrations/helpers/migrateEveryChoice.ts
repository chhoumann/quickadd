import type { QuickAddSettings } from "../../settings";
import type IChoice from "../../types/choices/IChoice";
import { settingsTreeHasUnreadableData, walkChoicesInSettings } from "../../utils/choiceTraversal";
import type { MigrationResult } from "../Migrations";

/**
 * Edits every choice in place: in folders, in macro steps, and in the `macros`
 * list later migrations still read. Stays pending while part of the tree cannot
 * be read, so a vault repaired by hand still gets the migration.
 */
export function migrateEveryChoice(
	settings: QuickAddSettings,
	edit: (choice: IChoice) => void,
): MigrationResult | void {
	const unreadable = settingsTreeHasUnreadableData(settings);
	walkChoicesInSettings(settings, edit);
	if (unreadable) return { complete: false };
}
