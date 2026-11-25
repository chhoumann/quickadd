import { describe, expect, it } from "vitest";
import { WRITING_VAULT, fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import {
	analyzeInputDependencies,
	extractReferencedVariables,
	getInputDependencies,
	getTransitiveDependents,
	pruneInvalidSelection,
	resolveSmartDefault,
} from "./dependencyGraph";
import { createCustomTypedNote, createTypedNoteFromFile, createTypedNoteList } from "./typedValue";
import { isTypedNoteListValue, isTypedNoteValue, type ChoiceInputDefinition } from "./types";

const { app, file } = fakeVault(WRITING_VAULT);
const DUNE = "Writing/Fiction/Dune/Dune.md";
const FOUNDATION = "Writing/Fiction/Foundation/Foundation.md";
const PAUL = "Writing/Fiction/Dune/Characters/Paul.md";
const JESSICA = "Writing/Fiction/Dune/Characters/Jessica.md";
const works = [file(FOUNDATION), file(DUNE), file("Writing/Fiction/Hyperion/Hyperion.md")];
const dune = createTypedNoteFromFile(app, file(DUNE));

function note(name: string, folder: string, extra: Partial<Extract<ChoiceInputDefinition, { type: "note" }>> = {}): ChoiceInputDefinition {
	return { id: name, name, type: "note", filters: { folders: [folder] }, ...extra };
}

function pathOf(value: unknown): string | undefined {
	return isTypedNoteValue(value) ? value.path : undefined;
}

describe("extractReferencedVariables", () => {
	it("returns each input root once, skipping built-in tokens", () => {
		expect(extractReferencedVariables("{{work}}/{{VALUE:character|slug}} {{date}} {{DATE:YYYY}} {{work.folder}} {{ work }}")).toEqual([
			"work",
			"character",
		]);
	});
});

describe("getInputDependencies", () => {
	it("collects declared inputs from filters and a static default, never itself", () => {
		const def: ChoiceInputDefinition = {
			id: "c",
			name: "character",
			type: "note",
			default: { kind: "static", value: "{{protagonist}}" },
			filters: {
				folders: ["{{work.folder}}"],
				tags: ["{{genre}}"],
				properties: [{ property: "work", operator: "equals", value: "{{work}}" }, { property: "x", operator: "exists" }],
				basePath: "{{character}}.base",
				excludeFiles: ["{{undeclared}}"],
			},
		};
		const declared = new Set(["work", "genre", "protagonist", "character"]);
		expect(getInputDependencies(def, declared)).toEqual(["protagonist", "work", "genre"]);
	});
});

describe("analyzeInputDependencies", () => {
	const inputs: ChoiceInputDefinition[] = [
		note("scene", "{{character.folder}}"),
		note("character", "{{work.folder}}"),
		{ id: "title", name: "title", type: "text" },
		note("work", "Writing"),
	];

	it("orders inputs after what they depend on, keeping declaration order otherwise", () => {
		const analysis = analyzeInputDependencies(inputs);
		expect(analysis.order).toEqual(["title", "work", "character", "scene"]);
		expect(analysis.dependencies.get("scene")).toEqual(["character"]);
		expect(analysis.dependents.get("work")).toEqual(["character"]);
		expect(analysis.cycles).toEqual([]);
	});

	it("lists every downstream input in order", () => {
		const analysis = analyzeInputDependencies(inputs);
		expect(getTransitiveDependents(analysis, "work")).toEqual(["character", "scene"]);
		expect(getTransitiveDependents(analysis, "scene")).toEqual([]);
	});

	it("reports cycles and still orders every input once", () => {
		const cyclic = [note("a", "{{b}}"), note("b", "{{a}}"), note("c", "Writing"), note("d", "{{a}}"), note("e", "{{e}}")];
		const analysis = analyzeInputDependencies(cyclic);
		expect(analysis.cycles).toEqual([["a", "b"]]);
		expect(analysis.order).toEqual(["c", "e", "a", "b", "d"]);
		expect(getTransitiveDependents(analysis, "a")).toEqual(["b", "d"]);
	});
});

describe("resolveSmartDefault", () => {
	const work = note("work", "Writing/Fiction", { default: { kind: "active-note" } });

	it("uses the active note when it is one of the candidates", () => {
		expect(pathOf(resolveSmartDefault(app, work, { activeFile: file(DUNE), variables: new Map(), candidateFiles: works }))).toBe(DUNE);
	});

	it("falls back to the active note's property named after the input", () => {
		const fromScene = resolveSmartDefault(app, work, { activeFile: file("Writing/Scenes/Arrival.md"), variables: new Map(), candidateFiles: works });
		expect(pathOf(fromScene)).toBe(DUNE);
		const fromList = resolveSmartDefault(app, work, { activeFile: file(JESSICA), variables: new Map(), candidateFiles: works });
		expect(pathOf(fromList)).toBe(DUNE);
	});

	it("reads a named fallback property and builds a list for a multi input", () => {
		const cast = note("cast", "Writing/Fiction", { multi: true, default: { kind: "active-note", fallbackProperty: "characters" } });
		const value = resolveSmartDefault(app, cast, {
			activeFile: file("Writing/Scenes/Arrival.md"),
			variables: new Map(),
			candidateFiles: [file(PAUL), file(JESSICA)],
		});
		expect(isTypedNoteListValue(value) && value.items.map((item) => item.path)).toEqual([PAUL, JESSICA]);
	});

	it("gives no default when the property names no candidate", () => {
		const onlyFoundation = [file(FOUNDATION)];
		expect(resolveSmartDefault(app, work, { activeFile: file(PAUL), variables: new Map(), candidateFiles: onlyFoundation })).toBeUndefined();
		expect(resolveSmartDefault(app, work, { activeFile: null, variables: new Map(), candidateFiles: works })).toBeUndefined();
	});

	it("reads an active-property default and coerces it for the input type", () => {
		const role: ChoiceInputDefinition = { id: "r", name: "role", type: "option", source: "static", default: { kind: "active-property", property: "Role" } };
		const pages: ChoiceInputDefinition = { id: "p", name: "pages", type: "number", default: { kind: "active-property", property: "pages" } };
		const pov = note("pov", "Writing", { default: { kind: "active-property", property: "pov" } });
		const scene = file("Writing/Scenes/Arrival.md");
		expect(resolveSmartDefault(app, role, { activeFile: file(PAUL), variables: new Map() })).toBe("protagonist");
		expect(resolveSmartDefault(app, pages, { activeFile: file(DUNE), variables: new Map() })).toBe(412);
		expect(pathOf(resolveSmartDefault(app, pov, { activeFile: scene, variables: new Map() }))).toBe(PAUL);
		expect(resolveSmartDefault(app, role, { activeFile: file(DUNE), variables: new Map() })).toBeUndefined();
	});

	it("takes the first entry of a list property for a single-value input", () => {
		const first: ChoiceInputDefinition = { id: "f", name: "first", type: "text", default: { kind: "active-property", property: "characters" } };
		expect(resolveSmartDefault(app, first, { activeFile: file("Writing/Scenes/Arrival.md"), variables: new Map() })).toBe("[[Paul]]");
	});

	it("interpolates a static default from earlier answers", () => {
		const genre: ChoiceInputDefinition = { id: "g", name: "genre", type: "text", default: { kind: "static", value: "{{work.genre}}" } };
		const label: ChoiceInputDefinition = { id: "l", name: "label", type: "text", default: { kind: "static", value: "{{work}} notes" } };
		const series = note("series", "Writing", { default: { kind: "static", value: "{{work.series}}" } });
		const variables = new Map<string, unknown>([["work", dune]]);
		expect(resolveSmartDefault(app, genre, { activeFile: null, variables })).toBe("Science Fiction");
		expect(resolveSmartDefault(app, label, { activeFile: null, variables })).toBe("Dune notes");
		expect(pathOf(resolveSmartDefault(app, series, { activeFile: null, variables }))).toBe("Writing/Series/Dune Saga.md");
		expect(resolveSmartDefault(app, genre, { activeFile: null, variables: new Map() })).toBeUndefined();
	});

	it("gives nothing for no default", () => {
		const plain: ChoiceInputDefinition = { id: "t", name: "t", type: "text", default: { kind: "none" } };
		expect(resolveSmartDefault(app, plain, { activeFile: file(DUNE), variables: new Map() })).toBeUndefined();
	});
});

describe("pruneInvalidSelection", () => {
	const paul = createTypedNoteFromFile(app, file(PAUL));
	const jessica = createTypedNoteFromFile(app, file(JESSICA));
	const valid = new Set([PAUL]);

	it("drops note picks that are no longer offered", () => {
		const single = note("character", "x");
		expect(pruneInvalidSelection(paul, single, valid)).toEqual({ value: paul, changed: false });
		expect(pruneInvalidSelection(jessica, single, valid)).toEqual({ value: undefined, changed: true });
		const pruned = pruneInvalidSelection(createTypedNoteList([paul, jessica]), note("cast", "x", { multi: true }), valid);
		expect(pruned.changed).toBe(true);
		expect(isTypedNoteListValue(pruned.value) && pruned.value.items).toEqual([paul]);
	});

	it("keeps custom notes only when the input allows them", () => {
		const custom = createCustomTypedNote("Someone New");
		expect(pruneInvalidSelection(custom, note("character", "x", { allowCustom: true }), valid).changed).toBe(false);
		expect(pruneInvalidSelection(custom, note("character", "x"), valid).changed).toBe(true);
	});

	it("drops stale options unless custom values are allowed", () => {
		const option: ChoiceInputDefinition = { id: "o", name: "role", type: "option", source: "property" };
		const multi: ChoiceInputDefinition = { ...option, multi: true };
		const options = new Set(["protagonist", "mentor"]);
		expect(pruneInvalidSelection("mentor", option, options)).toEqual({ value: "mentor", changed: false });
		expect(pruneInvalidSelection("villain", option, options)).toEqual({ value: undefined, changed: true });
		expect(pruneInvalidSelection(["mentor", "villain"], multi, options)).toEqual({ value: ["mentor"], changed: true });
		expect(pruneInvalidSelection("villain", { ...option, allowCustom: true }, options).changed).toBe(false);
	});
});
