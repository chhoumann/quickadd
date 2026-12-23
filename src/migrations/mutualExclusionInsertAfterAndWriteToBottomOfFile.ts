import { migrateEveryChoice } from "./helpers/migrateEveryChoice";
import type { Migration } from "./Migrations";

const mutualExclusionInsertAfterAndWriteToBottomOfFile: Migration = {
	description:
		"Mutual exclusion of insertAfter and writeToBottomOfFile settings. If insertAfter is enabled, writeToBottomOfFile is disabled. To support changes in settings UI.",

	migrate: async (plugin) =>
		migrateEveryChoice(plugin.settings, (choice) => {
			// `insertAfter` may be absent on legacy/imported/hand-edited choices;
			// treat a missing object as not-enabled instead of throwing.
			if (choice.type === "Capture" && choice.insertAfter?.enabled && choice.prepend) {
				choice.prepend = false;
			}
		}),
};

export default mutualExclusionInsertAfterAndWriteToBottomOfFile;
