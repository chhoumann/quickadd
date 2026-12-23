import { describe, expect, it, vi } from "vitest";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { createMemoryApp, installTemplater } from "../../tests/helpers/memoryApp";
import { CaptureChoiceFormatter } from "../formatters/captureChoiceFormatter";
import { createCaptureChoice } from "../types/choices/createChoice";
import type { PropertyCapture } from "../types/choices/ICaptureChoice";
import { captureToProperty } from "./capturePropertyWrite";

vi.mock("../quickAddSettingsTab", () => ({ DEFAULT_SETTINGS: {}, QuickAddSettingsTab: class {} }));
vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({ default: class {} }));

const NOTE = "Book.md";

interface Setup {
	/** The note's text, or undefined when the capture creates it. */
	note?: string;
	/** The "Create file with template" body for a new note. */
	template?: string;
	format?: string;
	config?: Partial<PropertyCapture>;
	create?: boolean;
	path?: string;
	variables?: Record<string, unknown>;
	/** Typed front matter the template collected. */
	templateVars?: Record<string, unknown>;
}

function setup({ note, template, format = "done", config, create = true, path = NOTE, variables = {}, templateVars = {} }: Setup) {
	const memory = createMemoryApp(note === undefined ? {} : { [path]: note });
	const choice = createCaptureChoice("Set status");
	choice.format = { enabled: true, format };
	choice.createFileIfItDoesntExist = { enabled: create, createWithTemplate: template !== undefined, template: "Template.md" };
	const executor = Object.assign(createChoiceExecutor(), { variables: new Map(Object.entries(variables)) });
	const plugin = { settings: { globalVariables: {}, choices: [] } } as never;
	/** The note's text each time the capture was reported as committed. */
	const committed: Array<string | undefined> = [];
	const onCommit = vi.fn(() => { committed.push(memory.read(path)); });
	return {
		...memory,
		committed,
		executor,
		capture: () => captureToProperty({
			app: memory.app,
			choice,
			config: { property: { kind: "named", format: "status" }, action: "set", createIfMissing: true, sort: "none", ...config },
			formatter: new CaptureChoiceFormatter(memory.app, plugin, executor, testFormatterRuntime(memory.app, plugin)),
			executor,
			filePath: path,
			fileAlreadyExists: note !== undefined,
			renderNewNote: async () => ({ content: template ?? "", templateVars: new Map(Object.entries(templateVars)) }),
			onCommit,
		}),
	};
}

it.each([
	["an existing note", { note: "" }],
	["a note it creates", {}],
])("fills in the folder and title of %s", async (_what, options) => {
	const test = setup({ ...options, path: "Library/Dune.md", format: "{{title}} in {{FOLDER}}" });
	await test.capture();
	expect(test.read("Library/Dune.md")).toBe("---\nstatus: Dune in Library\n---\n");
});

describe("captureToProperty on an existing note", () => {
	it("sets the property, keeps the rest of the note, and is committed once the note holds it", async () => {
		const test = setup({ note: "---\nstatus: open\npages: 42\n---\nBody\n" });
		const written = "---\nstatus: done\npages: 42\n---\nBody\n";

		expect(await test.capture()).toEqual({ kind: "written", file: test.file(NOTE), key: "status", effect: "changed" });
		expect(test.read(NOTE)).toBe(written);
		expect(test.committed).toEqual([written]);
	});

	it("reports a value the note already had as unchanged, and still as committed", async () => {
		const test = setup({ note: "---\nstatus: done\n---\nBody\n" });
		expect(await test.capture()).toMatchObject({ kind: "written", effect: "unchanged" });
		expect(test.committed).toHaveLength(1);
	});

	it("adds to the list as it is when the note is written", async () => {
		const test = setup({ note: "---\ntags: [old]\n---\n", format: "new", config: { property: { kind: "named", format: "tags" }, action: "addToList" } });
		const { processFrontMatter } = test.spies.fileManager;
		const write = processFrontMatter.getMockImplementation();
		processFrontMatter.mockImplementation(async (file, change) => {
			test.write(NOTE, "---\ntags: [old, synced]\n---\n");
			await write?.(file, change);
		});

		await test.capture();
		expect(test.read(NOTE)).toBe("---\ntags:\n  - old\n  - synced\n  - new\n---\n");
	});

	it.each([
		["a value", "reading", "---\nstatus:\n  - old\n  - reading\n---\n", "written"],
		["nothing", "", "---\nstatus: [old]\n---\n", "nothingToAdd"],
	])("tells other plugins that Templater is done when it gives %s", async (_what, rendered, written, kind) => {
		const test = setup({ note: "---\nstatus: [old]\n---\n", format: "<% status %>", config: { action: "addToList" } });
		const templater = installTemplater(test, (text) => text.replace("<% status %>", rendered));
		expect(await test.capture()).toMatchObject({ kind });
		expect(test.read(NOTE)).toBe(written);
		expect(templater.announced()).toBe(true);
	});

	it("writes nothing for an empty list value", async () => {
		const note = "---\nstatus: [old]\n---\n";
		const test = setup({ note, format: "", config: { action: "addToList" } });
		expect(await test.capture()).toEqual({ kind: "nothingToAdd", file: test.file(NOTE) });
		expect(test.read(NOTE)).toBe(note);
		expect(test.committed).toEqual([]);
	});

	it.each([
		["a value of the wrong type", { note: "---\nstatus: 7\n---\n" }, "requires number"],
		["an empty value for a property that is no list", { note: "---\nstatus: open\n---\n", format: "", config: { action: "addToList" as const } }, "requires a list"],
		["a property that may not be added", { note: "Body\n", config: { createIfMissing: false } }, "Property 'status' is missing"],
	])("refuses %s before writing", async (_what, options, message) => {
		const test = setup(options);
		await expect(test.capture()).rejects.toThrow(message);
		expect(test.read(NOTE)).toBe(options.note);
		expect(test.committed).toEqual([]);
	});

	it("is not committed when Obsidian cannot write the note", async () => {
		const test = setup({ note: "Body\n" });
		test.spies.fileManager.processFrontMatter.mockRejectedValue(new Error("The disk is full."));
		await expect(test.capture()).rejects.toThrow("The disk is full.");
		expect(test.committed).toEqual([]);
	});

	it("gives the variables it used back, also when the capture fails", async () => {
		const test = setup({ note: "---\nstatus: open\n---\n", format: "{{PROPERTY}} again", variables: { mood: "calm" } });
		await test.capture();
		expect(test.read(NOTE)).toBe("---\nstatus: open again\n---\n");
		test.spies.fileManager.processFrontMatter.mockRejectedValue(new Error("The disk is full."));
		await expect(test.capture()).rejects.toThrow();
		expect(Object.fromEntries(test.executor.variables)).toEqual({ mood: "calm", title: "Book" });
	});
});

describe("captureToProperty on a note it creates", () => {
	it("creates the note with the property in it", async () => {
		const test = setup({ template: "---\npages: 42\n---\nBody\n" });
		const created = "---\npages: 42\nstatus: done\n---\nBody\n";

		expect(await test.capture()).toEqual({ kind: "written", file: test.file(NOTE), key: "status", effect: "created" });
		expect(test.read(NOTE)).toBe(created);
		// Committed with the note already there, before the second write a template gets.
		expect(test.committed).toEqual([created]);
	});

	it("keeps the typed properties its template collected", async () => {
		const test = setup({ template: "---\ntags: []\n---\nBody\n", templateVars: { tags: ["a", "b"] } });
		await test.capture();
		expect(test.read(NOTE)).toBe("---\ntags:\n  - a\n  - b\nstatus: done\n---\nBody\n");
	});

	it("creates no note for an empty list value", async () => {
		const test = setup({ format: "", config: { action: "addToList" } });
		expect(await test.capture()).toEqual({ kind: "nothingToAdd" });
		expect(test.read(NOTE)).toBeUndefined();
		expect(test.committed).toEqual([]);
	});

	it.each([
		["the note is missing and may not be created", { create: false }, "Target file missing: Book.md"],
		["the note is not Markdown", { path: "Board.canvas" }, "requires a Markdown note"],
		["the value does not fit the template's property", { template: "---\nstatus: 7\n---\n" }, "requires number"],
	])("creates nothing when %s", async (_what, options, message) => {
		const test = setup(options);
		await expect(test.capture()).rejects.toThrow(message);
		expect(test.spies.vault.create).not.toHaveBeenCalled();
		expect(test.committed).toEqual([]);
	});

	it("is not committed when the note cannot be created", async () => {
		const test = setup({});
		test.spies.vault.create.mockRejectedValue(new Error("The disk is full."));
		await expect(test.capture()).rejects.toThrow("The disk is full.");
		expect(test.committed).toEqual([]);
	});

	describe("with Templater in the value", () => {
		const templated = { template: "Body\n", format: "<% status %>" };

		it("writes the value Templater gives once the note exists", async () => {
			const test = setup(templated);
			const templater = installTemplater(test, (text) => text.replace("<% status %>", "reading"));

			expect(await test.capture()).toMatchObject({ kind: "written", effect: "created" });
			expect(test.committed).toEqual(["Body\n"]);
			expect(test.read(NOTE)).toBe("---\nstatus: reading\n---\nBody\n");
			expect(templater.announced()).toBe(true);
		});

		it("says the note has no capture when Templater gives an empty list value", async () => {
			const test = setup({ ...templated, config: { action: "addToList" } });
			installTemplater(test, (text) => text.replace("<% status %>", ""));

			expect(await test.capture()).toEqual({ kind: "createdWithoutCapture", file: test.file(NOTE) });
			expect(test.committed).toHaveLength(1);
		});

		// The note exists by then, so the capture counts as committed, but nothing
		// more is written to it that other plugins should wait for.
		it("stays committed and does not announce Templater when the value cannot be written", async () => {
			const test = setup(templated);
			const templater = installTemplater(test, (text) => text.replace("<% status %>", "reading"));
			test.spies.fileManager.processFrontMatter.mockRejectedValue(new Error("The disk is full."));

			await expect(test.capture()).rejects.toThrow("The disk is full.");
			expect(test.committed).toEqual(["Body\n"]);
			expect(templater.announced()).toBe(false);
			expect(templater.teardown).toHaveBeenCalledOnce();
		});
	});
});
