import { App, TFile } from "obsidian";
import { describe, expect, it } from "vitest";
import {
	applyFieldOutput,
	asLink,
	findLinkOption,
	linkOptions,
	linkText,
	pickedLink,
	rankLinkMatches,
} from "./fieldLinks";

function note(path: string): TFile {
	const name = path.split("/").pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/, ""),
		extension: "md",
	});
}

/**
 * A vault of `paths`. A link resolves as Obsidian resolves it from the vault
 * root: by full path, or by note name. Links are written as wikilinks.
 */
function vaultWith(paths: string[], aliases: Record<string, string[]> = {}): App {
	const files = paths.map(note);
	const app = new App();
	app.vault.getMarkdownFiles = () => files;
	app.metadataCache.getFileCache = (file: TFile) =>
		aliases[file.path] ? { frontmatter: { aliases: aliases[file.path] } } : null;
	app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
		const wanted = linkpath.replace(/\.md$/, "").toLowerCase();
		return (
			files.find((file) => file.path.replace(/\.md$/, "").toLowerCase() === wanted) ??
			files.find((file) => file.basename.toLowerCase() === wanted) ??
			null
		);
	};
	app.fileManager.generateMarkdownLink = (file: TFile) => `[[${file.basename}]]`;
	return app;
}

const people = () =>
	vaultWith(
		["People/Ted Chiang.md", "People/Ted.md", "People/Ursula K. Le Guin.md", "Topics/Teddy Bears.md"],
		{ "People/Ursula K. Le Guin.md": ["Le Guin", "UKL"] },
	);

describe("linkText (|text)", () => {
	it.each([
		["[[Ted Chiang]]", "Ted Chiang"],
		["[[People/Ted Chiang]]", "Ted Chiang"],
		["[[People/Ted Chiang.md]]", "Ted Chiang"],
		["[[People/Ted Chiang|Chiang, T.]]", "Chiang, T."],
		["[[Ted Chiang#Early life]]", "Ted Chiang"],
		["[TC](People/Ted%20Chiang.md)", "TC"],
		["[](People/Ted%20Chiang.md)", "Ted Chiang"],
		["[Dune](Books/Dune%20(novel).md)", "Dune"],
		["[](<Books/Dune (novel).md>)", "Dune (novel)"],
		["[Dune \\[1965\\]](Dune.md)", "Dune [1965]"],
		["[Dune [1965]](Dune%20[1965].md)", "Dune [1965]"],
		['[](Dune.md "The saga")', "Dune"],
		["[Docs](https://example.com/guide)", "Docs"],
		["![[cover.png]]", "cover.png"],
		["  [[Ted Chiang]]  ", "Ted Chiang"],
	])("turns the link %s into %s", (link, text) => {
		expect(linkText(link)).toBe(text);
	});

	it.each([
		"Ted Chiang",
		"see [[Ted Chiang]] and [[Ted]]",
		"[A](a.md) and [B](b.md)",
		"[Draft](Draft.md) (archived)",
		"[[#Early life]]",
		"[draft]",
		"",
	])(
		"leaves %j, which is not one whole link to a note, as it is",
		(value) => {
			expect(linkText(value)).toBe(value);
		},
	);
});

describe("asLink (|link)", () => {
	it("wraps a plain name as a wikilink", () => {
		expect(asLink("Ted Chiang")).toBe("[[Ted Chiang]]");
		expect(asLink("  Ted Chiang ")).toBe("[[Ted Chiang]]");
	});

	it.each(["[[Ted Chiang]]", "[[People/Ted Chiang|Chiang]]", "[TC](People/Ted%20Chiang.md)", "[Dune](Books/Dune%20(novel).md)", "[Dune [1965]](Dune%20[1965].md)"])(
		"keeps %s, which is a link already",
		(link) => {
			expect(asLink(link)).toBe(link);
		},
	);

	it("keeps an empty answer empty", () => {
		expect(asLink("")).toBe("");
		expect(asLink("   ")).toBe("");
	});
});

describe("applyFieldOutput", () => {
	it("writes each pick of a list", () => {
		expect(applyFieldOutput(["Books", "[[Sci-Fi]]"], "link")).toEqual(["[[Books]]", "[[Sci-Fi]]"]);
		expect(applyFieldOutput(["[[Books]]", "Sci-Fi"], "text")).toEqual(["Books", "Sci-Fi"]);
	});

	it("writes a missing answer as nothing", () => {
		expect(applyFieldOutput(undefined, "link")).toBe("");
		expect(applyFieldOutput(undefined, "text")).toBe("");
	});
});

describe("linkOptions", () => {
	it("merges values that point at the same note", () => {
		const options = linkOptions(people(), [
			"[[Ted Chiang]]",
			"[[People/Ted Chiang|Chiang, T.]]",
			"[TC](People/Ted%20Chiang.md)",
			"Ted Chiang",
			"[[ted chiang#Early life]]",
		]);

		expect(options.filter(({ existing }) => existing).map(({ key, label }) => ({ key, label }))).toEqual([
			{ key: "People/Ted Chiang.md", label: "Ted Chiang" },
		]);
	});

	it("merges values that point at the same missing note, and keeps the first one's link", () => {
		const options = linkOptions(people(), ["[[Nobody Yet|N.]]", "[[nobody yet]]", "Nobody Yet"]);

		expect(options.filter(({ existing }) => existing)).toEqual([
			{ key: "nobody yet", label: "Nobody Yet", aliases: [], target: "[[Nobody Yet|N.]]", existing: true },
		]);
	});

	it("lists the property's values by note name, then every other note", () => {
		const options = linkOptions(people(), ["[[Ursula K. Le Guin]]", "[[Nobody Yet]]", "Ted Chiang"]);

		expect(options.map(({ label, existing }) => `${label}${existing ? " *" : ""}`)).toEqual([
			"Nobody Yet *",
			"Ted Chiang *",
			"Ursula K. Le Guin *",
			"Ted",
			"Teddy Bears",
		]);
	});

	it("lists the prompt's default first", () => {
		const options = linkOptions(people(), ["[[Ursula K. Le Guin]]", "[[Nobody Yet]]", "Ted Chiang"], "[[Ursula K. Le Guin]]");

		expect(options.filter(({ existing }) => existing).map(({ label }) => label)).toEqual([
			"Ursula K. Le Guin",
			"Nobody Yet",
			"Ted Chiang",
		]);
	});

	it("gives a note its aliases, whether or not the property has it", () => {
		const aliases = (values: string[]) =>
			linkOptions(people(), values).find(({ label }) => label === "Ursula K. Le Guin")?.aliases;

		expect(aliases(["[[Ursula K. Le Guin]]"])).toEqual(["Le Guin", "UKL"]);
		expect(aliases([])).toEqual(["Le Guin", "UKL"]);
	});

	it("tells two notes of one name apart by folder", () => {
		const app = vaultWith(["People/Index.md", "Topics/Index.md"]);

		expect(linkOptions(app, []).map(({ label }) => label)).toEqual(["Index - People", "Index - Topics"]);
	});

	it("reads a plain value with a # in it as one name", () => {
		const options = linkOptions(vaultWith(["C.md"]), ["C# Notes"]);

		expect(options.find(({ existing }) => existing)).toMatchObject({ label: "C# Notes", target: "[[C# Notes]]" });
	});

	it("skips values that name nothing", () => {
		expect(linkOptions(vaultWith([]), ["", "  ", "[[#Heading]]"])).toEqual([]);
	});
});

describe("pickedLink", () => {
	const app = people();
	const options = linkOptions(app, ["[[Ted Chiang]]", "[[Nobody Yet|N.]]"]);
	const link = (answer: string) => pickedLink(app, options, answer, "");

	it("links the picked note as Obsidian's link settings say", () => {
		app.fileManager.generateMarkdownLink = (file: TFile, sourcePath: string) =>
			`[${file.basename}](${file.path}) from ${sourcePath}`;

		expect(pickedLink(app, options, "People/Ted.md", "Books/New.md")).toBe("[Ted](People/Ted.md) from Books/New.md");

		app.fileManager.generateMarkdownLink = (file: TFile) => `[[${file.basename}]]`;
	});

	it("writes a value that points at no note as the link it was", () => {
		expect(link("nobody yet")).toBe("[[Nobody Yet|N.]]");
	});

	it("links the note a typed name, alias or path points at", () => {
		expect(link("ted chiang")).toBe("[[Ted Chiang]]");
		expect(link("UKL")).toBe("[[Ursula K. Le Guin]]");
		expect(link("People/Ted")).toBe("[[Ted]]");
	});

	it("writes an answer typed as a whole link as typed, alias and heading included", () => {
		expect(link("[[People/Ted Chiang|Chiang]]")).toBe("[[People/Ted Chiang|Chiang]]");
		expect(link(" [[Ted Chiang#Early life]] ")).toBe("[[Ted Chiang#Early life]]");
		expect(link("Ted Chiang#Early life")).toBe("[[Ted Chiang#Early life]]");
	});

	it("links a name no note has, without creating the note", () => {
		expect(link("Brand New Person")).toBe("[[Brand New Person]]");
		expect(app.vault.getMarkdownFiles().map((file) => file.basename)).not.toContain("Brand New Person");
	});

	it("finds the option a value of the active note means", () => {
		expect(findLinkOption(app, options, "[[People/Ted Chiang|T.]]")?.key).toBe("People/Ted Chiang.md");
		expect(findLinkOption(app, options, "Somebody Else")).toBeUndefined();
	});
});

describe("rankLinkMatches", () => {
	// The property links to Ted Chiang and Archive. The other notes are in the vault.
	const app = vaultWith(["Ted Chiang.md", "Archive.md", "Chiang.md", "China Mieville.md", "c h i.md", "Ted.md"]);
	const options = linkOptions(app, ["[[Ted Chiang]]", "[[Archive]]"]);

	/**
	 * The picker's rows for `query`, best first. `scores` are the ones Obsidian
	 * 1.15.1's fuzzy scorer gives each note name for that query: the test stub's
	 * scorer ties names that Obsidian tells apart by length.
	 */
	function ranked(query: string, scores: Record<string, number>): string[] {
		const rows = options.flatMap((option) =>
			option.label in scores
				? [{ item: option.key, match: { score: scores[option.label], matches: [] } }]
				: [],
		);
		if (query) rows.push({ item: query, match: { score: Number.NEGATIVE_INFINITY, matches: [] } });
		const byKey = new Map(options.map((option) => [option.key, option]));
		return rankLinkMatches(query, rows, byKey).map(({ item }) => byKey.get(item)?.label ?? `+${item}`);
	}

	const EVERY_NOTE = { "Ted Chiang": 0, Archive: 0, Chiang: 0, "China Mieville": 0, "c h i": 0, Ted: 0 };
	const CHI = { Chiang: -0.0106, "China Mieville": -0.0114, "Ted Chiang": -0.015, Archive: -0.1127, "c h i": -2.0305 };
	const TED = { Ted: -0.0103, "Ted Chiang": -0.011 };

	it("lists only the property's values before anything is typed", () => {
		expect(ranked("", EVERY_NOTE)).toEqual(["Archive", "Ted Chiang"]);
	});

	it("puts a value the property has ahead of a slightly better match of the same kind", () => {
		// "Chiang" and "China Mieville" are shorter, so Obsidian scores them above "Ted Chiang".
		expect(ranked("chi", CHI).slice(0, 3)).toEqual(["Ted Chiang", "Chiang", "China Mieville"]);
	});

	it("puts a better kind of match on another note ahead of a value the property has", () => {
		// "chi" starts a word in "China Mieville" and sits inside one in "Archive".
		const order = ranked("chi", CHI);

		expect(order.indexOf("China Mieville")).toBeLessThan(order.indexOf("Archive"));
		expect(order.indexOf("Archive")).toBeLessThan(order.indexOf("c h i"));
	});

	it("puts a note of exactly the typed name first", () => {
		expect(ranked("ted", TED).slice(0, 2)).toEqual(["Ted", "Ted Chiang"]);
	});

	it("keeps the typed value's own row last", () => {
		expect(ranked("chi", CHI).at(-1)).toBe("+chi");
	});
});
