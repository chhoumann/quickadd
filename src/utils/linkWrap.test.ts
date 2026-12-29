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
		["[[Note: Dune]]", "Note: Dune"],
		["[Dune](Dune.md)", "Dune"],
		["[The saga](Writing/Fiction/Dune%20Messiah.md#Plot)", "Dune Messiah"],
		["[The saga](<Fiction/Dune Messiah.md>)", "Dune Messiah"],
	])("names the note %j links to", (value, name) => {
		expect(linkedNoteName(value)).toBe(name);
	});

	it.each([
		"Dune",
		"[[Dune]] and [[Emma]]",
		"see [[Dune]]",
		"![Dune](Dune.md)",
		"[Dune](https://example.com/dune)",
		"[Dune](Dune.md) and [Emma](Emma.md)",
		"[[]]",
		"[[#Plot]]",
	])("keeps %j as written", (value) => {
		expect(linkedNoteName(value)).toBe(value);
	});
});
