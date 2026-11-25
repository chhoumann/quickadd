import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { WRITING_VAULT, fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import {
	evaluateBaseFilter,
	filterFilesByBaseYaml,
	interpolateFilterTemplate,
	interpolateFilterTemplateDetailed,
	matchesPropertyClause,
	queryNotes,
} from "./noteQuery";
import { parseInlinePropertyFilter } from "./propertyMatch";
import { createCustomTypedNote, createTypedNoteFromFile, createTypedNoteList } from "./typedValue";
import type { NoteFilterSpec, PropertyFilterClause } from "./types";

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	parseYaml: (yaml: string) => parse(yaml) as unknown,
}));

const { app, file, files } = fakeVault(WRITING_VAULT);
const DUNE = "Writing/Fiction/Dune/Dune.md";
const FOUNDATION = "Writing/Fiction/Foundation/Foundation.md";
const HYPERION = "Writing/Fiction/Hyperion/Hyperion.md";
const PAUL = "Writing/Fiction/Dune/Characters/Paul.md";
const JESSICA = "Writing/Fiction/Dune/Characters/Jessica.md";
const HARI = "Writing/Fiction/Foundation/Characters/Hari.md";
const ARRIVAL = "Writing/Scenes/Arrival.md";
const TRIAL = "Writing/Scenes/Trial.md";
const OLD = "Archive/Old.md";
const dune = createTypedNoteFromFile(app, file(DUNE));

function paths(filters: NoteFilterSpec, variables?: Map<string, unknown>): string[] {
	return queryNotes(app, filters, { variables }).files.map((found) => found.path);
}

describe("queryNotes file filters", () => {
	it("returns every Markdown note without filters", () => {
		expect(paths({})).toHaveLength(11);
		expect(paths({})).not.toContain("Books.base");
	});

	it("narrows by folder and tag and drops excluded folders, tags and files", () => {
		expect(paths({ folders: ["Writing/Scenes"] })).toEqual([ARRIVAL, TRIAL]);
		expect(paths({ tags: ["work"] })).toEqual([DUNE]);
		expect(paths({ folders: ["Writing/Fiction/Dune"], excludeFolders: ["Writing/Fiction/Dune/Characters"] })).toEqual([DUNE]);
		expect(paths({ properties: [{ property: "type", operator: "equals", value: "character" }], excludeTags: ["archived"] })).toEqual([
			PAUL,
			JESSICA,
			HARI,
		]);
		expect(paths({ folders: ["Writing/Scenes"], excludeFiles: ["Trial.md"] })).toEqual([ARRIVAL]);
	});
});

describe("queryNotes property clauses", () => {
	const where = (clause: PropertyFilterClause, variables?: Map<string, unknown>) => paths({ properties: [clause] }, variables);

	it("supports equals, notEquals, contains, exists and notExists", () => {
		expect(where({ property: "TYPE", operator: "equals", value: "Work" })).toEqual([FOUNDATION, DUNE, HYPERION]);
		expect(where({ property: "type", operator: "notEquals", value: "character" })).toEqual([
			FOUNDATION,
			DUNE,
			HYPERION,
			"Writing/Series/Dune Saga.md",
			ARRIVAL,
			TRIAL,
			"Root.md",
		]);
		expect(where({ property: "genre", operator: "contains", value: "fiction" })).toEqual([FOUNDATION, DUNE]);
		expect(where({ property: "role", operator: "exists" })).toEqual([PAUL, JESSICA, HARI]);
		expect(where({ property: "work", operator: "notExists" })).toEqual([
			FOUNDATION,
			DUNE,
			HYPERION,
			"Writing/Series/Dune Saga.md",
			"Root.md",
		]);
	});

	it("treats a clause without a value as a presence check", () => {
		expect(where({ property: "pov", operator: "equals" })).toEqual([ARRIVAL, TRIAL]);
	});

	it("matches a picked note against link, path-link, list and plain-name properties", () => {
		const dunes = [ARRIVAL, PAUL, JESSICA, TRIAL, OLD].sort();
		for (const work of [dune, "Dune", "[[Dune]]", "[[Writing/Fiction/Dune/Dune|Dune]]"]) {
			for (const operator of ["equals", "contains"] as const) {
				expect(where({ property: "work", operator, value: "{{work}}" }, new Map([["work", work]])).sort()).toEqual(dunes);
			}
		}
		const foundation = createTypedNoteFromFile(app, file(FOUNDATION));
		expect(where({ property: "work", operator: "equals", value: "{{work}}" }, new Map([["work", foundation]]))).toEqual([HARI]);
	});

	it("does not confuse notes that share a name in different folders", () => {
		const elsewhere = createCustomTypedNote("[[Archive/Dune]]");
		expect(matchesPropertyClause({ work: "[[Writing/Fiction/Dune/Dune]]" }, { property: "work", operator: "equals", value: "{{w}}" }, new Map([["w", elsewhere]]))).toBe(false);
		expect(matchesPropertyClause({ work: "[[Dune]]" }, { property: "work", operator: "equals", value: "{{w}}" }, new Map([["w", elsewhere]]))).toBe(true);
	});

	it("matches any note of a picked list", () => {
		const cast = createTypedNoteList([createTypedNoteFromFile(app, file(JESSICA))]);
		expect(where({ property: "characters", operator: "contains", value: "{{cast}}" }, new Map([["cast", cast]]))).toEqual([ARRIVAL]);
	});

	it("does not match a plain substring for equals", () => {
		expect(matchesPropertyClause({ title: "Dune Messiah" }, { property: "title", operator: "equals", value: "Dune" })).toBe(false);
		expect(matchesPropertyClause({ title: "Dune Messiah" }, { property: "title", operator: "contains", value: "Dune" })).toBe(true);
	});
});

describe("queryNotes with variables", () => {
	it("interpolates a picked note's folder into a folder filter", () => {
		expect(paths({ folders: ["{{work.folder}}/Characters"] }, new Map([["work", dune]]))).toEqual([PAUL, JESSICA]);
	});

	it("matches nothing and reports the dependency while a referenced input is unanswered", () => {
		const filters: NoteFilterSpec = {
			folders: ["{{work.folder}}"],
			properties: [{ property: "role", operator: "equals", value: "{{role}}" }],
		};
		for (const variables of [new Map(), new Map<string, unknown>([["work", ""], ["role", "x"]])]) {
			const result = queryNotes(app, filters, { variables });
			expect(result.files).toEqual([]);
			expect(result.unresolvedDeps).toContain("work");
		}
		expect(queryNotes(app, filters, { variables: new Map() }).unresolvedDeps).toEqual(["work", "role"]);
	});

	it("puts referenced notes first, most referenced first, and marks them suggested", () => {
		const vault = fakeVault([
			{ path: "Works/Foundation.md", frontmatter: { type: "work" } },
			{ path: "Works/Dune.md", frontmatter: { type: "work" } },
			{ path: "Works/Hyperion.md", frontmatter: { type: "work" } },
			{ path: "Scenes/A.md", frontmatter: { work: "[[Foundation]]" } },
			{ path: "Scenes/B.md", frontmatter: { work: "[[Dune]]" } },
			{ path: "Scenes/C.md", frontmatter: { work: ["Dune"] } },
		]);
		const result = queryNotes(vault.app, { folders: ["Works"] }, { suggestFromProperty: "work" });
		expect(result.files.map((found) => found.path)).toEqual(["Works/Dune.md", "Works/Foundation.md", "Works/Hyperion.md"]);
		expect([...result.suggestedPaths]).toEqual(["Works/Dune.md", "Works/Foundation.md"]);
		expect(result.unresolvedDeps).toEqual([]);
	});

	it("never suggests a note the filters exclude", () => {
		const result = queryNotes(app, { folders: ["Writing/Fiction/Dune/Characters"] }, { suggestFromProperty: "pov" });
		expect(result.files.map((found) => found.path)).toEqual([PAUL, JESSICA]);
		expect([...result.suggestedPaths]).toEqual([PAUL]);
		expect(queryNotes(app, { folders: ["Writing/Fiction/Foundation"] }, { suggestFromProperty: "pov" }).suggestedPaths.size).toBe(0);
	});
});

describe("interpolateFilterTemplateDetailed", () => {
	const variables = new Map<string, unknown>([["work", dune], ["status", "[[Active]]"]]);

	it("resolves dot access, pipes and the VALUE spelling as plain path text", () => {
		expect(interpolateFilterTemplate("{{VALUE:work}}/{{work.folder|slug}}", variables, app)).toBe("Dune/writing-fiction-dune");
		expect(interpolateFilterTemplate("{{status}}", variables)).toBe("Active");
	});

	it("keeps link text in value mode", () => {
		expect(interpolateFilterTemplateDetailed("{{status}}", variables, app, "value").resolved).toBe("[[Active]]");
	});

	it("finds a variable whatever the case it is written in", () => {
		expect(interpolateFilterTemplate("{{Work.folder}}", variables, app)).toBe("Writing/Fiction/Dune");
	});

	it("reports missing variables and leaves QuickAdd's own tokens alone", () => {
		expect(interpolateFilterTemplateDetailed("{{DATE:YYYY}}/{{date}}/{{missing.x}}", variables)).toEqual({
			resolved: "{{DATE:YYYY}}/{{date}}/",
			hasUnresolved: true,
			missingVars: ["missing"],
		});
	});
});

describe("parseInlinePropertyFilter", () => {
	it.each([
		["|property:status=active", { property: "status", operator: "equals", value: "active" }],
		["property:status", { property: "status", operator: "exists" }],
		["exclude-property:status=done", { property: "status", operator: "notEquals", value: "done" }],
		["exclude-property:status", { property: "status", operator: "notExists" }],
		["where:work={{work}}", { property: "work", operator: "equals", value: "{{work}}" }],
		["where:status!=done", { property: "status", operator: "notEquals", value: "done" }],
		["where:genre~=fiction", { property: "genre", operator: "contains", value: "fiction" }],
		["where:formula=a=b", { property: "formula", operator: "equals", value: "a=b" }],
	])("parses %s", (raw, expected) => {
		expect(parseInlinePropertyFilter(raw)).toEqual(expected);
	});

	it("negates on request and rejects what it cannot express", () => {
		expect(parseInlinePropertyFilter("property:status=active", true)).toEqual({ property: "status", operator: "notEquals", value: "active" });
		expect(parseInlinePropertyFilter("exclude-property:status", true)).toEqual({ property: "status", operator: "exists" });
		expect(parseInlinePropertyFilter("where:genre~=fiction", true)).toBeNull();
		expect(parseInlinePropertyFilter("folder:Notes")).toBeNull();
		expect(parseInlinePropertyFilter("property:=x")).toBeNull();
	});
});

describe(".base filters", () => {
	const base = (yaml: string) => filterFilesByBaseYaml(yaml, files, (found) => app.metadataCache.getFileCache(found)).map((found) => found.path);

	it("combines and, or and not", () => {
		expect(base(`filters:\n  and:\n    - file.inFolder("Writing")\n    - 'type == "character"'\n`)).toEqual([PAUL, JESSICA, HARI]);
		expect(base(`filters:\n  or:\n    - file.hasTag("archived")\n    - file.hasTag("work")\n`)).toEqual([DUNE, OLD]);
		expect(base(`filters:\n  and:\n    - 'type == "character"'\n    - not:\n        - file.inFolder("Archive")\n        - 'role == "mentor"'\n`)).toEqual([
			PAUL,
			HARI,
		]);
	});

	it("evaluates file fields", () => {
		expect(base(`filters: 'file.ext == "base"'`)).toEqual(["Books.base"]);
		expect(base(`filters: 'file.name == "Paul.md"'`)).toEqual([PAUL]);
		expect(base(`filters: file.path.startsWith("Writing/Scenes")`)).toEqual([ARRIVAL, TRIAL]);
	});

	it("evaluates property predicates with links", () => {
		expect(base(`filters: 'work.contains(link("Dune"))'`).sort()).toEqual([ARRIVAL, PAUL, JESSICA, TRIAL, OLD].sort());
		expect(base(`filters: '!role.isEmpty()'`)).toEqual([PAUL, JESSICA]);
		expect(base(`filters: 'note["type"] != "character"'`)).not.toContain(PAUL);
	});

	it("applies the first view's filters too", () => {
		const yaml = `filters: 'type == "character"'\nviews:\n  - type: table\n    filters:\n      and:\n        - file.inFolder("Writing/Fiction/Dune")\n  - type: table\n    filters: 'role == "mentor"'\n`;
		expect(base(yaml)).toEqual([PAUL, JESSICA]);
	});

	it("ignores expressions it cannot read", () => {
		expect(base(`filters:\n  and:\n    - 'formula.age > 3'\n    - 'type == "work"'\n`)).toEqual([FOUNDATION, DUNE, HYPERION]);
		expect(base(`filters:\n  not:\n    - 'formula.age > 3'\n`)).toHaveLength(files.length);
	});

	it("reads the .base file from the vault", async () => {
		const vault = fakeVault([...WRITING_VAULT.filter((note) => note.path !== "Books.base"), { path: "Books.base", content: `filters: 'type == "work"'` }]);
		const found = await evaluateBaseFilter(vault.app, "Books", vault.app.vault.getMarkdownFiles());
		expect(found.map((note) => note.path)).toEqual([FOUNDATION, DUNE, HYPERION]);
		expect(await evaluateBaseFilter(vault.app, "Missing.base", vault.app.vault.getMarkdownFiles())).toEqual([]);
	});

	it("applies preloaded .base content inside queryNotes", () => {
		const result = queryNotes(app, { folders: ["Writing"], basePath: "Books.base" }, { baseContent: `filters: 'type == "work"'` });
		expect(result.files.map((found) => found.path)).toEqual([FOUNDATION, DUNE, HYPERION]);
	});
});
