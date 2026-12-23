import { readFileSync } from "node:fs";
import { App } from "obsidian";
import { describe, expect, it } from "vitest";
import { createQuickAddApi } from "../src/quickAddApi";
import { createChoiceExecutor } from "./helpers/createChoiceExecutor";
import { testFormatterRuntime } from "./helpers/formatterRuntime";

const docs = readFileSync("docs/src/content/docs/docs/QuickAddAPI.md", "utf8");

/** The section of the API docs that documents each group of functions. */
const GROUPS: Record<string, string> = {
	"Utility module": "utility.",
	"Date module": "date.",
	"AI module": "ai.",
	"Field suggestions module": "fieldSuggestions.",
};

/** Every function with a heading of its own, as a script calls it. */
function documentedFunctions(): string[] {
	const names: string[] = [];
	let group = "";
	for (const line of docs.split("\n")) {
		const section = /^## ([^{]+?)\s*(?:\{|$)/.exec(line)?.[1];
		if (section) group = GROUPS[section] ?? "";
		const name = /^### (?:.*: )?`(?:ai\.)?(\w+)\(/.exec(line)?.[1];
		if (name) names.push(group + name);
	}
	return names;
}

function functionsOf(value: object, prefix = ""): string[] {
	return Object.entries(value).flatMap(([key, member]) =>
		typeof member === "function"
			? [prefix + key]
			: functionsOf(member as object, `${prefix}${key}.`),
	);
}

// Scripts in people's vaults call these by name, and the docs are the promise.
describe("the script API and its docs", () => {
	const plugin = { settings: { choices: [] } } as never;
	const functions = functionsOf(
		createQuickAddApi(new App(), plugin, createChoiceExecutor(), testFormatterRuntime()),
	);

	it("agree on what scripts can call", () => {
		const documented = documentedFunctions();
		expect(documented.length).toBeGreaterThan(30);
		expect(documented.filter((name) => !functions.includes(name))).toEqual([]);
	});

	it("leave no function out of the docs", () => {
		const mentioned = (name: string) => docs.includes(`${name.split(".").at(-1)}(`);
		// Documented together, as `ai.tools.{vault, workspace, system}`.
		const singly = functions.filter((name) => !name.startsWith("ai.tools."));
		expect(singly.filter((name) => !mentioned(name))).toEqual([]);
		expect(functions.filter((name) => name.startsWith("ai.tools.")).sort())
			.toEqual(["ai.tools.system", "ai.tools.vault", "ai.tools.workspace"]);
	});
});
