import type { App } from "obsidian";
import { beforeEach, describe, expect, it } from "vitest";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
// The formatter loads the engines on first use, which on a busy machine takes longer than one test may.
import "src/engine/formatterRuntime";
import type { ILogger } from "../logger/ilogger";
import { LogManager } from "../logger/logManager";
import { CompleteFormatter } from "./completeFormatter";

const ENOUGH_READS = 50;

/** Formats `text` in a run whose vault stops answering once a template has clearly been included without end. */
async function format(text: string, notes: Record<string, string>, globalVariables: Record<string, string>) {
	const { app, spies, read } = createMemoryApp(notes);
	let reads = 0;
	spies.vault.cachedRead.mockImplementation(async ({ path }) => {
		if (++reads > ENOUGH_READS) throw new Error(`${path} was included again and again`);
		return read(path) ?? "";
	});
	const plugin = { settings: { globalVariables, choices: [] } } as never;
	return new CompleteFormatter(app as App, plugin, createChoiceExecutor(), testFormatterRuntime(app, plugin)).formatFileContent(text);
}

describe("a {{TEMPLATE:}} in a global snippet of an included template", () => {
	beforeEach(() => {
		LogManager.loggers = [{ logError: () => {}, logWarning: () => {}, logMessage: () => {} } as unknown as ILogger];
	});

	it("is included", async () => {
		expect(await format("{{TEMPLATE:A.md}}", { "A.md": "a {{GLOBAL_VAR:next}}", "B.md": "b" }, { next: "{{TEMPLATE:B.md}}" }))
			.toBe("a b");
	});

	it("ends in a cycle when it names that template, directly or through another", async () => {
		expect(await format("{{TEMPLATE:A.md}}", { "A.md": "a {{GLOBAL_VAR:next}}" }, { next: "{{TEMPLATE:A.md}}" }))
			.toBe('a [QuickAdd: template inclusion cycle detected at "A.md"]');
		expect(await format("{{TEMPLATE:A.md}}",
			{ "A.md": "a {{GLOBAL_VAR:toB}}", "B.md": "b {{GLOBAL_VAR:toA}}" },
			{ toB: "{{TEMPLATE:B.md}}", toA: "{{TEMPLATE:A.md}}" }))
			.toBe('a b [QuickAdd: template inclusion cycle detected at "A.md"]');
	});

	it("can be included twice side by side", async () => {
		expect(await format("{{TEMPLATE:A.md}} {{TEMPLATE:A.md}}", { "A.md": "a" }, {})).toBe("a a");
	});
});
