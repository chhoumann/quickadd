import { describe, expect, it } from "vitest";
import { createDefaultInputDefinition, parseChoiceInputs } from "./types";

describe("parseChoiceInputs", () => {
	it("keeps valid inputs and drops unknown fields", () => {
		const raw = [
			{
				id: "w",
				name: "work",
				type: "note",
				label: "Work",
				multi: false,
				suggestFromProperty: " work ",
				filters: {
					folders: ["Writing", 3],
					properties: [{ property: "type", operator: "equals", value: "work" }, { property: "x", operator: "like" }],
					junk: true,
				},
				default: { kind: "active-note" },
				extra: "dropped",
			},
			{ id: "n", name: "pages", type: "number", min: 1, max: "9" },
		];
		expect(parseChoiceInputs(raw)).toEqual([
			{
				id: "w",
				name: "work",
				type: "note",
				label: "Work",
				multi: false,
				suggestFromProperty: "work",
				filters: { folders: ["Writing"], properties: [{ property: "type", operator: "equals", value: "work" }] },
				default: { kind: "active-note" },
			},
			{ id: "n", name: "pages", type: "number", min: 1 },
		]);
	});

	it("drops entries with an unknown type, an unusable or reserved name, or a repeated name", () => {
		const raw = [
			{ name: "ok", type: "text" },
			{ name: "OK", type: "toggle" },
			{ name: "date", type: "text" },
			{ name: "has space", type: "text" },
			{ name: "x", type: "rating" },
			"text",
			null,
		];
		expect(parseChoiceInputs(raw)).toEqual([{ id: "ok", name: "ok", type: "text" }]);
		expect(parseChoiceInputs({ inputs: [] })).toEqual([]);
	});

	it("accepts an input named title, which a note's title field naturally is", () => {
		expect(parseChoiceInputs([{ name: "title", type: "text" }])).toEqual([{ id: "title", name: "title", type: "text" }]);
	});

	it("defaults an option's source to static and rejects malformed defaults", () => {
		expect(parseChoiceInputs([{ id: "o", name: "role", type: "option", source: "sql", default: { kind: "active-property" } }])).toEqual([
			{ id: "o", name: "role", type: "option", source: "static" },
		]);
	});
});

describe("createDefaultInputDefinition", () => {
	it("names a new input after its type without clashing", () => {
		const input = createDefaultInputDefinition("note", ["note1", "Note2"]);
		expect(input).toMatchObject({ name: "note3", type: "note" });
		expect(input.id).not.toBe("");
		expect(createDefaultInputDefinition("option", [])).toMatchObject({ name: "option1", source: "static", options: [] });
	});
});
