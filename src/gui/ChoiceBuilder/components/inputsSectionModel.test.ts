import { describe, expect, it } from "vitest";
import { WRITING_VAULT, fakeVault } from "../../../../tests/helpers/typedInputs/fakeVault";
import type {
	ChoiceInputDefinition,
	NoteInputDefinition,
	OptionInputDefinition,
	TextInputDefinition,
} from "../../../typedInputs/types";
import {
	convertInputType,
	noteMatchFeedback,
	validateInputName,
	variableHintsForInput,
} from "./inputsSectionModel";

const { app } = fakeVault(WRITING_VAULT);

const work: NoteInputDefinition = {
	id: "w",
	name: "work",
	type: "note",
	filters: { properties: [{ property: "type", operator: "equals", value: "work" }] },
};

const characters: NoteInputDefinition = {
	id: "c",
	name: "characters",
	type: "note",
	multi: true,
	filters: {
		properties: [
			{ property: "type", operator: "equals", value: "character" },
			{ property: "work", operator: "equals", value: "{{work}}" },
		],
	},
};

describe("noteMatchFeedback", () => {
	it("counts the notes a static filter matches", () => {
		expect(noteMatchFeedback(app, work, [work])).toEqual({ kind: "count", count: 3, label: "3 matching notes" });
	});

	it("uses the singular for one match", () => {
		const series: NoteInputDefinition = { id: "s", name: "series", type: "note", filters: { folders: ["Writing/Series"] } };
		expect(noteMatchFeedback(app, series, [series]).label).toBe("1 matching note");
	});

	it("reports an empty filter", () => {
		const none: NoteInputDefinition = { id: "n", name: "none", type: "note", filters: { tags: ["missing"] } };
		expect(noteMatchFeedback(app, none, [none])).toEqual({ kind: "empty", count: 0, label: "0 matching notes" });
	});

	it("counts a cascading filter against the first note its parent offers", () => {
		// The vault lists Foundation first; Hari is its only character.
		expect(noteMatchFeedback(app, characters, [work, characters])).toEqual({
			kind: "dynamic",
			count: 1,
			label: "Dynamic · e.g. 1 matching note",
			sample: "work = Foundation",
		});
	});

	it("follows a chain of note inputs to its root", () => {
		const scene: NoteInputDefinition = {
			id: "x",
			name: "scene",
			type: "note",
			filters: { folders: ["Writing/Scenes"], properties: [{ property: "pov", operator: "equals", value: "{{characters}}" }] },
		};
		const dune: NoteInputDefinition = { ...work, filters: { folders: ["Writing/Fiction/Dune"], properties: [{ property: "type", operator: "equals", value: "work" }] } };
		// Dune → its first character, Paul → both scenes have Paul as pov.
		expect(noteMatchFeedback(app, scene, [dune, characters, scene])).toMatchObject({
			kind: "dynamic",
			count: 2,
			sample: "work = Dune, characters = Paul",
		});
	});

	it("names the inputs it waits on when no sample answer exists", () => {
		const genre: TextInputDefinition = { id: "g", name: "genre", type: "text" };
		const book: NoteInputDefinition = {
			id: "b",
			name: "book",
			type: "note",
			filters: { properties: [{ property: "genre", operator: "equals", value: "{{genre}}" }] },
		};
		expect(noteMatchFeedback(app, book, [genre, book])).toEqual({ kind: "dynamic", label: "Dynamic (uses genre)" });
	});

	it("ignores a property row whose property is not filled in yet", () => {
		const draft: NoteInputDefinition = {
			...work,
			filters: { properties: [...(work.filters?.properties ?? []), { property: "", operator: "equals", value: "{{other}}" }] },
		};
		expect(noteMatchFeedback(app, draft, [draft]).label).toBe("3 matching notes");
	});
});

describe("variableHintsForInput", () => {
	it("offers a note's folder and properties", () => {
		expect(variableHintsForInput(work)).toEqual(["{{work}}", "{{work.folder}}", "{{work.<prop>}}"]);
	});

	it("offers the bare token for other types", () => {
		expect(variableHintsForInput({ id: "t", name: "title", type: "text" })).toEqual(["{{title}}"]);
	});

	it("offers nothing for a name a run would ignore", () => {
		expect(variableHintsForInput({ id: "t", name: "my title", type: "text" })).toEqual([]);
	});
});

describe("validateInputName", () => {
	const inputs: ChoiceInputDefinition[] = [work, characters];

	it("accepts a free, well-formed name", () => {
		expect(validateInputName("title", "new", inputs)).toBeNull();
	});

	it("accepts the input's own name", () => {
		expect(validateInputName("work", "w", inputs)).toBeNull();
	});

	it("rejects an empty name", () => {
		expect(validateInputName("  ", "new", inputs)).not.toBeNull();
	});

	it("rejects a built-in token", () => {
		expect(validateInputName("date", "new", inputs)).toContain("built-in");
	});

	it("rejects a name a token cannot hold", () => {
		expect(validateInputName("my work", "new", inputs)).not.toBeNull();
		expect(validateInputName("1work", "new", inputs)).not.toBeNull();
	});

	it("rejects another input's name in any case", () => {
		expect(validateInputName("Work", "new", inputs)).toBe("Another input already uses this name.");
	});
});

describe("convertInputType", () => {
	it("keeps the shared settings and drops the old type's", () => {
		const note: NoteInputDefinition = {
			...characters,
			label: "Characters",
			required: false,
			default: { kind: "static", value: "{{work}}" },
		};
		expect(convertInputType(note, "option")).toEqual({
			id: "c",
			name: "characters",
			label: "Characters",
			required: false,
			placeholder: undefined,
			default: { kind: "static", value: "{{work}}" },
			type: "option",
			source: "static",
			options: [],
			multi: true,
			allowCustom: undefined,
		} satisfies OptionInputDefinition);
	});

	it("drops a from-active-note default the new type cannot use", () => {
		const note: NoteInputDefinition = { ...work, default: { kind: "active-note", fallbackProperty: "work" } };
		expect(convertInputType(note, "text").default).toBeUndefined();
		expect(convertInputType(note, "note")).toBe(note);
	});

	it("keeps a property default for any type", () => {
		const text: TextInputDefinition = { id: "t", name: "status", type: "text", default: { kind: "active-property", property: "status" } };
		expect(convertInputType(text, "toggle").default).toEqual({ kind: "active-property", property: "status" });
	});

	it("keeps a static default a toggle can read and drops one it cannot", () => {
		const yes: TextInputDefinition = { id: "t", name: "done", type: "text", default: { kind: "static", value: "true" } };
		const word: TextInputDefinition = { ...yes, default: { kind: "static", value: "maybe" } };
		expect(convertInputType(yes, "toggle").default).toEqual({ kind: "static", value: "true" });
		expect(convertInputType(word, "toggle").default).toBeUndefined();
	});
});
