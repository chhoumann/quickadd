import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { WRITING_VAULT, fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import type { PromptScopeKind } from "../formatters/promptScope";
import {
	applyOutputPipes,
	parseVariableExpression,
	renderTypedValueForContext,
	resolvePropertyPath,
} from "./renderValue";
import { createCustomTypedNote, createTypedNoteFromFile, createTypedNoteList } from "./typedValue";
import { isBuiltInQuickAddToken } from "./types";

const { app, file } = fakeVault(WRITING_VAULT);
const dune = createTypedNoteFromFile(app, file("Writing/Fiction/Dune/Dune.md"));
const paul = createTypedNoteFromFile(app, file("Writing/Fiction/Dune/Characters/Paul.md"));
const jessica = createTypedNoteFromFile(app, file("Writing/Fiction/Dune/Characters/Jessica.md"));
const characters = createTypedNoteList([paul, jessica]);

interface SubstituteOptions {
	scope?: PromptScopeKind;
	isSoleCaptureTarget?: boolean;
}

/** Renders the template's one `{{...}}` token the way a formatter would splice it in. */
function substitute(template: string, value: unknown, options: SubstituteOptions = {}) {
	const match = /\{\{([^{}]+)\}\}/.exec(template);
	if (!match) throw new Error("Template needs a token");
	const expr = parseVariableExpression(match[1]);
	if (!expr) throw new Error(`Unparseable token ${match[0]}`);
	const matchStart = match.index;
	const matchEnd = matchStart + match[0].length;
	const rendered = renderTypedValueForContext(value, expr, {
		input: template,
		matchStart,
		matchEnd,
		scope: options.scope ?? "noteBody",
		isSoleCaptureTarget: options.isSoleCaptureTarget,
		app,
	});
	const [start, end] = rendered.consumeQuotes ? [matchStart - 1, matchEnd + 1] : [matchStart, matchEnd];
	return { output: template.slice(0, start) + rendered.text + template.slice(end), rendered };
}

function frontmatterOf(document: string): Record<string, unknown> {
	const yaml = /^---\n([\s\S]*?)\n---/.exec(document);
	if (!yaml) throw new Error("No front matter");
	return parse(yaml[1]) as Record<string, unknown>;
}

describe("parseVariableExpression", () => {
	it.each([
		["work", { root: "work", path: [], pipes: [] }],
		["work.folder", { root: "work", path: ["folder"], pipes: [] }],
		["work.genre", { root: "work", path: ["genre"], pipes: [] }],
		["work|text", { root: "work", path: [], pipes: ["text"] }],
		["work.folder|slug|lower", { root: "work", path: ["folder"], pipes: ["slug", "lower"] }],
		["work|link", { root: "work", path: [], pipes: ["link"] }],
		["characters|format:markdown", { root: "characters", path: [], pipes: [], multiFormat: "markdown" }],
	])("parses %s", (raw, expected) => {
		expect(parseVariableExpression(raw)).toEqual(expected);
	});

	it.each(["date", "VALUE", "folder.path", "work|shout", "work..name", "1work", "work|format:weird", ""])(
		"rejects %s",
		(raw) => {
			expect(parseVariableExpression(raw)).toBeNull();
		},
	);

	it("knows QuickAdd's built-in tokens regardless of case", () => {
		expect(["date", "TIME", "Value", "linkcurrent", "yearly"].every(isBuiltInQuickAddToken)).toBe(true);
		expect(isBuiltInQuickAddToken("work")).toBe(false);
	});
});

describe("resolvePropertyPath", () => {
	it("reads note fields and frontmatter properties case-insensitively", () => {
		expect(resolvePropertyPath(dune, ["folder"])).toBe("Writing/Fiction/Dune");
		expect(resolvePropertyPath(dune, ["name"])).toBe("Dune");
		expect(resolvePropertyPath(dune, ["path"])).toBe("Writing/Fiction/Dune/Dune.md");
		expect(resolvePropertyPath(dune, ["parent"])).toBe("Writing/Fiction/Dune");
		expect(resolvePropertyPath(dune, ["link"])).toBe("[[Dune]]");
		expect(resolvePropertyPath(dune, ["genre"])).toBe("Science Fiction");
		expect(resolvePropertyPath(dune, ["missing"])).toBeUndefined();
	});

	it("maps a property across every note in a list", () => {
		expect(resolvePropertyPath(characters, ["role"])).toEqual(["protagonist", "mentor"]);
		expect(resolvePropertyPath(characters, ["name"])).toEqual(["Paul", "Jessica"]);
	});

	it("follows a wikilink property to the linked note when more segments follow", () => {
		expect(resolvePropertyPath(dune, ["series", "author"], app)).toBe("Frank Herbert");
		expect(resolvePropertyPath(paul, ["work", "folder"], app)).toBe("Writing/Fiction/Dune");
		expect(resolvePropertyPath(dune, ["series"], app)).toBe("[[Dune Saga]]");
	});

	it("reads plain objects but never prototype members", () => {
		const record = JSON.parse('{"a":{"b":1},"__proto__":{"polluted":true}}') as unknown;
		expect(resolvePropertyPath(record, ["a", "b"])).toBe(1);
		for (const key of ["__proto__", "constructor", "prototype", "toString"]) {
			expect(resolvePropertyPath(record, [key])).toBeUndefined();
			expect(resolvePropertyPath(dune, [key])).toBeUndefined();
		}
	});
});

describe("applyOutputPipes", () => {
	it.each([
		[["link"], "[[Dune]]"],
		[["text"], "Dune"],
		[["unlink"], "Dune"],
		[["path"], "Writing/Fiction/Dune/Dune.md"],
		[["folder"], "Writing/Fiction/Dune"],
		[["upper"], "DUNE"],
		[["lower"], "dune"],
	] as const)("applies %s to a note", (pipes, expected) => {
		expect(applyOutputPipes(dune, pipes)).toBe(expected);
	});

	it("transforms text and chains pipes left to right", () => {
		expect(applyOutputPipes("Dune Messiah", ["slug"])).toBe("dune-messiah");
		expect(applyOutputPipes("Dune Messiah", ["snake"])).toBe("dune_messiah");
		expect(applyOutputPipes("dune messiah", ["pascal"])).toBe("DuneMessiah");
		expect(applyOutputPipes("  padded  ", ["trim"])).toBe("padded");
		expect(applyOutputPipes(resolvePropertyPath(dune, ["folder"]), ["slug", "upper"])).toBe("WRITING-FICTION-DUNE");
	});

	it("links and unlinks plain strings", () => {
		expect(applyOutputPipes("Dune", ["link"])).toBe("[[Dune]]");
		expect(applyOutputPipes("[[Dune]]", ["link"])).toBe("[[Dune]]");
		expect(applyOutputPipes("[[Writing/Fiction/Dune/Dune|Dune]]", ["unlink"])).toBe("Dune");
	});

	it("resolves a link string's path and folder through the vault", () => {
		expect(applyOutputPipes("[[Paul]]", ["path"], { app })).toBe("Writing/Fiction/Dune/Characters/Paul.md");
		expect(applyOutputPipes("[[Paul]]", ["folder"], { app })).toBe("Writing/Fiction/Dune/Characters");
	});

	it("maps over note lists and arrays", () => {
		expect(applyOutputPipes(characters, ["text"])).toEqual(["Paul", "Jessica"]);
		expect(applyOutputPipes(["[[A]]", "[[B]]"], ["unlink", "upper"])).toEqual(["A", "B"]);
	});
});

describe("renderTypedValueForContext in paths", () => {
	it("uses the note name, without link brackets, in a file name", () => {
		expect(substitute("{{work}} notes", dune, { scope: "noteTitle" }).output).toBe("Dune notes");
		expect(substitute("{{work}} notes", "[[Writing/Dune|Dune]]", { scope: "noteTitle" }).output).toBe("Dune notes");
		expect(substitute("{{work.folder}}/Characters", dune, { scope: "folder" }).output).toBe("Writing/Fiction/Dune/Characters");
	});

	it("uses the full path only when the note is the whole capture target", () => {
		expect(substitute("{{work}}", dune, { scope: "captureTarget", isSoleCaptureTarget: true }).output).toBe(
			"Writing/Fiction/Dune/Dune.md",
		);
		expect(substitute("Logs/{{work}}", dune, { scope: "captureTarget" }).output).toBe("Logs/Dune");
	});
});

describe("renderTypedValueForContext inside a wikilink", () => {
	it("writes the link target, never a nested link", () => {
		expect(substitute("See [[{{work}}]].", dune).output).toBe("See [[Dune]].");
		expect(substitute("See [[{{work}}|the book]].", dune).output).toBe("See [[Dune|the book]].");
		expect(substitute("See [[{{work}}]].", "[[Dune]]").output).toBe("See [[Dune]].");
		expect(substitute("---\nwork: \"[[{{work}}]]\"\n---\n", dune).output).toBe("---\nwork: \"[[Dune]]\"\n---\n");
	});

	it("writes one link per note in a list", () => {
		expect(substitute("With [[{{characters}}]]", characters).output).toBe("With [[Paul]], [[Jessica]]");
	});
});

describe("renderTypedValueForContext in front matter", () => {
	it("quotes a note link so the property stays a link", () => {
		const { output } = substitute("---\nwork: {{work}}\n---\nBody", dune);
		expect(output).toBe('---\nwork: "[[Dune]]"\n---\nBody');
		expect(frontmatterOf(output).work).toBe("[[Dune]]");
	});

	it("quotes a note link in a list item and in a flow list", () => {
		expect(frontmatterOf(substitute("---\nworks:\n  - {{work}}\n---\n", dune).output).works).toEqual(["[[Dune]]"]);
		expect(frontmatterOf(substitute("---\nworks: [Old, {{work}}]\n---\n", dune).output).works).toEqual(["Old", "[[Dune]]"]);
	});

	it("escapes inside an author-quoted value instead of quoting twice", () => {
		const quoted = createCustomTypedNote('Say "Hi"');
		const { output } = substitute('---\nwork: "{{work}}"\n---\n', quoted);
		expect(frontmatterOf(output).work).toBe('[[Say "Hi"]]');
		expect(frontmatterOf(substitute("---\nwork: '{{work}}'\n---\n", createCustomTypedNote("It's")).output).work).toBe(
			"[[It's]]",
		);
	});

	it("renders a note list as a block list under its key", () => {
		const { output, rendered } = substitute("---\ncast: {{characters}}\ntitle: x\n---\n", characters);
		expect(output).toBe('---\ncast: \n  - "[[Paul]]"\n  - "[[Jessica]]"\ntitle: x\n---\n');
		expect(frontmatterOf(output)).toEqual({ cast: ["[[Paul]]", "[[Jessica]]"], title: "x" });
		expect(rendered.structuredValue).toEqual(["[[Paul]]", "[[Jessica]]"]);
	});

	it("renders a note list inside a flow list and an author-quoted key", () => {
		expect(frontmatterOf(substitute("---\ncast: [{{characters}}]\n---\n", characters).output).cast).toEqual([
			"[[Paul]]",
			"[[Jessica]]",
		]);
		expect(frontmatterOf(substitute('---\ncast: "{{characters}}"\n---\n', characters).output).cast).toEqual([
			"[[Paul]]",
			"[[Jessica]]",
		]);
	});

	it("leaves an empty list empty", () => {
		const { output, rendered } = substitute("---\ncast: {{characters}}\n---\n", createTypedNoteList([]));
		expect(frontmatterOf(output).cast).toBeNull();
		expect(rendered.structuredValue).toEqual([]);
	});

	it("honors an explicit list format", () => {
		expect(frontmatterOf(substitute("---\ncast: {{characters|format:yaml}}\n---\n", characters).output).cast).toEqual([
			"[[Paul]]",
			"[[Jessica]]",
		]);
	});

	it("quotes an inherited wikilink string", () => {
		expect(frontmatterOf(substitute("---\nseries: {{series}}\n---\n", "[[Dune Saga]]").output).series).toBe("[[Dune Saga]]");
	});

	it("writes booleans and numbers as YAML literals, dropping the author's quotes", () => {
		expect(frontmatterOf(substitute("---\ndraft: {{done}}\n---\n", true).output).draft).toBe(true);
		expect(frontmatterOf(substitute('---\ndraft: "{{done}}"\n---\n', false).output).draft).toBe(false);
		expect(frontmatterOf(substitute("---\npages: '{{pages}}'\n---\n", 42).output).pages).toBe(42);
	});

	it("keeps a link pipe YAML-safe and a text pipe plain", () => {
		expect(frontmatterOf(substitute("---\nwork: {{work|link}}\n---\n", "Dune").output).work).toBe("[[Dune]]");
		expect(frontmatterOf(substitute("---\nwork: {{work|text}}\n---\n", dune).output).work).toBe("Dune");
	});
});

describe("renderTypedValueForContext in the note body", () => {
	it("links notes and joins note lists", () => {
		expect(substitute("Book: {{work}}", dune).output).toBe("Book: [[Dune]]");
		expect(substitute("Cast: {{characters}}", characters).output).toBe("Cast: [[Paul]], [[Jessica]]");
	});

	it("honors an explicit list format", () => {
		expect(substitute("Cast:\n{{characters|format:markdown}}", characters).output).toBe("Cast:\n- [[Paul]]\n- [[Jessica]]");
		expect(substitute("Cast: {{characters|format:spaced}}", characters).output).toBe("Cast: [[Paul]], [[Jessica]]");
	});

	it("lets pipes override the link default", () => {
		expect(substitute("{{work|text}}", dune).output).toBe("Dune");
		expect(substitute("{{work|path}}", dune).output).toBe("Writing/Fiction/Dune/Dune.md");
		expect(substitute("{{work.folder|slug}}", dune).output).toBe("writing-fiction-dune");
		expect(substitute("{{characters.role}}", characters).output).toBe("protagonist, mentor");
		expect(substitute("{{characters|text}}", characters).output).toBe("Paul, Jessica");
	});

	it("writes scalars as text", () => {
		expect(substitute("Pages: {{pages}}", 412).output).toBe("Pages: 412");
		expect(substitute("Missing: {{nothing}}.", undefined).output).toBe("Missing: .");
	});
});
