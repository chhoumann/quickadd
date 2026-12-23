import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import type ICaptureChoice from "../types/choices/ICaptureChoice";

vi.mock("../utils/templaterIntegration", async () => (await import("../../tests/helpers/formatters/mocks")).templaterIntegrationMock());

const inlineScriptCalls = vi.hoisted(() => [] as string[]);

vi.mock("../engine/SingleInlineScriptEngine", () => ({
	__esModule: true,
	SingleInlineScriptEngine: class {
		public params = { variables: {} as Record<string, unknown> };
		constructor() {}
		async runAndGetOutput(code: string) {
			inlineScriptCalls.push(code);
			return "";
		}
	},
}));

import { CaptureChoiceFormatter } from "./captureChoiceFormatter";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { findInlineScriptSpans } from "../utils/inlineScriptSpans";

const createChoice = (
	overrides: Partial<ICaptureChoice> = {},
): ICaptureChoice =>
	({
		id: "test",
		name: "Test Choice",
		type: "Capture",
		command: false,
		captureTo: "Target.md",
		captureToActiveFile: false,
		captureToCanvasNodeId: "",
		activeFileWritePosition: "cursor",
		createFileIfItDoesntExist: {
			enabled: false,
			createWithTemplate: false,
			template: "",
		},
		format: { enabled: false, format: "" },
		prepend: false,
		appendLink: false,
		task: false,
		insertAfter: {
			enabled: false,
			after: "",
			insertAtEnd: false,
			considerSubsections: false,
			createIfNotFound: false,
			createIfNotFoundLocation: "",
			inline: false,
			replaceExisting: false,
			blankLineAfterMatchMode: "auto",
		},
		newLineCapture: { enabled: false, direction: "below" },
		openFile: false,
		fileOpening: {
			location: "tab",
			direction: "vertical",
			mode: "default",
			focus: true,
		},
		...overrides,
	}) as ICaptureChoice;

const createMockApp = (selection: string | null): App =>
	({
		workspace: {
			getActiveFile: vi.fn().mockReturnValue(null),
			getActiveViewOfType: vi.fn().mockReturnValue(
				selection === null
					? null
					: { editor: { getSelection: () => selection } },
			),
		},
		metadataCache: {
			getFileCache: vi.fn().mockReturnValue(null),
		},
		fileManager: {
			generateMarkdownLink: vi.fn().mockReturnValue(""),
			processFrontMatter: vi.fn(),
		},
		vault: {
			adapter: { exists: vi.fn() },
			cachedRead: vi.fn(),
		},
	}) as unknown as App;

const createFile = (path = "Target.md"): TFile => {
	const name = path.split("/").pop() ?? path;
	return {
		path,
		name,
		basename: name.replace(/\.(md|canvas)$/i, ""),
		extension: "md",
	} as unknown as TFile;
};

class TestableCaptureFormatter extends CaptureChoiceFormatter {
	public expandOutsideTokens(input: string): string {
		return this.expandLinebreakEscapesOutsideTokens(input);
	}
}

const createFormatter = (
	selection: string | null,
	globalVariables: Record<string, string> = {},
) =>
	new TestableCaptureFormatter(createMockApp(selection), {
		settings: {
			inputPrompt: "single-line",
			enableTemplatePropertyTypes: false,
			globalVariables,
			useSelectionAsCaptureValue: true,
		},
	} as any, createChoiceExecutor(), testFormatterRuntime());

describe("capture linebreak escapes only apply to the format string (issue #527)", () => {
	beforeEach(() => {
		vi.stubGlobal("navigator", {
			clipboard: {
				readText: vi.fn().mockResolvedValue(""),
			},
		});
	});

	it("preserves literal \\n in selected text through the two-pass capture flow", async () => {
		const formatter = createFormatter("\\nabla");

		// Pass 1: resolve {{VALUE}} (selection) — mirrors CaptureChoiceEngine.prepareExistingNote
		const firstPass = await formatter.formatContentOnly("{{VALUE}}");
		expect(firstPass).toBe("\\nabla");

		// Pass 2: embed into the target file content
		const result = await formatter.formatContentWithFile(
			firstPass,
			createChoice(),
			"",
			createFile(),
		).then(({ content }) => content);
		expect(result).toBe("\\nabla");
	});

	it("preserves literal \\n in selected text on single-pass formatContentWithFile (canvas flow)", async () => {
		const formatter = createFormatter("\\nabla");

		const result = await formatter.formatContentWithFile(
			"{{VALUE}}",
			createChoice(),
			"existing",
			createFile(),
		).then(({ content }) => content);

		// Top insertion places the capture on its own line above the body (#647); the
		// point here is that the literal backslash-n in the payload survives untouched.
		expect(result).toBe("\\nabla\nexisting");
	});

	it("preserves backslash sequences in path-like selected text", async () => {
		const formatter = createFormatter("C:\\Users\\nadia");

		const firstPass = await formatter.formatContentOnly("{{VALUE}}");

		expect(firstPass).toBe("C:\\Users\\nadia");
	});

	it("still expands \\n typed in the capture format string", async () => {
		const formatter = createFormatter("hello");

		const firstPass = await formatter.formatContentOnly("- {{VALUE}}\\n");
		expect(firstPass).toBe("- hello\n");

		const result = await formatter.formatContentWithFile(
			firstPass,
			createChoice({ prepend: true }),
			"Line A",
			createFile(),
		).then(({ content }) => content);
		expect(result).toBe("Line A\n- hello\n");
	});

	it("keeps escaped \\\\n in the format string as literal \\n", async () => {
		const formatter = createFormatter("hello");

		const firstPass = await formatter.formatContentOnly("{{VALUE}} \\\\n");

		expect(firstPass).toBe("hello \\n");
	});

	it("expands \\n inside global variable snippets used as capture format", async () => {
		const formatter = createFormatter("hello", {
			JournalLine: "- {{VALUE}}\\n",
		});

		const firstPass = await formatter.formatContentOnly(
			"{{GLOBAL_VAR:JournalLine}}",
		);

		expect(firstPass).toBe("- hello\n");
	});

	it("preserves backslash sequences in substituted insert-after targets created via createIfNotFound", async () => {
		const formatter = createFormatter("\\nabla");
		const choice = createChoice({
			insertAfter: {
				enabled: true,
				after: "## {{VALUE}}",
				insertAtEnd: false,
				considerSubsections: false,
				createIfNotFound: true,
				createIfNotFoundLocation: "bottom",
				inline: false,
				replaceExisting: false,
				blankLineAfterMatchMode: "auto",
			},
		});

		const result = await formatter.formatContentWithFile(
			"{{VALUE}}",
			choice,
			"existing",
			createFile(),
		).then(({ content }) => content);

		expect(result).toBe("existing\n## \\nabla\n\\nabla");
	});

	it("expands \\n from global variable snippets in created insert-after targets", async () => {
		const formatter = createFormatter("hello", { Heading: "## Inbox\\n" });
		const choice = createChoice({
			insertAfter: {
				enabled: true,
				after: "{{GLOBAL_VAR:Heading}}",
				insertAtEnd: false,
				considerSubsections: false,
				createIfNotFound: true,
				createIfNotFoundLocation: "bottom",
				inline: false,
				replaceExisting: false,
				blankLineAfterMatchMode: "auto",
			},
		});

		const result = await formatter.formatContentWithFile(
			"{{VALUE}}",
			choice,
			"existing",
			createFile(),
		).then(({ content }) => content);

		// The snippet's \n must become a real newline in the created target line,
		// matching pre-#527 behavior for global-variable targets.
		expect(result).toBe("existing\n## Inbox\n\nhello");
	});

	describe("expandLinebreakEscapesOutsideTokens", () => {
		it("expands escapes outside {{...}} tokens but never inside them", () => {
			const formatter = createFormatter(null);

			const result = formatter.expandOutsideTokens(
				"a\\n{{VALUE:x|default:1\\n2}}b\\n",
			);

			expect(result).toBe("a\n{{VALUE:x|default:1\\n2}}b\n");
		});

		it("treats an unclosed {{ as plain text", () => {
			const formatter = createFormatter(null);

			const result = formatter.expandOutsideTokens("{{oops \\n");

			expect(result).toBe("{{oops \n");
		});

		it("handles \\\\ escapes and adjacent tokens", () => {
			const formatter = createFormatter(null);

			const result = formatter.expandOutsideTokens(
				"\\\\n{{DATE}}{{TIME}}\\n",
			);

			expect(result).toBe("\\n{{DATE}}{{TIME}}\n");
		});
	});

	describe("inline script fences (issue #1467)", () => {
		const fence =
			'```js quickadd\nconst parts = "one\\ntwo".split("\\n");\nreturn parts.length;\n```';

		it("leaves inline script fences verbatim while expanding around them", () => {
			const formatter = createFormatter(null);

			const result = formatter.expandOutsideTokens(
				`before\\n${fence}\\nafter\\n`,
			);

			expect(result).toBe(`before\n${fence}\nafter\n`);
		});

		it("does not let an unclosed {{ swallow the start of a script fence", () => {
			const formatter = createFormatter(null);
			const fenceWithBraces =
				'```js quickadd\nconst map = {a: {b: 1}};\nreturn "x\\ny".split("\\n").length;\n```';

			const result = formatter.expandOutsideTokens(
				`{{oops \\n${fenceWithBraces}`,
			);

			expect(result).toBe(`{{oops \n${fenceWithBraces}`);
		});

		it("passes uncorrupted script source to the inline script engine", async () => {
			inlineScriptCalls.length = 0;
			const formatter = createFormatter(null);

			await formatter.formatContentOnly(`${fence}\\n`);

			expect(inlineScriptCalls).toHaveLength(1);
			expect(inlineScriptCalls[0]).toBe(
				'const parts = "one\\ntwo".split("\\n");\nreturn parts.length;',
			);
		});

		it("does not let an unclosed {{ whose first }} sits in a LATER fence cut that fence open", () => {
			const formatter = createFormatter(null);
			const fenceOne = '```js quickadd\nconst first = "a\\nb";\n```';
			const fenceTwo =
				'```js quickadd\nconst map = {a: {b: 1}};\nreturn "x\\ny".split("\\n").length;\n```';
			const input = `{{oops \\n${fenceOne}\\n${fenceTwo}`;

			const result = formatter.expandOutsideTokens(input);

			expect(result).toBe(`{{oops \n${fenceOne}\n${fenceTwo}`);
		});

		it("finds the same fences and code as the reference regex (fuzz)", () => {
			// The grammar as a regex. Too slow to ship: it backtracks on long
			// backtick runs (#1907). On short inputs it is the reference.
			const regexSpans = (input: string) => {
				const re = /`{3,}js quickadd([\s\S]*?)`{3,}/g;
				const out: string[] = [];
				let m: RegExpExecArray | null;
				while ((m = re.exec(input)) !== null) {
					out.push(`${m.index}:${m.index + m[0].length}:${JSON.stringify(m[1].trim())}`);
				}
				return out.join(",");
			};
			const scanSpans = (input: string) =>
				findInlineScriptSpans(input)
					.map((s) => `${s.start}:${s.end}:${JSON.stringify(s.code)}`)
					.join(",");

			// Deterministic LCG so failures reproduce.
			let seed = 42;
			const rnd = (max: number) => {
				seed = (seed * 1103515245 + 12345) % 2147483648;
				return seed % max;
			};
			const alphabet = [
				"`",
				"``",
				"```",
				"````",
				"js quickadd",
				"```js quickadd",
				"j",
				"s",
				" ",
				"\n",
				"\\n",
				"x",
				"{{",
				"}}",
			];

			for (let t = 0; t < 5000; t++) {
				let input = "";
				const len = rnd(30);
				for (let k = 0; k < len; k++) {
					input += alphabet[rnd(alphabet.length)];
				}
				expect(scanSpans(input), JSON.stringify(input)).toBe(
					regexSpans(input),
				);
			}
		});
	});
});
