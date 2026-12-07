import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { StubFormatter } from "../../tests/helpers/formatters/stubFormatter";

/** A formatter whose FIELD prompts answer with `answer`, as the picker or a typed value would. */
class FieldFormatter extends StubFormatter {
	public asked: string[] = [];
	declare public variables: Map<string, unknown>;

	constructor(private readonly answer: string | string[]) {
		super();
	}

	protected async suggestForField(specifier: string): Promise<string | string[]> {
		this.asked.push(specifier);
		return this.answer;
	}

	protected getVariableValue(name: string): string {
		return (this.variables.get(name) as string) ?? "";
	}

	public async run(input: string): Promise<string> {
		return await this.replaceFieldVarInString(await this.replaceVariableInString(input));
	}

	/** As a Template or Capture formats a note, so a list in front matter is written as a list. */
	public async runNote(input: string): Promise<{ content: string; properties: Map<string, unknown> }> {
		const content = await this.withTemplatePropertyCollection(() => this.run(input));
		return { content, properties: this.getAndClearTemplatePropertyVars() };
	}
}

const format = (answer: string | string[], input: string) => new FieldFormatter(answer).run(input);

function frontMatter(note: string): Record<string, unknown> {
	return parseYaml(note.split("---\n")[1]) as Record<string, unknown>;
}

describe("{{FIELD:...|link}}", () => {
	it("quotes a link that is a property's whole value, so the YAML stays valid", async () => {
		const note = await format("[[Ted Chiang]]", "---\nauthor: {{FIELD:author|link}}\n---\n");

		expect(note).toBe('---\nauthor: "[[Ted Chiang]]"\n---\n');
		expect(frontMatter(note)).toEqual({ author: "[[Ted Chiang]]" });
	});

	it("quotes a link that is a list item's whole value", async () => {
		const note = await format("[[Books]]", "---\ncategories:\n  - {{FIELD:categories|link}}\n---\n");

		expect(note).toBe('---\ncategories:\n  - "[[Books]]"\n---\n');
		expect(frontMatter(note)).toEqual({ categories: ["[[Books]]"] });
	});

	it("escapes a link's own quotes inside the quotes it adds", async () => {
		const note = await format('[[Ted "T" Chiang]]', "---\nauthor: {{FIELD:author|link}}\n---\n");

		expect(frontMatter(note)).toEqual({ author: '[[Ted "T" Chiang]]' });
	});

	it("leaves a link the template already quotes alone", async () => {
		expect(await format("[[Ted Chiang]]", '---\nauthor: "{{FIELD:author|link}}"\n---\n')).toBe(
			'---\nauthor: "[[Ted Chiang]]"\n---\n',
		);
		expect(await format("[[Ted Chiang]]", "---\nauthor: '{{FIELD:author|link}}'\n---\n")).toBe(
			"---\nauthor: '[[Ted Chiang]]'\n---\n",
		);
	});

	it("adds no quotes inside a scalar the template quotes, after text that looks like a key", async () => {
		const note = await format("[[Ted Chiang]]", '---\nsummary: "By: {{FIELD:author|link}}"\n---\n');

		expect(note).toBe('---\nsummary: "By: [[Ted Chiang]]"\n---\n');
		expect(frontMatter(note)).toEqual({ summary: "By: [[Ted Chiang]]" });
	});

	it("quotes the whole value of a key with an apostrophe", async () => {
		const note = await format("[[Ted Chiang]]", "---\nauthor's book: {{FIELD:author|link}}\n---\n");

		expect(frontMatter(note)).toEqual({ "author's book": "[[Ted Chiang]]" });
	});

	it("writes a bare link outside front matter and beside other text", async () => {
		expect(await format("[[Ted Chiang]]", "By {{FIELD:author|link}}.")).toBe("By [[Ted Chiang]].");
		expect(await format("[[Ted Chiang]]", "---\nsummary: By {{FIELD:author|link}}\n---\n")).toBe(
			"---\nsummary: By [[Ted Chiang]]\n---\n",
		);
	});

	it("links an answer that is a plain name, as a script, the CLI or the one-page form gives it", async () => {
		expect(await format("Ted Chiang", "---\nauthor: {{FIELD:author|link}}\n---\n")).toBe(
			'---\nauthor: "[[Ted Chiang]]"\n---\n',
		);
	});

	it("keeps a Markdown link as the link it is", async () => {
		const note = await format("[Ted](People/Ted%20Chiang.md)", "---\nauthor: {{FIELD:author|link}}\n---\n");

		expect(frontMatter(note)).toEqual({ author: "[Ted](People/Ted%20Chiang.md)" });
	});

	it("writes nothing for an empty answer", async () => {
		expect(await format("", "---\nauthor: {{FIELD:author|link}}\n---\n")).toBe("---\nauthor: \n---\n");
	});

	it("asks once for placeholders that match, and again for one that differs", async () => {
		const formatter = new FieldFormatter("[[Ted Chiang]]");

		await formatter.run("{{FIELD:author|link}} {{FIELD:author|link}} {{FIELD:author}}");

		expect(formatter.asked).toEqual(["author|link", "author"]);
	});
});

describe("{{FIELD:...|multi|link}}", () => {
	it("writes the picks as a list of links in front matter", async () => {
		const { properties } = await new FieldFormatter(["[[Books]]", "Sci-Fi"]).runNote(
			"---\ncategories: {{FIELD:categories|multi|link}}\n---\n",
		);

		expect(properties).toEqual(new Map([["categories", ["[[Books]]", "[[Sci-Fi]]"]]]));
	});

	it("writes a quoted YAML list with |format:yaml", async () => {
		const note = await format(["[[Books]]", "Sci-Fi"], "---\ncategories: {{FIELD:categories|multi|link|format:yaml}}\n---\n");

		expect(frontMatter(note)).toEqual({ categories: ["[[Books]]", "[[Sci-Fi]]"] });
	});

	it("writes the links comma-separated in a note's body", async () => {
		expect(await format(["[[Books]]", "Sci-Fi"], "Shelved under {{FIELD:categories|multi|link}}")).toBe(
			"Shelved under [[Books]],[[Sci-Fi]]",
		);
	});
});

describe("{{FIELD:...|text}}", () => {
	it("writes a link as the text it shows", async () => {
		expect(await format("[[Ted Chiang]]", "author: {{FIELD:author|text}}")).toBe("author: Ted Chiang");
		expect(await format("[[People/Ted Chiang|Chiang, T.]]", "{{FIELD:author|text}}")).toBe("Chiang, T.");
		expect(await format("[TC](People/Ted%20Chiang.md)", "{{FIELD:author|text}}")).toBe("TC");
	});

	it("leaves a value that is not a link as it is", async () => {
		expect(await format("Octavia Butler", "{{FIELD:author|text}}")).toBe("Octavia Butler");
	});

	it("writes a shared date as the date it shows, not as its stored form", async () => {
		const formatter = new FieldFormatter("unused");
		formatter.variables.set("due", "@date:2026-12-07T00:00:00.000Z");

		const plain = await formatter.run("{{FIELD:due|name:due}}");

		expect(plain).not.toContain("@date:");
		expect(await formatter.run("{{FIELD:due|text|name:due}}")).toBe(plain);
	});

	it("does not quote the text in front matter", async () => {
		expect(await format("[[Ted Chiang]]", "---\nauthor: {{FIELD:author|text}}\n---\n")).toBe(
			"---\nauthor: Ted Chiang\n---\n",
		);
	});

	it("writes each pick of a multi-select as text", async () => {
		expect(await format(["[[Books]]", "[[Shelves/Sci-Fi|SF]]"], "{{FIELD:categories|multi|text}}")).toBe("Books,SF");
	});
});

describe("one pick written as a link and as text", () => {
	it("shares the pick through |name:", async () => {
		const formatter = new FieldFormatter("[[People/Ted Chiang|Chiang, T.]]");

		const note = await formatter.run(
			"---\nauthor: {{FIELD:author|link|name:author}}\n---\n# {{FIELD:author|text|name:author}}\n{{VALUE:author}}\n",
		);

		expect(note).toBe(
			'---\nauthor: "[[People/Ted Chiang|Chiang, T.]]"\n---\n# Chiang, T.\n[[People/Ted Chiang|Chiang, T.]]\n',
		);
		expect(formatter.asked).toEqual(["author|link|name:author"]);
	});
});

describe("{{FIELD:...}} without an output flag", () => {
	it("still writes the value exactly as it is", async () => {
		expect(await format("[[Ted Chiang]]", "---\nauthor: {{FIELD:author}}\n---\n")).toBe(
			"---\nauthor: [[Ted Chiang]]\n---\n",
		);
		expect(await format("[[Ted Chiang]]", '---\nauthor: "{{FIELD:author}}"\n---\n')).toBe(
			'---\nauthor: "[[Ted Chiang]]"\n---\n',
		);
		expect(await format("Ted Chiang", "By {{FIELD:author|folder:Books}}")).toBe("By Ted Chiang");
		expect(await format(["Books", "[[Sci-Fi]]"], "{{FIELD:categories|multi}}")).toBe("Books,[[Sci-Fi]]");
	});
});
