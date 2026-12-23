import type { FileOpeningSettings } from "../types/fileOpening";
import { normalizeFileOpening } from "../utils/fileOpeningDefaults";
import { isRecord } from "../utils/isRecord";
import { fileOpeningFromLegacyFields } from "./helpers/file-opening-legacy";
import { migrateEveryChoice } from "./helpers/migrateEveryChoice";
import type { Migration } from "./Migrations";

const FIELDS: (keyof FileOpeningSettings)[] = ["location", "direction", "mode", "focus"];

const backfillFileOpeningDefaults: Migration = {
	description: "Backfill missing file opening defaults for older choices",

	migrate: async (plugin) =>
		migrateEveryChoice(plugin.settings, (choice) => {
			if (choice.type !== "Template" && choice.type !== "Capture") return;
			const { fileOpening } = choice;
			if (!isRecord(fileOpening)) {
				choice.fileOpening = fileOpeningFromLegacyFields(choice) ?? normalizeFileOpening();
			} else if (FIELDS.some((field) => fileOpening[field] == null)) {
				choice.fileOpening = normalizeFileOpening(fileOpening);
			}
		}),
};

export default backfillFileOpeningDefaults;
