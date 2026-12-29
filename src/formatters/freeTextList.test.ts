import type { App } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
import { ChoiceExecutor } from "../choiceExecutor";
import { DEFAULT_SETTINGS } from "../settings";
import { settingsStore } from "../settingsStore";
import { createCaptureChoice, createTemplateChoice } from "../types/choices/createChoice";
import type IChoice from "../types/choices/IChoice";
import type { InputPromptOptions } from "../types/inputPrompt";
import { FormatDisplayFormatter } from "./formatDisplayFormatter";

/** `{{VALUE:<name>|multi}}` (#2395), from the prompt's entries to the written note. */

const listPrompt = vi.hoisted(() => vi.fn<(app: unknown, title: string, defaults: string[], options?: InputPromptOptions) => Promise<string[]>>());
vi.mock("../gui/ListInputPrompt/ListInputPrompt", () => ({ default: { Prompt: listPrompt } }));

const ENTRIES = ["Doe, Jane", "Second alias"];

function vaultWith(notes: Record<string, string>) {
	const memory = createMemoryApp(notes);
	const run = async (choice: IChoice, variables: Record<string, unknown> = {}) => {
		const settings = { ...DEFAULT_SETTINGS, choices: [choice], onePageInputEnabled: false };
		settingsStore.setState(settings);
		const executor = new ChoiceExecutor(memory.app as App, { app: memory.app, settings, findChoiceById: () => null } as never);
		for (const [name, value] of Object.entries(variables)) executor.variables.set(name, value);
		await executor.execute(choice);
	};
	return { ...memory, run };
}

/** The note a Template whose content is `body` creates. */
async function noteFrom(body: string, variables?: Record<string, unknown>): Promise<string | undefined> {
	const { run, read } = vaultWith({ "Body.md": body });
	await run({
		...createTemplateChoice("New note"),
		templatePath: "Body.md",
		fileNameFormat: { enabled: true, format: "Note" },
	} as IChoice, variables);
	return read("Note.md");
}

beforeEach(() => {
	listPrompt.mockReset().mockResolvedValue(ENTRIES);
});

describe("a typed list in a new note", () => {
	it.each([
		["a front matter value", "---\naliases: {{VALUE:aliases|multi}}\n---\n", "---\naliases:\n  - Doe, Jane\n  - Second alias\n---\n"],
		["|multi:linklist", "---\npeople: {{VALUE:people|multi:linklist}}\n---\n", '---\npeople:\n  - "[[Doe, Jane]]"\n  - "[[Second alias]]"\n---\n'],
		["|format:auto in front matter", "---\naliases: {{VALUE:aliases|multi|format:auto}}\n---\n", "---\naliases:\n  - Doe, Jane\n  - Second alias\n---\n"],
		["|format:yaml", "---\naliases: {{VALUE:aliases|multi|format:yaml}}\n---\n", '---\naliases: ["Doe, Jane", "Second alias"]\n---\n'],
		["the note's body", "Also: {{VALUE:aliases|multi}}\n", "Also: Doe, Jane,Second alias\n"],
		["|format:inline", "Also: {{VALUE:aliases|multi|format:inline}}\n", "Also: Doe, Jane,Second alias\n"],
		["|format:spaced", "Also: {{VALUE:aliases|multi|format:spaced}}\n", "Also: Doe, Jane, Second alias\n"],
		["|format:markdown", "  {{VALUE:aliases|multi|format:markdown}}\n", "  - Doe, Jane\n  - Second alias\n"],
	])("is written for %s", async (_name, body, note) => {
		expect(await noteFrom(body)).toBe(note);
	});

	it("keeps entries that look like other types as text", async () => {
		listPrompt.mockResolvedValue(["0042", "true"]);
		expect(await noteFrom("---\naliases: {{VALUE:aliases|multi}}\n---\n")).toBe('---\naliases:\n  - "0042"\n  - "true"\n---\n');
	});

	it("leaves the property empty without entries, also when its default was removed", async () => {
		listPrompt.mockResolvedValue([]);
		expect(await noteFrom("---\naliases: {{VALUE:aliases|multi|default:JD}}\n---\n")).toBe("---\naliases: \n---\n");
	});

	it("trims each entry of a list a script set, and asks for none", async () => {
		expect(await noteFrom("---\naliases: {{VALUE:aliases|multi|trim}}\n---\n", { aliases: [" JD ", "Doe, Jane"] }))
			.toBe("---\naliases:\n  - JD\n  - Doe, Jane\n---\n");
		expect(listPrompt).not.toHaveBeenCalled();
	});

	it("asks once, before a plain reuse earlier in the text", async () => {
		expect(await noteFrom("# {{VALUE:aliases}}\n{{VALUE:aliases|multi|format:markdown}}\n"))
			.toBe("# Doe, Jane,Second alias\n- Doe, Jane\n- Second alias\n");
		expect(listPrompt).toHaveBeenCalledTimes(1);
	});
});

describe("the prompt for a typed list", () => {
	it.each([
		["{{VALUE:aliases|multi}}", "aliases", [], undefined],
		["{{VALUE:aliases|multi|label:Also known as|optional}}", "Also known as", [], true],
		['{{VALUE:aliases|multi|default:"Doe, Jane", JD}}', "aliases", ["Doe, Jane", "JD"], undefined],
	])("for %s is titled and starts as the token says", async (token, title, defaults, optional) => {
		await noteFrom(token);
		expect(listPrompt).toHaveBeenCalledWith(
			expect.anything(), title, defaults, expect.objectContaining({ allowPeek: true, optional: optional ?? false }),
		);
	});
});

it("adds each entry to a list property of a note", async () => {
	const { run, read } = vaultWith({ "Ann.md": "---\naliases:\n  - Ann\n---\n" });
	await run({
		...createCaptureChoice("Add aliases"),
		captureTo: "Ann.md",
		format: { enabled: true, format: "{{VALUE:aliases|multi}}" },
		propertyCapture: { property: { kind: "named", format: "aliases" }, action: "addToList", createIfMissing: false, sort: "none" },
	} as IChoice);
	expect(read("Ann.md")).toBe("---\naliases:\n  - Ann\n  - Doe, Jane\n  - Second alias\n---\n");
});

it("previews as one entry, like the text it stands for", async () => {
	const app = createMemoryApp().app;
	const preview = new FormatDisplayFormatter(app, { settings: DEFAULT_SETTINGS } as never);
	expect(await preview.format("{{VALUE:aliases|multi}}")).toBe(await preview.format("{{VALUE:aliases}}"));
});
