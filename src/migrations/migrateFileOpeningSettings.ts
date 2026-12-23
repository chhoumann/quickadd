import { fileOpeningFromLegacyFields } from "./helpers/file-opening-legacy";
import { migrateEveryChoice } from "./helpers/migrateEveryChoice";
import type { Migration } from "./Migrations";

const migrateFileOpeningSettings: Migration = {
	description: "Migrate legacy openFileInNewTab settings to new fileOpening format",

	migrate: async (plugin) =>
		migrateEveryChoice(plugin.settings, (choice) => {
			if ((choice.type !== "Template" && choice.type !== "Capture") || choice.fileOpening) return;
			const legacy = fileOpeningFromLegacyFields(choice);
			if (legacy) choice.fileOpening = legacy;
		}),
};

export default migrateFileOpeningSettings;
