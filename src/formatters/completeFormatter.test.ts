import realMoment from "moment";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { inheritPropertyValueType } from "../utils/propertyCaptureFormat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TemplateInclusionState } from "./formatter";
import type { FieldValueProcessor as FieldValueProcessorType } from "../utils/FieldValueProcessor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";

/**
 * Unit tests for the concrete CompleteFormatter.
 *
 * The formatter wires together a large number of heavy collaborators (engines,
 * GUI prompts, field collectors). We mock those modules so the tests stay
 * deterministic and focus on CompleteFormatter's own behavior: the format
 * pipeline ordering, the public formatFileName/Content/FolderPath methods, global-variable
 * expansion, the concrete getter overrides, and the prompt/suggest wrappers
 * (including their cancellation -> MacroAbortError mapping).
 */

// --- Hoisted mock handles ------------------------------------------------

const mocks = vi.hoisted(() => ({
	macroRunAndGetOutput: vi.fn(),
	templateRun: vi.fn(),
	inlineRunAndGetOutput: vi.fn(),
	/** The variables map the last macro or inline-script engine was given. */
	engineVariables: undefined as Map<string, unknown> | undefined,
	inputPromptPrompt: vi.fn(),
	inputPromptFactory: vi.fn(),
	genericInputPrompt: vi.fn(),
	inputSuggesterSuggest: vi.fn(),
	genericSuggesterSuggest: vi.fn(),
	multiSuggesterSuggest: vi.fn(),
	vdatePrompt: vi.fn(),
	mathPrompt: vi.fn(),
	fieldParse: vi.fn(),
	collectProcessedDetailed: vi.fn(),
	collectRaw: vi.fn(),
	getSmartDefaults: vi.fn(() => [] as string[]),
	resolveActiveDefault: vi.fn(() => null as string | string[] | null),
	dateAliases: {} as Record<string, string>,
}));

// --- Module mocks --------------------------------------------------------

vi.mock("obsidian", async () => (await import("../../tests/helpers/formatters/mocks")).obsidianMock());

vi.mock("../engine/SingleMacroEngine", () => ({
	SingleMacroEngine: class {
		runAndGetOutput = mocks.macroRunAndGetOutput;
		constructor(...args: unknown[]) {
			mocks.engineVariables = args[5] as Map<string, unknown>;
		}
	},
}));

vi.mock("../engine/SingleTemplateEngine", () => ({
	SingleTemplateEngine: class {
		templatePath: string;
		inclusion?: TemplateInclusionState;
		targetFolderPath: string | null = null;
		templatePropertyVars: Map<string, unknown> = new Map();

		constructor(
			_app: unknown,
			_plugin: unknown,
			_runtime: unknown,
			templatePath: string,
			_choiceExecutor?: unknown,
			inclusion?: TemplateInclusionState,
		) {
			this.templatePath = templatePath;
			this.inclusion = inclusion;
		}

		setTargetFolderPath(path: string | null) {
			this.targetFolderPath = path;
		}

		setPromptScope() {}

		setPromptRunContext() {}

		run() {
			return mocks.templateRun.call(this);
		}

		getAndClearTemplatePropertyVars() {
			const vars = new Map(this.templatePropertyVars);
			this.templatePropertyVars.clear();
			return vars;
		}
	},
}));

vi.mock("../engine/SingleInlineScriptEngine", () => ({
	SingleInlineScriptEngine: class {
		runAndGetOutput = mocks.inlineRunAndGetOutput;
		constructor(...args: unknown[]) {
			mocks.engineVariables = args[4] as Map<string, unknown>;
		}
	},
}));

vi.mock("../gui/InputPrompt", () => ({
	default: class {
		factory(inputTypeOverride?: string) {
			mocks.inputPromptFactory(inputTypeOverride);
			return {
				Prompt: mocks.inputPromptPrompt,
			};
		}
	},
}));

vi.mock("src/gui/GenericInputPrompt/GenericInputPrompt", () => ({
	default: { Prompt: mocks.genericInputPrompt },
}));

vi.mock("src/gui/InputSuggester/inputSuggester", () => ({
	default: { Suggest: mocks.inputSuggesterSuggest },
}));

vi.mock("../gui/GenericSuggester/genericSuggester", () => ({
	default: { Suggest: mocks.genericSuggesterSuggest },
}));

vi.mock("src/gui/MultiSuggester/multiSuggester", () => ({
	default: { Suggest: mocks.multiSuggesterSuggest },
}));

vi.mock("src/gui/VDateInputPrompt/VDateInputPrompt", () => ({
	default: { Prompt: mocks.vdatePrompt },
}));

vi.mock("../gui/MathModal", () => ({
	MathModal: { Prompt: mocks.mathPrompt },
}));

vi.mock("../parsers/NLDParser", () => ({
	NLDParser: { parseDate: () => null },
}));

vi.mock("../utils/FieldSuggestionParser", () => ({
	FieldSuggestionParser: { parse: mocks.fieldParse },
}));

vi.mock("../utils/FieldValueCollector", () => ({
	collectFieldValuesProcessedDetailed: mocks.collectProcessedDetailed,
	collectFieldValuesRaw: mocks.collectRaw,
	generateFieldCacheKey: (f: unknown) => JSON.stringify(f),
}));

vi.mock("../utils/FieldValueProcessor", async () => {
	// Keep the real promoteValueToFront (issue #1429) so the active-default
	// promotion is exercised end-to-end; only getSmartDefaults is stubbed.
	const actual = (await vi.importActual(
		"../utils/FieldValueProcessor",
	)) as { FieldValueProcessor: typeof FieldValueProcessorType };
	return {
		FieldValueProcessor: {
			getSmartDefaults: mocks.getSmartDefaults,
			promoteValueToFront:
				actual.FieldValueProcessor.promoteValueToFront.bind(
					actual.FieldValueProcessor,
				),
			canonicalizeAgainst:
				actual.FieldValueProcessor.canonicalizeAgainst.bind(
					actual.FieldValueProcessor,
				),
		},
	};
});

vi.mock("../utils/activeNoteFieldDefault", () => ({
	resolveActiveNoteFieldDefault: mocks.resolveActiveDefault,
}));

vi.mock("../settingsStore", () => ({
	settingsStore: { getState: () => ({ dateAliases: mocks.dateAliases }) },
}));

// Keep the logger silent/deterministic.
vi.mock("../logger/logManager", async () => (await import("../../tests/helpers/formatters/mocks")).logManagerMock());

const { CompleteFormatter } = await import("./completeFormatter");
const { MacroAbortError } = await import("../errors/MacroAbortError");
const { ChoiceAbortError } = await import("../errors/ChoiceAbortError");

// --- Test helpers --------------------------------------------------------

type FakeFile = {
	basename: string;
	parent?: { path: string } | null;
} | null;

interface FakeAppState {
	activeFile: FakeFile;
	selection: string | null; // null => no active markdown view
	generatedLink: string;
}

function makeApp(state: FakeAppState) {
	return {
		workspace: {
			getActiveFile: () => state.activeFile,
			getMostRecentLeaf: () => null,
			getActiveViewOfType: () =>
				state.selection === null
					? undefined
					: { editor: { getSelection: () => state.selection } },
		},
		fileManager: {
			generateMarkdownLink: () => state.generatedLink,
		},
	};
}

function makePlugin(
	overrides: {
		globalVariables?: Record<string, string>;
		enableTemplatePropertyTypes?: boolean;
	} = {},
) {
	return {
		settings: {
			globalVariables: overrides.globalVariables ?? {},
			enableTemplatePropertyTypes:
				overrides.enableTemplatePropertyTypes ?? false,
			choices: [],
			inputPrompt: "single-line",
		},
	};
}

// Default app: no active file, no selection, empty clipboard.
function defaultFormatter(
	pluginOverrides: Parameters<typeof makePlugin>[0] = {},
	appOverrides: Partial<FakeAppState> = {},
) {
	const app = makeApp({
		activeFile: appOverrides.activeFile ?? null,
		selection: appOverrides.selection ?? null,
		generatedLink: appOverrides.generatedLink ?? "",
	});
	const plugin = makePlugin(pluginOverrides);
	return new CompleteFormatter(app as any, plugin as any, createChoiceExecutor(), testFormatterRuntime(app, plugin));
}

function mockTemplateVault(templates: Record<string, string>) {
	mocks.templateRun.mockImplementation(async function (this: {
		templatePath: string;
		inclusion?: TemplateInclusionState;
		targetFolderPath?: string | null;
		templatePropertyVars?: Map<string, unknown>;
	}) {
		const child = defaultFormatter();
		if (this.inclusion) {
			child.setTemplateInclusionState(this.inclusion);
		}
		// Mirror SingleTemplateEngine: the child renders with the target folder
		// propagated from the including formatter (so {{FOLDER}} resolves).
		child.setTargetFolderPath(this.targetFolderPath ?? null);

		const content = await child.withTemplatePropertyCollection(() =>
			child.formatFileContent(templates[this.templatePath] ?? ""),
		);
		this.templatePropertyVars = child.getAndClearTemplatePropertyVars();
		return content;
	});
}

beforeEach(() => {
	mocks.engineVariables = undefined;
	mocks.dateAliases = {};
	vi.clearAllMocks();
	mocks.getSmartDefaults.mockReturnValue([]);
	mocks.resolveActiveDefault.mockReturnValue(null);

	// Deterministic clipboard: empty by default.
	vi.stubGlobal("navigator", {
		clipboard: { readText: vi.fn().mockResolvedValue("") },
	});

	// Deterministic moment used by the base formatter's VDATE formatting.
	(globalThis as any).window ??= globalThis;
	(globalThis as any).window.moment = (_input?: unknown) => ({
		isValid: () => true,
		format: (fmt?: string) => (fmt === "YYYY-MM-DD" ? "2025-06-21" : "2025-06-21"),
	});
});

// =========================================================================

describe("CompleteFormatter - format pipeline (plain text)", () => {
	it("returns plain input unchanged", async () => {
		const f = defaultFormatter();
		await expect(f.formatFileContent("just some text")).resolves.toBe(
			"just some text",
		);
	});

	it("returns empty string for empty input", async () => {
		const f = defaultFormatter();
		await expect(f.formatFileContent("")).resolves.toBe("");
	});
});

describe("CompleteFormatter - global variable expansion", () => {
	it("replaces a {{GLOBAL_VAR:name}} token with its configured snippet", async () => {
		const f = defaultFormatter({ globalVariables: { greeting: "hello" } });
		await expect(
			f.formatFolderPath("say {{GLOBAL_VAR:greeting}}"),
		).resolves.toBe("say hello");
	});

	it("trims whitespace inside the variable name", async () => {
		const f = defaultFormatter({ globalVariables: { foo: "bar" } });
		await expect(
			f.formatFolderPath("{{GLOBAL_VAR:  foo  }}"),
		).resolves.toBe("bar");
	});

	it("replaces an unknown global variable with an empty string", async () => {
		const f = defaultFormatter({ globalVariables: {} });
		await expect(
			f.formatFolderPath("x{{GLOBAL_VAR:missing}}y"),
		).resolves.toBe("xy");
	});

	it("expands nested globals (snippet that itself contains a global)", async () => {
		const f = defaultFormatter({
			globalVariables: {
				outer: "[{{GLOBAL_VAR:inner}}]",
				inner: "deep",
			},
		});
		await expect(f.formatFolderPath("{{GLOBAL_VAR:outer}}")).resolves.toBe(
			"[deep]",
		);
	});

	it("does not loop forever on self-referential globals (recursion guard)", async () => {
		const f = defaultFormatter({
			globalVariables: { loop: "x{{GLOBAL_VAR:loop}}" },
		});
		// Should terminate (guard caps at 5 expansions) and not hang.
		const result = await f.formatFolderPath("{{GLOBAL_VAR:loop}}");
		expect(result.startsWith("xxxxx")).toBe(true);
		expect(typeof result).toBe("string");
	});
});

describe("CompleteFormatter - values scripts and pickers give", () => {
	const withVariables = (variables: Record<string, unknown>) => {
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const executor = Object.assign(createChoiceExecutor(), { variables: new Map(Object.entries(variables)) });
		return new CompleteFormatter(app as any, makePlugin() as any, executor, testFormatterRuntime(app, makePlugin()));
	};

	it("keeps the type of a FIELD that is a property's whole value", async () => {
		mocks.fieldParse.mockReturnValue({ fieldName: "tags" });
		expect(await withVariables({ "FIELD:tags": 412 }).formatPropertyValue("{{FIELD:tags}}")).toBe(412);
		expect(await withVariables({ "FIELD:tags": ["a", "b"] }).formatPropertyValue("{{FIELD:tags}}")).toEqual(["a", "b"]);
		expect(await withVariables({ "FIELD:tags": ["a", "b"] }).formatPropertyValue("Tags: {{FIELD:tags}}")).toBe("Tags: a,b");
	});

	it("formats a Date a script stored for a VDATE", async () => {
		const formats = vi.fn(() => "June 21");
		window.moment = vi.fn(() => ({ isValid: () => true, format: formats })) as never;
		const due = new Date("2026-06-21T10:00:00Z");
		expect(await withVariables({ due }).formatFileContent("{{VDATE:due,MMMM D}}")).toBe("June 21");
		expect(window.moment).toHaveBeenCalledWith(due.toISOString());
		expect(formats).toHaveBeenCalledWith("MMMM D");
	});
});

describe("CompleteFormatter - answers that hold tokens", () => {
	const ANSWER = "{{VALUE:a}} {{VALUE}} {{FIELD:status}} {{MVALUE}} {{CLIPBOARD}} {{SELECTED}} {{MACRO:m}} $&";

	it.each([
		["{{VALUE:a}}", mocks.inputPromptPrompt],
		["{{VALUE:a|type:text}}", mocks.inputPromptPrompt],
		["{{VALUE}}", mocks.inputPromptPrompt],
		["{{MVALUE}}", mocks.mathPrompt],
	])("asks for %s once and keeps the tokens in its answer as text", async (token, prompt) => {
		prompt.mockResolvedValue(ANSWER);

		await expect(defaultFormatter().formatFileContent(`<${token}>`)).resolves.toBe(`<${ANSWER}>`);

		expect(prompt).toHaveBeenCalledTimes(1);
		expect(mocks.macroRunAndGetOutput).not.toHaveBeenCalled();
	});

	it("writes a second token of the same name after an answer that holds it", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("{{VALUE:a}}!");

		await expect(defaultFormatter().formatFileContent("{{VALUE:a}}, {{VALUE:a|case:upper}}, {{VALUE:a}}"))
			.resolves.toBe("{{VALUE:a}}!, {{VALUE:A}}!, {{VALUE:a}}!");
		expect(mocks.inputPromptPrompt).toHaveBeenCalledTimes(1);
	});

	it("replaces a quoted typed token between other tokens on its line", async () => {
		mocks.inputPromptPrompt.mockResolvedValueOnce("7").mockResolvedValueOnce("x");

		await expect(defaultFormatter().formatFileContent('---\nsize: "{{VALUE:n|type:number}}"\nnote: "{{VALUE:b}}"\n---\n'))
			.resolves.toBe('---\nsize: 7\nnote: "x"\n---\n');
	});
});

describe("CompleteFormatter - macro / template / inline-script integration", () => {
	it("replaces {{MACRO:name}} with the macro engine output", async () => {
		mocks.macroRunAndGetOutput.mockResolvedValue("MACRO_OUT");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("a {{MACRO:doThing}} b")).resolves.toBe(
			"a MACRO_OUT b",
		);
		expect(mocks.macroRunAndGetOutput).toHaveBeenCalled();
	});

	it("inserts a macro's output as text instead of expanding macro tokens in it", async () => {
		mocks.macroRunAndGetOutput.mockResolvedValue("{{MACRO:again}}");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{MACRO:once}} {{MACRO:once}}")).resolves.toBe(
			"{{MACRO:again}} {{MACRO:again}}",
		);
		expect(mocks.macroRunAndGetOutput).toHaveBeenCalledTimes(2);
	});

	it("reads variables the macro sets for later tokens", async () => {
		mocks.macroRunAndGetOutput.mockImplementation(async () => {
			mocks.engineVariables?.set("fromMacro", "value123");
			return "done";
		});
		const f = defaultFormatter();
		// Run a macro, then reference the variable it set via {{VALUE:fromMacro}}.
		await expect(
			f.formatFolderPath("{{MACRO:m}}-{{VALUE:fromMacro}}"),
		).resolves.toBe("done-value123");
		// The variable was reused; no prompt was needed.
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("replaces {{TEMPLATE:path}} with the template engine output", async () => {
		mocks.templateRun.mockResolvedValue("TEMPLATE_BODY");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{TEMPLATE:notes/a.md}}"),
		).resolves.toBe("TEMPLATE_BODY");
	});

	it("propagates the target folder into included templates so {{FOLDER}} resolves", async () => {
		mockTemplateVault({
			"Partials/Filing.md": "folder={{FOLDER}} name={{FOLDER|name}}",
		});
		const f = defaultFormatter();
		f.setTargetFolderPath("Projects/Acme");

		const result = await f.formatFileContent("{{TEMPLATE:Partials/Filing.md}}");

		expect(result).toBe("folder=Projects/Acme name=Acme");
	});

	it("propagates structured frontmatter values collected by included templates", async () => {
		mockTemplateVault({
			"Partials/Topics.md": "---\ntopics: {{FIELD:topic|multi}}\n---\n",
		});
		mocks.fieldParse.mockReturnValue({
			fieldName: "topic",
			filters: {},
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Alpha", "Beta"],
			hasDefaultValue: false,
		});
		mocks.multiSuggesterSuggest.mockResolvedValue(["Alpha", "Beta"]);
		const f = defaultFormatter();

		const result = await f.withTemplatePropertyCollection(() =>
			f.formatFileContent("{{TEMPLATE:Partials/Topics.md}}"),
		);
		const vars = f.getAndClearTemplatePropertyVars();

		expect(result).toBe("---\ntopics: []\n---\n");
		expect(vars.get("topics")).toEqual(["Alpha", "Beta"]);
	});

	it("terminates self-including templates with a visible placeholder", async () => {
		mockTemplateVault({
			"A.md": "before {{TEMPLATE:A.md}} after",
		});
		const f = defaultFormatter();

		const result = await f.formatFileContent("{{TEMPLATE:A.md}}");

		expect(result).toContain(
			'[QuickAdd: template inclusion cycle detected at "A.md"]',
		);
		expect(result).toContain("before");
		expect(result).toContain("after");
	});

	it("terminates mutually-including templates with a visible placeholder", async () => {
		mockTemplateVault({
			"A.md": "{{TEMPLATE:B.md}}",
			"B.md": "{{TEMPLATE:A.md}}",
		});
		const f = defaultFormatter();

		const result = await f.formatFileContent("{{TEMPLATE:A.md}}");

		expect(result).toContain(
			'[QuickAdd: template inclusion cycle detected at "A.md"]',
		);
	});

	it("allows repeated non-cyclic template inclusions after the stack unwinds", async () => {
		mockTemplateVault({
			"footer.md": "footer",
		});
		const f = defaultFormatter();

		const result = await f.formatFileContent(
			"{{TEMPLATE:footer.md}} and {{TEMPLATE:footer.md}}",
		);

		expect(result).toBe("footer and footer");
		expect(result).not.toContain("template inclusion cycle detected");
	});

	it("terminates over-depth template chains with a visible placeholder", async () => {
		const templates: Record<string, string> = {};
		for (let i = 0; i < 12; i++) {
			templates[`T${i}.md`] =
				i === 11 ? "leaf" : `{{TEMPLATE:T${i + 1}.md}}`;
		}
		mockTemplateVault(templates);
		const f = defaultFormatter();

		const result = await f.formatFileContent("{{TEMPLATE:T0.md}}");

		expect(result).toContain(
			'[QuickAdd: max template inclusion depth (10) exceeded at "T10.md"]',
		);
	});

	it("replaces inline JavaScript with its string output", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue("scripted $&");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("```js quickadd\nreturn 'x'\n```"),
		).resolves.toBe("scripted $&");
	});

	it("renders number and boolean outputs as scalar text", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue(42);
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("[```js quickadd\n1+1\n```]"),
		).resolves.toBe("[42]");

		mocks.inlineRunAndGetOutput.mockResolvedValue(true);
		await expect(
			f.formatFolderPath("[```js quickadd\nreturn true\n```]"),
		).resolves.toBe("[true]");
	});

	it("collects an array output in a sole frontmatter property position", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue(["alpha", "beta"]);
		const f = defaultFormatter();
		const template = [
			"---",
			"items: ```js quickadd",
			"return ['alpha', 'beta'];",
			"```",
			"---",
		].join("\n");

		const result = await f.withTemplatePropertyCollection(() =>
			f.formatFileContent(template),
		);
		const vars = f.getAndClearTemplatePropertyVars();

		expect(result).toBe("---\nitems: []\n---");
		expect(vars.get("items")).toEqual(["alpha", "beta"]);
	});

	it("fills a quoted property from a one-line script, as the docs show", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue(3);
		const f = defaultFormatter();
		const script = "return this.app.vault.getMarkdownFiles().filter(f => f.parent?.path === 'People').length + 1";
		const template = [
			"---",
			"type: person",
			'number: "```js quickadd ' + script + '```"',
			"---",
		].join("\n");

		const result = await f.withTemplatePropertyCollection(() =>
			f.formatFileContent(template),
		);

		expect(mocks.inlineRunAndGetOutput).toHaveBeenCalledWith(script);
		expect(result).toBe('---\ntype: person\nnumber: "3"\n---');
		expect(f.getAndClearTemplatePropertyVars().size).toBe(0);
	});

	it("does not collect an array when text follows the closing fence", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue(["alpha", "beta"]);
		const f = defaultFormatter();
		const template = [
			"---",
			"items: ```js quickadd",
			"return ['alpha', 'beta'];",
			"``` suffix",
			"---",
		].join("\n");

		const result = await f.withTemplatePropertyCollection(() =>
			f.formatFileContent(template),
		);
		const vars = f.getAndClearTemplatePropertyVars();

		expect(result).toBe("---\nitems: alpha,beta suffix\n---");
		expect(vars.has("items")).toBe(false);
	});

	it("collects an array when only a comment follows the closing fence", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue(["alpha", "beta"]);
		const f = defaultFormatter();
		const template = [
			"---",
			"items: ```js quickadd",
			"return ['alpha', 'beta'];",
			"``` # keep this comment",
			"---",
		].join("\n");

		const result = await f.withTemplatePropertyCollection(() =>
			f.formatFileContent(template),
		);
		const vars = f.getAndClearTemplatePropertyVars();

		expect(result).toBe("---\nitems: [] # keep this comment\n---");
		expect(vars.get("items")).toEqual(["alpha", "beta"]);
	});

	it("renders an array output as comma-joined ordinary text", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue(["alpha", "beta"]);
		const f = defaultFormatter();

		await expect(
			f.formatFileContent(
				"Body: ```js quickadd\nreturn ['alpha', 'beta'];\n```",
			),
		).resolves.toBe("Body: alpha,beta");
	});

	it.each([null, undefined])(
		"keeps nullish output empty (%s)",
		async (value) => {
			mocks.inlineRunAndGetOutput.mockResolvedValue(value);
			const f = defaultFormatter();
			await expect(
				f.formatFolderPath("[```js quickadd\nnoop\n```]"),
			).resolves.toBe("[]");
		},
	);

	it("keeps unsupported object output empty", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue({ answer: 42 });
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("[```js quickadd\nnoop\n```]"),
		).resolves.toBe("[]");
	});

	it("propagates variables set by the inline script", async () => {
		// The script block is replaced by its output ("") and the variable it
		// registered becomes available for the following {{VALUE}} token.
		mocks.inlineRunAndGetOutput.mockImplementation(async () => {
			mocks.engineVariables?.set("scriptVar", "fromScript");
			return "";
		});
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("```js quickadd\nnoop\n```{{VALUE:scriptVar}}"),
		).resolves.toBe("fromScript");
	});

	it("runs each fence once, in order, and consumes the closer's whole backtick run", async () => {
		mocks.inlineRunAndGetOutput.mockImplementation(async (code: string) => code.toUpperCase());
		const f = defaultFormatter();

		await expect(
			f.formatFileContent("a ```js quickadd one``` b ````js quickadd\ntwo\n````` c"),
		).resolves.toBe("a ONE b TWO c");
		expect(mocks.inlineRunAndGetOutput.mock.calls).toEqual([["one"], ["two"]]);
	});

	it("leaves an unterminated fence as text without running it", async () => {
		const f = defaultFormatter();
		const template = "```js quickadd one``` then ```js quickadd never closed";
		mocks.inlineRunAndGetOutput.mockResolvedValue("1");

		await expect(f.formatFileContent(template)).resolves.toBe(
			"1 then ```js quickadd never closed",
		);
		expect(mocks.inlineRunAndGetOutput).toHaveBeenCalledTimes(1);
	});

	it("runs a fence written inside a markdown code block", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue("ran");
		const f = defaultFormatter();

		await expect(
			f.formatFileContent("````md\n```js quickadd\nreturn 'ran'\n```\n````"),
		).resolves.toBe("````md\nran\n````");
	});

	it("runs a fence that a script's output creates", async () => {
		mocks.inlineRunAndGetOutput
			.mockResolvedValueOnce("```js quickadd inner```")
			.mockResolvedValueOnce("done");
		const f = defaultFormatter();

		await expect(f.formatFileContent("```js quickadd outer```")).resolves.toBe("done");
		expect(mocks.inlineRunAndGetOutput.mock.calls).toEqual([["outer"], ["inner"]]);
	});

	it("runs a fence that the text before a script and its output form together", async () => {
		mocks.inlineRunAndGetOutput.mockImplementation(async (code: string) => code.slice(1));
		const f = defaultFormatter();

		await expect(
			f.formatFileContent("```js quick```js quickadd Xadd 12``` ``` done"),
		).resolves.toBe("2 done");
		expect(mocks.inlineRunAndGetOutput.mock.calls).toEqual([["Xadd 12"], ["12"]]);
	});

	it("replaces fences exactly as the old regex loop did (fuzz)", async () => {
		// The pre-#1907 loop: find the first match from the start, replace it, repeat.
		const regexLoop = (input: string) => {
			const re = /`{3,}js quickadd([\s\S]*?)`{3,}/;
			let output = input;
			let m: RegExpExecArray | null;
			while ((m = re.exec(output)) !== null) {
				const code = m[1].trim();
				output = output.slice(0, m.index) + (code ? code.slice(1) : "") + output.slice(m.index + m[0].length);
			}
			return output;
		};
		// Each script returns its code minus the first character, so outputs can
		// hold backticks, openers and language fragments, and the loop still ends.
		mocks.inlineRunAndGetOutput.mockImplementation(async (code: string) => code.slice(1));
		const f = defaultFormatter() as unknown as {
			replaceInlineJavascriptInString(input: string): Promise<string>;
		};
		const alphabet = ["`", "``", "```", "````", "js quickadd", "```js quickadd", "```js quick", "```js", "js quick", "add", " quickadd", "x", " ", "\n"];
		let seed = 7;
		const rnd = (max: number) => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed % max;
		};

		for (let t = 0; t < 3000; t++) {
			let input = "";
			const len = rnd(25);
			for (let k = 0; k < len; k++) input += alphabet[rnd(alphabet.length)];
			expect(await f.replaceInlineJavascriptInString(input), JSON.stringify(input)).toBe(regexLoop(input));
		}
	});

	it("does not stall on a long backtick run before the fences (#1907)", async () => {
		mocks.inlineRunAndGetOutput.mockResolvedValue("ok");
		const f = defaultFormatter();
		const flood = "`".repeat(20_000);
		const fence = "```js quickadd\nreturn 'ok'\n```";

		const started = performance.now();
		const result = await f.formatFileContent(`${flood}\n${fence}\n${fence}`);

		expect(result).toBe(`${flood}\nok\nok`);
		// The old backtracking regex took seconds here; the linear scan takes milliseconds.
		expect(performance.now() - started).toBeLessThan(500);
	});
});

describe("CompleteFormatter - empty-token loop termination (regression)", () => {
	it(
		"consumes an empty {{MACRO:}} token and does not hang",
		async () => {
			const f = defaultFormatter();
			await expect(f.formatFolderPath("a {{MACRO:}} b")).resolves.toBe(
				"a  b",
			);
			// The empty token is consumed without ever invoking the macro engine.
			expect(mocks.macroRunAndGetOutput).not.toHaveBeenCalled();
		},
		2000,
	);

	it(
		"consumes an empty ```js quickadd``` fence and does not hang",
		async () => {
			const f = defaultFormatter();
			await expect(
				f.formatFolderPath("x```js quickadd\n```y"),
			).resolves.toBe("xy");
			// The empty fence is consumed without ever invoking the inline-script engine.
			expect(mocks.inlineRunAndGetOutput).not.toHaveBeenCalled();
		},
		2000,
	);
});

describe("CompleteFormatter - getCurrentFileLink / getCurrentFileName", () => {
	it("replaces {{LINKCURRENT}} with the generated markdown link", async () => {
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "Note" }, generatedLink: "[[Note]]" },
		);
		await expect(f.formatFileContent("see {{LINKCURRENT}}")).resolves.toBe(
			"see [[Note]]",
		);
	});

	it("throws (required behavior) when {{LINKCURRENT}} but no active file", async () => {
		const f = defaultFormatter({}, { activeFile: null });
		await expect(f.formatFileContent("{{LINKCURRENT}}")).rejects.toThrow(
			"Unable to get current file path",
		);
	});

	it("replaces {{FILENAMECURRENT}} with the active file basename", async () => {
		const f = defaultFormatter({}, { activeFile: { basename: "My File" } });
		await expect(
			f.formatFileContent("name: {{FILENAMECURRENT}}"),
		).resolves.toBe("name: My File");
	});

	it("throws when {{FILENAMECURRENT}} but no active file (required behavior)", async () => {
		const f = defaultFormatter({}, { activeFile: null });
		await expect(
			f.formatFileContent("{{FILENAMECURRENT}}"),
		).rejects.toThrow("Unable to get current file name");
	});
});

// End-to-end guards for #1358 driven through the REAL entry points (not the
// combined helper directly), so a future revert to sequential token passes —
// where a later pass re-scans an earlier pass's generated output — is caught
// here. The combined-resolver unit semantics live in
// formatter-token-named-file.test.ts.
describe("CompleteFormatter - #1358 token-named active file (production wiring)", () => {
	it("formatFileContent keeps a generated link intact when the active file is named {{folder}}", async () => {
		// Real-app repro: file '{{folder}}.md' + body {{LINKCURRENT}} used to
		// produce [[]] because the folder pass re-scanned the generated link.
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "{{folder}}" }, generatedLink: "[[{{folder}}]]" },
		);
		await expect(f.formatFileContent("{{LINKCURRENT}}")).resolves.toBe(
			"[[{{folder}}]]",
		);
	});

	it("formatFileContent keeps a generated link intact when the active file is named {{title}}", async () => {
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "{{title}}" }, generatedLink: "[[{{title}}]]" },
		);
		f.setTitle("Brand New Title");
		await expect(f.formatFileContent("{{LINKCURRENT}}")).resolves.toBe(
			"[[{{title}}]]",
		);
	});

	it("formatFileContent does not hang when the active file is literally named {{filenamecurrent}}", async () => {
		// Would infinite-loop on the old while-loop replacer; the test completing
		// IS the assertion that the loop is gone.
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "{{filenamecurrent}}" } },
		);
		await expect(f.formatFileContent("{{FILENAMECURRENT}}")).resolves.toBe(
			"{{filenamecurrent}}",
		);
	});

	it("formatFileName does not let the folder pass rewrite a {{folder}}-named basename", async () => {
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "{{folder}}" } },
		);
		f.setTargetFolderPath("Projects");
		// {{FILENAMECURRENT}} -> '{{folder}}' (the basename); the folder pass must
		// NOT then rewrite that to 'Projects'.
		await expect(f.formatFileName("{{FILENAMECURRENT}}")).resolves.toBe(
			"{{folder}}",
		);
	});
});

describe("CompleteFormatter - {{FOLDERCURRENT}} (issue #1480)", () => {
	const activeInAlpha: FakeFile = {
		basename: "Meeting",
		parent: { path: "Projects/Alpha" },
	};

	it("formatFileName resolves a sibling capture target from the active file's folder", async () => {
		const f = defaultFormatter({}, { activeFile: activeInAlpha });
		await expect(
			f.formatFileName("{{FOLDERCURRENT}}/Project Tasks.md"),
		).resolves.toBe("Projects/Alpha/Project Tasks.md");
	});

	it("formatFileName resolves {{FOLDERCURRENT|name}} to the leaf folder", async () => {
		const f = defaultFormatter({}, { activeFile: activeInAlpha });
		await expect(
			f.formatFileName("{{FOLDERCURRENT|name}} - notes"),
		).resolves.toBe("Alpha - notes");
	});

	it("collapses the root folder path '/' to an empty string", async () => {
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "RootNote", parent: { path: "/" } } },
		);
		// Downstream path normalization strips the leading slash, so a root-level
		// note captures to a root-level sibling.
		await expect(
			f.formatFileName("{{FOLDERCURRENT}}/Tasks.md"),
		).resolves.toBe("/Tasks.md");
	});

	it("formatFileContent resolves the token in a note body", async () => {
		const f = defaultFormatter({}, { activeFile: activeInAlpha });
		await expect(
			f.formatFileContent("Filed under {{foldercurrent}}"),
		).resolves.toBe("Filed under Projects/Alpha");
	});

	it("formatFolderPath resolves the token (and composes with a subpath)", async () => {
		const f = defaultFormatter({}, { activeFile: activeInAlpha });
		await expect(
			f.formatFolderPath("{{FOLDERCURRENT}}/Subnotes"),
		).resolves.toBe("Projects/Alpha/Subnotes");
	});

	it("formatFileName throws without an active file, even in optional mode (no silent root capture)", async () => {
		const f = defaultFormatter({}, { activeFile: null });
		f.setLinkToCurrentFileBehavior("optional");
		await expect(
			f.formatFileName("{{FOLDERCURRENT}}/Tasks.md"),
		).rejects.toThrow("Unable to get the active file's folder");
	});

	it("formatFolderPath strips the leading slash a root-level active file produces", async () => {
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "RootNote", parent: { path: "/" } } },
		);
		// "" + "/Subnotes" would otherwise reach validateFolderPath as an empty
		// first segment and silently fall back to the vault root.
		await expect(
			f.formatFolderPath("{{FOLDERCURRENT}}/Subnotes"),
		).resolves.toBe("Subnotes");
	});

	it("formatFolderPath throws without an active file", async () => {
		const f = defaultFormatter({}, { activeFile: null });
		await expect(f.formatFolderPath("{{FOLDERCURRENT}}")).rejects.toThrow(
			"Unable to get the active file's folder",
		);
	});

	it("formatFileContent strips the token in optional mode without an active file", async () => {
		const f = defaultFormatter({}, { activeFile: null });
		f.setLinkToCurrentFileBehavior("optional");
		await expect(
			f.formatFileContent("in [{{FOLDERCURRENT}}]"),
		).resolves.toBe("in []");
	});

	it("does not re-scan a folder literally named like a token (#1358)", async () => {
		const f = defaultFormatter(
			{},
			{
				activeFile: {
					basename: "Meeting",
					parent: { path: "{{filenamecurrent}}" },
				},
			},
		);
		await expect(
			f.formatFileName("{{FOLDERCURRENT}}/{{FILENAMECURRENT}}"),
		).resolves.toBe("{{filenamecurrent}}/Meeting");
	});
});

describe("CompleteFormatter - title handling", () => {
	it("replaces {{title}} in file content with the set title", async () => {
		const f = defaultFormatter();
		f.setTitle("Document Title");
		await expect(f.formatFileContent("# {{title}}")).resolves.toBe(
			"# Document Title",
		);
	});

	it("formatFileName rejects {{title}} to avoid circular dependency", async () => {
		const f = defaultFormatter();
		await expect(
			f.formatFileName("{{title}}-suffix"),
		).rejects.toThrow("circular dependency");
	});

	it("formatFolderPath rejects {{title}} to avoid circular dependency", async () => {
		const f = defaultFormatter();
		await expect(f.formatFolderPath("folder/{{title}}")).rejects.toThrow(
			"circular dependency",
		);
	});

	it("formatFileName appends current file name replacement", async () => {
		const f = defaultFormatter(
			{},
			{ activeFile: { basename: "Source" } },
		);
		await expect(
			f.formatFileName("{{FILENAMECURRENT}}-note"),
		).resolves.toBe("Source-note");
	});
});

describe("CompleteFormatter - selection handling", () => {
	it("uses the editor selection for {{SELECTED}}", async () => {
		const f = defaultFormatter({}, { selection: "highlighted text" });
		await expect(
			f.formatFolderPath("Q: {{SELECTED}}"),
		).resolves.toBe("Q: highlighted text");
	});

	it("replaces {{SELECTED}} with empty string when no active markdown view", async () => {
		const f = defaultFormatter({}, { selection: null });
		await expect(f.formatFolderPath("[{{SELECTED}}]")).resolves.toBe("[]");
	});

	it("replaces {{SELECTED}} with empty string when the active view has no editor (#1536)", async () => {
		// Thino-style Markdown-masquerading view: editor is null.
		const app = {
			workspace: {
				getActiveFile: () => null,
				getMostRecentLeaf: () => null,
				getActiveViewOfType: () => ({ editor: null }),
			},
			fileManager: { generateMarkdownLink: () => "" },
		};
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFolderPath("[{{SELECTED}}]")).resolves.toBe("[]");
	});

	it("uses selected text as the {{VALUE}} when a selection exists", async () => {
		const f = defaultFormatter({}, { selection: "picked" });
		await expect(f.formatFolderPath("v={{VALUE}}")).resolves.toBe(
			"v=picked",
		);
		// Selection short-circuits the prompt.
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("normalizes selected text for anonymous bounded number VALUE", async () => {
		const f = defaultFormatter({}, { selection: "999" });
		await expect(
			f.formatFolderPath("v={{VALUE|type:number|min:1|max:10|step:2}}"),
		).resolves.toBe("v=10");
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("prompts when selected text is invalid for anonymous number VALUE", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("4");
		const f = defaultFormatter({}, { selection: "not a number" });
		await expect(
			f.formatFolderPath("v={{VALUE|type:number|min:1|max:10|step:1}}"),
		).resolves.toBe("v=4");
		expect(mocks.inputPromptPrompt).toHaveBeenCalledTimes(1);
	});
});

describe("CompleteFormatter - clipboard handling", () => {
	it("replaces {{CLIPBOARD}} with clipboard contents", async () => {
		vi.stubGlobal("navigator", {
			clipboard: { readText: vi.fn().mockResolvedValue("copied!") },
		});
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{CLIPBOARD}}")).resolves.toBe(
			"copied!",
		);
	});

	it("falls back to empty string when clipboard read rejects", async () => {
		vi.stubGlobal("navigator", {
			clipboard: {
				readText: vi.fn().mockRejectedValue(new Error("denied")),
			},
		});
		const f = defaultFormatter();
		await expect(f.formatFolderPath("[{{CLIPBOARD}}]")).resolves.toBe("[]");
	});
});

describe("CompleteFormatter - {{VALUE}} prompting", () => {
	it("prompts for value and reuses it across multiple tokens", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("typed");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{VALUE}}-{{VALUE}}"),
		).resolves.toBe("typed-typed");
		// Prompt happens once per run.
		expect(mocks.inputPromptPrompt).toHaveBeenCalledTimes(1);
	});

	it("passes slider configuration to anonymous VALUE prompts", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("7");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath(
				"{{VALUE|type:slider|min:1|max:10|step:1|default:5|optional}}",
			),
		).resolves.toBe("7");
		expect(mocks.inputPromptFactory).toHaveBeenCalledWith("slider");
		// A folder pass whose whole format is the token: the prompt names the
		// folder it is filling in rather than showing a bare box (issue #1546).
		expect(mocks.inputPromptPrompt).toHaveBeenCalledWith(
			expect.anything(),
			"Folder",
			"Folder for the new note",
			"5",
			undefined,
			{
				optional: true,
				numeric: { min: 1, max: 10, step: 1 },
				slider: { min: 1, max: 10, step: 1 },
				allowPeek: true,
			},
		);
	});

	it("wraps a user-cancellation in MacroAbortError", async () => {
		// isCancellationError only treats specific string messages as cancels.
		mocks.inputPromptPrompt.mockRejectedValue("No input given.");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{VALUE}}")).rejects.toBeInstanceOf(
			MacroAbortError,
		);
	});

	it("re-throws non-cancellation errors as-is", async () => {
		const realError = new Error("network down");
		mocks.inputPromptPrompt.mockRejectedValue(realError);
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{VALUE}}")).rejects.toBe(realError);
	});
});

describe("CompleteFormatter - non-interactive guard (CLI without ui)", () => {
	// A non-interactive ChoiceExecutor: the formatter must abort any token prompt
	// (instead of hanging on an unanswerable modal) when a value wasn't provided.
	const nonInteractiveFormatter = () => {
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const plugin = makePlugin({});
		return new CompleteFormatter(app as any, plugin as any, {
			...createChoiceExecutor(),
			variables: new Map<string, unknown>(),
			interactive: false,
			execute: vi.fn(),
		} as any, testFormatterRuntime(app, plugin));
	};

	it("aborts on an unresolved anonymous {{VALUE}} without opening the prompt", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("typed");
		const f = nonInteractiveFormatter();
		await expect(f.formatFolderPath("{{VALUE}}")).rejects.toBeInstanceOf(
			ChoiceAbortError,
		);
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("aborts on an unresolved {{VALUE:opts}} suggester without opening it", async () => {
		mocks.genericSuggesterSuggest.mockResolvedValue("a");
		const f = nonInteractiveFormatter();
		await expect(
			f.formatFolderPath("{{VALUE:a,b,c}}"),
		).rejects.toBeInstanceOf(ChoiceAbortError);
		expect(mocks.genericSuggesterSuggest).not.toHaveBeenCalled();
	});

	it("does NOT abort when the value is provided up front", async () => {
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const plugin = makePlugin({});
		const f = new CompleteFormatter(app as any, plugin as any, {
			...createChoiceExecutor(),
			variables: new Map<string, unknown>([["value", "Given"]]),
			interactive: false,
			execute: vi.fn(),
		} as any, testFormatterRuntime(app, plugin));
		await expect(f.formatFolderPath("{{VALUE}}")).resolves.toBe("Given");
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});
});

describe("CompleteFormatter - {{VALUE:variable}} prompting", () => {
	it("prompts for a named variable via the input prompt", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("Alice");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{VALUE:name}}")).resolves.toBe(
			"Alice",
		);
	});

	it("passes numeric configuration to named VALUE prompts", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("5");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{VALUE:rating|type:number|min:1|max:10|step:1}}"),
		).resolves.toBe("5");
		expect(mocks.inputPromptFactory).toHaveBeenCalledWith("number");
		expect(mocks.inputPromptPrompt).toHaveBeenCalledWith(
			expect.anything(),
			"rating",
			undefined,
			"",
			undefined,
			{
				optional: false,
				numeric: { min: 1, max: 10, step: 1 },
				slider: undefined,
				allowPeek: true,
			},
		);
	});

	it("uses the suggester for comma-separated option lists", async () => {
		mocks.genericSuggesterSuggest.mockResolvedValue("Green");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{VALUE:Red,Green,Blue}}"),
		).resolves.toBe("Green");
		expect(mocks.genericSuggesterSuggest).toHaveBeenCalled();
	});

	it("maps a suggester cancellation to MacroAbortError", async () => {
		mocks.genericSuggesterSuggest.mockRejectedValue("No input given.");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{VALUE:A,B}}"),
		).rejects.toBeInstanceOf(MacroAbortError);
	});

	// #163: a variable that exists (even empty or null) is reused, not re-asked.
	it.each([
		{ value: "", expected: "Rating: " },
		{ value: null, expected: "Rating: " },
		{ value: "0", expected: "Rating: 0" },
		{ value: "false", expected: "Rating: false" },
		{ value: "8/10", expected: "Rating: 8/10" },
	])("reuses an existing $value variable without prompting", async ({ value, expected }) => {
		const executor = createChoiceExecutor();
		executor.variables.set("rating", value);
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const plugin = makePlugin();
		const f = new CompleteFormatter(app as any, plugin as any, executor, testFormatterRuntime(app, plugin));

		await expect(f.formatFolderPath("Rating: {{VALUE:rating}}")).resolves.toBe(expected);
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("prompts for a variable that is set to undefined", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("prompted");
		const executor = createChoiceExecutor();
		executor.variables.set("rating", undefined);
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const plugin = makePlugin();
		const f = new CompleteFormatter(app as any, plugin as any, executor, testFormatterRuntime(app, plugin));

		await expect(f.formatFolderPath("Rating: {{VALUE:rating}}")).resolves.toBe("Rating: prompted");
		expect(mocks.inputPromptPrompt).toHaveBeenCalledTimes(1);
	});
});

describe("CompleteFormatter - VDATE variable prompting", () => {
	it("prompts via VDateInputPrompt and formats the resolved date", async () => {
		// Returning an @date: prefixed value stores it directly; window.moment
		// (from the obsidian stub) formats it deterministically.
		mocks.vdatePrompt.mockResolvedValue(
			"@date:2025-06-21T00:00:00.000Z",
		);
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{VDATE:due,YYYY-MM-DD}}"),
		).resolves.toBe("2025-06-21");
		expect(mocks.vdatePrompt).toHaveBeenCalled();
	});

	it("renders a {{VALUE:<name>}} reuse of a date in the VDATE's format (#645)", async () => {
		(globalThis as any).window.moment = (input?: string) => realMoment.utc(input);
		mocks.vdatePrompt.mockResolvedValue("@date:2024-02-25T12:00:00.000Z");
		const f = defaultFormatter();
		await expect(
			f.formatFolderPath(
				"{{VDATE:due date,DD.MM.YYYY}} {{VALUE:due date}} {{VDATE:due date,YYYY}}",
			),
		).resolves.toBe("25.02.2024 25.02.2024 2024");
		expect(mocks.vdatePrompt).toHaveBeenCalledTimes(1);
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("shares the VDATE format with later formatters on the run's variables (#645)", async () => {
		(globalThis as any).window.moment = (input?: string) => realMoment.utc(input);
		mocks.vdatePrompt.mockResolvedValue("@date:2024-02-25T12:00:00.000Z");
		const variables = new Map<string, unknown>();
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const format = (input: string) =>
			new CompleteFormatter(app as any, makePlugin() as any, { variables } as any, testFormatterRuntime())
				.formatFolderPath(input);

		// A later macro step or an included {{TEMPLATE:}} formats with its own
		// formatter, sharing only the executor's variables.
		await format("{{VDATE:due,DD.MM.YYYY}}");
		await expect(format("{{VALUE:due}}")).resolves.toBe("25.02.2024");
		// Its own VDATE doesn't replace the first format.
		await expect(format("{{VDATE:due,YYYY}} {{VALUE:due}}")).resolves.toBe(
			"2024 25.02.2024",
		);

		// A different answer, here set by a script, has no VDATE format.
		variables.set("due", "@date:2024-03-01T12:00:00.000Z");
		await expect(format("{{VALUE:due}}")).resolves.toBe("2024-03-01");

		// A script deletes the answer to ask again, and the same date is picked.
		variables.delete("due");
		await expect(format("{{VDATE:due,YYYY/MM/DD}} {{VALUE:due}}")).resolves.toBe(
			"2024/02/25 2024/02/25",
		);
	});

	it("prints an unparseable @date: value as-is", async () => {
		(globalThis as any).window.moment = (input?: string) => realMoment.utc(input);
		const variables = new Map<string, unknown>([["due", "@date:not-a-date"]]);
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const f = new CompleteFormatter(app as any, makePlugin() as any, { variables } as any, testFormatterRuntime());
		await expect(f.formatFolderPath("{{VALUE:due}}")).resolves.toBe("@date:not-a-date");
	});
});

describe("CompleteFormatter - math value prompting", () => {
	it("replaces {{MVALUE}} with the math modal result", async () => {
		mocks.mathPrompt.mockResolvedValue("42");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("= {{MVALUE}}")).resolves.toBe("= 42");
	});

	it("maps a math modal cancellation to MacroAbortError", async () => {
		mocks.mathPrompt.mockRejectedValue("No input given.");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{MVALUE}}")).rejects.toBeInstanceOf(
			MacroAbortError,
		);
	});

	it("uses an already-collected mvalue instead of prompting (#1607)", async () => {
		// RequirementCollector registers this token under the key "mvalue", so the
		// one-page input form asks for a "Math expression" and the CLI advertises
		// `value-mvalue=<value>`. Both answers used to be discarded and the modal
		// opened anyway.
		const f = defaultFormatter();
		(f as unknown as { variables: Map<string, unknown> }).variables.set(
			"mvalue",
			"2+2*3",
		);
		await expect(f.formatFolderPath("= {{MVALUE}}")).resolves.toBe("= 2+2*3");
		expect(mocks.mathPrompt).not.toHaveBeenCalled();
	});

	it("still prompts once per occurrence when nothing was collected", async () => {
		// READ-only consumption: the prompt's own answer is deliberately not
		// stored, so two tokens stay two questions, as they always have been.
		mocks.mathPrompt.mockResolvedValueOnce("1").mockResolvedValueOnce("2");
		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{MVALUE}}-{{MVALUE}}")).resolves.toBe(
			"1-2",
		);
		expect(mocks.mathPrompt).toHaveBeenCalledTimes(2);
	});

	it("ignores a blank collected mvalue and prompts", async () => {
		mocks.mathPrompt.mockResolvedValue("7");
		const f = defaultFormatter();
		(f as unknown as { variables: Map<string, unknown> }).variables.set(
			"mvalue",
			"   ",
		);
		await expect(f.formatFolderPath("{{MVALUE}}")).resolves.toBe("7");
	});
});

describe("CompleteFormatter - field suggestion (suggestForField)", () => {
	it("suggests from collected values when matches exist", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "status",
			filters: {},
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["open", "closed"],
			hasDefaultValue: false,
		});
		mocks.inputSuggesterSuggest.mockResolvedValue("open");

		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{FIELD:status}}")).resolves.toBe(
			"open",
		);
		expect(mocks.inputSuggesterSuggest).toHaveBeenCalled();
	});

	it("uses the multi-suggester for FIELD multi-select values", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "topic",
			filters: {},
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Alpha", "Beta"],
			hasDefaultValue: false,
		});
		mocks.multiSuggesterSuggest.mockResolvedValue(["Alpha", "Beta"]);

		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{FIELD:topic|multi}}")).resolves.toBe(
			"Alpha,Beta",
		);
		expect(mocks.multiSuggesterSuggest).toHaveBeenCalledWith(
			expect.anything(),
			["Alpha", "Beta"],
			["Alpha", "Beta"],
			expect.objectContaining({
				placeholder: "Select values for topic",
				allowCustomValue: true,
			}),
		);
		expect(mocks.inputSuggesterSuggest).not.toHaveBeenCalled();
	});

	it("keeps FIELD multi-select usable when no existing values are found", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "topic",
			filters: {},
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: [],
			hasDefaultValue: false,
		});
		mocks.multiSuggesterSuggest.mockResolvedValue(["Manual"]);

		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{FIELD:topic|multi}}")).resolves.toBe(
			"Manual",
		);
		expect(mocks.multiSuggesterSuggest).toHaveBeenCalledWith(
			expect.anything(),
			[],
			[],
			expect.objectContaining({ allowCustomValue: true }),
		);
		expect(mocks.genericInputPrompt).not.toHaveBeenCalled();
	});

	it("falls back to a free-form prompt when no values are found", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "status",
			filters: {},
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: [],
			hasDefaultValue: false,
		});
		mocks.genericInputPrompt.mockResolvedValue("manual");

		const f = defaultFormatter();
		await expect(f.formatFolderPath("{{FIELD:status}}")).resolves.toBe(
			"manual",
		);
		expect(mocks.genericInputPrompt).toHaveBeenCalled();
		expect(mocks.inputSuggesterSuggest).not.toHaveBeenCalled();
	});

	it("words every FIELD prompt with its |label: (issue #1797)", async () => {
		const f = defaultFormatter();

		mocks.fieldParse.mockReturnValue({
			fieldName: "client",
			filters: { defaultValue: "Northwind" },
			label: "Which client?",
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Northwind", "Globex"],
			hasDefaultValue: true,
		});
		mocks.inputSuggesterSuggest.mockResolvedValue("Globex");
		await f.formatFolderPath("{{FIELD:client|default:Northwind|label:Which client?}}");
		expect(mocks.inputSuggesterSuggest.mock.calls.at(-1)?.[3]).toMatchObject({
			placeholder: "Which client? (default: Northwind)",
		});

		mocks.fieldParse.mockReturnValue({
			fieldName: "client",
			filters: {},
			multiSelect: true,
			label: "Clients involved",
		});
		mocks.multiSuggesterSuggest.mockResolvedValue(["Globex"]);
		await f.formatFolderPath("{{FIELD:client|multi|label:Clients involved}}");
		expect(mocks.multiSuggesterSuggest.mock.calls.at(-1)?.[3]).toMatchObject({
			placeholder: "Clients involved",
		});

		mocks.fieldParse.mockReturnValue({
			fieldName: "budget",
			filters: {},
			label: "Budget code",
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: [],
			hasDefaultValue: false,
		});
		mocks.genericInputPrompt.mockResolvedValue("B-17");
		await f.formatFolderPath("{{FIELD:budget|label:Budget code}}");
		expect(mocks.genericInputPrompt.mock.calls.at(-1)?.[1]).toBe(
			"Budget code",
		);
	});

	it("maps a field-suggester cancellation to MacroAbortError", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "status",
			filters: {},
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["a"],
			hasDefaultValue: false,
		});
		mocks.inputSuggesterSuggest.mockRejectedValue("no input given.");

		const f = defaultFormatter();
		await expect(
			f.formatFolderPath("{{FIELD:status}}"),
		).rejects.toBeInstanceOf(MacroAbortError);
	});
});

describe("CompleteFormatter - FIELD default-from:active (issue #1429)", () => {
	// A formatter whose choiceExecutor carries a trigger-time active file, so the
	// resolver receives the captured file (and we can assert it).
	function formatterWithActiveFile(activeFile: unknown) {
		const app = makeApp({
			activeFile: null,
			selection: null,
			generatedLink: "",
		});
		const choiceExecutor = {
			variables: new Map<string, unknown>(),
			triggerContext: { activeFile },
		};
		return new CompleteFormatter(
			app as any,
			makePlugin() as any,
			choiceExecutor as any,
			testFormatterRuntime(),
		);
	}

	it("promotes the active note's scalar value to the top suggestion and accepts it", async () => {
		const activeFile = { extension: "md", path: "Active.md" };
		mocks.fieldParse.mockReturnValue({
			fieldName: "project",
			filters: { defaultFrom: "active" },
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Old Project", "The Great Endeavor"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue("The Great Endeavor");
		mocks.inputSuggesterSuggest.mockImplementation(
			(_app, _display, items) => Promise.resolve(items[0]),
		);

		const f = formatterWithActiveFile(activeFile);
		await expect(
			f.formatFolderPath("{{FIELD:project|default-from:active}}"),
		).resolves.toBe("The Great Endeavor");

		// The resolver was handed the captured trigger-time active file.
		expect(mocks.resolveActiveDefault).toHaveBeenCalledWith(
			expect.anything(),
			activeFile,
			"project",
		);
		// The active value is promoted to the front, de-duplicated.
		const [, , items, opts] = mocks.inputSuggesterSuggest.mock.calls[0];
		expect(items).toEqual(["The Great Endeavor", "Old Project"]);
		expect(opts.placeholder).toContain("default: The Great Endeavor");
	});

	it("prepends the active value when it is not already a vault suggestion", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "project",
			filters: { defaultFrom: "active" },
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Other"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue("Fresh");
		mocks.inputSuggesterSuggest.mockResolvedValue("Fresh");

		const f = formatterWithActiveFile({ extension: "md", path: "A.md" });
		await f.formatFolderPath("{{FIELD:project|default-from:active}}");

		const [, , items] = mocks.inputSuggesterSuggest.mock.calls[0];
		expect(items).toEqual(["Fresh", "Other"]);
	});

	it("falls back to normal FIELD behavior when there is no active default", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "project",
			filters: { defaultFrom: "active" },
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["A", "B"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue(null);
		mocks.inputSuggesterSuggest.mockResolvedValue("A");

		const f = formatterWithActiveFile(null);
		await f.formatFolderPath("{{FIELD:project|default-from:active}}");

		const [, , items, opts] = mocks.inputSuggesterSuggest.mock.calls[0];
		expect(items).toEqual(["A", "B"]);
		expect(opts.placeholder).not.toContain("default:");
	});

	it("does NOT resolve an active default for a plain FIELD (no default-from)", async () => {
		mocks.fieldParse.mockReturnValue({ fieldName: "project", filters: {} });
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["A"],
			hasDefaultValue: false,
		});
		mocks.inputSuggesterSuggest.mockResolvedValue("A");

		const f = formatterWithActiveFile({ extension: "md", path: "A.md" });
		await f.formatFolderPath("{{FIELD:project}}");

		expect(mocks.resolveActiveDefault).not.toHaveBeenCalled();
	});

	it("pre-checks the active note's list value in the multi-select picker", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "topics",
			filters: { defaultFrom: "active" },
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Alpha", "Beta", "Gamma"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue(["Beta", "Zeta"]);
		mocks.multiSuggesterSuggest.mockResolvedValue(["Beta", "Zeta"]);

		const f = formatterWithActiveFile({ extension: "md", path: "A.md" });
		await expect(
			f.formatFolderPath("{{FIELD:topics|multi|default-from:active}}"),
		).resolves.toBe("Beta,Zeta");

		const [, , , opts] = mocks.multiSuggesterSuggest.mock.calls[0];
		expect(opts.preselected).toEqual(["Beta", "Zeta"]);
		expect(opts.allowCustomValue).toBe(true);
	});

	it("canonicalizes a case-variant active value onto the collected option (no duplicate row)", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "topics",
			filters: { defaultFrom: "active" },
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["done", "open"],
			hasDefaultValue: false,
		});
		// Active note uses different casing than the collected vault value.
		mocks.resolveActiveDefault.mockReturnValue(["Done"]);
		mocks.multiSuggesterSuggest.mockResolvedValue(["done"]);

		const f = formatterWithActiveFile({ extension: "md", path: "A.md" });
		await f.formatFolderPath("{{FIELD:topics|multi|default-from:active}}");

		const [, , , opts] = mocks.multiSuggesterSuggest.mock.calls[0];
		// "Done" is folded onto the collected "done" option, not added as custom.
		expect(opts.preselected).toEqual(["done"]);
	});

	it("pre-checks a scalar active value in a multi-select picker as a single item", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "topics",
			filters: { defaultFrom: "active" },
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Alpha"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue("Alpha");
		mocks.multiSuggesterSuggest.mockResolvedValue(["Alpha"]);

		const f = formatterWithActiveFile({ extension: "md", path: "A.md" });
		await f.formatFolderPath("{{FIELD:topics|multi|default-from:active}}");

		const [, , , opts] = mocks.multiSuggesterSuggest.mock.calls[0];
		expect(opts.preselected).toEqual(["Alpha"]);
	});

	it("does not preselect anything in multi when there is no active value", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "topics",
			filters: { defaultFrom: "active" },
			multiSelect: true,
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["Alpha"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue(null);
		mocks.multiSuggesterSuggest.mockResolvedValue([]);

		const f = formatterWithActiveFile(null);
		await f.formatFolderPath("{{FIELD:topics|multi|default-from:active}}");

		const [, , , opts] = mocks.multiSuggesterSuggest.mock.calls[0];
		expect(opts.preselected).toBeUndefined();
	});

	it("does not prefill a single-select default when the active value is a list", async () => {
		mocks.fieldParse.mockReturnValue({
			fieldName: "project",
			filters: { defaultFrom: "active" },
		});
		mocks.collectProcessedDetailed.mockResolvedValue({
			values: ["A", "B"],
			hasDefaultValue: false,
		});
		mocks.resolveActiveDefault.mockReturnValue(["X", "Y"]);
		mocks.inputSuggesterSuggest.mockResolvedValue("A");

		const f = formatterWithActiveFile({ extension: "md", path: "A.md" });
		await f.formatFolderPath("{{FIELD:project|default-from:active}}");

		const [, , items, opts] = mocks.inputSuggesterSuggest.mock.calls[0];
		expect(items).toEqual(["A", "B"]);
		expect(opts.placeholder).not.toContain("default:");
	});
});

describe("CompleteFormatter - constructor / dateParser injection", () => {
	it("uses an injected date parser for VDATE coercion", async () => {
		const injectedParser = {
			parseDate: vi.fn().mockReturnValue({
				moment: {
					format: () => "2030-01-01",
					toISOString: () => "2030-01-01T00:00:00.000Z",
					isValid: () => true,
				},
			}),
		};
		const app = makeApp({
			activeFile: null,
			selection: null,
			generatedLink: "",
		});
		// Non-@date: response forces a parseDate() coercion through the parser.
		mocks.vdatePrompt.mockResolvedValue("tomorrow");
		const f = new CompleteFormatter(
			app as any,
			makePlugin() as any,
			undefined,
			undefined,
			injectedParser,
		);
		await f.formatFolderPath("{{VDATE:when,YYYY-MM-DD}}");
		expect(injectedParser.parseDate).toHaveBeenCalled();
	});

	it("shares variables from a provided choiceExecutor", async () => {
		const sharedVars = new Map<string, unknown>([["preset", "shared!"]]);
		const choiceExecutor = { variables: sharedVars };
		const app = makeApp({
			activeFile: null,
			selection: null,
			generatedLink: "",
		});
		const f = new CompleteFormatter(
			app as any,
			makePlugin() as any,
			choiceExecutor as any,
			testFormatterRuntime(),
		);
		// preset already lives in the shared map, so no prompt should fire.
		await expect(
			f.formatFolderPath("{{VALUE:preset}}"),
		).resolves.toBe("shared!");
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});
});

describe("CompleteFormatter - pipeline ordering", () => {
	it("formats a macro's output further down the pipeline (date etc.)", async () => {
		// Macro emits a global-var token; because globals are expanded after
		// macros, the injected token is itself resolved.
		mocks.macroRunAndGetOutput.mockResolvedValue("{{GLOBAL_VAR:g}}");
		const f = defaultFormatter({ globalVariables: { g: "resolved" } });
		await expect(f.formatFolderPath("{{MACRO:m}}")).resolves.toBe(
			"resolved",
		);
	});
});

describe("CompleteFormatter - formatTemplateFilePath (issue #620)", () => {
	it("returns a literal (token-free) path unchanged", async () => {
		const f = defaultFormatter();
		await expect(
			f.formatTemplateFilePath("Templates/Note.md"),
		).resolves.toBe("Templates/Note.md");
	});

	it("resolves a named {{VALUE:x}} token in the path", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("Games");
		const f = defaultFormatter();
		await expect(
			f.formatTemplateFilePath("Templates/{{VALUE:type}} Template.md"),
		).resolves.toBe("Templates/Games Template.md");
	});

	it("throws on {{title}} (the title derives from the created file)", async () => {
		const f = defaultFormatter();
		await expect(
			f.formatTemplateFilePath("Templates/{{title}}.md"),
		).rejects.toThrow(/title/i);
	});

	it("throws on {{title}} even when injected via a global variable", async () => {
		const f = defaultFormatter({
			globalVariables: { p: "Templates/{{title}}.md" },
		});
		await expect(
			f.formatTemplateFilePath("{{GLOBAL_VAR:p}}"),
		).rejects.toThrow(/title/i);
	});

	it("leaves {{FOLDER}} literal — meaningless in a source path", async () => {
		const f = defaultFormatter();
		f.setTargetFolderPath("Projects/Acme");
		await expect(
			f.formatTemplateFilePath("Templates/{{FOLDER}}/Note.md"),
		).resolves.toBe("Templates/{{FOLDER}}/Note.md");
	});

	it("does NOT run macros to compute a path (left literal, never executed)", async () => {
		const f = defaultFormatter();
		await expect(
			f.formatTemplateFilePath("Templates/{{MACRO:foo}}.md"),
		).resolves.toBe("Templates/{{MACRO:foo}}.md");
		expect(mocks.macroRunAndGetOutput).not.toHaveBeenCalled();
	});

	it("does NOT splice {{TEMPLATE:}} inclusion into a path", async () => {
		const f = defaultFormatter();
		await expect(
			f.formatTemplateFilePath("Templates/{{TEMPLATE:partial.md}}.md"),
		).resolves.toBe("Templates/{{TEMPLATE:partial.md}}.md");
		expect(mocks.templateRun).not.toHaveBeenCalled();
	});

	it("trims the resolved path so the extension and lookup can't disagree", async () => {
		const f = defaultFormatter();
		await expect(
			f.formatTemplateFilePath("  Templates/Note.md  "),
		).resolves.toBe("Templates/Note.md");
	});
});

// --- {{linksection}} runtime resolver (issue #387) -----------------------
// Exercises CompleteFormatter.getCurrentFileLinkToSection's glue: the active-
// view/cursor guards and the whole-file / throw fallbacks. The heading parsing
// and disambiguation logic itself is unit-tested in utils/sectionLink.test.ts.

function makeSectionView(opts: {
	path: string;
	mode?: "source" | "preview";
	cursorLine?: number;
	value?: string;
	/** Last saved text; equal to `value` means the buffer has no unsaved edits. */
	data?: string;
	getValueThrows?: boolean;
}) {
	return {
		file: { path: opts.path },
		data: opts.data ?? "",
		getMode: () => opts.mode ?? "source",
		editor: {
			getSelection: () => "",
			getCursor: () => ({ line: opts.cursorLine ?? 0, ch: 0 }),
			getValue: () => {
				if (opts.getValueThrows) throw new Error("boom");
				return opts.value ?? "";
			},
		},
	};
}

function makeSectionApp(opts: {
	activeFile?: { basename: string; path: string } | null;
	view?: ReturnType<typeof makeSectionView> | undefined;
	/** Obsidian's metadata cache for the note (null = not indexed). */
	cache?: {
		headings?: { heading: string; level: number; line: number }[];
		sections?: { type: string; start: number; end: number }[];
	} | null;
}) {
	const activeFile =
		opts.activeFile === undefined
			? { basename: "Note", path: "Note.md" }
			: opts.activeFile;
	return {
		workspace: {
			getActiveFile: () => activeFile,
			getMostRecentLeaf: () => null,
			getActiveViewOfType: () => opts.view,
		},
		fileManager: {
			generateMarkdownLink: (
				file: { basename: string },
				_src: string,
				subpath?: string,
			) => (subpath ? `[[${file.basename}${subpath}]]` : `[[${file.basename}]]`),
		},
		metadataCache: {
			getFileCache: () =>
				opts.cache
					? {
							headings: opts.cache.headings?.map((h) => ({
								heading: h.heading,
								level: h.level,
								position: { start: { line: h.line } },
							})),
							sections: opts.cache.sections?.map((s) => ({
								type: s.type,
								position: { start: { line: s.start }, end: { line: s.end } },
							})),
						}
					: null,
		},
	};
}

const BODY = ["# Project", "", "## Tasks", "- a", "- b"].join("\n");

// A heading-like line inside an Obsidian comment, which Obsidian's metadata
// cache does not count as a heading.
const COMMENTED = [
	"# Project",
	"## Tasks",
	"- a",
	"%%",
	"## Draft",
	"%%",
	"- b",
].join("\n");
const COMMENTED_CACHE = {
	headings: [
		{ heading: "Project", level: 1, line: 0 },
		{ heading: "Tasks", level: 2, line: 1 },
	],
};

describe("CompleteFormatter {{linksection}} runtime resolution", () => {
	it("links to the heading the cursor is under", async () => {
		const app = makeSectionApp({
			view: makeSectionView({ path: "Note.md", cursorLine: 3, value: BODY }),
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Tasks]]",
		);
	});

	it("uses Obsidian's headings for a saved note", async () => {
		const app = makeSectionApp({
			view: makeSectionView({
				path: "Note.md",
				cursorLine: 6,
				value: COMMENTED,
				data: COMMENTED,
			}),
			cache: COMMENTED_CACHE,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Tasks]]",
		);
	});

	it("treats a CRLF note as saved when only line endings differ", async () => {
		const app = makeSectionApp({
			view: makeSectionView({
				path: "Note.md",
				cursorLine: 6,
				value: COMMENTED,
				data: COMMENTED.replace(/\n/g, "\r\n"),
			}),
			cache: COMMENTED_CACHE,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Tasks]]",
		);
	});

	it("links the whole file when Obsidian finds no headings in a saved note", async () => {
		const value = ["%%", "# Draft", "%%", "body"].join("\n");
		const app = makeSectionApp({
			view: makeSectionView({ path: "Note.md", cursorLine: 3, value, data: value }),
			cache: {},
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note]]",
		);
	});

	it("parses a just-saved note whose headings Obsidian hasn't re-read yet", async () => {
		// "## Tasks" was renamed and saved; the cache still has the old name.
		const value = COMMENTED.replace("## Tasks", "## Todo");
		const app = makeSectionApp({
			view: makeSectionView({ path: "Note.md", cursorLine: 2, value, data: value }),
			cache: COMMENTED_CACHE,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Todo]]",
		);
	});

	it("parses a just-saved note whose heading level Obsidian hasn't re-read yet", async () => {
		// The second "X" was "# X" and is now "## X" under B; a stale level-1
		// entry would make it undisambiguable (whole-file link).
		const value = ["# A", "## X", "# B", "## X", "body"].join("\n");
		const app = makeSectionApp({
			view: makeSectionView({ path: "Note.md", cursorLine: 4, value, data: value }),
			cache: {
				headings: [
					{ heading: "A", level: 1, line: 0 },
					{ heading: "X", level: 2, line: 1 },
					{ heading: "B", level: 1, line: 2 },
					{ heading: "X", level: 1, line: 3 },
				],
			},
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#B#X]]",
		);
	});

	it("parses a just-saved note with a heading Obsidian hasn't indexed yet (#2030)", async () => {
		// "## Rollout" was typed and saved; the cache still reflects the text
		// before it, and every heading it does have is still in place.
		const value = `${COMMENTED}\n## Rollout\n- c`;
		const app = makeSectionApp({
			view: makeSectionView({ path: "Note.md", cursorLine: 8, value, data: value }),
			cache: COMMENTED_CACHE,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Rollout]]",
		);
	});

	it("keeps Obsidian's headings when the only extra parsed heading is in an HTML block", async () => {
		const value = ["# Project", "## Tasks", "<div>", "## Draft", "</div>", "- b"].join("\n");
		const app = makeSectionApp({
			view: makeSectionView({ path: "Note.md", cursorLine: 5, value, data: value }),
			cache: {
				headings: [
					{ heading: "Project", level: 1, line: 0 },
					{ heading: "Tasks", level: 2, line: 1 },
				],
				sections: [
					{ type: "heading", start: 0, end: 0 },
					{ type: "heading", start: 1, end: 1 },
					{ type: "html", start: 2, end: 4 },
					{ type: "paragraph", start: 5, end: 5 },
				],
			},
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Tasks]]",
		);
	});

	it("keeps an HTML-block heading out while adding a heading Obsidian hasn't indexed yet (#2030)", async () => {
		// Saved just now: "## Rollout" is new; "## Draft" sits in an HTML block,
		// which only the (still stale) cache knows about.
		const value = ["# Project", "## Tasks", "<div>", "## Draft", "</div>", "- b", "## Rollout", "- c"].join("\n");
		const cache = {
			headings: [
				{ heading: "Project", level: 1, line: 0 },
				{ heading: "Tasks", level: 2, line: 1 },
			],
			sections: [
				{ type: "heading", start: 0, end: 0 },
				{ type: "heading", start: 1, end: 1 },
				{ type: "html", start: 2, end: 4 },
				{ type: "paragraph", start: 5, end: 5 },
			],
		};
		const link = async (cursorLine: number) => {
			const app = makeSectionApp({
				view: makeSectionView({ path: "Note.md", cursorLine, value, data: value }),
				cache,
			});
			return new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime()).formatFileContent("{{linksection}}");
		};
		await expect(link(5)).resolves.toBe("[[Note#Tasks]]");
		await expect(link(7)).resolves.toBe("[[Note#Rollout]]");
	});

	it("parses unsaved text, which Obsidian's headings don't cover yet", async () => {
		const value = `${COMMENTED}\n## Rollout\n- c`;
		const app = makeSectionApp({
			view: makeSectionView({
				path: "Note.md",
				cursorLine: 8,
				value,
				data: COMMENTED,
			}),
			cache: COMMENTED_CACHE,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Rollout]]",
		);
	});

	it("works for CRLF buffers", async () => {
		const app = makeSectionApp({
			view: makeSectionView({
				path: "Note.md",
				cursorLine: 3,
				value: BODY.replace(/\n/g, "\r\n"),
			}),
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note#Tasks]]",
		);
	});

	it("falls back to a whole-file link in reading mode", async () => {
		const app = makeSectionApp({
			view: makeSectionView({
				path: "Note.md",
				mode: "preview",
				cursorLine: 3,
				value: BODY,
			}),
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note]]",
		);
	});

	it("falls back when the active view is a different file", async () => {
		const app = makeSectionApp({
			view: makeSectionView({ path: "Other.md", cursorLine: 3, value: BODY }),
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note]]",
		);
	});

	it("falls back when there is no active markdown view", async () => {
		const app = makeSectionApp({ view: undefined });
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note]]",
		);
	});

	it("falls back (never throws) if heading resolution errors", async () => {
		const app = makeSectionApp({
			view: makeSectionView({
				path: "Note.md",
				cursorLine: 3,
				getValueThrows: true,
			}),
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[Note]]",
		);
	});

	it("throws (required) when there is no active file", async () => {
		const app = makeSectionApp({ activeFile: null, view: undefined });
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).rejects.toThrow(
			"Unable to get current file path",
		);
	});

	// Pathological: a file literally named like a token. The link tokens are
	// resolved in a single pass so neither re-scans the other's generated link.
	it("does not re-scan a generated {{linkcurrent}} link as a section token", async () => {
		const app = makeSectionApp({
			activeFile: { basename: "{{linksection}}", path: "{{linksection}}.md" },
			view: undefined,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linkcurrent}}")).resolves.toBe(
			"[[{{linksection}}]]",
		);
	});

	it("does not re-scan a generated {{linksection}} link as a linkcurrent token", async () => {
		const app = makeSectionApp({
			activeFile: { basename: "{{linkcurrent}}", path: "{{linkcurrent}}.md" },
			view: undefined,
		});
		const f = new CompleteFormatter(app as any, makePlugin() as any, undefined, testFormatterRuntime());
		await expect(f.formatFileContent("{{linksection}}")).resolves.toBe(
			"[[{{linkcurrent}}]]",
		);
	});
});

describe("CompleteFormatter - remote prompt provider routing", () => {
	// An interactive run driven by a remote provider (Raycast): token prompts the
	// requirement collector didn't pre-satisfy must go to the provider, not a modal.
	const providerFormatter = (
		provider: Record<string, unknown>,
		variables: Map<string, unknown> = new Map(),
	) => {
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const plugin = makePlugin({});
		return new CompleteFormatter(app as any, plugin as any, {
			...createChoiceExecutor(),
			variables,
			interactive: true,
			promptProvider: provider,
			execute: vi.fn(),
		} as any, testFormatterRuntime(app, plugin));
	};

	it("routes {{VALUE:opts}} to the provider's suggester, not the Obsidian modal", async () => {
		mocks.genericSuggesterSuggest.mockResolvedValue("a"); // modal answer (should be unused)
		const suggester = vi.fn(async () => "b");
		const f = providerFormatter({ suggester });
		await expect(f.formatFolderPath("{{VALUE:a,b,c}}")).resolves.toBe("b");
		expect(suggester).toHaveBeenCalledWith(
			["a", "b", "c"],
			["a", "b", "c"],
			undefined,
			false,
		);
		expect(mocks.genericSuggesterSuggest).not.toHaveBeenCalled();
	});

	it("routes anonymous {{VALUE}} to the provider's inputPrompt", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("modal");
		const inputPrompt = vi.fn(async () => "remote");
		const f = providerFormatter({ inputPrompt });
		await expect(f.formatFolderPath("{{VALUE}}")).resolves.toBe("remote");
		expect(inputPrompt).toHaveBeenCalled();
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("routes named {{VALUE:name}} to the provider's inputPrompt", async () => {
		mocks.inputPromptPrompt.mockResolvedValue("modal");
		const inputPrompt = vi.fn(async () => "remote-name");
		const f = providerFormatter({ inputPrompt });
		await expect(f.formatFolderPath("{{VALUE:name}}")).resolves.toBe(
			"remote-name",
		);
		expect(inputPrompt).toHaveBeenCalled();
		expect(mocks.inputPromptPrompt).not.toHaveBeenCalled();
	});

	it("titles a named {{VALUE:name}} provider prompt with its |label:", async () => {
		const inputPrompt = vi.fn(async (_header: string) => "Ada, Grace");
		const suggester = vi.fn(
			async (_display: string[], _actual: string[], _placeholder?: string) => "true",
		);
		const f = providerFormatter({ inputPrompt, suggester });

		await f.formatFolderPath(
			"{{VALUE:attendees|label:Who attended?}} {{VALUE:done|type:checkbox|label:Completed?}}",
		);

		expect(inputPrompt.mock.calls[0]?.[0]).toBe("Who attended?");
		expect(suggester.mock.calls[0]?.[2]).toBe("Completed?");
	});

	it("routes {{VALUE:a,b,c|multi}} to the provider's suggesterMulti, not the Obsidian modal", async () => {
		const suggesterMulti = vi.fn(
			async (_display: string[], _actual: string[]) => ["a", "c"],
		);
		const f = providerFormatter({ suggesterMulti });
		const out = await f.formatFileContent("{{VALUE:a,b,c|multi}}");
		expect(suggesterMulti).toHaveBeenCalledTimes(1);
		expect(suggesterMulti.mock.calls[0][0]).toEqual(["a", "b", "c"]);
		expect(suggesterMulti.mock.calls[0][1]).toEqual(["a", "b", "c"]);
		expect(out).toContain("a");
		expect(out).toContain("c");
	});

	it.each([
		["yaml", '["a", "c"]'],
		["markdown", "- a\n- c"],
		["inline", "a,c"],
		["spaced", "a, c"],
	] as const)("renders VALUE multi-selects with |format:%s", async (format, expected) => {
		const suggesterMulti = vi.fn(
			async (_display: string[], _actual: string[]) => ["a", "c"],
		);
		const f = providerFormatter({ suggesterMulti });

		await expect(
			f.formatFileContent(`{{VALUE:a,b,c|multi|format:${format}}}`),
		).resolves.toBe(expected);
	});

	it("keeps format:inline compact when the option list has spaces", async () => {
		const suggesterMulti = vi.fn(
			async (_display: string[], _actual: string[]) => ["a", "b"],
		);
		const f = providerFormatter({ suggesterMulti });

		await expect(
			f.formatFileContent("{{VALUE:a, b|multi|format:inline}}"),
		).resolves.toBe("a,b");
	});

	it("joins format:spaced with a comma and a space, including spaced option names", async () => {
		const suggesterMulti = vi.fn(
			async (_display: string[], _actual: string[]) => [
				"option a",
				"option b",
			],
		);
		const f = providerFormatter({ suggesterMulti });

		await expect(
			f.formatFileContent(
				"{{VALUE:option a, option b|multi|format:spaced}}",
			),
		).resolves.toBe("option a, option b");
	});

	it("routes anonymous {{VALUE|type:checkbox}} to the provider's suggester, not the Obsidian modal", async () => {
		mocks.genericSuggesterSuggest.mockResolvedValue("false"); // modal answer (should be unused)
		const suggester = vi.fn(async () => "true");
		const f = providerFormatter({ suggester });
		await expect(
			f.formatFileContent("[{{VALUE|type:checkbox}}]"),
		).resolves.toBe("[true]");
		expect(suggester).toHaveBeenCalledWith(
			["true", "false"],
			["true", "false"],
			expect.anything(),
			false,
		);
		expect(mocks.genericSuggesterSuggest).not.toHaveBeenCalled();
	});
});

describe("property value formatting", () => {
	function formatterWithValue(value: unknown) {
		const executor = createChoiceExecutor();
		executor.variables.set("input", value);
		executor.variables.set("value", value);
		return new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
	}

	it("keeps a number or list returned by a whole-format inline script", async () => {
		const f = defaultFormatter();
		mocks.inlineRunAndGetOutput.mockResolvedValue(6);
		expect(await f.formatPropertyValue("```js quickadd\nreturn 6;\n```")).toBe(6);
		mocks.inlineRunAndGetOutput.mockResolvedValue(["fresh", "kept"]);
		expect(await f.formatPropertyValue("```js quickadd\nreturn ['fresh', 'kept'];\n```")).toEqual(["fresh", "kept"]);
		mocks.inlineRunAndGetOutput.mockResolvedValue(["a", "b"]);
		expect(await f.formatPropertyValue("Tags: ```js quickadd\nreturn ['a', 'b'];\n```")).toBe("Tags: a,b");
	});

	function formatterWithPicks(picks: string[]) {
		const executor = createChoiceExecutor();
		executor.variables.set("A,B,C", picks);
		return new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
	}

	it.each([
		["{{VALUE:A,B,C|multi}}\nfixed", "A\nB\nfixed"],
		["{{VALUE:A,B,C|multi|format:markdown}}\nfixed", "A\nB\nfixed"],
		["  {{VALUE:A,B,C|multi|format:yaml}}  \nfixed", "  A\nB  \nfixed"],
		["{{VALUE:A,B,C|multi|format:markdown}}", ["A", "B"]],
		["{{VALUE:A,B,C|multi|format:spaced}}\nfixed", "A, B\nfixed"],
		["project/{{VALUE:A,B,C|multi}}", "project/A,B"],
	])("writes each pick of %j as its own line for a list property", async (format, expected) => {
		expect(await formatterWithPicks(["A", "B"]).formatPropertyValue(format, { listItems: true })).toEqual(expected);
	});

	it.each([
		["{{VALUE:A,B|multi}}", "tags"],
		["{{VALUE:A,B|multi|label:Topics}}", "Topics"],
	])("titles the picker of %s after the property unless it has a label", async (format, title) => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyKey", "tags");
		const f = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		mocks.multiSuggesterSuggest.mockResolvedValue(["A"]);
		await f.formatPropertyValue(format, { listItems: true });
		expect(mocks.multiSuggesterSuggest.mock.calls.at(-1)?.[3]).toMatchObject({ placeholder: title });
	});

	it("keeps a pick with a line break whole only when its token is the whole format", async () => {
		expect(await formatterWithPicks(["Research\nwriting", "B"]).formatPropertyValue("{{VALUE:A,B,C|multi}}", { listItems: true }))
			.toEqual(["Research\nwriting", "B"]);
		await expect(formatterWithPicks(["Research\nwriting", "B"]).formatPropertyValue("{{VALUE:A,B,C|multi}}\ninbox", { listItems: true }))
			.rejects.toThrow("line break");
	});

	it("keeps comma-joined picks when the property is not a list", async () => {
		expect(await formatterWithPicks(["A", "B"]).formatPropertyValue("{{VALUE:A,B,C|multi}}\nfixed")).toBe("A,B\nfixed");
	});

	it.each([0, false, ["a,b", "c"], [], { nested: true }])("retains whole-token native values for validation: %j", async (value) => {
		expect(await formatterWithValue(value).formatPropertyValue("{{VALUE:input}}")).toEqual(value);
		expect(await formatterWithValue(value).formatPropertyValue("{{VALUE}}")).toEqual(value);
	});

	it.each(["001", "false", "[a,b]", "a,b", ""]) ("leaves ordinary token text %j unchanged", async (value) => {
		expect(await formatterWithValue(value).formatPropertyValue("{{VALUE:input}}")).toBe(value);
	});

	it.each([false, 0, ["one", "two"], []])("preserves anonymous native values with label and optional options: %j", async (value) => {
		expect(await formatterWithValue(value).formatPropertyValue("{{VALUE|label:Property value|optional}}")).toEqual(value);
		expect(await formatterWithValue(value).formatPropertyValue("{{VALUE:input|label:Property value|optional}}")).toEqual(value);
	});

	it("trims anonymous typed list items without flattening the list", async () => {
		expect(await formatterWithValue([" one ", " two "]).formatPropertyValue("{{VALUE|trim}}")).toEqual(["one", "two"]);
	});

	it.each([
		["{{VALUE:input|type:number}}", "0", 0],
		["{{VALUE:input|type:checkbox}}", "false", false],
		["{{VALUE|type:number}}", "0", 0],
		["{{VALUE|type:checkbox}}", "false", false],
		["{{VALUE:input|type:text}}", false, "false"],
	])("uses explicit native input types: %s", async (format, input, expected) => {
		expect(await formatterWithValue(input).formatPropertyValue(String(format))).toBe(expected);
	});

	it("keeps a mixed format and explicit list formatting as text", async () => {
		expect(await formatterWithValue(["one", "two"]).formatPropertyValue("Sources: {{VALUE:input}}")).toBe("Sources: one,two");
		expect(await formatterWithValue(["one", "two"]).formatPropertyValue("{{VALUE:one,two|name:input|multi|format:spaced}}")).toBe("one, two");
		expect(await formatterWithValue(false).formatPropertyValue("{{VALUE:input}} literal")).toBe("false literal");
	});

	it("does not leak typed values into later body formatting or plain-text properties", async () => {
		const formatter = formatterWithValue(["one", "two"]);
		expect(await formatter.formatPropertyValue("{{VALUE:input}}")).toEqual(["one", "two"]);
		expect(await formatter.formatFileContent("{{VALUE:input}}")).toBe("one,two");
		expect(await formatter.formatPropertyValue("literal")).toBe("literal");
	});

	it("uses inherited native widgets for prefilled number and checkbox strings", async () => {
		expect(await formatterWithValue("42").formatPropertyValue(inheritPropertyValueType("{{VALUE:input}}", "number"))).toBe(42);
		expect(await formatterWithValue("false").formatPropertyValue(inheritPropertyValueType("{{VALUE}}", "checkbox"))).toBe(false);
	});

	it.each(["auto", "yaml"])("preserves FIELD lists only without an explicit %s rendering format", async (multiFormat) => {
		mocks.fieldParse.mockReturnValue({ fieldName: "topics", filters: {}, multiSelect: true, multiFormat });
		mocks.collectProcessedDetailed.mockResolvedValue({ values: ["Alpha", "Beta"], hasDefaultValue: false });
		mocks.multiSuggesterSuggest.mockResolvedValue(["Alpha", "Beta"]);
		const value = await defaultFormatter().formatPropertyValue(`{{FIELD:topics|multi|format:${multiFormat}}}`);
		expect(value).toEqual(multiFormat === "auto" ? ["Alpha", "Beta"] : '["Alpha", "Beta"]');
	});

	it("validates typed inputs supplied by scripts as strictly as prompt inputs", async () => {
		await expect(formatterWithValue("false-ish").formatPropertyValue("{{VALUE:input|type:checkbox}}")).rejects.toThrow("true or false");
		await expect(formatterWithValue("0x12").formatPropertyValue("{{VALUE:input|type:number}}")).rejects.toThrow("finite number");
	});

	it.each([false, ["1"], Number.NaN, Infinity])("rejects a non-number %j for an explicitly numeric token", async (value) => {
		await expect(formatterWithValue(value).formatPropertyValue("{{VALUE:input|type:number}}")).rejects.toThrow("finite number");
		await expect(formatterWithValue(value).formatPropertyValue("{{VALUE|type:number}}")).rejects.toThrow("finite number");
	});

	it.each([7, ["false"]])("rejects a non-boolean %j for an explicitly checkbox token", async (value) => {
		await expect(formatterWithValue(value).formatPropertyValue("{{VALUE:input|type:checkbox}}")).rejects.toThrow("true or false");
		await expect(formatterWithValue(value).formatPropertyValue("{{VALUE|type:checkbox}}")).rejects.toThrow("true or false");
	});

	it("expands {{PROPERTY}} from the seeded propertyValue snapshot", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyValue", ["old", "keep"]);
		executor.variables.set("propertyKey", "tags");
		executor.variables.set("list", ["old", "keep"]);
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		expect(await formatter.formatPropertyValue("work\n{{PROPERTY}}")).toBe("work\nold\nkeep");
		expect(formatter.consumePropertyTokenExpanded()).toBe(true);
		expect(await formatter.formatPropertyValue("{{PROPERTY}}\nwork")).toBe("old\nkeep\nwork");
		expect(formatter.consumePropertyTokenExpanded()).toBe(true);
		expect(await formatter.formatPropertyValue("{{property}}")).toEqual(["old", "keep"]);
		expect(formatter.consumePropertyTokenExpanded()).toBe(true);
		expect(formatter.consumePropertyTokenExpanded()).toBe(false);
	});

	it("expands {{PROPERTY}} injected by a global variable and marks the token as used", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyValue", ["old"]);
		const formatter = new CompleteFormatter(
			makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any,
			makePlugin({ globalVariables: { prepend: "work\n{{PROPERTY}}" } }) as any,
			executor,
			testFormatterRuntime(),
		);
		expect(await formatter.formatPropertyValue("{{GLOBAL_VAR:prepend}}")).toBe("work\nold");
		expect(formatter.consumePropertyTokenExpanded()).toBe(true);
	});

	it.each([
		{ format: "{{PROPERTY}}", value: "before{{CURSOR}}after", expected: "before{{CURSOR}}after" },
		{ format: "{{PROPERTY}}", value: ["before{{cursor}}after", "{{CURSOR}}{{VALUE}}"], expected: ["before{{cursor}}after", "{{CURSOR}}{{VALUE}}"] },
		{ format: "Added{{CURSOR}}\n{{PROPERTY}}", value: ["before{{CURSOR}}after", "{{cursor}}{{DATE}}"], expected: "Added\nbefore{{CURSOR}}after\n{{cursor}}{{DATE}}" },
	])("keeps cursor markers in the property value as text when expanding $format", async ({ format, value, expected }) => {
		const executor = createChoiceExecutor();
		const originalValue = structuredClone(value);
		executor.variables.set("propertyValue", value);
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		expect(await formatter.formatPropertyValue(format)).toEqual(expected);
		expect(executor.variables.get("propertyValue")).toEqual(originalValue);
		expect(formatter.consumePropertyTokenExpanded()).toBe(true);
	});

	it("keeps retained VALUE lists as they are, cursor markers included", async () => {
		const value = ["before{{CURSOR}}after", false, 0];
		expect(await formatterWithValue(value).formatPropertyValue("{{VALUE:input}}")).toEqual(["before{{CURSOR}}after", false, 0]);
		expect(value).toEqual(["before{{CURSOR}}after", false, 0]);
	});

	it("does not mark the property token when the format never expands it", async () => {
		const executor = createChoiceExecutor();
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		expect(await formatter.formatPropertyValue("work")).toBe("work");
		expect(formatter.consumePropertyTokenExpanded()).toBe(false);
	});

	it("does not re-scan tokens that appear inside the seeded property value", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyValue", "see {{DATE}} and {{VALUE}} and {{TITLE}}");
		executor.variables.set("item", "work");
		const formatter = new CompleteFormatter(
			makeApp({ activeFile: { basename: "Note" }, selection: null, generatedLink: "" }) as any,
			makePlugin() as any,
			executor,
			testFormatterRuntime(),
		);
		formatter.setTitle("DocTitle");
		expect(await formatter.formatPropertyValue("{{PROPERTY}}")).toBe(
			"see {{DATE}} and {{VALUE}} and {{TITLE}}",
		);
		expect(await formatter.formatPropertyValue("{{VALUE:item}} | {{PROPERTY}}")).toBe(
			"work | see {{DATE}} and {{VALUE}} and {{TITLE}}",
		);
	});

	it("still expands author tokens around {{PROPERTY}} after moving property last", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyValue", ["old"]);
		executor.variables.set("item", "work");
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		expect(await formatter.formatPropertyValue("{{VALUE:item}}\n{{PROPERTY}}")).toBe("work\nold");
	});

	it("weaves a scalar {{PROPERTY}} into surrounding text", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyValue", "Draft");
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		expect(await formatter.formatPropertyValue("{{PROPERTY}} → Ready")).toBe("Draft → Ready");
	});

	it("expands a missing {{PROPERTY}} to empty and rejects the token outside property formats", async () => {
		const executor = createChoiceExecutor();
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		expect(await formatter.formatPropertyValue("{{PROPERTY}}")).toBe("");
		await expect(formatter.formatFileContent("{{PROPERTY}}")).rejects.toThrow(/property Capture/);
	});

	it("aborts {{PROPERTY}} when a list item contains a line break", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("propertyValue", ["a\nb", "c"]);
		const formatter = new CompleteFormatter(makeApp({ activeFile: null, selection: null, generatedLink: "" }) as any, makePlugin() as any, executor, testFormatterRuntime());
		await expect(formatter.formatPropertyValue("{{PROPERTY}}")).rejects.toThrow(/line break/);
	});
});


describe("Capture cursor token scope", () => {
	it("strips the token from non-Capture bodies, paths and property values", async () => {
		const formatter = defaultFormatter();
		expect(await formatter.formatFileContent("before{{CURSOR}}after")).toBe("beforeafter");
		expect(await formatter.formatFileName("{{cursor}}Note")).toBe("Note");
		expect(await formatter.formatFolderPath("Folder{{CURSOR}}")).toBe("Folder");
		expect(await formatter.formatPropertyValue("before{{CURSOR}}after")).toBe("beforeafter");
	});
	it("preserves the token for Capture's placement compiler", async () => {
		const formatter = defaultFormatter();
		const input = "before{{cursor}}after";
		expect(await formatter.withPromptScope("captureText", input, () => formatter.formatFileContent(input))).toBe("before{{cursor}}after");
	});
});

describe("CompleteFormatter - the run's current note", () => {
	function formatterWithCurrentNote(
		current: { path: string; basename: string } | null,
		editorFile: { path: string } | null,
		selection = "picked",
		named = true,
	) {
		const app = makeApp({ activeFile: { basename: "Active" }, selection, generatedLink: "" });
		app.workspace.getActiveViewOfType = () =>
			editorFile ? { file: editorFile, editor: { getSelection: () => selection } } : undefined;
		app.fileManager.generateMarkdownLink = ((file: { basename: string }) => `[[${file.basename}]]`) as never;
		const choiceExecutor = { variables: new Map<string, unknown>(), triggerContext: named ? { activeFile: current, named: true } : { activeFile: current } };
		return new CompleteFormatter(app as any, makePlugin() as any, choiceExecutor as any, testFormatterRuntime());
	}

	const today = { path: "Daily/Today.md", basename: "Today" };

	it("links and names the current note while another tab is active", async () => {
		const f = formatterWithCurrentNote(today, { path: "Active.md" });
		await expect(f.formatFileContent("{{LINKCURRENT}} {{FILENAMECURRENT}}")).resolves.toBe("[[Today]] Today");
	});

	it("links and names the active note when the run did not name one", async () => {
		const f = formatterWithCurrentNote(today, { path: "Active.md" }, "picked", false);
		await expect(f.formatFileContent("{{LINKCURRENT}} {{FILENAMECURRENT}} [{{SELECTED}}]")).resolves.toBe("[[Active]] Active [picked]");
	});

	it("fails the required tokens naming current=none when the run has no current note, even with an active tab", async () => {
		const f = formatterWithCurrentNote(null, { path: "Active.md" });
		await expect(f.formatFileContent("{{LINKCURRENT}}")).rejects.toThrow(
			"This choice needs a current note, and the run was started with current=none.",
		);
	});

	it("tells an in-app run with no file open to open one", async () => {
		const app = makeApp({ activeFile: null, selection: null, generatedLink: "" });
		const choiceExecutor = { variables: new Map<string, unknown>(), triggerContext: { activeFile: null } };
		const f = new CompleteFormatter(app as any, makePlugin() as any, choiceExecutor as any, testFormatterRuntime());
		await expect(f.formatFileContent("{{LINKCURRENT}}")).rejects.toThrow(
			"Unable to get current file path. Make sure you have a file open in the editor.",
		);
	});

	it("reads {{SELECTED}} only from an editor that shows the current note", async () => {
		await expect(formatterWithCurrentNote(today, { path: "Active.md" }).formatFileContent("[{{SELECTED}}]")).resolves.toBe("[]");
		await expect(formatterWithCurrentNote(today, today).formatFileContent("[{{SELECTED}}]")).resolves.toBe("[picked]");
		await expect(formatterWithCurrentNote(null, { path: "Active.md" }).formatFileContent("[{{SELECTED}}]")).resolves.toBe("[]");
	});
});
