import { App, TFile, type CachedMetadata } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IChoiceExecutor } from "../../IChoiceExecutor";
import { FieldSuggestionCache } from "../../utils/FieldSuggestionCache";
import { suggestForField } from "./vaultPrompts";

// A vault in kepano's style: properties hold links, written several ways.
const NOTES: Record<string, Record<string, unknown>> = {
	"People/Ted Chiang.md": { aliases: ["Chiang"] },
	"People/Ted.md": {},
	"People/Ursula K. Le Guin.md": {},
	"Books/Exhalation.md": { author: "[[Ted Chiang]]", categories: ["[[Books]]", "[[Sci-Fi]]"] },
	"Books/Stories.md": { author: "[[People/Ted Chiang|Chiang, T.]]", categories: ["[[Books]]"] },
	"Books/Arrival.md": { author: "[TC](People/Ted%20Chiang.md)" },
	"Books/Ghost.md": { author: "[[Nobody Yet]]" },
	"Books.md": {},
};

function vault(): App {
	const files = Object.keys(NOTES).map((path) => {
		const name = path.split("/").pop() ?? path;
		return Object.assign(new TFile(), { path, name, basename: name.replace(/\.md$/, ""), extension: "md" });
	});
	const app = new App();
	app.vault.getMarkdownFiles = () => files;
	app.metadataCache.getFileCache = (file: TFile) => ({ frontmatter: NOTES[file.path] }) as CachedMetadata;
	app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
		const wanted = linkpath.replace(/\.md$/, "").toLowerCase();
		return (
			files.find((file) => file.path.replace(/\.md$/, "").toLowerCase() === wanted) ??
			files.find((file) => file.basename.toLowerCase() === wanted) ??
			null
		);
	};
	app.fileManager.generateMarkdownLink = (file: TFile, sourcePath: string) =>
		sourcePath ? `[[${file.basename}]] from ${sourcePath}` : `[[${file.basename}]]`;
	return app;
}

/**
 * Asks `{{FIELD:<token>}}` of a remote client (Raycast), which is shown the
 * picker's options and replies with one of their values or with typed text.
 */
function ask(token: string, reply: string | string[], activeNote?: string) {
	const app = vault();
	const suggester = vi.fn(async (..._args: unknown[]) => reply);
	const suggesterMulti = vi.fn(async (..._args: unknown[]) => reply);
	const executor = {
		promptProvider: { suggester, suggesterMulti },
		triggerContext: {
			activeFile: activeNote
				? app.vault.getMarkdownFiles().find((file) => file.path === activeNote)
				: null,
		},
	} as unknown as IChoiceExecutor;
	const answer = suggestForField({ app, executor, getSourcePath: () => null }, token);
	const shown = () => (suggester.mock.calls[0] ?? suggesterMulti.mock.calls[0]) as [string[], string[], unknown];
	return { answer, shown };
}

beforeEach(() => FieldSuggestionCache.getInstance().clear());

describe("{{FIELD:...|link}} prompt", () => {
	it("offers the property's values by note name, merged by note, ahead of other notes", async () => {
		const { answer, shown } = ask("author|link", "People/Ted Chiang.md");
		await answer;

		const [labels, values] = shown();
		expect(labels.slice(0, 2)).toEqual(["Nobody Yet", "Ted Chiang"]);
		expect(values.slice(0, 2)).toEqual(["nobody yet", "People/Ted Chiang.md"]);
		expect(labels.slice(2).sort()).toEqual(
			["Arrival", "Books", "Exhalation", "Ghost", "Stories", "Ted", "Ursula K. Le Guin"].sort(),
		);
	});

	it("answers with the link to the picked note", async () => {
		await expect(ask("author|link", "People/Ted Chiang.md").answer).resolves.toBe("[[Ted Chiang]]");
		await expect(ask("author|link", "People/Ursula K. Le Guin.md").answer).resolves.toBe("[[Ursula K. Le Guin]]");
	});

	it("answers with the link a value that points at no note already was", async () => {
		await expect(ask("author|link", "nobody yet").answer).resolves.toBe("[[Nobody Yet]]");
	});

	it("links a typed alias to its note, and any other typed name to a note of that name", async () => {
		await expect(ask("author|link", "chiang").answer).resolves.toBe("[[Ted Chiang]]");
		await expect(ask("author|link", "Brand New Person").answer).resolves.toBe("[[Brand New Person]]");
	});

	it("keeps a skipped prompt empty", async () => {
		await expect(ask("author|link", "").answer).resolves.toBe("");
	});

	it("answers with a link from the vault root, which the formatter writes from each note", async () => {
		const app = vault();
		const executor = { promptProvider: { suggester: async () => "People/Ted.md" } } as unknown as IChoiceExecutor;

		await expect(
			suggestForField({ app, executor, getSourcePath: () => "Books/New.md" }, "author|link"),
		).resolves.toBe("[[Ted]]");
	});

	it("lists the default first and names it without brackets", async () => {
		const { answer, shown } = ask("author|link|default:[[Ursula K. Le Guin]]", "People/Ted.md");
		await answer;

		const [labels, , placeholder] = shown();
		expect(labels.slice(0, 3)).toEqual(["Ursula K. Le Guin", "Nobody Yet", "Ted Chiang"]);
		expect(placeholder).toBe("Enter value for author (default: Ursula K. Le Guin)");
	});
});

describe("{{FIELD:...|multi|link}} prompt", () => {
	it("offers only the property's values to tick, and links every answer", async () => {
		const { answer, shown } = ask("categories|multi|link", ["Books.md", "sci-fi", "ted", "Shelf To Be"]);

		await expect(answer).resolves.toEqual(["[[Books]]", "[[Sci-Fi]]", "[[Ted]]", "[[Shelf To Be]]"]);
		const [labels, values, options] = shown();
		expect(labels).toEqual(["Books", "Sci-Fi"]);
		expect(values).toEqual(["Books.md", "sci-fi"]);
		expect(options).toMatchObject({ allowCustomInput: true });
	});

	it("writes a note that was ticked and also typed by name once", async () => {
		const { answer } = ask("categories|multi|link", ["Books.md", "Books", "books", "sci-fi"]);

		await expect(answer).resolves.toEqual(["[[Books]]", "[[Sci-Fi]]"]);
	});

	it("pre-ticks the active note's values with |default-from:active", async () => {
		const { answer, shown } = ask("categories|multi|link|default-from:active", [], "Books/Exhalation.md");
		await answer;

		expect(shown()[2]).toMatchObject({ preselected: ["Books.md", "sci-fi"] });
	});
});

describe("{{FIELD:...|text}} prompt", () => {
	it("offers each link as the text it shows", async () => {
		const { answer, shown } = ask("author|text", "TC");

		await expect(answer).resolves.toBe("TC");
		expect(shown()[0]).toEqual(["Chiang, T.", "Nobody Yet", "TC", "Ted Chiang"]);
	});

	it("names a default that is a link by its text", async () => {
		const { answer, shown } = ask("author|text|default:[[Ted Chiang]]", "Ted Chiang");
		await answer;

		expect(shown()[0]).toEqual(["Chiang, T.", "Nobody Yet", "TC", "Ted Chiang"]);
	});

	it("offers the active note's value as text with |default-from:active", async () => {
		const { answer, shown } = ask("author|text|default-from:active", "Chiang, T.", "Books/Stories.md");
		await answer;

		expect(shown()[0][0]).toBe("Chiang, T.");
		expect(shown()[2]).toBe("Enter value for author (default: Chiang, T.)");
	});
});

describe("{{FIELD:...}} prompt without an output flag", () => {
	it("still offers the values exactly as they are written", async () => {
		const { answer, shown } = ask("author", "[[Ted Chiang]]");

		await expect(answer).resolves.toBe("[[Ted Chiang]]");
		expect(shown()[0]).toEqual([
			"[[Nobody Yet]]",
			"[[People/Ted Chiang|Chiang, T.]]",
			"[[Ted Chiang]]",
			"[TC](People/Ted%20Chiang.md)",
		]);
	});
});
