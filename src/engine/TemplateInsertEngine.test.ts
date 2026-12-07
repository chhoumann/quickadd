import { beforeEach, describe, expect, it, vi } from "vitest";

// Simulates structured values collected by the formatter's property
// collector during formatting (Template Property Types).
const { collectedPropertyVars } = vi.hoisted(() => ({
	collectedPropertyVars: new Map<string, unknown>(),
}));

vi.mock("../formatters/completeFormatter", () => {
	class CompleteFormatterMock {
		targetFolderPath: string | null = null;
		setLinkToCurrentFileBehavior() {}
		setTitle() {}
		setPromptRunContext() {}
		setTargetFolderPath(path: string | null) {
			this.targetFolderPath = path;
		}
		// Minimal {{FOLDER}} resolution mirroring the real formatter so the
		// move-path computation can be exercised end-to-end.
		private resolveFolder(input: string): string {
			const full = this.targetFolderPath ?? "";
			const leaf = full.includes("/")
				? full.slice(full.lastIndexOf("/") + 1)
				: full;
			return input
				.replace(/{{FOLDER\|name}}/gi, leaf)
				.replace(/{{FOLDER}}/gi, full);
		}
		async formatTemplateContent(input: string) {
			return await this.formatFileContent(input);
		}
		async formatFileContent(input: string) {
			return input;
		}
		async formatFileName(format: string) {
			return this.resolveFolder(format);
		}
		async formatFolderPath(folder: string) {
			return this.resolveFolder(folder);
		}
		async formatTemplateFilePath(input: string) {
			return input;
		}
		async withTemplatePropertyCollection<T>(work: () => Promise<T>) {
			return await work();
		}
		async withUserTextProtected<T>(work: () => Promise<T>) {
			return await work();
		}
		async withPromptScope<T>(
			_scope: string,
			_input: string,
			work: () => Promise<T>,
		) {
			return await work();
		}
		getAndClearTemplatePropertyVars() {
			const drained = new Map(collectedPropertyVars);
			collectedPropertyVars.clear();
			return drained;
		}
	}

	return { CompleteFormatter: CompleteFormatterMock };
});

import type * as TemplaterIntegration from "../utils/templaterIntegration";

const { realTemplaterIntegration } = vi.hoisted(() => ({
	realTemplaterIntegration: {} as { templaterParseTemplate?: typeof TemplaterIntegration.templaterParseTemplate },
}));

vi.mock("../utils/templaterIntegration", async (importOriginal) => {
	const actual = await importOriginal<typeof TemplaterIntegration>();
	realTemplaterIntegration.templaterParseTemplate = actual.templaterParseTemplate;
	return {
		...actual,
		overwriteTemplaterOnce: vi.fn(),
		templaterParseTemplate: vi.fn(
			async (_app: unknown, content: string) => content,
		),
	};
});

import { templaterParseTemplate } from "../utils/templaterIntegration";
import { TFile, TFolder, MarkdownView, type App } from "obsidian";
import type QuickAdd from "../main";
import type ITemplateChoice from "../types/choices/ITemplateChoice";
import {
	TemplateInsertEngine,
	insertBodyIntoNoteContent,
	isTemplateInsertMode,
	splitTemplateFrontmatter,
	type TemplateInsertModeId,
} from "./TemplateInsertEngine";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";

const TEMPLATE_PATH = "templates/tpl.md";

function makeFile(overrides: Partial<TFile> = {}): TFile {
	const file = new TFile();
	file.path = "notes/My note.md";
	file.basename = "My note";
	file.extension = "md";
	Object.assign(file, overrides);
	return file;
}

function makeTemplateChoice(
	overrides: Partial<ITemplateChoice> = {},
): ITemplateChoice {
	return {
		name: "Meeting note",
		id: "choice-id",
		type: "Template",
		command: false,
		templatePath: TEMPLATE_PATH,
		folder: {
			enabled: false,
			folders: [],
			chooseWhenCreatingNote: false,
			createInSameFolderAsActiveFile: false,
			chooseFromSubfolders: false,
		},
		fileNameFormat: { enabled: false, format: "" },
		appendLink: false,
		openFile: false,
		fileOpening: {
			location: "tab",
			direction: "vertical",
			mode: "source",
			focus: false,
		},
		fileExistsBehavior: { kind: "prompt" },
		...overrides,
	};
}

interface TestHarness {
	app: App;
	modify: ReturnType<typeof vi.fn>;
	frontmatter: Record<string, unknown>;
	replaceSelection: ReturnType<typeof vi.fn>;
	setActiveViewFile: (file: TFile | null) => void;
}

function makeHarness(options: {
	templateContent: string;
	noteContent: string;
	frontmatter?: Record<string, unknown>;
	rootFolders?: string[];
	propertyTypes?: Record<string, string>;
}): TestHarness {
	const templateFile = makeFile({
		path: TEMPLATE_PATH,
		basename: "tpl",
	});

	const modify = vi.fn();
	const frontmatter = options.frontmatter ?? {};
	const replaceSelection = vi.fn();
	const view = { file: null as TFile | null, editor: { replaceSelection } };

	const rootFolders = new Map(
		(options.rootFolders ?? []).map((path) => {
			const folder = new TFolder();
			folder.path = path;
			return [path, folder];
		}),
	);

	const app = {
		vault: {
			getAbstractFileByPath: (path: string) =>
				path === TEMPLATE_PATH
					? templateFile
					: (rootFolders.get(path) ?? null),
			cachedRead: async (file: TFile) =>
				file.path === TEMPLATE_PATH
					? options.templateContent
					: options.noteContent,
			modify,
			// Mirror Obsidian's atomic read-modify-write: read current content,
			// apply the transform, then write via the same `modify` spy so existing
			// modify-call assertions continue to hold.
			process: async (file: TFile, fn: (data: string) => string) => {
				const data =
					file.path === TEMPLATE_PATH
						? options.templateContent
						: options.noteContent;
				const next = fn(data);
				modify(file, next);
				return next;
			},
		},
		fileManager: {
			processFrontMatter: async (
				_file: TFile,
				fn: (fm: Record<string, unknown>) => void,
			) => {
				fn(frontmatter);
			},
		},
		metadataTypeManager: {
			getTypeInfo: (key: string) => ({
				expected: { type: options.propertyTypes?.[key] ?? "text" },
			}),
		},
		workspace: {
			getMostRecentLeaf: () => null,
			getActiveViewOfType: () => view.file ? view : null,
			getLeavesOfType: () => view.file ? [{ view }] : [],
		},
	} as unknown as App;

	return {
		app,
		modify,
		frontmatter,
		replaceSelection,
		setActiveViewFile: (file) => {
			view.file = file;
		},
	};
}

function makeEngine(
	harness: TestHarness,
	file: TFile,
	mode: TemplateInsertModeId,
): TemplateInsertEngine {
	return new TemplateInsertEngine(
		harness.app,
		{} as QuickAdd,
		testFormatterRuntime(),
		file,
		TEMPLATE_PATH,
		mode,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	collectedPropertyVars.clear();
});

describe("isTemplateInsertMode", () => {
	it("accepts all known modes", () => {
		for (const mode of ["cursor", "top", "bottom", "replace"]) {
			expect(isTemplateInsertMode(mode)).toBe(true);
		}
	});

	it("rejects unknown values", () => {
		expect(isTemplateInsertMode("prepend")).toBe(false);
		expect(isTemplateInsertMode(undefined)).toBe(false);
		expect(isTemplateInsertMode(1)).toBe(false);
	});
});

describe("splitTemplateFrontmatter", () => {
	it("returns full content as body when there is no frontmatter", () => {
		const result = splitTemplateFrontmatter("# Heading\nBody");
		expect(result.frontmatterYaml).toBeNull();
		expect(result.body).toBe("# Heading\nBody");
	});

	it("splits frontmatter from body", () => {
		const result = splitTemplateFrontmatter(
			"---\ntags: [a, b]\nstatus: draft\n---\n# Heading\nBody",
		);
		expect(result.frontmatterYaml).toBe("tags: [a, b]\nstatus: draft\n");
		expect(result.body).toBe("# Heading\nBody");
	});

	it("handles frontmatter-only templates", () => {
		const result = splitTemplateFrontmatter("---\nstatus: draft\n---\n");
		expect(result.frontmatterYaml).toBe("status: draft\n");
		expect(result.body.trim()).toBe("");
	});
});

describe("insertBodyIntoNoteContent", () => {
	it.each([
		["a final line break", "# E\n- old\n", "# E\n- old\n\n- tpl V\n"],
		["no final line break", "# E\n- old", "# E\n- old\n\n- tpl V\n"],
		["a trailing blank line", "# E\n- old\n\n", "# E\n- old\n\n- tpl V\n"],
		["blank lines with spaces", "# E\n- old\n  \n\t\n", "# E\n- old\n\n- tpl V\n"],
		["CRLF line breaks", "# E\r\n- old\r\n\r\n", "# E\r\n- old\n\n- tpl V\n"],
	])("appends to the bottom after exactly one blank line, for a note ending with %s (#1958)", (_, note, expected) => {
		expect(insertBodyIntoNoteContent(note, "- tpl V\n", "bottom").content).toBe(expected);
	});

	it("adds no blank line above the template in an empty note (#1958)", () => {
		expect(insertBodyIntoNoteContent("", "- tpl V\n", "bottom").content).toBe("- tpl V\n");
		expect(insertBodyIntoNoteContent("\n\n", "- tpl V\n", "bottom").content).toBe("- tpl V\n");
	});

	it("keeps the last line's own trailing spaces at the bottom", () => {
		expect(insertBodyIntoNoteContent("- old  \n", "new", "bottom").content).toBe(
			"- old  \n\nnew",
		);
	});

	it("inserts at the top when the note has no frontmatter", () => {
		expect(insertBodyIntoNoteContent("existing", "new", "top").content).toBe(
			"new\nexisting",
		);
	});

	it("inserts below the note's frontmatter for top", () => {
		const note = "---\ntitle: Note\n---\nexisting";
		expect(insertBodyIntoNoteContent(note, "new", "top").content).toBe(
			"---\ntitle: Note\n---\nnew\nexisting",
		);
	});

	it("does not glue onto the fence for a frontmatter-only note with no trailing newline (#526 regression)", () => {
		expect(insertBodyIntoNoteContent("---\ntitle: Note\n---", "new", "top").content).toBe(
			"---\ntitle: Note\n---\nnew\n",
		);
		expect(insertBodyIntoNoteContent("---\n---", "new", "top").content).toBe(
			"---\n---\nnew\n",
		);
	});

	it("ends the inserted block on its own line, with a blank-line separation when the body already ends in a newline", () => {
		// A single-line body (no trailing newline) lands tight against the next line...
		expect(
			insertBodyIntoNoteContent("---\nt: 1\n---\nExisting body", "## Block\nLine", "top").content,
		).toBe("---\nt: 1\n---\n## Block\nLine\nExisting body");
		// ...but a body that already ends in a newline keeps a blank-line separation.
		expect(insertBodyIntoNoteContent("Existing", "Block\n", "top").content).toBe(
			"Block\n\nExisting",
		);
	});

	it("preserves CRLF frontmatter when inserting at top", () => {
		expect(
			insertBodyIntoNoteContent("---\r\nt: 1\r\n---\r\nBody", "new", "top").content,
		).toBe("---\r\nt: 1\r\n---\r\nnew\nBody");
	});

	it("keeps the blank line separating the note's frontmatter from its body (issue #1538)", () => {
		// Symmetric with the no-separator note above: the block lands tight against
		// the following line, and the note's separator line stays where it was.
		expect(insertBodyIntoNoteContent("---\na: 1\n---\n\nBody\n", "TPL", "top").content).toBe(
			"---\na: 1\n---\n\nTPL\nBody\n",
		);
		// A body that already ends in a newline still gets exactly ONE blank line of
		// separation below it (it used to get two, by stacking onto the separator).
		expect(
			insertBodyIntoNoteContent("---\na: 1\n---\n\nBody\n", "TPL\n", "top").content,
		).toBe("---\na: 1\n---\n\nTPL\n\nBody\n");
	});

	it("does not double the blank line for a template whose own body starts blank", () => {
		// splitTemplateFrontmatter keeps the template's separator newline, so this is
		// the shape every "---\nfm\n---\n\nContent" template produces.
		const { body } = splitTemplateFrontmatter("---\nt: x\n---\n\nContent");
		expect(body).toBe("\nContent");
		expect(insertBodyIntoNoteContent("---\na: 1\n---\n\nExisting", body, "top").content).toBe(
			"---\na: 1\n---\n\nContent\n\nExisting",
		);
	});
});

describe("TemplateInsertEngine.apply", () => {
	it("replace: overwrites the note with the formatted template", async () => {
		const harness = makeHarness({
			templateContent: "TEMPLATE_CONTENT",
			noteContent: "OLD",
		});
		const file = makeFile();

		const result = await makeEngine(harness, file, "replace").apply();

		expect(result).toBe(file);
		expect(harness.modify).toHaveBeenCalledWith(file, "TEMPLATE_CONTENT");
	});

	it("bottom: appends the template body to the note", async () => {
		const harness = makeHarness({
			templateContent: "TEMPLATE_CONTENT",
			noteContent: "EXISTING",
		});
		const file = makeFile();

		await makeEngine(harness, file, "bottom").apply();

		expect(harness.modify).toHaveBeenCalledWith(
			file,
			"EXISTING\n\nTEMPLATE_CONTENT",
		);
	});

	it("bottom: drops the template's leading blank lines, such as the one after its frontmatter (#1958)", async () => {
		const harness = makeHarness({
			templateContent: "---\nstatus: draft\n---\n\n\nTEMPLATE_CONTENT",
			noteContent: "EXISTING\n",
		});
		const file = makeFile();

		await makeEngine(harness, file, "bottom").apply();

		expect(harness.modify).toHaveBeenCalledWith(file, "EXISTING\n\nTEMPLATE_CONTENT");
	});

	it("top: inserts body below note frontmatter and keeps existing scalar values", async () => {
		const harness = makeHarness({
			templateContent: "---\nstatus: draft\npriority: high\n---\nTPL_BODY",
			noteContent: "---\nstatus: done\n---\nEXISTING",
			frontmatter: { status: "done" },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.modify).toHaveBeenCalledWith(
			file,
			"---\nstatus: done\n---\nTPL_BODY\nEXISTING",
		);
		// Existing note value wins; missing property is filled from template.
		expect(harness.frontmatter).toEqual({
			status: "done",
			priority: "high",
		});
	});

	it("top: fills empty existing properties from the template", async () => {
		const harness = makeHarness({
			templateContent: "---\nstatus: draft\n---\nTPL_BODY",
			noteContent: "EXISTING",
			frontmatter: { status: null },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter).toEqual({ status: "draft" });
	});

	it("top: merges legitimately-named 'prototype'/'constructor' properties without dropping them or polluting (guard is collateral-free)", async () => {
		const harness = makeHarness({
			templateContent:
				"---\nprototype: Board A\nconstructor: Class notes\nstatus: draft\n---\nTPL_BODY",
			noteContent: "EXISTING",
		});
		const file = makeFile();

		try {
			await makeEngine(harness, file, "top").apply();

			// Leaf keys named `prototype`/`constructor` are legitimate user metadata
			// and must still merge - the guard only blocks prototype-pollution
			// traversal, not these names outright. `constructor` only merges once
			// the existing-value check looks at own (not inherited) properties.
			expect(harness.frontmatter).toEqual({
				prototype: "Board A",
				constructor: "Class notes",
				status: "draft",
			});
			// And nothing leaked onto the global prototype.
			expect(({} as Record<string, unknown>).prototype).toBeUndefined();
		} finally {
			delete (Object.prototype as Record<string, unknown>).prototype;
		}
	});

	it("frontmatter-only template: merges properties without touching the body", async () => {
		const harness = makeHarness({
			templateContent: "---\nstatus: draft\n---\n",
			noteContent: "EXISTING",
		});
		const file = makeFile();

		await makeEngine(harness, file, "bottom").apply();

		expect(harness.modify).not.toHaveBeenCalled();
		expect(harness.frontmatter).toEqual({ status: "draft" });
	});

	it("cursor: inserts the template body via the active editor", async () => {
		const harness = makeHarness({
			templateContent: "TEMPLATE_CONTENT",
			noteContent: "EXISTING",
		});
		const file = makeFile();
		harness.setActiveViewFile(file);

		const result = await makeEngine(harness, file, "cursor").apply();

		expect(result).toBe(file);
		expect(harness.replaceSelection).toHaveBeenCalledWith("TEMPLATE_CONTENT");
		expect(harness.modify).not.toHaveBeenCalled();
	});

	it.each([
		{ marked: false, sameFile: false },
		{ marked: true, sameFile: false },
		{ marked: false, sameFile: true },
		{ marked: true, sameFile: true },
	])("cursor: keeps original editor (marked: $marked, same file: $sameFile)", async ({ marked, sameFile }) => {
		const harness = makeHarness({ templateContent: marked ? "new{{CURSOR}} text" : "new text", noteContent: "old" });
		const file = makeFile();
		harness.setActiveViewFile(file);
		const original = harness.app.workspace.getActiveViewOfType(MarkdownView)!;
		let value = "old";
		Object.assign(original.editor, {
			getCursor: () => ({ line: 0, ch: 0 }),
			listSelections: () => [{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } }],
			posToOffset: ({ ch }: { ch: number }) => ch,
			offsetToPos: (ch: number) => ({ line: 0, ch }),
			getValue: () => value,
			transaction: vi.fn(({ changes }: { changes: { text: string }[] }) => { value = changes[0].text + value; }),
			setSelections: vi.fn(),
		});
		const other = {
			file: sameFile ? file : makeFile({ path: "other.md" }),
			getMode: () => "source",
			editor: {
				replaceSelection: vi.fn(),
				setCursor: vi.fn(),
				getValue: () => value,
				offsetToPos: (ch: number) => ({ line: 0, ch }),
			},
		};
		vi.mocked(templaterParseTemplate).mockImplementationOnce(async (_app, content) => {
			vi.spyOn(harness.app.workspace, "getActiveViewOfType").mockReturnValue(other as unknown as MarkdownView);
			return content;
		});
		const engine = makeEngine(harness, file, "cursor");
		await engine.apply();
		engine.placeCursor(file);
		if (marked) expect(value).toBe("new textold");
		else expect(harness.replaceSelection).toHaveBeenCalledWith("new text");
		expect(other.editor.replaceSelection).not.toHaveBeenCalled();
		expect(other.editor.setCursor).not.toHaveBeenCalled();
	});

	it.each(["detached", "reused", "replaced editor"])("cursor: aborts before body and YAML writes when the original editor is %s", async (change) => {
		const harness = makeHarness({ templateContent: "---\nadded: yes\n---\nnew{{CURSOR}} text", noteContent: "old" });
		const file = makeFile();
		harness.setActiveViewFile(file);
		const view = harness.app.workspace.getActiveViewOfType(MarkdownView)!;
		vi.mocked(templaterParseTemplate).mockImplementationOnce(async (_app, content) => {
			if (change === "detached") vi.spyOn(harness.app.workspace, "getLeavesOfType").mockReturnValue([]);
			else if (change === "reused") view.file = makeFile({ path: "other.md" });
			else view.editor = { replaceSelection: vi.fn() } as unknown as MarkdownView["editor"];
			return content;
		});
		await expect(makeEngine(harness, file, "cursor").apply()).rejects.toThrow("original editor was closed or changed notes");
		expect(harness.replaceSelection).not.toHaveBeenCalled();
		expect(harness.modify).not.toHaveBeenCalled();
		expect(harness.frontmatter).toEqual({});
	});

	it("cursor: skips whitespace-only body from frontmatter-only templates", async () => {
		const harness = makeHarness({
			templateContent: "---\nstatus: draft\n---\n\n",
			noteContent: "EXISTING",
		});
		const file = makeFile();
		harness.setActiveViewFile(file);

		await makeEngine(harness, file, "cursor").apply();

		expect(harness.replaceSelection).not.toHaveBeenCalled();
		expect(harness.frontmatter).toEqual({ status: "draft" });
	});

	it("top: preserves structured property values collected during formatting", async () => {
		// The formatter leaves a YAML placeholder ([]) for structured values
		// and reports them via the property collector.
		const harness = makeHarness({
			templateContent: "---\ntags: []\ncount: 0\n---\nTPL_BODY",
			noteContent: "EXISTING",
		});
		collectedPropertyVars.set("tags", ["work", "meeting"]);
		collectedPropertyVars.set("count", 42);
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter).toEqual({
			tags: ["work", "meeting"],
			count: 42,
		});
	});

	it("top: adds distinct structured template values to existing tags (#1628)", async () => {
		const harness = makeHarness({
			templateContent: "---\ntags: []\n---\nTPL_BODY",
			noteContent: "---\ntags: [keep]\n---\nEXISTING",
			frontmatter: { tags: ["keep"] },
		});
		collectedPropertyVars.set("tags", ["work"]);
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter).toEqual({ tags: ["keep", "work"] });
	});

	it("unions set-like properties in stable order and de-duplicates values", async () => {
		const harness = makeHarness({
			templateContent: "---\ntopics: [shared, template]\n---\n",
			noteContent: "---\ntopics: [existing, shared]\n---\nEXISTING",
			frontmatter: { topics: ["existing", "shared"] },
			propertyTypes: { topics: "multitext" },
		});
		const file = makeFile();

		await makeEngine(harness, file, "bottom").apply();
		await makeEngine(harness, file, "bottom").apply();

		expect(harness.frontmatter).toEqual({
			topics: ["existing", "shared", "template"],
		});
	});

	it("does not normalize existing set-like values when the template adds nothing", async () => {
		const existingTags = ["work", "work", ""];
		const harness = makeHarness({
			templateContent: "---\ntags: [work, \"\"]\n---\n",
			noteContent: "---\ntags: [work, work, \"\"]\n---\nEXISTING",
			frontmatter: { tags: existingTags },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter.tags).toBe(existingTags);
	});

	it("preserves the existing list verbatim when appending template-only values", async () => {
		const harness = makeHarness({
			templateContent: "---\ntags: [work, template]\n---\n",
			noteContent: "---\ntags: [work, work, \"\"]\n---\nEXISTING",
			frontmatter: { tags: ["work", "work", ""] },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter.tags).toEqual([
			"work",
			"work",
			"",
			"template",
		]);
	});

	it("combines scalar values for reserved set-like properties only when needed", async () => {
		const harness = makeHarness({
			templateContent: "---\naliases: Template alias\n---\n",
			noteContent: "---\naliases: Existing alias\n---\nEXISTING",
			frontmatter: { aliases: "Existing alias" },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter).toEqual({
			aliases: ["Existing alias", "Template alias"],
		});
	});

	it("keeps unknown arrays unchanged instead of assuming every list is set-like", async () => {
		const harness = makeHarness({
			templateContent: "---\nsteps: [template]\n---\n",
			noteContent: "---\nsteps: [existing]\n---\nEXISTING",
			frontmatter: { steps: ["existing"] },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter).toEqual({ steps: ["existing"] });
	});

	it("fills an empty array from the template", async () => {
		const harness = makeHarness({
			templateContent: "---\ntags: [work]\n---\n",
			noteContent: "---\ntags: []\n---\nEXISTING",
			frontmatter: { tags: [] },
		});
		const file = makeFile();

		await makeEngine(harness, file, "top").apply();

		expect(harness.frontmatter).toEqual({ tags: ["work"] });
	});

	it.each([
		["a missing property", {}],
		["an empty property", { tags: [] }],
	])(
		"de-duplicates a set-like template array when filling %s",
		async (_description, frontmatter) => {
			const harness = makeHarness({
				templateContent: "---\ntags: [work, work, \"\"]\n---\n",
				noteContent: "EXISTING",
				frontmatter,
			});
			const file = makeFile();

			await makeEngine(harness, file, "top").apply();

			expect(harness.frontmatter).toEqual({ tags: ["work"] });
		},
	);

	it("cursor: throws when the note is not open in the active editor", async () => {
		const harness = makeHarness({
			templateContent: "TEMPLATE_CONTENT",
			noteContent: "EXISTING",
		});
		const file = makeFile();

		await expect(makeEngine(harness, file, "cursor").apply()).rejects.toThrow(
			/not open in the active editor/,
		);
	});
});

describe("TemplateInsertEngine.computeChoiceTargetPath", () => {
	function makePathHarness() {
		return makeHarness({ templateContent: "", noteContent: "" });
	}

	it("returns renamed path in the note's folder when only file name format is set", async () => {
		const harness = makePathHarness();
		const file = makeFile({ parent: { path: "notes" } as TFile["parent"] });
		const choice = makeTemplateChoice({
			fileNameFormat: { enabled: true, format: "Renamed" },
		});

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBe("notes/Renamed.md");
	});

	it("uses the choice's single configured folder", async () => {
		const harness = makePathHarness();
		const file = makeFile({ parent: { path: "notes" } as TFile["parent"] });
		const choice = makeTemplateChoice({
			folder: {
				enabled: true,
				folders: ["Meetings"],
				chooseWhenCreatingNote: false,
				createInSameFolderAsActiveFile: false,
				chooseFromSubfolders: false,
			},
		});

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBe("Meetings/My note.md");
	});

	it("ignores a stale {{FOLDER}} target left by apply() when computing the move path (#1258)", async () => {
		const harness = makePathHarness();
		const file = makeFile({ parent: { path: "Inbox" } as TFile["parent"] });
		const choice = makeTemplateChoice({
			folder: {
				enabled: true,
				folders: ["Projects/Acme"],
				chooseWhenCreatingNote: false,
				createInSameFolderAsActiveFile: false,
				chooseFromSubfolders: false,
			},
			fileNameFormat: { enabled: true, format: "{{FOLDER|name}} - Renamed" },
		});

		const engine = makeEngine(harness, file, "replace");
		// Simulate apply() having pointed {{FOLDER}} at the note's own folder.
		(
			engine as unknown as {
				formatter: { setTargetFolderPath(p: string | null): void };
			}
		).formatter.setTargetFolderPath("Inbox");

		const target = await engine.computeChoiceTargetPath(choice);

		// {{FOLDER|name}} must reflect the choice's destination folder (Acme),
		// not the stale note folder (Inbox).
		expect(target).toBe("Projects/Acme/Acme - Renamed.md");
	});

	it("returns null when the folder requires a runtime picker", async () => {
		const harness = makePathHarness();
		const file = makeFile();

		for (const folderOverride of [
			{ chooseWhenCreatingNote: true },
			{ chooseFromSubfolders: true },
		]) {
			const choice = makeTemplateChoice({
				folder: {
					enabled: true,
					folders: ["A", "B"],
					chooseWhenCreatingNote: false,
					createInSameFolderAsActiveFile: false,
					chooseFromSubfolders: false,
					...folderOverride,
				},
			});

			const target = await makeEngine(
				harness,
				file,
				"replace",
			).computeChoiceTargetPath(choice);

			expect(target).toBeNull();
		}
	});

	it("returns null with multiple configured folders", async () => {
		const harness = makePathHarness();
		const file = makeFile();
		const choice = makeTemplateChoice({
			folder: {
				enabled: true,
				folders: ["A", "B"],
				chooseWhenCreatingNote: false,
				createInSameFolderAsActiveFile: false,
				chooseFromSubfolders: false,
			},
		});

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBeNull();
	});

	it("strips a duplicated folder prefix from the formatted name", async () => {
		const harness = makePathHarness();
		const file = makeFile({ parent: { path: "notes" } as TFile["parent"] });
		const choice = makeTemplateChoice({
			folder: {
				enabled: true,
				folders: ["Meetings"],
				chooseWhenCreatingNote: false,
				createInSameFolderAsActiveFile: false,
				chooseFromSubfolders: false,
			},
			fileNameFormat: { enabled: true, format: "Meetings/Renamed" },
		});

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBe("Meetings/Renamed.md");
	});

	it("treats a formatted name starting with an existing root folder as vault-relative when no folder is configured", async () => {
		const harness = makeHarness({
			templateContent: "",
			noteContent: "",
			rootFolders: ["Projects"],
		});
		const file = makeFile({ parent: { path: "notes" } as TFile["parent"] });
		const choice = makeTemplateChoice({
			fileNameFormat: { enabled: true, format: "Projects/Renamed" },
		});

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBe("Projects/Renamed.md");
	});

	it("keeps a path-containing name relative to the note's folder when the first segment is not a root folder", async () => {
		const harness = makePathHarness();
		const file = makeFile({ parent: { path: "notes" } as TFile["parent"] });
		const choice = makeTemplateChoice({
			fileNameFormat: { enabled: true, format: "Sub/Renamed" },
		});

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBe("notes/Sub/Renamed.md");
	});

	it("keeps the current path when neither folder nor file name format are configured", async () => {
		const harness = makePathHarness();
		const file = makeFile({ parent: { path: "notes" } as TFile["parent"] });
		const choice = makeTemplateChoice();

		const target = await makeEngine(
			harness,
			file,
			"replace",
		).computeChoiceTargetPath(choice);

		expect(target).toBe(file.path);
	});
});

describe("TemplateInsertEngine Templater flush before completion hooks", () => {
	it("suppresses completion hooks in top/bottom mode when flushing the editor fails", async () => {
		const file = makeFile();
		let editorText = "EXISTING";
		const save = vi.fn()
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error("save failed in processNote"))
			.mockRejectedValueOnce(new Error("save failed in flushNote"));
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file,
			getMode: () => "source",
			save,
			editor: {
				getValue: () => editorText,
				offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
				transaction: ({ changes }: { changes: Array<{ from: { ch: number }; to: { ch: number }; text: string }> }) => {
					for (const change of changes) {
						editorText = editorText.slice(0, change.from.ch) + change.text + editorText.slice(change.to.ch);
					}
				},
			},
		});
		const templateFile = makeFile({ path: TEMPLATE_PATH, basename: "tpl" });
		const app = {
			vault: {
				getAbstractFileByPath: (path: string) => (path === TEMPLATE_PATH ? templateFile : null),
				cachedRead: async (target: TFile) => (target.path === TEMPLATE_PATH ? "<% 'NEW' %>" : "EXISTING"),
				read: async () => "EXISTING",
			},
			workspace: {
				getMostRecentLeaf: () => null,
				getActiveViewOfType: () => view,
				getLeavesOfType: () => [{ view }],
				trigger,
			},
			plugins: {
				plugins: {
					"templater-obsidian": {
						templater: {
							files_with_pending_templates: new Set<string>(),
							functions_generator: { teardown },
							parse_template: async () => "NEW",
						},
					},
				},
			},
		} as unknown as App;
		vi.mocked(templaterParseTemplate).mockImplementationOnce((...args) =>
			realTemplaterIntegration.templaterParseTemplate!(...args),
		);

		const engine = new TemplateInsertEngine(
			app,
			{} as QuickAdd,
			testFormatterRuntime(),
			file,
			TEMPLATE_PATH,
			"top",
		);

		await expect(engine.apply()).rejects.toThrow("save failed in flushNote");
		expect(editorText).toBe("NEW\nEXISTING");
		expect(trigger).not.toHaveBeenCalled();
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it("waits for an in-flight view save before firing completion hooks at cursor", async () => {
		const file = makeFile();
		const events: string[] = [];
		const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file,
			getMode: () => "source",
			saving: true,
			save: vi.fn(async () => {
				events.push("save-called");
				setTimeout(() => {
					(view as unknown as { saving: boolean }).saving = false;
					events.push("save-settled");
				}, 25);
			}),
			editor: {
				replaceSelection: vi.fn(),
			},
		});
		const trigger = vi.fn(() => { events.push("trigger"); });
		const teardown = vi.fn(async () => { events.push("teardown"); });
		const templateFile = makeFile({ path: TEMPLATE_PATH, basename: "tpl" });
		const app = {
			vault: {
				getAbstractFileByPath: (path: string) => (path === TEMPLATE_PATH ? templateFile : null),
				cachedRead: async () => "<% 'NEW' %>",
				read: async () => "NEW",
			},
			workspace: {
				getMostRecentLeaf: () => null,
				getActiveViewOfType: () => view,
				getLeavesOfType: () => [{ view }],
				trigger,
			},
			plugins: {
				plugins: {
					"templater-obsidian": {
						templater: {
							files_with_pending_templates: new Set<string>(),
							functions_generator: { teardown },
							parse_template: async () => "NEW",
						},
					},
				},
			},
		} as unknown as App;
		vi.mocked(templaterParseTemplate).mockImplementationOnce((...args) =>
			realTemplaterIntegration.templaterParseTemplate!(...args),
		);

		const engine = new TemplateInsertEngine(
			app,
			{} as QuickAdd,
			testFormatterRuntime(),
			file,
			TEMPLATE_PATH,
			"cursor",
		);

		await engine.apply();

		expect(events).toEqual(["save-called", "save-settled", "trigger", "teardown"]);
	});

	it("flushes the body edit before merging frontmatter so merged properties are not reverted by a trailing editor save", async () => {
		const file = makeFile();
		let editorText = "EXISTING";
		const events: string[] = [];
		const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file,
			getMode: () => "source",
			save: vi.fn(async () => { events.push("save"); }),
			editor: {
				getValue: () => editorText,
				offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
				transaction: ({ changes }: { changes: Array<{ from: { ch: number }; to: { ch: number }; text: string }> }) => {
					for (const change of changes) {
						editorText = editorText.slice(0, change.from.ch) + change.text + editorText.slice(change.to.ch);
					}
				},
			},
		});
		const trigger = vi.fn(() => { events.push("trigger"); });
		const teardown = vi.fn(async () => { events.push("teardown"); });
		const templateFile = makeFile({ path: TEMPLATE_PATH, basename: "tpl" });
		const frontmatter: Record<string, unknown> = {};
		const app = {
			vault: {
				getAbstractFileByPath: (path: string) => (path === TEMPLATE_PATH ? templateFile : null),
				cachedRead: async (target: TFile) =>
					target.path === TEMPLATE_PATH ? "---\nadded: yes\n---\n<% 'NEW' %>" : "EXISTING",
				read: async () => "EXISTING",
			},
			fileManager: {
				processFrontMatter: async (_target: TFile, fn: (fm: Record<string, unknown>) => void) => {
					events.push("processFrontMatter");
					fn(frontmatter);
				},
			},
			metadataTypeManager: {
				getTypeInfo: () => ({ expected: { type: "text" } }),
			},
			workspace: {
				getMostRecentLeaf: () => null,
				getActiveViewOfType: () => view,
				getLeavesOfType: () => [{ view }],
				trigger,
			},
			plugins: {
				plugins: {
					"templater-obsidian": {
						templater: {
							files_with_pending_templates: new Set<string>(),
							functions_generator: { teardown },
							parse_template: async () => "---\nadded: yes\n---\nNEW",
						},
					},
				},
			},
		} as unknown as App;
		vi.mocked(templaterParseTemplate).mockImplementationOnce((...args) =>
			realTemplaterIntegration.templaterParseTemplate!(...args),
		);

		const engine = new TemplateInsertEngine(
			app,
			{} as QuickAdd,
			testFormatterRuntime(),
			file,
			TEMPLATE_PATH,
			"top",
		);

		await engine.apply();

		expect(frontmatter).toEqual({ added: "yes" });
		const fmIndex = events.indexOf("processFrontMatter");
		expect(fmIndex).toBeGreaterThan(-1);
		// No editor save may run after processFrontMatter writes merged frontmatter.
		expect(events.slice(fmIndex + 1)).toEqual(["trigger", "teardown"]);
	});

	it("flushes an open editor before firing completion hooks on an empty Templater insert in top/bottom mode", async () => {
		const file = makeFile();
		const events: string[] = [];
		const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
			file,
			getMode: () => "source",
			save: vi.fn(async () => { events.push("save"); }),
			editor: { getValue: () => "unsaved typing" },
		});
		const trigger = vi.fn(() => { events.push("trigger"); });
		const teardown = vi.fn(async () => { events.push("teardown"); });
		const templateFile = makeFile({ path: TEMPLATE_PATH, basename: "tpl" });
		const app = {
			vault: {
				getAbstractFileByPath: (path: string) => (path === TEMPLATE_PATH ? templateFile : null),
				cachedRead: async () => "<%* /* side effect only */ %>",
				read: async () => "unsaved typing",
			},
			workspace: {
				getMostRecentLeaf: () => null,
				getActiveViewOfType: () => view,
				getLeavesOfType: () => [{ view }],
				trigger,
			},
			plugins: {
				plugins: {
					"templater-obsidian": {
						templater: {
							files_with_pending_templates: new Set<string>(),
							functions_generator: { teardown },
							parse_template: async () => "",
						},
					},
				},
			},
		} as unknown as App;
		vi.mocked(templaterParseTemplate).mockImplementationOnce((...args) =>
			realTemplaterIntegration.templaterParseTemplate!(...args),
		);

		const engine = new TemplateInsertEngine(
			app,
			{} as QuickAdd,
			testFormatterRuntime(),
			file,
			TEMPLATE_PATH,
			"top",
		);

		await engine.apply();

		expect(events).toEqual(["save", "trigger", "teardown"]);
	});
});
