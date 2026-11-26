import { describe, expect, it } from "vitest";
import { fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import {
	ARRIVAL,
	CHARACTERS_INPUT,
	DUNE,
	FOUNDATION,
	GAAL,
	HARI,
	JESSICA,
	PAUL,
	SCENE_FORM_VAULT,
	SCENE_INPUTS,
	WORK_INPUT,
	file,
} from "../../tests/helpers/typedInputs/sceneForm";
import { isTypedNoteListValue, isTypedNoteValue, type ChoiceInputDefinition } from "../typedInputs/types";
import { TypedInputCascadeController } from "./cascadeController";
import { buildTypedInputRequirements } from "./typedInputRequirements";

function notePath(value: unknown): string | undefined {
	return isTypedNoteValue(value) ? value.path : undefined;
}

function notePaths(value: unknown): string[] | undefined {
	return isTypedNoteListValue(value) ? value.items.map((item) => item.path) : undefined;
}

function controllerFor(inputs: readonly ChoiceInputDefinition[], initialVariables = new Map<string, unknown>()) {
	const { app } = fakeVault(SCENE_FORM_VAULT);
	return new TypedInputCascadeController(app, inputs, { initialVariables, activeFile: null });
}

describe("TypedInputCascadeController", () => {
	it("re-scopes characters when the work changes and drops picks from the old book", () => {
		const controller = controllerFor(SCENE_INPUTS);

		expect(controller.setRawValue("work", file(DUNE))).toEqual([{
			id: "characters",
			options: [file(JESSICA), file(PAUL)],
			displayOptions: ["Jessica", "Paul"],
			optionAliases: [[], []],
			hint: "",
			selectedValues: [],
			selectionChanged: false,
		}]);
		expect(controller.setRawValue("characters", [file(PAUL), file(JESSICA)])).toEqual([]);
		expect(notePaths(controller.getTypedVariables().get("characters"))).toEqual([PAUL, JESSICA]);

		const [update] = controller.setRawValue("work", file(FOUNDATION));
		expect(update).toMatchObject({
			id: "characters",
			options: [file(GAAL), file(HARI)],
			displayOptions: ["Gaal Dornick", "Hari Seldon"],
			hint: "",
			selectedValues: [],
			selectionChanged: true,
		});
		const typed = controller.getTypedVariables();
		expect(notePath(typed.get("work"))).toBe(FOUNDATION);
		expect(typed.has("characters")).toBe(false);
	});

	it("keeps picks the new options still hold", () => {
		const controller = controllerFor(SCENE_INPUTS);
		controller.setRawValue("work", file(DUNE));
		controller.setRawValue("characters", [file(PAUL)]);

		const [update] = controller.setRawValue("work", "[[Dune]]");
		expect(update).toMatchObject({ selectedValues: [file(PAUL)], selectionChanged: false });
		expect(notePaths(controller.getTypedVariables().get("characters"))).toEqual([PAUL]);
	});

	it("asks for the work first once it is cleared", () => {
		const controller = controllerFor(SCENE_INPUTS);
		controller.setRawValue("work", file(DUNE));
		controller.setRawValue("characters", [file(PAUL)]);

		expect(controller.setRawValue("work", "")).toEqual([{
			id: "characters",
			options: [],
			displayOptions: [],
			optionAliases: [],
			hint: "",
			gatedPlaceholder: "Select Work first...",
			selectedValues: [],
			selectionChanged: true,
		}]);
		expect([...controller.getTypedVariables().keys()]).toEqual([]);
	});

	it("cascades through every hop in dependency order", () => {
		const inputs: ChoiceInputDefinition[] = [
			{ id: "genre", name: "genre", label: "Genre", type: "option", source: "static", options: ["Science Fiction", "Space Opera"] },
			{
				id: "book",
				name: "book",
				label: "Book",
				type: "note",
				filters: { properties: [{ property: "type", operator: "equals", value: "work" }, { property: "genre", operator: "equals", value: "{{genre}}" }] },
			},
			{ ...CHARACTERS_INPUT, filters: { properties: [{ property: "work", operator: "equals", value: "{{book}}" }] } },
		];
		const controller = controllerFor(inputs);
		controller.setRawValue("genre", "Science Fiction");
		controller.setRawValue("book", file(DUNE));
		controller.setRawValue("characters", [file(PAUL)]);

		const updates = controller.setRawValue("genre", "Space Opera");
		expect(updates.map(({ id, options, gatedPlaceholder, selectionChanged }) => ({ id, options, gatedPlaceholder, selectionChanged }))).toEqual([
			{ id: "book", options: [file("Writing/Fiction/Hyperion/Hyperion.md")], gatedPlaceholder: undefined, selectionChanged: true },
			{ id: "characters", options: [], gatedPlaceholder: "Select Book first...", selectionChanged: true },
		]);
		expect([...controller.getTypedVariables().keys()]).toEqual(["genre"]);
	});

	it("stops at inputs that read each other instead of looping", () => {
		const inputs: ChoiceInputDefinition[] = [
			{ id: "a", name: "a", type: "note", filters: { properties: [{ property: "work", operator: "equals", value: "{{b}}" }] } },
			{ id: "b", name: "b", type: "note", filters: { properties: [{ property: "work", operator: "equals", value: "{{a}}" }] } },
		];
		const controller = controllerFor(inputs);

		const updates = controller.setRawValue("a", file(DUNE));
		expect(updates.map((update) => update.id)).toEqual(["b"]);
		expect(updates[0].options).toEqual([file(ARRIVAL), file(JESSICA), file(PAUL)]);
		expect(controller.setRawValue("b", file(PAUL)).map((update) => update.id)).toEqual(["a"]);
	});

	it("scopes edits to a work the caller supplied before the form opened", () => {
		const controller = controllerFor(SCENE_INPUTS, new Map([["work", "Dune"]]));

		expect(controller.setRawValue("characters", [file(PAUL), file(HARI)])).toEqual([]);
		const typed = controller.getTypedVariables();
		expect(typed.get("work")).toBe("Dune");
		expect(notePaths(typed.get("characters"))).toEqual([PAUL, HARI]);
	});

	it("types toggles, numbers and dates and ignores names the choice does not declare", () => {
		const controller = controllerFor([
			{ id: "draft", name: "draft", type: "toggle" },
			{ id: "words", name: "words", type: "number" },
			{ id: "due", name: "due", type: "date" },
		]);
		controller.setRawValue("draft", "true");
		controller.setRawValue("words", "1200");
		controller.setRawValue("due", "@date:2026-11-25T00:00:00.000Z");
		expect(controller.setRawValue("undeclared", "x")).toEqual([]);
		expect(Object.fromEntries(controller.getTypedVariables())).toEqual({
			draft: true,
			words: 1200,
			due: "@date:2026-11-25T00:00:00.000Z",
		});
	});
});

describe("buildTypedInputRequirements", () => {
	function build(activeFile: string | null, existingVariables = new Map<string, unknown>()) {
		const vault = fakeVault(SCENE_FORM_VAULT);
		return buildTypedInputRequirements(vault.app, SCENE_INPUTS, {
			existingVariables,
			activeFile: activeFile === null ? null : vault.file(activeFile),
		});
	}

	it.each([
		["the work note itself", DUNE],
		["a scene filed under the work", ARRIVAL],
	])("pre-fills the work when run from %s and scopes characters to it", (_label, activeFile) => {
		const { requirements, seededDefaults } = build(activeFile);
		const [work, characters, title] = requirements;

		expect(notePath(seededDefaults.get("work"))).toBe(DUNE);
		expect(work).toMatchObject({ id: "work", label: "Work", type: "file-picker", defaultValue: file(DUNE), optional: false });
		expect(characters).toMatchObject({
			id: "characters",
			type: "file-picker",
			options: [file(JESSICA), file(PAUL)],
			optional: true,
			suggesterConfig: { multiSelect: true, allowCustomInput: false },
		});
		expect(characters.hint).toBeUndefined();
		expect(title).toMatchObject({ id: "title", label: "Title", type: "text", optional: false });
	});

	it("asks for the work first when the run starts outside any book", () => {
		const { requirements, seededDefaults } = build("Templates/Scene.md");
		expect(seededDefaults.size).toBe(0);
		expect(requirements[0].defaultValue).toBeUndefined();
		expect(requirements[0].hint).toBeUndefined();
		expect(requirements[1]).toMatchObject({ options: [], gatedPlaceholder: "Select Work first..." });
	});

	it("keeps a work the caller supplied over the note the run started in", () => {
		const { requirements, seededDefaults } = build(FOUNDATION, new Map([["work", "Dune"]]));
		expect(seededDefaults.has("work")).toBe(false);
		expect(requirements[1]).toMatchObject({ options: [file(JESSICA), file(PAUL)] });
		expect(requirements[1].hint).toBeUndefined();
	});

	it("lists fields in declaration order even when a field reads a later one", () => {
		const vault = fakeVault(SCENE_FORM_VAULT);
		const { requirements } = buildTypedInputRequirements(vault.app, [CHARACTERS_INPUT, WORK_INPUT], {
			existingVariables: new Map(),
			activeFile: vault.file(DUNE),
		});
		expect(requirements.map((requirement) => requirement.id)).toEqual(["characters", "work"]);
		expect(requirements[0].options).toEqual([file(JESSICA), file(PAUL)]);
	});
});
