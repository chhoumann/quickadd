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
		["[[Mistborn: The Final Empire]]", "Mistborn: The Final Empire"],
		["[Dune](Dune.md)", "Dune"],
		[" [Dune](Dune.md) ", "Dune"],
		["[The saga](Writing/Fiction/Dune.md)", "Dune"],
		["[](../Fiction/Dune.md)", "Dune"],
		["[Dune](Dune)", "Dune"],
		["[My Note](My%20Note.md)", "My Note"],
		["[Les Mis](Fiction/Les%20Mis%C3%A9rables.md)", "Les Misérables"],
		["[Dune](<Fiction/My Note.md>)", "My Note"],
		["[Dune](Books/Dune%20(novel).md)", "Dune (novel)"],
		["[Dune \\[1965\\]](Dune.md)", "Dune"],
		["[Dune [1965]](Fiction/Dune%20[1965].md)", "Dune [1965]"],
		["[[1965] Dune [novel]](Dune.md)", "Dune"],
		['[Dune](Dune.md "The saga")', "Dune"],
		['[Dune](<My Note.md> "Part #1")', "My Note"],
		["[Dune](Dune.md#Plot)", "Dune"],
		["[Dune](Dune.md#Part:%20one)", "Dune"],
		["[Dune](<My Note.md#^block>)", "My Note"],
		["[Cover](Covers/dune.png)", "dune.png"],
	])("names the note %j links to", (value, name) => {
		expect(linkedNoteName(value)).toBe(name);
	});

	it.each([
		"Dune",
		"[[Dune]] and [[Emma]]",
		"see [[Dune]]",
		"[Dune](Dune.md) and [Emma](Emma.md)",
		"[Dune](Dune.md), [Emma](Emma.md)",
		"[Dune](Dune.md) (archived)",
		"see [Dune](Dune.md)",
		"[Dune] and [Emma](Emma.md)",
		"[see [Dune](Dune.md)](Emma.md)",
		"[Dune]",
		"[Dune]()",
		"[Plot](#Plot)",
		"[Docs](https://example.com)",
		"[Docs](https://example.com/guide/Dune.md)",
		"[Docs](<https://example.com/guide>)",
		"[Mail](mailto:a@b.com)",
		"[Dune](obsidian://open?vault=Writing&file=Dune)",
		"https://example.com/guide",
		"[[]]",
		"[[#Plot]]",
	])("keeps %j as written", (value) => {
		expect(linkedNoteName(value)).toBe(value);
	});
});
