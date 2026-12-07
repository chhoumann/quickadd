import { describe, expect, it } from "vitest";
import { normalizeLoadedSettings } from "../../plugin/settingsPersistence";
import { normalizeImportedChoice } from "../../services/packageChoiceImport";
import type IChoice from "../../types/choices/IChoice";

function template(mode: string, openFile: boolean) {
	return {
		id: `template-${mode}-${openFile}`,
		name: "Daily",
		type: "Template",
		openFile,
		fileExistsBehavior: { kind: "apply", mode },
	};
}

const loadedBehaviors = (choices: unknown[], migrations = {}) =>
	normalizeLoadedSettings({ choices, migrations }).choices.map(
		(choice) => (choice as unknown as { fileExistsBehavior: unknown }).fileExistsBehavior,
	);

describe("the retired leaveUnchanged keep mode", () => {
	it.each([
		{ openFile: true, mode: "doNothing" },
		{ openFile: false, mode: "leaveClosed" },
	])("loads with Open=$openFile as $mode, which opens the kept note the same way", ({ openFile, mode }) => {
		expect(loadedBehaviors([template("leaveUnchanged", openFile)])).toEqual([{ kind: "apply", mode }]);
	});

	// A device still on 2.33 or 2.34 writes the old id into synced settings
	// long after this device first loaded them.
	it("is mapped on every load, however many migrations have already run", () => {
		const migrations = { consolidateFileExistsBehavior: true, pinAiModelRefs: true };
		expect(loadedBehaviors([template("leaveUnchanged", false)], migrations)).toEqual([
			{ kind: "apply", mode: "leaveClosed" },
		]);
	});

	it("is mapped inside a folder and a macro's Choice step", () => {
		const nested = template("leaveUnchanged", false);
		const folder = { id: "folder", name: "Folder", type: "Multi", choices: [nested] };
		const step = template("leaveUnchanged", true);
		const macro = {
			id: "macro",
			name: "Macro",
			type: "Macro",
			macro: { id: "m", name: "Macro", commands: [{ id: "c", name: "Daily", type: "NestedChoice", choice: step }] },
		};

		normalizeLoadedSettings({ choices: [folder, macro], migrations: {} });

		expect(nested.fileExistsBehavior).toEqual({ kind: "apply", mode: "leaveClosed" });
		expect(step.fileExistsBehavior).toEqual({ kind: "apply", mode: "doNothing" });
	});

	it("leaves the current keep modes alone", () => {
		expect(loadedBehaviors([template("leaveClosed", true), template("doNothing", false)])).toEqual([
			{ kind: "apply", mode: "leaveClosed" },
			{ kind: "apply", mode: "doNothing" },
		]);
	});

	it("is mapped in an imported package", () => {
		const choice = template("leaveUnchanged", true) as unknown as IChoice;
		normalizeImportedChoice(choice);
		expect((choice as unknown as { fileExistsBehavior: unknown }).fileExistsBehavior).toEqual({ kind: "apply", mode: "doNothing" });
	});
});
