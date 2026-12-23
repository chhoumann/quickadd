import { expect, it, vi } from "vitest";
import { createChoiceExecutor } from "../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../tests/helpers/formatterRuntime";
import { createMemoryApp } from "../tests/helpers/memoryApp";
import { createQuickAddApi } from "./quickAddApi";

vi.mock("./quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("./gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));
vi.mock("./gui/InputPrompt", () => ({ default: class { factory() { return { Prompt: async () => "Budget" }; } } }));

it("applies a template with the script's variables, and leaves the answers it asked for out of them", async () => {
	const { app, spies, file, read } = createMemoryApp({ "Template.md": "{{VALUE:topic}} by {{VALUE:who}}\n", "Inbox.md": "old\n" });
	spies.workspace.getActiveFile.mockReturnValue(file("Inbox.md"));
	const executor = Object.assign(createChoiceExecutor(), { interactive: true, variables: new Map([["who", "Ann"]]) });
	const plugin = { settings: { globalVariables: {}, choices: [] } } as never;
	const api = createQuickAddApi(app, plugin, executor, testFormatterRuntime(app, plugin));

	await api.applyTemplateToActiveFile("Template.md", { mode: "bottom" });

	expect(read("Inbox.md")).toBe("old\n\nBudget by Ann\n");
	expect(Object.fromEntries(executor.variables)).toEqual({ who: "Ann" });
});
