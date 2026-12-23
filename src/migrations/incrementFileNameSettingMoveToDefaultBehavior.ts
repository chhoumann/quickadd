import { migrateEveryChoice } from "./helpers/migrateEveryChoice";
import type { Migration } from "./Migrations";

type OldTemplateChoice = {
	incrementFileName?: boolean;
	setFileExistsBehavior?: boolean;
	fileExistsMode?: unknown;
};

const incrementFileNameSettingMoveToDefaultBehavior: Migration = {
	description:
		"'Increment file name' setting moved to 'Set default behavior if file already exists' setting",

	migrate: async (plugin) =>
		migrateEveryChoice(plugin.settings, (choice) => {
			if (choice.type !== "Template" || !("incrementFileName" in choice)) return;
			const old = choice as OldTemplateChoice;
			old.setFileExistsBehavior = true;
			old.fileExistsMode = "Increment the file name";
			delete old.incrementFileName;
		}),
};

export default incrementFileNameSettingMoveToDefaultBehavior;
