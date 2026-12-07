import { describe, expect, it } from "vitest";
import { linkedNoteName } from "./linkWrap";

describe("linkedNoteName", () => {
	it.each([
		["[[Dune]]", "Dune"],
		[" [[Dune]] ", "Dune"],
		["[[Writing/Fiction/Dune/Dune|The saga]]", "Dune"],
		["[[Dune#Plot]]", "Dune"],
		["[[Dune#^block|Plot]]", "Dune"],
		["[[Dune.md]]", "Dune"],
		["[[Covers/dune.png]]", "dune.png"],
	])("names the note %j links to", (value, name) => {
		expect(linkedNoteName(value)).toBe(name);
	});

	it.each([
		"Dune",
		"[[Dune]] and [[Emma]]",
		"see [[Dune]]",
		"[Dune](Dune.md)",
		"[[]]",
		"[[#Plot]]",
	])("keeps %j as written", (value) => {
		expect(linkedNoteName(value)).toBe(value);
	});
});
