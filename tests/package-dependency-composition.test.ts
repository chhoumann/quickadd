import type { App } from "obsidian";
import { describe, expect, it } from "vitest";
import { buildPackage } from "../src/services/packageExportService";
import { createMacroChoice, createMultiChoice, createTemplateChoice } from "../src/types/choices/createChoice";
import { createChoiceCommand, createUserScript } from "../src/types/macros/createCommand";
import { collectChoiceClosure, collectFileDependencies, collectScriptDependencies } from "../src/utils/packageTraversal";

describe("Package dependency composition", () => {
	it("exports choices reached through ChoiceCommand in dependency order", async () => {
		const parent = createMacroChoice("Parent");
		const child = createMacroChoice("Child");
		parent.macro.commands.push(createChoiceCommand("Run child", child.id));
		const app = { vault: { adapter: { exists: async () => false } } } as unknown as App;
		const { pkg, missingChoiceIds } = await buildPackage(app, {
			choices: [parent, child], rootChoiceIds: [parent.id], quickAddVersion: "2.5.0",
		});
		expect(pkg.choices.map(({ choice }) => choice.id)).toEqual([parent.id, child.id]);
		expect(missingChoiceIds).toEqual([]);
	});

	it("does not collect template or script assets of excluded multi children", () => {
		const children = ["kept", "excluded"].map((name) => {
			const template = createTemplateChoice(name);
			template.templatePath = `Templates/${name}.md`;
			const macro = createMacroChoice(name);
			macro.macro.commands.push(createUserScript(name, `Scripts/${name}.js`));
			return { template, macro };
		});
		const group = createMultiChoice("Group", children.flatMap(({ template, macro }) => [template, macro]));
		const { catalog, choiceIds } = collectChoiceClosure([group], [group.id], {
			excludedChoiceIds: new Set([children[1].template.id, children[1].macro.id]),
		});
		expect(choiceIds).toEqual([group.id, children[0].template.id, children[0].macro.id]);
		const files = collectFileDependencies(catalog, choiceIds);
		const scripts = collectScriptDependencies(catalog, choiceIds);
		expect([...files.templatePaths]).toEqual(["Templates/kept.md"]);
		expect([...scripts.userScriptPaths]).toEqual(["Scripts/kept.js"]);
	});
});
