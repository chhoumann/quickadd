import moment from "moment";
import type { TFile } from "obsidian";
import { expect, it, vi } from "vitest";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
import { CompleteFormatter } from "./completeFormatter";

/** A path as a relative link writes it. */
function relativePath(from: string, to: string): string {
	const folders = from.split("/").slice(0, -1);
	const parts = to.split("/");
	while (folders.length > 0 && folders[0] === parts[0]) {
		folders.shift();
		parts.shift();
	}
	return "../".repeat(folders.length) + parts.join("/");
}

/** A vault with relative Markdown links, where two notes are named Dune. */
function run() {
	const memory = createMemoryApp({ "Dune.md": "", "Works/Dune.md": "", "Works/Emma.md": "", "Old.md": '---\nwork: "[[Works/Dune]]"\n---\n' });
	const { app } = memory;
	app.fileManager.generateMarkdownLink = (target: TFile, from: string) => `[${target.basename}](${relativePath(from, target.path)})`;
	const executor = createChoiceExecutor();
	executor.promptProvider = {
		suggester: async () => "Works/Dune.md",
		suggesterMulti: async () => ["Works/Dune.md", "Works/Emma.md"],
	} as never;
	const write = (path: string, text: string) => {
		const formatter = new CompleteFormatter(app, { settings: { globalVariables: {}, choices: [] } } as never, executor);
		formatter.setPromptRunContext({ destination: path, destinationKind: "file" });
		return formatter.formatFileContent(text);
	};
	return { ...memory, executor, write };
}

it("links the picked note, not one of its name in the vault root, from every note it is written in", async () => {
	const { write } = run();

	expect(await write("Works/Log.md", "{{FIELD:work|link|name:work}} {{VALUE:work}}")).toBe("[Dune](Dune.md) [Dune](Dune.md)");
	expect(await write("Logs/2026/May.md", "{{VALUE:work}}")).toBe("[Dune](../../Works/Dune.md)");
});

it("links each of several picks from the note they are written in", async () => {
	const { write } = run();

	expect(await write("Works/Log.md", "{{FIELD:work|multi|link|name:works}}")).toBe("[Dune](Dune.md),[Emma](Emma.md)");
	expect(await write("Logs/May.md", "{{VALUE:works}}")).toBe("[Dune](../Works/Dune.md),[Emma](../Works/Emma.md)");
});

it("leaves a link that was typed as it is", async () => {
	const { executor, write } = run();
	executor.variables.set("note", "[Dune](Dune.md)");

	expect(await write("Works/Log.md", "{{VALUE:note}}")).toBe("[Dune](Dune.md)");
});

it("links the current note, its section and today's note from the note they are written in", async () => {
	vi.stubGlobal("moment", moment);
	const { spies, file, write } = run();
	spies.workspace.getActiveFile.mockReturnValue(file("Works/Dune.md"));
	spies.plugins.plugins["periodic-notes"] = { settings: { daily: { enabled: true, folder: "Works", format: "[Emma]" } } };
	const text = "{{LINKCURRENT}} {{LINKSECTION}} {{DAILY|link}}";

	expect(await write("Works/Log.md", text)).toBe("[Dune](Dune.md) [Dune](Dune.md) [Emma](Emma.md)");
	expect(await write("Logs/2026/May.md", text)).toBe("[Dune](../../Works/Dune.md) [Dune](../../Works/Dune.md) [Emma](../../Works/Emma.md)");
	vi.unstubAllGlobals();
});
