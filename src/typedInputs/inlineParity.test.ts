import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import type { App } from "obsidian";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { WRITING_VAULT, fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import { CompleteFormatter } from "../formatters/completeFormatter";
import { FieldSuggestionParser } from "../utils/FieldSuggestionParser";
import { collectFieldValuesProcessed } from "../utils/FieldValueCollector";
import { FILE_PICK_PREFIX, parseFileToken, type ParsedFileToken } from "../utils/fileSyntax";
import { getFileTokenFiles } from "../utils/vaultQueries";

vi.mock("../quickAddSettingsTab", async () => {
	const { engineSettingsMock } = await import("../../tests/helpers/engines/settings");
	return engineSettingsMock();
});

const VAULT = [
	...WRITING_VAULT,
	{ path: "Writing/Fiction/Old Draft/Old Draft.md", frontmatter: { type: "work", archived: true, genre: "Drama" } },
];

/** A CompleteFormatter whose prompts answer from a script and record what they asked. */
class ScriptedFormatter extends CompleteFormatter {
	readonly asked: string[] = [];
	readonly offered: string[][] = [];

	constructor(app: App, private readonly answers: Record<string, string | string[]>) {
		super(app, { settings: { enableTemplatePropertyTypes: false, globalVariables: {} } } as never, createChoiceExecutor());
	}

	private answer(question: string): string | string[] {
		this.asked.push(question);
		const answer = this.answers[question];
		if (answer === undefined) throw new Error(`Unscripted prompt: ${question}`);
		return answer;
	}

	protected override async suggestForFile(parsed: ParsedFileToken): Promise<string | string[]> {
		this.offered.push(getFileTokenFiles(this.app, parsed).map((file) => file.path));
		return this.answer(`FILE:${parsed.folderPath}`);
	}

	protected override async suggestForField(fieldInput: string): Promise<string | string[]> {
		return this.answer(`FIELD:${fieldInput.split("|")[0]}`);
	}

	protected override async promptForVariable(name?: string): Promise<string> {
		return String(this.answer(`VALUE:${name}`));
	}

	protected override async suggestForValue(suggestedValues: string[]): Promise<string> {
		return String(this.answer(`PICK:${suggestedValues.join(",")}`));
	}
}

function scripted(answers: Record<string, string | string[]> = {}) {
	const { app } = fakeVault(VAULT);
	return new ScriptedFormatter(app, answers);
}

function frontmatterOf(text: string): Record<string, unknown> {
	return parse(/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "") as Record<string, unknown>;
}

const DUNE = `${FILE_PICK_PREFIX}Writing/Fiction/Dune/Dune.md`;

describe("{{FILE:...}} property filters", () => {
	const offered = (token: string) => {
		const { app } = fakeVault(VAULT);
		const parsed = parseFileToken(token);
		if (!parsed) throw new Error(`Unparsed: ${token}`);
		return getFileTokenFiles(app, parsed).map((file) => file.path);
	};

	it("offers only notes whose property matches", () => {
		expect(offered("Writing|property:type=work")).toEqual([
			"Writing/Fiction/Foundation/Foundation.md",
			"Writing/Fiction/Dune/Dune.md",
			"Writing/Fiction/Hyperion/Hyperion.md",
			"Writing/Fiction/Old Draft/Old Draft.md",
		]);
	});

	it("leaves out notes whose property matches an exclude-property", () => {
		expect(offered("Writing|property:type=work|exclude-property:archived=true")).not.toContain(
			"Writing/Fiction/Old Draft/Old Draft.md",
		);
		expect(offered("Writing|property:type=work|exclude-property:archived=true")).toHaveLength(3);
	});

	it("matches a where: contains clause against links and link lists", () => {
		expect(offered("Writing|where:work~=Dune")).toEqual([
			"Writing/Fiction/Dune/Characters/Paul.md",
			"Writing/Fiction/Dune/Characters/Jessica.md",
			"Writing/Scenes/Arrival.md",
			"Writing/Scenes/Trial.md",
		]);
	});

	it("keeps two tokens with different property filters as separate picks", () => {
		const works = parseFileToken("Writing|property:type=work|as:pick");
		const characters = parseFileToken("Writing|property:type=character|as:pick");
		expect(works?.variableKey).not.toBe(characters?.variableKey);
	});
});

describe("{{FILE:...|as:<name>}}", () => {
	it("names the pick as a note that the rest of the text reads by property and pipe", async () => {
		const formatter = scripted({ "FILE:Writing": DUNE });
		const output = await formatter.formatFileContent(
			[
				"---",
				"work: {{FILE:Writing|property:type=work|link|as:work}}",
				"genre: {{work.genre}}",
				"---",
				"Folder: {{work.folder}}",
				"Text: {{work|text}}",
				"Link: {{work|link}}",
				"Slug: {{work|slug}}",
			].join("\n"),
		);

		expect(formatter.asked).toEqual(["FILE:Writing"]);
		expect(frontmatterOf(output)).toEqual({ work: "[[Dune]]", genre: "Science Fiction" });
		expect(output.split("---\n")[2]).toBe(
			"Folder: Writing/Fiction/Dune\nText: Dune\nLink: [[Dune]]\nSlug: dune",
		);
	});

	it("asks for the FILE before a {{VALUE:<name>}} that comes earlier reads it", async () => {
		const formatter = scripted({ "FILE:Writing": DUNE });
		const output = await formatter.formatFileContent("{{VALUE:work.folder}} / {{FILE:Writing|as:work}}");
		expect(formatter.asked).toEqual(["FILE:Writing"]);
		expect(output).toBe("Writing/Fiction/Dune / Dune");
	});

	it("renders a pick through its output pipes", async () => {
		const formatter = scripted({ "FILE:Writing": DUNE });
		expect(await formatter.formatFileContent("{{FILE:Writing|folder}}")).toBe("Writing/Fiction/Dune");
		expect(await formatter.formatFileContent("{{FILE:Writing|upper}}")).toBe("DUNE");
	});
});

describe("{{FIELD:...}} output pipes", () => {
	it("links a value as a quoted property and a body link", async () => {
		const formatter = scripted({ "FIELD:work": "Dune" });
		const output = await formatter.formatFileContent("---\nwork: {{FIELD:work|link}}\n---\nBook: {{FIELD:work|link}}");
		expect(output).toBe('---\nwork: "[[Dune]]"\n---\nBook: [[Dune]]');
		expect(frontmatterOf(output).work).toBe("[[Dune]]");
	});

	it("unlinks and transforms a link value", async () => {
		const formatter = scripted({ "FIELD:work": "[[Writing/Fiction/Dune/Dune|Dune]]" });
		expect(await formatter.formatFileContent("{{FIELD:work|unlink}} / {{FIELD:work|text|lower}}")).toBe("Dune / dune");
	});

	it("filters suggestions by a property and shares the pick under |as:", async () => {
		const { app } = fakeVault(VAULT);
		const parsed = FieldSuggestionParser.parse("role|property:work=Dune|as:role");
		expect(parsed.name).toBe("role");
		expect(await collectFieldValuesProcessed(app, parsed.fieldName, parsed.filters)).toEqual(["mentor", "protagonist"]);

		const formatter = scripted({ "FIELD:role": "mentor" });
		const output = await formatter.formatFileContent("{{VALUE:role}} is {{FIELD:role|property:work=Dune|as:role}} ({{role|upper}})");
		expect(formatter.asked).toEqual(["FIELD:role"]);
		expect(output).toBe("mentor is mentor (MENTOR)");
	});

	it("reads bare pipes and the new filters without a warning", () => {
		const warnings: string[] = [];
		FieldSuggestionParser.parse("work|link|text|slug|property:type=work|where:genre~=Sci|exclude-property:archived=true|base:Books.base|as:w", {
			warn: (message) => warnings.push(message),
		});
		expect(warnings).toEqual([]);
	});
});

describe("{{VALUE:...}} reads typed values", () => {
	it("reads a property of a note the run holds, and pipes it", async () => {
		const formatter = scripted({ "FILE:Writing": DUNE });
		const output = await formatter.formatFileContent(
			"{{FILE:Writing|as:work}}: {{VALUE:work.folder}}, {{VALUE:work|text}}, {{VALUE:work.genre|lower}}",
		);
		expect(output).toBe("Dune: Writing/Fiction/Dune, Dune, science fiction");
	});

	it("asks for a value and then pipes the answer", async () => {
		const formatter = scripted({ "VALUE:name": "Dune Messiah" });
		expect(await formatter.formatFileContent("{{VALUE:name|slug}} / {{VALUE:name}}")).toBe("dune-messiah / Dune Messiah");
		expect(formatter.asked).toEqual(["VALUE:name"]);
	});

	it("names an option pick with |as: like |name:", async () => {
		const formatter = scripted({ "PICK:a,b": "b" });
		expect(await formatter.formatFileContent("{{choice}} {{VALUE:a,b|as:choice}} {{VALUE:choice}}")).toBe("b b b");
		expect(formatter.asked).toEqual(["PICK:a,b"]);
	});

	it("keeps |trim a VALUE flag rather than a pipe", async () => {
		const formatter = scripted();
		(formatter as unknown as { variables: Map<string, unknown> }).variables.set("tags", "  a  ");
		expect(await formatter.formatFileContent("[{{VALUE:tags|trim}}]")).toBe("[a]");
	});
});
