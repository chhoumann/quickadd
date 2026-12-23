import { beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile, type App } from "obsidian";
import type QuickAdd from "../main";
import type * as Obsidian from "obsidian";
import { createCaptureChoice } from "../types/choices/createChoice";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { UserCancelError } from "../errors/UserCancelError";
import { CaptureChoiceEngine } from "./CaptureChoiceEngine";
import { readCaptureFrontmatter, serializeCaptureFrontmatter } from "./captureProperty";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { openFile } from "../utils/fileOpening";
import { overwriteTemplaterOnce, templaterParseTemplate } from "../utils/templaterIntegration";

const mocks = vi.hoisted(() => ({
	value: vi.fn<() => Promise<unknown>>(),
	template: vi.fn<() => Promise<string>>(),
	picker: vi.fn<() => Promise<string>>(),
	templaterEnabled: false,
	afterCreate: vi.fn<() => Promise<void>>(),
}));

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof Obsidian>(),
	stringifyYaml: (value: Record<string, unknown>) => Object.entries(value).map(([key, item]) => `${key}: ${JSON.stringify(item)}\n`).join(""),
}));
vi.mock("../main", () => ({ default: class {} }));
vi.mock("../logger/logManager", () => ({ log: { logError: vi.fn(), logWarning: vi.fn(), logMessage: vi.fn() } }));
vi.mock("src/gui/InputSuggester/inputSuggester", () => ({ default: { Suggest: mocks.picker } }));
vi.mock("../formatters/captureChoiceFormatter", () => ({
	CaptureChoiceFormatter: class {
		setPromptRunContext() {}
		setLinkToCurrentFileBehavior() {}
		setUseSelectionAsCaptureValue() {}
		setDestinationSourcePath() {}
		setDestinationFile() {}
		setTargetFolderPath() {}
		setTitle() {}
		consumeCreatedClipboardAttachmentPaths() { return []; }
		consumePropertyTokenExpanded() { return false; }
		async formatFileName(value: string) { return value; }
		async formatPropertyName(value: string) { return value; }
		formatPropertyValue() { return mocks.value(); }
	},
}));
vi.mock("./SingleTemplateEngine", () => ({
	SingleTemplateEngine: class {
		setDestinationPath() {}
		setPromptRunContext() {}
		setLinkToCurrentFileBehavior() {}
		setKeepUserTextProtected() {}
		getAndClearTemplatePropertyVars() { return new Map(); }
		run() { return mocks.template(); }
	},
}));
vi.mock("../utils/vaultQueries", () => ({
	isFolder: () => false,
}));
vi.mock("../utils/fileOpening", () => ({
	openExistingFileTab: () => null,
	openFile: vi.fn(),
}));
vi.mock("../utils/templaterIntegration", async (importOriginal) => ({
	...(await importOriginal<object>()),
	overwriteTemplaterOnce: vi.fn(),
	templaterParseTemplate: vi.fn(async (_app: unknown, content: string) => content),
	isTemplaterTriggerOnCreateEnabled: () => mocks.templaterEnabled,
	createNoteAfterTemplaterTrigger: async (_app: unknown, _path: string, create: () => Promise<unknown>) => {
		const file = await create();
		await mocks.afterCreate();
		return file;
	},
	withTemplaterFileCreationSuppressed: async (_app: unknown, _path: string, work: () => Promise<unknown>) => await work(),
}));

function fixture(content?: string) {
	const choice = createCaptureChoice("Set status");
	choice.captureTo = "Inbox.md";
	choice.propertyCapture = { property: { kind: "named", format: "status" }, action: "set", createIfMissing: true, sort: "none" };
	const executor = { ...createChoiceExecutor(), interactive: false, recordExecutionResult: vi.fn(), signalAbort: vi.fn() };
	const file = Object.assign(new TFile(), { path: "Inbox.md", basename: "Inbox", name: "Inbox.md", extension: "md" });
	let stored = content;
	let beforeCallback: (() => void) | undefined;
	const create = vi.fn(async (_path: string, input: string) => { stored = input; return file; });
	const createFolder = vi.fn(async () => {});
	const processFrontMatter = vi.fn(async (_file: TFile, callback: (data: Record<string, unknown>) => void) => {
		beforeCallback?.();
		const current = readCaptureFrontmatter(stored ?? "");
		callback(current);
		stored = serializeCaptureFrontmatter(stored ?? "", current);
	});
	const app = {
		vault: {
			adapter: { exists: async (path: string) => path === "" || stored !== undefined },
			getAbstractFileByPath: (path: string) => path === file.path && stored !== undefined ? file : null,
			read: async () => stored ?? "",
			create, createFolder,
		},
		workspace: { getActiveFile: () => stored === undefined ? null : file, getActiveViewOfType: () => null, getLeavesOfType: () => [] },
		fileManager: { processFrontMatter },
	};
	const plugin = { settings: { useSelectionAsCaptureValue: false, showCaptureNotification: false } } as QuickAdd;
	return {
		choice, executor, file, create, createFolder, processFrontMatter,
		read: () => stored,
		overwrite: (content: string) => { stored = content; },
		race: (content: string) => { beforeCallback = () => { stored = content; }; },
		run: () => new CaptureChoiceEngine(app as unknown as App, plugin, testFormatterRuntime(), choice, executor).run(),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.value.mockResolvedValue("done");
	mocks.template.mockResolvedValue("---\nstatus: active\n---\nTemplate body\n");
	mocks.templaterEnabled = false;
	mocks.afterCreate.mockResolvedValue(undefined);
});

describe("Capture property writes", () => {
	it("writes a configured property while preserving unrelated properties and body", async () => {
		const test = fixture("---\nstatus: active\nother: 42\n---\nBody\n");
		test.choice.task = true;
		test.choice.insertAfter.enabled = true;
		test.choice.insertAfter.promptHeading = true;
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "done", other: 42 });
		expect(test.read()).toMatch(/---\nBody\n$/);
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith({ status: "success", file: test.file, effect: "changed" });
		expect(mocks.picker).not.toHaveBeenCalled();
	});

	it("copies the note's link and opens the note when the choice says so", async () => {
		const writeText = vi.fn(async () => {});
		vi.stubGlobal("navigator", { clipboard: { writeText } });
		const test = fixture("Body\n");
		test.choice.copyLinkToClipboard = true;
		test.choice.openFile = true;
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "done" });
		expect(writeText).toHaveBeenCalledExactlyOnceWith("[[Inbox]]");
		expect(openFile).toHaveBeenCalledExactlyOnceWith(expect.anything(), test.file, expect.anything());
	});

	it("uses the active Markdown file without requiring an editor insertion", async () => {
		const test = fixture("Body\n");
		test.choice.captureToActiveFile = true;
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "done" });
	});

	it("preserves the existing property's casing with creation disabled", async () => {
		const test = fixture("---\nStatus: active\n---\nBody\n");
		test.choice.propertyCapture!.createIfMissing = false;
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ Status: "done" });
	});

	it("resolves property casing again against the callback's current values", async () => {
		const test = fixture("---\nstatus: active\n---\nBody\n");
		test.choice.propertyCapture!.createIfMissing = false;
		test.race("---\nSTATUS: active\n---\nBody\n");
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ STATUS: "done" });
	});

	it("adds to the callback's current list and keeps a concurrent unrelated edit", async () => {
		const test = fixture("---\nstatus: [old]\nother: before\n---\nBody\n");
		test.choice.propertyCapture!.action = "addToList";
		test.race("---\nstatus: [old, concurrent]\nother: after\n---\nNew body\n");
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: ["old", "concurrent", "done"], other: "after" });
		expect(test.read()).toMatch(/---\nNew body\n$/);
	});

	it("validates again when the selected property's type changes during input", async () => {
		const test = fixture("---\nstatus: active\n---\nBody\n");
		test.race("---\nstatus: 7\n---\nConcurrent body\n");
		await test.run();
		expect(test.read()).toBe("---\nstatus: 7\n---\nConcurrent body\n");
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith(expect.objectContaining({ status: "error", reason: expect.stringContaining("requires number") }));
	});

	it("reports unchanged from persisted bytes after setting the same value", async () => {
		const test = fixture('---\nstatus: "done"\n---\nBody\n');
		await test.run();
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith(expect.objectContaining({ status: "success", effect: "unchanged" }));
	});

	it("does not create a target when value input is cancelled", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		mocks.value.mockRejectedValue(new UserCancelError("Input cancelled by user"));
		await test.run();
		expect(test.create).not.toHaveBeenCalled();
		expect(test.createFolder).not.toHaveBeenCalled();
		expect(test.executor.signalAbort).toHaveBeenCalledWith(expect.any(UserCancelError));
	});

	it("adds one list item per line of the captured value", async () => {
		const test = fixture("---\nstatus: [old]\n---\nBody\n");
		test.choice.propertyCapture!.action = "addToList";
		mocks.value.mockResolvedValue("work\n personal \n\nold\n");
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: ["old", "work", "personal"] });
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith({ status: "success", file: test.file, effect: "changed" });
	});

	it("seeds property variables and compose-writes when the format contains {{PROPERTY}}", async () => {
		const test = fixture("---\ntags: [old, keep]\n---\nBody\n");
		test.choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		test.choice.format = { enabled: true, format: "work\n{{PROPERTY}}" };
		mocks.value.mockImplementation(async () => {
			expect(test.executor.variables.get("propertyKey")).toBe("tags");
			expect(test.executor.variables.get("propertyValue")).toEqual(["old", "keep"]);
			expect(test.executor.variables.get("list")).toEqual(["old", "keep"]);
			return "work\nold\nkeep";
		});
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ tags: ["work", "old", "keep"] });
		expect(test.executor.variables.has("propertyKey")).toBe(false);
		expect(test.executor.variables.has("propertyValue")).toBe(false);
		expect(test.executor.variables.has("list")).toBe(false);
	});

	it("restores seeds so a second property Capture on the same executor can run", async () => {
		const first = fixture("---\ntags: [old]\n---\nBody\n");
		first.choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		first.choice.format = { enabled: true, format: "work\n{{PROPERTY}}" };
		mocks.value.mockResolvedValueOnce("work\nold");
		await first.run();
		expect(readCaptureFrontmatter(first.read() ?? "")).toEqual({ tags: ["work", "old"] });
		expect(first.executor.variables.has("list")).toBe(false);

		first.overwrite("---\ntags: [work, old]\nstatus: Draft\n---\nBody\n");
		first.choice.propertyCapture = { property: { kind: "named", format: "status" }, action: "set", createIfMissing: true, sort: "none" };
		first.choice.format = { enabled: true, format: "{{PROPERTY}} → Ready" };
		mocks.value.mockResolvedValueOnce("Draft → Ready");
		await first.run();
		expect(readCaptureFrontmatter(first.read() ?? "")).toEqual({ tags: ["work", "old"], status: "Draft → Ready" });
		expect(first.executor.variables.has("propertyKey")).toBe(false);
	});

	it("still appends when {{PROPERTY}} is absent from the format", async () => {
		const test = fixture("---\ntags: [old, keep]\n---\nBody\n");
		test.choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		test.choice.format = { enabled: true, format: "work" };
		mocks.value.mockResolvedValue("work");
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ tags: ["old", "keep", "work"] });
	});

	it("stops a multi-line Set into a property without a type before creating the note", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		mocks.value.mockResolvedValue("work\npersonal");
		await test.run();
		expect(test.create).not.toHaveBeenCalled();
		expect(test.createFolder).not.toHaveBeenCalled();
		expect(test.executor.recordExecutionResult).toHaveBeenCalledExactlyOnceWith({
			status: "error", reason: expect.stringContaining("Add to list"),
		});
	});

	it.each(["", " \n\n", []])("does not write or create a note for an empty list addition %j", async (value) => {
		for (const content of [undefined, "---\nstatus: [old]\n---\nBody\n"]) {
			const test = fixture(content);
			test.choice.createFileIfItDoesntExist.enabled = true;
			test.choice.propertyCapture!.action = "addToList";
			mocks.value.mockResolvedValue(value);
			await test.run();
			expect(test.read()).toBe(content);
			expect(test.create).not.toHaveBeenCalled();
			expect(test.processFrontMatter).not.toHaveBeenCalled();
			expect(test.executor.recordExecutionResult).toHaveBeenCalledWith({ status: "success", file: content === undefined ? undefined : test.file, effect: "unchanged" });
		}
	});

	it("still rejects an empty Add against a scalar property", async () => {
		const test = fixture("---\nstatus: active\n---\nBody\n");
		test.choice.propertyCapture!.action = "addToList";
		mocks.value.mockResolvedValue("");
		await test.run();
		expect(test.processFrontMatter).not.toHaveBeenCalled();
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith(expect.objectContaining({ status: "error", reason: expect.stringContaining("requires a list") }));
	});

	it("validates against a prepared template before creating once", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
		await test.run();
		expect(test.create).toHaveBeenCalledTimes(1);
		expect(test.processFrontMatter).toHaveBeenCalledTimes(1);
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "done" });
		expect(test.read()).toMatch(/---\nTemplate body\n$/);
	});

	it("rejects a type mismatch with the template before creating a note", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
		mocks.template.mockResolvedValue("---\nstatus: 7\n---\nBody");
		await test.run();
		expect(test.create).not.toHaveBeenCalled();
		expect(test.createFolder).not.toHaveBeenCalled();
	});

	it("applies the prepared value after a create-time Templater trigger", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		mocks.templaterEnabled = true;
		mocks.afterCreate.mockImplementation(async () => { test.overwrite("---\nstatus: trigger\n---\nTemplater body\n"); });
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "done" });
		expect(test.read()).toMatch(/---\nTemplater body\n$/);
		expect(test.create).toHaveBeenCalledTimes(1);
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith({ status: "success", file: test.file, effect: "created" });
	});

	it("reports failure when Templater makes the final property update invalid", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		test.choice.propertyCapture!.action = "addToList";
		mocks.templaterEnabled = true;
		mocks.afterCreate.mockImplementation(async () => {
			expect(test.executor.recordExecutionResult).not.toHaveBeenCalled();
			test.overwrite("---\nstatus: [{nested: value}]\n---\nTemplater body\n");
		});
		test.processFrontMatter.mockImplementationOnce(async (_file, update) => {
			update({ status: [{ nested: "value" }] });
		});
		await test.run();
		expect(test.processFrontMatter).toHaveBeenCalledTimes(1);
		expect(test.read()).toBe("---\nstatus: [{nested: value}]\n---\nTemplater body\n");
		expect(test.executor.recordExecutionResult).toHaveBeenCalledExactlyOnceWith({
			status: "error", reason: expect.stringContaining("lists of text only"),
		});
	});

	it("aborts a headless runtime property picker before target creation", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		test.choice.propertyCapture!.property = { kind: "prompt" };
		await test.run();
		expect(test.create).not.toHaveBeenCalled();
		expect(mocks.value).not.toHaveBeenCalled();
		expect(test.executor.signalAbort).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("Configure a named property") }));
	});

	it("routes runtime property selection through the connected prompt provider", async () => {
		const test = fixture("---\nstatus: active\n---\nBody\n");
		test.choice.propertyCapture!.property = { kind: "prompt" };
		test.executor.interactive = true;
		Object.assign(test.executor, { promptProvider: { suggester: vi.fn(async (_labels: string[], handles: string[]) => handles[0]) } });
		await test.run();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "done" });
		expect(mocks.picker).not.toHaveBeenCalled();
	});

	it("runs Templater once for a property capture on a newly created template note without executing it in the initial write", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
		mocks.value.mockResolvedValue("<% tp.file.title %>");
		vi.mocked(templaterParseTemplate).mockResolvedValueOnce("Inbox");
		vi.mocked(overwriteTemplaterOnce).mockImplementationOnce(async () => {
			expect(test.read()).not.toContain("<% tp.file.title %>");
			return false;
		});

		await test.run();

		expect(overwriteTemplaterOnce).toHaveBeenCalledTimes(1);
		expect(templaterParseTemplate).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			"<% tp.file.title %>",
			test.file,
			expect.anything(),
		);
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "Inbox" });
	});

	it("does not write a user-entered Templater tag into a template note before overwriteTemplaterOnce runs", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
		mocks.value.mockResolvedValue("<\uFDD0% tp.file.title %\uFDD0>");
		vi.mocked(overwriteTemplaterOnce).mockImplementationOnce(async () => {
			expect(test.read()).not.toContain("tp.file.title");
			return false;
		});

		await test.run();

		expect(templaterParseTemplate).not.toHaveBeenCalled();
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "<% tp.file.title %>" });
	});

	it("writes safe literal property values before creation-template Templater runs", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
		mocks.template.mockResolvedValue("---\nstatus: draft\n---\n<% tp.frontmatter.status %>\n");
		mocks.value.mockResolvedValue("ready");
		let frontmatterSeenByTemplate: Record<string, unknown> | undefined;
		vi.mocked(overwriteTemplaterOnce).mockImplementationOnce(async () => {
			frontmatterSeenByTemplate = readCaptureFrontmatter(test.read() ?? "");
			return false;
		});

		await test.run();

		expect(frontmatterSeenByTemplate).toEqual({ status: "ready" });
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "ready" });
	});

	it("rejects a missing property before creating a plain note even when the value has Templater tags", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		test.choice.propertyCapture!.createIfMissing = false;
		mocks.value.mockResolvedValue("<% tp.file.title %>");

		await test.run();

		expect(test.create).not.toHaveBeenCalled();
		expect(test.createFolder).not.toHaveBeenCalled();
		expect(templaterParseTemplate).not.toHaveBeenCalled();
		expect(test.executor.recordExecutionResult).toHaveBeenCalledExactlyOnceWith({
			status: "error",
			reason: expect.stringContaining("Property 'status' is missing"),
		});
	});

	it("defers missing-property validation when createWithTemplate can supply the property", async () => {
		const test = fixture();
		test.choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Template.md" };
		test.choice.propertyCapture!.createIfMissing = false;
		mocks.template.mockResolvedValue("<% tp.file.title %>\nBody\n");
		mocks.value.mockResolvedValue("<% tp.file.title %>");
		vi.mocked(overwriteTemplaterOnce).mockImplementationOnce(async () => {
			test.overwrite("---\nstatus: initial\n---\nBody\n");
			return false;
		});
		vi.mocked(templaterParseTemplate).mockResolvedValueOnce("Inbox");

		await test.run();

		expect(test.create).toHaveBeenCalledTimes(1);
		expect(readCaptureFrontmatter(test.read() ?? "")).toEqual({ status: "Inbox" });
	});

	it("does not report a property capture when addToList Templater output is empty on a new note", async () => {
		const notices = (Notice as unknown as { instances: Array<{ message: string }> }).instances;
		notices.length = 0;
		const test = fixture();
		test.choice.createFileIfItDoesntExist.enabled = true;
		test.choice.openFile = true;
		test.choice.propertyCapture!.action = "addToList";
		mocks.value.mockResolvedValue("<%* /* empty */ %>");
		vi.mocked(templaterParseTemplate).mockResolvedValueOnce("");
		const plugin = { settings: { useSelectionAsCaptureValue: false, showCaptureNotification: true } } as QuickAdd;
		const app = {
			vault: {
				adapter: { exists: async (path: string) => path === "" || test.read() !== undefined },
				getAbstractFileByPath: (path: string) => path === test.file.path && test.read() !== undefined ? test.file : null,
				read: async () => test.read() ?? "",
				create: test.create,
				createFolder: test.createFolder,
			},
			workspace: { getActiveFile: () => test.file, getActiveViewOfType: () => null, getLeavesOfType: () => [] },
			fileManager: { processFrontMatter: test.processFrontMatter },
		};

		await new CaptureChoiceEngine(app as unknown as App, plugin, testFormatterRuntime(), test.choice, test.executor).run();

		expect(test.create).toHaveBeenCalledTimes(1);
		expect(test.processFrontMatter).not.toHaveBeenCalled();
		expect(openFile).not.toHaveBeenCalled();
		expect(notices.map((n) => n.message)).toEqual(["Created 'Inbox' — nothing to capture (no content)"]);
		expect(test.executor.recordExecutionResult).toHaveBeenCalledWith({
			status: "success",
			file: test.file,
			effect: "created",
		});
	});
});
