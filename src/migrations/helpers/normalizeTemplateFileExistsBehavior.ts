import type { TemplateFileExistsBehavior } from "src/template/fileExistsPolicy";
import { mapLegacyFileExistsModeToId } from "src/template/fileExistsPolicy";

type LegacyTemplateChoice = {
	type?: string;
	incrementFileName?: boolean;
	setFileExistsBehavior?: boolean;
	fileExistsMode?: unknown;
	fileExistsBehavior?: TemplateFileExistsBehavior;
	openFile?: boolean;
};

/**
 * 2.33 and 2.34 store the keep mode `leaveUnchanged`, which opened the kept
 * note only when Open was on. It splits into the two keep modes with the same
 * behavior. Runs on every load and import, not as a one-time migration: a
 * device still on one of those versions keeps writing the old id into synced
 * settings and exported packages.
 */
export function retireLeaveUnchangedKeepMode(choice: LegacyTemplateChoice): void {
	const behavior = choice.fileExistsBehavior;
	if (behavior?.kind !== "apply" || (behavior.mode as string) !== "leaveUnchanged") return;
	choice.fileExistsBehavior = {
		kind: "apply",
		mode: choice.openFile ? "doNothing" : "leaveClosed",
	};
}

function migrateFileExistsBehavior(
	choice: LegacyTemplateChoice,
): TemplateFileExistsBehavior {
	if (choice.fileExistsBehavior) {
		return choice.fileExistsBehavior;
	}

	if (choice.setFileExistsBehavior) {
		return {
			kind: "apply",
			mode: mapLegacyFileExistsModeToId(choice.fileExistsMode) ?? "increment",
		};
	}

	if (choice.incrementFileName) {
		return { kind: "apply", mode: "increment" };
	}

	return { kind: "prompt" };
}

export function normalizeTemplateChoice(choice: LegacyTemplateChoice): void {
	retireLeaveUnchangedKeepMode(choice);
	choice.fileExistsBehavior = migrateFileExistsBehavior(choice);
	delete choice.incrementFileName;
	delete choice.setFileExistsBehavior;
	delete choice.fileExistsMode;
}
