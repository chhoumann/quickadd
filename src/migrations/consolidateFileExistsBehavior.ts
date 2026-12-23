import { isTemplateChoice } from "src/types/choices/choiceGuards";
import { migrateEveryChoice } from "./helpers/migrateEveryChoice";
import { normalizeTemplateChoice } from "./helpers/normalizeTemplateFileExistsBehavior";
import type { Migration } from "./Migrations";

const consolidateFileExistsBehavior: Migration = {
	description:
		"Re-run template file collision normalization for users with older migration state",

	migrate: async (plugin) =>
		migrateEveryChoice(plugin.settings, (choice) => {
			if (isTemplateChoice(choice)) normalizeTemplateChoice(choice);
		}),
};

export default consolidateFileExistsBehavior;
