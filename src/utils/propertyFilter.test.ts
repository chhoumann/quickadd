import { describe, expect, it } from "vitest";
import {
	describePropertyClause,
	frontmatterMatchesProperty,
	frontmatterValueMatches,
	parsePropertyClause,
} from "./propertyFilter";

describe("frontmatterValueMatches", () => {
	it("matches scalar strings case-insensitively and trimmed", () => {
		expect(frontmatterValueMatches("draft", "draft")).toBe(true);
		expect(frontmatterValueMatches("Draft", "draft")).toBe(true);
		expect(frontmatterValueMatches("  draft  ", "draft")).toBe(true);
		expect(frontmatterValueMatches("draft", "note")).toBe(false);
	});

	it("coerces numbers and booleans (including 0 and false)", () => {
		expect(frontmatterValueMatches(1, "1")).toBe(true);
		expect(frontmatterValueMatches(0, "0")).toBe(true);
		expect(frontmatterValueMatches(true, "true")).toBe(true);
		expect(frontmatterValueMatches(false, "false")).toBe(true);
		expect(frontmatterValueMatches(0, "")).toBe(false);
	});

	it("matches any element of an array", () => {
		expect(frontmatterValueMatches(["draft", "idea"], "idea")).toBe(true);
		expect(frontmatterValueMatches(["draft", "idea"], "DRAFT")).toBe(true);
		expect(frontmatterValueMatches([1, 2, 3], "2")).toBe(true);
		expect(frontmatterValueMatches(["draft", "idea"], "log")).toBe(false);
	});

	it("never matches null/undefined (avoids the String(null) === 'null' trap)", () => {
		expect(frontmatterValueMatches(null, "draft")).toBe(false);
		expect(frontmatterValueMatches(undefined, "draft")).toBe(false);
		expect(frontmatterValueMatches(null, "null")).toBe(false);
	});

	it("never equality-matches a nested object", () => {
		expect(frontmatterValueMatches({ a: 1 }, "[object Object]")).toBe(false);
		expect(frontmatterValueMatches([{ a: 1 }], "[object Object]")).toBe(false);
	});
});

describe("frontmatterValueMatches with links", () => {
	it("matches a wikilink by the note it points to, whatever its alias, heading or folder", () => {
		expect(frontmatterValueMatches("[[Dune]]", "Dune")).toBe(true);
		expect(frontmatterValueMatches("[[Dune|the novel]]", "dune")).toBe(true);
		expect(frontmatterValueMatches("[[Dune#Plot]]", "Dune")).toBe(true);
		expect(frontmatterValueMatches("[[Books/Dune|the novel]]", "Dune")).toBe(true);
		expect(frontmatterValueMatches("[[Dune]]", "Emma")).toBe(false);
	});

	it("matches a Markdown link by its path, decoded and without .md", () => {
		expect(frontmatterValueMatches("[the novel](Books/Dune.md)", "Dune")).toBe(true);
		expect(frontmatterValueMatches("[x](Books/Dune%20Messiah.md)", "Dune Messiah")).toBe(true);
		expect(frontmatterValueMatches("[x](<Books/Dune Messiah.md>)", "Books/Dune Messiah")).toBe(true);
		expect(frontmatterValueMatches("[the novel](Books/Dune.md)", "novel")).toBe(false);
	});

	it("finds one link among others in a list", () => {
		const characters = ["[[Paul|Muad'Dib]]", "[Jessica](People/Jessica.md)", "[[Books/Dune/Chani]]"];
		expect(frontmatterValueMatches(characters, "Paul")).toBe(true);
		expect(frontmatterValueMatches(characters, "Jessica")).toBe(true);
		expect(frontmatterValueMatches(characters, "Chani")).toBe(true);
		expect(frontmatterValueMatches(characters, "Duncan")).toBe(false);
	});

	it("accepts the target written as a link, as a picked {{FIELD}} value is", () => {
		expect(frontmatterValueMatches("[[Books/Dune|the novel]]", "[[Dune]]")).toBe(true);
		expect(frontmatterValueMatches("Dune", "[[Dune]]")).toBe(true);
		expect(frontmatterValueMatches("[[Dune]]", "[[Books/Dune]]")).toBe(true);
		expect(frontmatterValueMatches("[[Emma]]", "[[Dune]]")).toBe(false);
	});

	it("tells two notes of the same name in different folders apart when both name a folder", () => {
		expect(frontmatterValueMatches("[[Books/Dune]]", "Films/Dune")).toBe(false);
		expect(frontmatterValueMatches("[[Books/Dune]]", "Books/Dune")).toBe(true);
	});

	it("takes two links side by side as text, not as the first link", () => {
		expect(frontmatterValueMatches("[[Dune|novel]] [[Emma]]", "Dune")).toBe(false);
		expect(frontmatterValueMatches("[[Dune]][[Emma]]", "Dune")).toBe(false);
		expect(frontmatterValueMatches("[[Dune]]]", "Dune")).toBe(false);
	});

	it("leaves a Markdown link's title out of its path", () => {
		expect(frontmatterValueMatches('[novel](Books/Dune.md "The first book")', "Dune")).toBe(true);
	});

	it("compares links as written: a bare name matches any folder, a relative path only itself", () => {
		expect(frontmatterValueMatches("[[Apollo]]", "Archive/Apollo")).toBe(true);
		expect(frontmatterValueMatches("[Dune](../Books/Dune.md)", "Books/Dune")).toBe(false);
		expect(frontmatterValueMatches("[Dune](../Books/Dune.md)", "Dune")).toBe(true);
	});

	it("leaves plain text as text: a path is not a note name, and text holding a link is not a link", () => {
		expect(frontmatterValueMatches("Books/Dune", "Dune")).toBe(false);
		expect(frontmatterValueMatches("see [[Dune]]", "Dune")).toBe(false);
		expect(frontmatterValueMatches("[[#Plot]]", "Plot")).toBe(false);
	});
});

describe("parsePropertyClause", () => {
	it("splits a field from its value on the first =", () => {
		expect(parsePropertyClause("type=draft")).toEqual({ field: "type", value: "draft" });
		expect(parsePropertyClause(" type = a=b ")).toEqual({ field: "type", value: "a=b" });
	});

	it("asks for presence when there is no value", () => {
		expect(parsePropertyClause("type")).toEqual({ field: "type" });
		expect(parsePropertyClause("type=")).toEqual({ field: "type" });
	});

	it("round-trips through its description", () => {
		for (const text of ["type=draft", "type"]) {
			expect(describePropertyClause(parsePropertyClause(text))).toBe(text);
		}
	});
});

describe("frontmatterMatchesProperty", () => {
	it("finds the field whatever its case", () => {
		expect(frontmatterMatchesProperty({ Type: "Draft" }, { field: "type", value: "draft" })).toBe(true);
	});

	it("counts an empty field as present, and a missing one as absent", () => {
		expect(frontmatterMatchesProperty({ type: null }, { field: "type" })).toBe(true);
		expect(frontmatterMatchesProperty({ status: "open" }, { field: "type" })).toBe(false);
		expect(frontmatterMatchesProperty(undefined, { field: "type" })).toBe(false);
	});

	it("matches nothing for a clause without a field", () => {
		expect(frontmatterMatchesProperty({ "": "x", type: "draft" }, { field: " " })).toBe(false);
	});
});
