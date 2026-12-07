import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import realMoment from "moment";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { FIELD_VARIABLE_PREFIX } from "../constants";
import { assertCreatableFilePath } from "../engine/assertCreatableFilePath";
import type { RunClocks } from "../types/dateOrigin";
import { parseFileToken } from "../utils/fileSyntax";
import { normalizeGeneratedFilePath } from "../utils/generatedFilePath";
import { CompleteFormatter } from "./completeFormatter";
import { FileNameDisplayFormatter } from "./fileNameDisplayFormatter";

/**
 * The file-name preview and the run are one pipeline with two sets of values.
 * So once the answers are in (as on the one-page form, which seeds them), the
 * preview must show the name the run creates, and an error whenever the run
 * would abort. Each case here goes through both.
 */

vi.mock("../logger/logManager", () => ({
	log: { logMessage: vi.fn(), logWarning: vi.fn(), logError: vi.fn() },
}));

interface Case {
	format: string;
	answers?: Record<string, unknown>;
	folder?: string | null;
	globals?: Record<string, string>;
	templates?: Record<string, string>;
	activeFile?: { basename: string; path: string; parent: { path: string } } | null;
}

const CLOCKS: RunClocks = {
	now: new Date(2026, 8, 7, 14, 30, 0),
	date: new Date(2026, 8, 7, 14, 30, 0),
};
const FILE_KEY = parseFileToken("Projects")?.variableKey ?? "";
const DUE = `@date:${new Date(2026, 7, 15, 12, 0, 0).toISOString()}`;

function makeApp(test: Case): App {
	const templates = test.templates ?? {};
	const file = (path: string) => Object.assign(new TFile(), {
		path, extension: "md", basename: path.replace(/\.md$/, ""),
	});
	return {
		workspace: {
			getActiveFile: () => test.activeFile ?? null,
			getActiveViewOfType: () => null,
			getMostRecentLeaf: () => null,
		},
		vault: {
			getMarkdownFiles: () => [],
			getAbstractFileByPath: (path: string) => (path in templates ? file(path) : null),
			cachedRead: async (target: { path: string }) => templates[target.path],
		},
		metadataCache: { getFileCache: () => null, getAllPropertyInfos: () => ({}) },
		fileManager: { generateMarkdownLink: (target: { basename: string }) => `[[${target.basename}]]` },
	} as unknown as App;
}

function makePlugin(test: Case) {
	return {
		settings: {
			globalVariables: test.globals ?? {},
			choices: [],
			inputPrompt: "single-line",
			enableTemplatePropertyTypes: false,
			templateFolderPath: "",
		},
		getTemplateFiles: () => [],
	} as never;
}

/** What the run names the note, or the message it aborts with. */
async function runName(test: Case): Promise<{ name: string } | { aborts: string }> {
	const app = makeApp(test);
	const plugin = makePlugin(test);
	const executor = {
		...createChoiceExecutor(),
		variables: new Map(Object.entries(test.answers ?? {})),
		clocks: CLOCKS,
		interactive: false,
	};
	const formatter = new CompleteFormatter(app, plugin, executor, testFormatterRuntime(app, plugin));
	formatter.setTargetFolderPath(test.folder ?? null);
	try {
		const name = normalizeGeneratedFilePath(
			await formatter.formatFileName(test.format, "noteTitle"),
			"File name",
		);
		assertCreatableFilePath(name);
		return { name };
	} catch (error) {
		return { aborts: error instanceof Error ? error.message : String(error) };
	}
}

async function previewName(test: Case): Promise<{ text: string; errors: string[] }> {
	const formatter = new FileNameDisplayFormatter(makeApp(test), makePlugin(test));
	formatter.setRunClocks(CLOCKS);
	formatter.setTargetFolderPath(test.folder ?? null);
	formatter.seedAnswers(test.answers ?? {});
	const text = await formatter.format(test.format);
	return {
		text,
		errors: formatter.diagnostics.list()
			.filter((entry) => entry.severity === "error")
			.map((entry) => entry.message),
	};
}

const originalMoment = (window as unknown as { moment?: unknown }).moment;
beforeAll(() => {
	(window as unknown as { moment: unknown }).moment = realMoment;
});
afterAll(() => {
	(window as unknown as { moment?: unknown }).moment = originalMoment;
});
beforeEach(() => {
	vi.clearAllMocks();
});

const NAMES: Array<[string, Case, string]> = [
	["plain text", { format: "Meeting notes" }, "Meeting notes"],
	["{{DATE}} in the run's day", { format: "{{DATE}} log" }, "2026-09-07 log"],
	["{{DATE:format}}", { format: "{{DATE:YYYY-MM}}/{{DATE:DD}}" }, "2026-09/07"],
	["{{DATE}} with an offset", { format: "{{DATE+1}}" }, "2026-09-08"],
	["a named value", { format: "{{VALUE:title}}", answers: { title: "My Note" } }, "My Note"],
	["the unnamed value", { format: "Note {{VALUE}}", answers: { value: "Atlas" } }, "Note Atlas"],
	["{{NAME}}", { format: "{{NAME}}", answers: { value: "Atlas" } }, "Atlas"],
	["an empty answer", { format: "Note {{VALUE:title}}", answers: { title: "" } }, "Note"],
	["an empty answer, which a named value's default does not replace", { format: "{{VALUE:title|Untitled}}", answers: { title: "" } }, ""],
	["a case transform", { format: "{{VALUE:title|case:kebab}}", answers: { title: "My Big Note" } }, "my-big-note"],
	["an escaped pipe in a label", { format: "{{VALUE:title|label:A \\| B}}", answers: { title: "Atlas" } }, "Atlas"],
	["folders from values", { format: "Notes/{{VALUE:area}}/{{VALUE:title}}", answers: { area: "Work", title: "Atlas" } }, "Notes/Work/Atlas"],
	["a backslash as a separator", { format: "Notes\\{{VALUE:title}}", answers: { title: "Atlas" } }, "Notes/Atlas"],
	["a backslash-n, which is not a line break in a name", { format: "Notes\\nested", }, "Notes/nested"],
	["{{FOLDER}} with a target folder", { format: "{{FOLDER}}/index", folder: "/Projects/Atlas/" }, "Projects/Atlas/index"],
	["{{FOLDER}} with none", { format: "{{FOLDER}}/index", folder: null }, "/index"],
	["a kept .md extension", { format: "{{VALUE:title}}.md", answers: { title: "Atlas" } }, "Atlas.md"],
	["a trailing dot and spaces", { format: "{{VALUE:title}}. ", answers: { title: "Atlas" } }, "Atlas"],
	["a line break inside an answer", { format: "{{VALUE:title}}", answers: { title: "Line one\nLine two" } }, "Line one Line two"],
	["an answered {{VDATE}}", { format: "{{VDATE:due,YYYY-MM-DD}} due", answers: { due: DUE } }, "2026-08-15 due"],
	["an answered {{VDATE}} with the default format", { format: "{{VDATE:due}}", answers: { due: DUE } }, "2026-08-15"],
	["a {{VALUE}} that reuses a {{VDATE}}", { format: "{{VDATE:due,YYYY}} {{VALUE:due}}", answers: { due: DUE } }, "2026 2026"],
	["a snapped {{VDATE}}", { format: "{{VDATE:due,YYYY-MM-DD|startof:month}}", answers: { due: DUE } }, "2026-08-01"],
	["an answered {{FIELD}}", { format: "{{FIELD:status}} tasks", answers: { [`${FIELD_VARIABLE_PREFIX}status`]: "Open" } }, "Open tasks"],
	["a named {{FIELD}} reused as a value", { format: "{{FIELD:status|name:state}} {{VALUE:state}}", answers: { state: "Open" } }, "Open Open"],
	["an answered {{MVALUE}}", { format: "Total {{MVALUE}}", answers: { mvalue: "42" } }, "Total 42"],
	["a picked {{FILE}}", { format: "About {{FILE:Projects}}", answers: { [FILE_KEY]: "@file:Projects/Atlas.md" } }, "About Atlas"],
	["a global snippet", { format: "{{GLOBAL_VAR:prefix}}{{VALUE:title}}", globals: { prefix: "{{DATE:YYYY}} " }, answers: { title: "Atlas" } }, "2026 Atlas"],
	["an included template", { format: "{{TEMPLATE:Naming.md}} final", templates: { "Naming.md": "{{DATE:YYYY}} {{VALUE:title}}\n" }, answers: { title: "Atlas" } }, "2026 Atlas final"],
	["an included template's {{title}}, which has no title yet", { format: "{{TEMPLATE:Naming.md}}x", templates: { "Naming.md": "[{{title}}]" } }, "[]x"],
	["an escaped pipe a global snippet brought in", { format: "{{GLOBAL_VAR:g}}", globals: { g: "{{VALUE:title\\|case:upper}}" }, answers: { title: "Atlas" } }, "ATLAS"],
	["link tokens, which a file name leaves literal", { format: "{{LINKCURRENT}}" }, "{{LINKCURRENT}}"],
	["the current note's name", { format: "{{FILENAMECURRENT}} copy", activeFile: { basename: "Atlas", path: "P/Atlas.md", parent: { path: "P" } } }, "Atlas copy"],
	["the current note's folder", { format: "{{FOLDERCURRENT}}/copy", activeFile: { basename: "Atlas", path: "P/Atlas.md", parent: { path: "P" } } }, "P/copy"],
	["a cursor marker", { format: "{{CURSOR}}Atlas" }, "Atlas"],
	["an answer that reads like a token", { format: "{{VALUE:title}}", answers: { title: "{{FOLDER}} plan" }, folder: "Projects" }, "{{FOLDER}} plan"],
	["an unnamed answer that reads like a later token", { format: "{{VALUE}} {{MVALUE}}", answers: { value: "{{MVALUE}}", mvalue: "9" } }, "{{MVALUE}} 9"],
];

const ABORTS: Array<[string, Case]> = [
	["a colon the author typed", { format: "Bad: {{VALUE:title}}", answers: { title: "Atlas" } }],
	["a colon in an answer", { format: "{{VALUE:title}}", answers: { title: "Standup: Tuesday" } }],
	["{{TIME}}, which is HH:mm", { format: "Meeting {{TIME}}" }],
	["a time format in {{DATE:}}", { format: "Log {{DATE:HH:mm}}" }],
	["a colon an included template brought in", { format: "{{TEMPLATE:Naming.md}}", templates: { "Naming.md": "Meeting: notes\n" } }],
	["a . segment", { format: "./{{VALUE:title}}", answers: { title: "Atlas" } }],
	["a .. segment from an answer", { format: "Notes/{{VALUE:area}}/x", answers: { area: ".." } }],
	["an empty folder segment", { format: "Notes/{{VALUE:area}}/x", answers: { area: "" } }],
	["{{title}} in the format", { format: "{{title}} copy" }],
	["{{TITLE}} from a global snippet", { format: "{{GLOBAL_VAR:t}}", globals: { t: "{{TITLE}}" } }],
	["{{PROPERTY}}, which only a property Capture has", { format: "{{PROPERTY}} note" }],
	["a template that does not exist", { format: "{{TEMPLATE:Missing.md}}" }],
	["a {{TEMPLATE:}} a global snippet produced, which stays literal and has a colon", { format: "{{GLOBAL_VAR:inc}}", globals: { inc: "{{TEMPLATE:Naming.md}}" }, templates: { "Naming.md": "body" } }],
	["a {{RANDOM}} length out of range", { format: "{{RANDOM:0}}" }],
];

describe("the file-name preview names the note as the run does", () => {
	it.each(NAMES)("%s", async (_label, test, expected) => {
		expect(await runName(test)).toEqual({ name: expected });
		expect(await previewName(test)).toEqual({ text: expected, errors: [] });
	});
});

describe("the file-name preview reports an error whenever the run aborts", () => {
	it.each(ABORTS)("%s", async (_label, test) => {
		expect(await runName(test)).toHaveProperty("aborts");
		expect((await previewName(test)).errors).not.toEqual([]);
	});
});

describe("a {{RANDOM}} length the run refuses", () => {
	const REFUSED = "Random string length must be between 1 and 100. Got: 0";

	it("is reported in the preview with the run's own message, not as a stray colon", async () => {
		const format = "id-{{RANDOM:0}}";
		expect(await runName({ format })).toEqual({ aborts: REFUSED });
		expect(await previewName({ format })).toEqual({ text: format, errors: [REFUSED] });
	});

	it("is not judged inside a script's source, which the run has consumed by then", async () => {
		const format = 'a\n```js quickadd\nreturn "{{RANDOM:0}}".length;\n```\nb';
		expect((await previewName({ format })).errors).toEqual([]);
	});
});

describe("a name that starts with a slash", () => {
	// The run strips it (normalizeMarkdownFilePath), so "/a:b" is the note
	// "a:b.md", and a note that is already there is never created.
	it("is looked up without the slash before its colon is reported", async () => {
		const existing = { templates: { "a:b.md": "" } };
		expect((await previewName({ format: "/a:b", ...existing })).errors).toEqual([]);
		expect((await previewName({ format: "/a:c", ...existing })).errors).not.toEqual([]);
	});
});

describe("the file-name preview leaves a script's source to the run", () => {
	// The run executes every script before {{PROPERTY}} is read, so a token in
	// its source never reaches that pass. The preview runs no script, and must
	// not judge the source as if it were the name.
	it("does not report a {{PROPERTY}} written inside a script's source", async () => {
		const format = 'a\n```js quickadd\nreturn "{{PROPERTY}}".length;\n```\nb';
		const { text, errors } = await previewName({ format });
		expect(errors).toEqual([]);
		expect(text).toContain('"{{PROPERTY}}"');
	});

	it("still reports one written outside the script", async () => {
		const format = '{{PROPERTY}}\n```js quickadd\nreturn 1;\n```';
		expect((await previewName({ format })).errors).toEqual([
			"{{PROPERTY}} can only be used in a property Capture format.",
		]);
	});
});

describe("the file-name preview has no rules of its own", () => {
	const SRC = join(__dirname, "..");
	const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sources(path);
		return /\.(ts|svelte)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
	});

	// A pass called here is a second pass order, which is how the preview came
	// to skip {{TEMPLATE:}} (#1563) and to re-read answers as tokens.
	it("calls no token pass: the order is Formatter.formatFileName's, which the run calls", () => {
		const source = readFileSync(join(__dirname, "fileNameDisplayFormatter.ts"), "utf8");
		expect(source.match(/\breplace\w+InString\(/g) ?? []).toEqual([]);
		expect(source).toContain("await this.formatFileName(input)");
	});

	// A host that builds the formatter itself can forget the target folder or
	// drop the diagnostics, as the one-page form did (#1590).
	it("is built in one place, behind previewFileName", () => {
		const builders = sources(SRC)
			.filter((path) => readFileSync(path, "utf8").includes("new FileNameDisplayFormatter("))
			.map((path) => relative(SRC, path).split(sep).join("/"));
		expect(builders).toEqual(["formatters/fileNameDisplayFormatter.ts"]);
	});
});
