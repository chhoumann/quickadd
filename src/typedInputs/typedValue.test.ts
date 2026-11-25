import { describe, expect, it } from "vitest";
import { WRITING_VAULT, fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import {
	coerceProvidedInputValue,
	createCustomTypedNote,
	createTypedNoteFromFile,
	createTypedNoteList,
	extractWikilinkTarget,
	resolveNoteByRef,
	stripWikilink,
} from "./typedValue";
import { isTypedNoteListValue, isTypedNoteValue, type ChoiceInputDefinition, type TypedNoteValue } from "./types";

const DUNE = "Writing/Fiction/Dune/Dune.md";
const { app, file } = fakeVault(WRITING_VAULT);

function asNote(value: unknown): TypedNoteValue {
	if (!isTypedNoteValue(value)) throw new Error(`Expected a typed note, got ${JSON.stringify(value)}`);
	return value;
}

describe("createTypedNoteFromFile", () => {
	it("captures path, name, folder, link and frontmatter without the cache position", () => {
		const note = createTypedNoteFromFile(app, file(DUNE));
		expect(note).toMatchObject({
			path: DUNE,
			name: "Dune",
			folder: "Writing/Fiction/Dune",
			wikilink: "[[Dune]]",
			properties: { type: "work", Genre: "Science Fiction", series: "[[Dune Saga]]", pages: 412 },
		});
		expect(note.properties).not.toHaveProperty("position");
		expect(note.custom).toBeUndefined();
		expect(isTypedNoteValue(note)).toBe(true);
	});

	it("gives a vault-root note an empty folder and keeps a non-Markdown file's extension in its name", () => {
		expect(createTypedNoteFromFile(app, file("Root.md")).folder).toBe("");
		expect(createTypedNoteFromFile(app, file("Books.base")).name).toBe("Books.base");
	});

	it("falls back to a bare wikilink when Obsidian generates no link", () => {
		const { app: linkless, file: linklessFile } = fakeVault([{ path: "A/Note.md" }]);
		linkless.fileManager.generateMarkdownLink = () => "";
		expect(createTypedNoteFromFile(linkless, linklessFile("A/Note.md")).wikilink).toBe("[[Note]]");
	});
});

describe("custom notes and lists", () => {
	it("builds a custom note from typed text", () => {
		expect(createCustomTypedNote("  Brand New  ")).toMatchObject({
			path: "Brand New",
			name: "Brand New",
			folder: "",
			wikilink: "[[Brand New]]",
			properties: {},
			custom: true,
		});
	});

	it("keeps a typed wikilink as the link and shows its alias", () => {
		expect(createCustomTypedNote("[[Drafts/Idea|My idea]]")).toMatchObject({
			path: "Drafts/Idea",
			name: "My idea",
			wikilink: "[[Drafts/Idea|My idea]]",
		});
	});

	it("wraps notes in a branded list", () => {
		const list = createTypedNoteList([createCustomTypedNote("A"), createCustomTypedNote("B")]);
		expect(isTypedNoteListValue(list)).toBe(true);
		expect(list.items.map((item) => item.name)).toEqual(["A", "B"]);
	});
});

describe("wikilink text", () => {
	it.each([
		["[[Path/Note|Alias]]", "Alias"],
		["[[Path/Note]]", "Note"],
		["[[Note]]", "Note"],
		["[[Note#Heading]]", "Note#Heading"],
		["[[Path/Note.md]]", "Note"],
		["plain text", "plain text"],
	])("stripWikilink(%s) is %s", (input, expected) => {
		expect(stripWikilink(input)).toBe(expected);
	});

	it.each([
		["[[Path/Note|Alias]]", "Path/Note"],
		["[[Note#Heading]]", "Note"],
		["[[Note]]", "Note"],
		["Note", null],
	])("extractWikilinkTarget(%s) is %s", (input, expected) => {
		expect(extractWikilinkTarget(input)).toBe(expected);
	});
});

describe("resolveNoteByRef", () => {
	it.each([
		DUNE,
		"Writing/Fiction/Dune/Dune",
		"Dune.md",
		"Dune",
		"dune",
		"[[Dune]]",
		"[[Writing/Fiction/Dune/Dune|Dune]]",
		"[[Dune#Plot]]",
		"@file:Writing/Fiction/Dune/Dune.md",
	])("resolves %s to the Dune note", (ref) => {
		expect(resolveNoteByRef(app, ref)?.path).toBe(DUNE);
	});

	it("returns null for an unknown or blank reference", () => {
		expect(resolveNoteByRef(app, "Nope")).toBeNull();
		expect(resolveNoteByRef(app, "  ")).toBeNull();
	});

	it("prefers a candidate over the vault's own link resolution", () => {
		const twins = fakeVault([{ path: "Books/Dune.md" }, { path: "Archive/Dune.md" }]);
		expect(resolveNoteByRef(twins.app, "[[Dune]]")?.path).toBe("Books/Dune.md");
		expect(resolveNoteByRef(twins.app, "[[Dune]]", [twins.file("Archive/Dune.md")])?.path).toBe("Archive/Dune.md");
	});
});

describe("coerceProvidedInputValue", () => {
	const note: ChoiceInputDefinition = { id: "1", name: "work", type: "note" };
	const notes: ChoiceInputDefinition = { id: "2", name: "characters", type: "note", multi: true };

	it("resolves a note reference string to the typed note", () => {
		const value = asNote(coerceProvidedInputValue(app, note, "[[Dune]]"));
		expect(value.path).toBe(DUNE);
		expect(value.properties.series).toBe("[[Dune Saga]]");
	});

	it("keeps an already typed note as is", () => {
		const typed = createTypedNoteFromFile(app, file(DUNE));
		expect(coerceProvidedInputValue(app, note, typed)).toBe(typed);
	});

	it("turns an unknown reference into a custom note", () => {
		expect(asNote(coerceProvidedInputValue(app, note, "Unwritten Sequel"))).toMatchObject({
			name: "Unwritten Sequel",
			custom: true,
		});
	});

	it("builds a note list from a comma list or an array", () => {
		for (const raw of ["Paul, [[Jessica]]", ["Paul", "Writing/Fiction/Dune/Characters/Jessica.md"]]) {
			const value = coerceProvidedInputValue(app, notes, raw);
			if (!isTypedNoteListValue(value)) throw new Error("Expected a note list");
			expect(value.items.map((item) => item.path)).toEqual([
				"Writing/Fiction/Dune/Characters/Paul.md",
				"Writing/Fiction/Dune/Characters/Jessica.md",
			]);
		}
	});

	it("wraps a single typed note given to a multi input in a list", () => {
		const typed = createTypedNoteFromFile(app, file(DUNE));
		const value = coerceProvidedInputValue(app, notes, typed);
		expect(isTypedNoteListValue(value) && value.items).toEqual([typed]);
	});

	it("parses toggle and number strings and leaves other text alone", () => {
		const toggle: ChoiceInputDefinition = { id: "3", name: "done", type: "toggle" };
		const number: ChoiceInputDefinition = { id: "4", name: "pages", type: "number" };
		expect(coerceProvidedInputValue(app, toggle, "TRUE")).toBe(true);
		expect(coerceProvidedInputValue(app, toggle, "false")).toBe(false);
		expect(coerceProvidedInputValue(app, toggle, "maybe")).toBe("maybe");
		expect(coerceProvidedInputValue(app, number, " 42.5 ")).toBe(42.5);
		expect(coerceProvidedInputValue(app, number, "many")).toBe("many");
	});

	it("encodes an ISO date as a date token at local midnight", () => {
		const date: ChoiceInputDefinition = { id: "5", name: "due", type: "date" };
		const value = coerceProvidedInputValue(app, date, "2024-03-05");
		expect(typeof value === "string" && value.startsWith("@date:")).toBe(true);
		const parsed = new Date(String(value).slice("@date:".length));
		expect([parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), parsed.getHours()]).toEqual([2024, 2, 5, 0]);
		expect(coerceProvidedInputValue(app, date, "@date:2024-01-01T00:00:00.000Z")).toBe("@date:2024-01-01T00:00:00.000Z");
		expect(coerceProvidedInputValue(app, date, "next friday")).toBe("next friday");
	});

	it("splits a multi option list and stringifies scalar text", () => {
		const tags: ChoiceInputDefinition = { id: "6", name: "tags", type: "option", source: "static", multi: true };
		const text: ChoiceInputDefinition = { id: "7", name: "title", type: "text" };
		expect(coerceProvidedInputValue(app, tags, "a, b ,c")).toEqual(["a", "b", "c"]);
		expect(coerceProvidedInputValue(app, tags, ["x", 2])).toEqual(["x", "2"]);
		expect(coerceProvidedInputValue(app, text, 5)).toBe("5");
	});
});
