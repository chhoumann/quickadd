import { describe, expect, it } from "vitest";
import { TFile } from "obsidian";
import type { App } from "obsidian";
import type QuickAdd from "../main";
import type { PromptContext } from "./formatter";
import {
	FILE_PICK_PREFIX,
	type ParsedFileToken,
} from "../utils/fileSyntax";
import { CompleteFormatter } from "./completeFormatter";
import { RequirementCollector } from "../preflight/RequirementCollector";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";

/**
 * Issue #2301. A pick named with `|name:` is reused as `{{VALUE:<name>}}` in
 * the file name, the folder, the body, later macro steps, and inside another
 * placeholder. A pick that is a link (`[[Dune]]`, as a FIELD reads it from a
 * links property) is written as the note's name wherever it becomes part of a
 * vault path or another placeholder's options, and as the link everywhere else.
 */

function makeFile(path: string): TFile {
	const name = path.split("/").pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/, ""),
		extension: "md",
		parent: { path: path.slice(0, path.lastIndexOf("/")) },
	});
}

const files = new Map(
	[
		"Works/Dune.md",
		"Writing/Fiction/Dune/Characters/Paul.md",
	].map((path) => [path, makeFile(path)]),
);
const app = {
	workspace: { getActiveFile: () => null, getActiveViewOfType: () => null },
	vault: {
		getAbstractFileByPath: (p: string) => files.get(p) ?? null,
		cachedRead: async () => "",
		getFiles: () => [...files.values()],
		getMarkdownFiles: () => [...files.values()],
	},
	plugins: { plugins: {} },
	metadataCache: { getFileCache: () => null, getAllPropertyInfos: () => ({}) },
	fileManager: {
		generateMarkdownLink: (file: TFile) => `[[${file.basename}]]`,
	},
} as unknown as App;

const plugin = {
	settings: { globalVariables: {}, inputPrompt: "single-line", choices: [] },
} as unknown as QuickAdd;

/** A run's formatter whose prompts answer from fixed picks and record what they were asked. */
class PickingFormatter extends CompleteFormatter {
	fieldPicks = new Map<string, string>();
	filePick = "Writing/Fiction/Dune/Characters/Paul.md";
	asked: string[] = [];
	fileFolders: string[] = [];
	fileLabels: (string | undefined)[] = [];

	constructor(executor = createChoiceExecutor()) {
		super(app, plugin, executor);
	}

	protected async suggestForField(specifier: string): Promise<string> {
		this.asked.push(`FIELD:${specifier}`);
		return this.fieldPicks.get(specifier) ?? "";
	}

	protected async suggestForFile(parsed: ParsedFileToken): Promise<string> {
		this.asked.push(`FILE:${parsed.folderPath}`);
		this.fileFolders.push(parsed.folderPath);
		this.fileLabels.push(parsed.label);
		return `${FILE_PICK_PREFIX}${this.filePick}`;
	}

	protected async suggestForValue(options: string[]): Promise<string> {
		this.asked.push(`VALUE:${options.join(",")}`);
		return options[0];
	}

	protected async promptForVariable(name?: string, context?: PromptContext): Promise<string> {
		this.asked.push(`prompt:${name}`);
		return context?.type === "VDATE" ? "" : "typed";
	}
}

describe("#2301 reuse a named pick", () => {
	it("writes a FIELD's link pick as the note name in the folder and as the link in the body", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|name:work", "[[Dune]]");

		const body = await f.formatFileContent('work: "{{FIELD:work|name:work}}"\n');
		const folder = await f.formatFolderPath("Writing/Fiction/{{VALUE:work}}/Fragments");
		const fileName = await f.formatFileName("{{VALUE:work}} - scene", "noteTitle");

		expect(body).toBe('work: "[[Dune]]"\n');
		expect(folder).toBe("Writing/Fiction/Dune/Fragments");
		expect(fileName).toBe("Dune - scene");
		expect(f.asked).toEqual(["FIELD:work|name:work"]);
	});

	it("writes the note name when the named FIELD itself sits in the folder", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|name:work", "[[Dune]]");

		const folder = await f.formatFolderPath("Writing/Fiction/{{FIELD:work|name:work}}/Fragments");
		const body = await f.formatFileContent("work: {{VALUE:work}}\nalso: {{FIELD:work|name:work}}\n");

		expect(folder).toBe("Writing/Fiction/Dune/Fragments");
		expect(body).toBe("work: [[Dune]]\nalso: [[Dune]]\n");
		expect(f.asked).toEqual(["FIELD:work|name:work"]);
	});

	it("resolves a FILE folder that reuses the pick, asking each placeholder once", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|name:work", "[[Dune]]");

		const body = await f.formatFileContent(
			'work: "{{FIELD:work|name:work}}"\ncharacter: "{{FILE:Writing/Fiction/{{VALUE:work}}/Characters|link}}"\n',
		);

		expect(f.fileFolders).toEqual(["Writing/Fiction/Dune/Characters"]);
		expect(body).toBe('work: "[[Dune]]"\ncharacter: "[[Paul]]"\n');
		expect(f.asked).toEqual(["FIELD:work|name:work", "FILE:Writing/Fiction/Dune/Characters"]);
	});

	it("resolves a FILE folder when the reuse comes before the named FIELD in the same text", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|name:work", "[[Dune]]");

		const body = await f.formatFileContent(
			"{{FILE:Writing/Fiction/{{VALUE:work}}/Characters}}\n{{FIELD:work|name:work}}\n",
		);

		expect(f.fileFolders).toEqual(["Writing/Fiction/Dune/Characters"]);
		expect(body).toBe("Paul\n[[Dune]]\n");
	});

	it("names the note for a VALUE option-list pick of links reused in a file name", async () => {
		const f = new PickingFormatter();

		const fileName = await f.formatFileName(
			"{{VALUE:[[Dune]],[[Emma]]|name:work}} notes",
			"noteTitle",
		);
		const body = await f.formatFileContent("work: {{VALUE:work}}\n");

		expect(fileName).toBe("Dune notes");
		expect(body).toBe("work: [[Dune]]\n");
		expect(f.asked).toEqual(["VALUE:[[Dune]],[[Emma]]"]);
	});

	it("reuses a named FILE pick in its own mode at each placeholder", async () => {
		const f = new PickingFormatter();
		f.filePick = "Works/Dune.md";

		const folder = await f.formatFolderPath("Writing/Fiction/{{FILE:Works|name:work}}/Fragments");
		const body = await f.formatFileContent("work: {{FILE:Works|name:work|link}}\n");

		expect(folder).toBe("Writing/Fiction/Dune/Fragments");
		expect(body).toBe("work: [[Dune]]\n");
		expect(f.asked).toEqual(["FILE:Works"]);
	});

	it("names the note in a later macro step's capture target and Open File path", async () => {
		const executor = createChoiceExecutor();
		const first = new PickingFormatter(executor);
		first.fieldPicks.set("work|name:work", "[[Writing/Fiction/Dune/Dune|The Dune saga]]");
		await first.formatFileContent("{{FIELD:work|name:work}}");

		const later = new PickingFormatter(executor);
		const target = await later.formatFileName("Writing/Fiction/{{VALUE:work}}/Log.md", "captureTarget");
		const openFile = await later.formatFileName("Writing/Fiction/{{VALUE:work}}/{{VALUE:work}}.md", "filePath");
		const captured = await later.formatFileContent("- seen in {{VALUE:work}}");

		expect(target).toBe("Writing/Fiction/Dune/Log.md");
		expect(openFile).toBe("Writing/Fiction/Dune/Dune.md");
		expect(captured).toBe("- seen in [[Writing/Fiction/Dune/Dune|The Dune saga]]");
		expect(later.asked).toEqual([]);
	});

	it("keeps the link for a reuse that opens the note body", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("work", "[[Dune]]");
		const f = new PickingFormatter(executor);

		expect(await f.formatFileContent("{{VALUE:work}} {{FIELD:work|name:work}}")).toBe(
			"[[Dune]] [[Dune]]",
		);
	});

	it("keeps the link after literal text with an unclosed {{", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("work", "[[Dune]]");
		const f = new PickingFormatter(executor);

		expect(await f.formatFileContent("a {{ b: {{VALUE:work}}")).toBe("a {{ b: [[Dune]]");
	});

	it("names the note for each FIELD in one FILE folder", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|name:work", "[[Dune]]");

		await f.formatFileContent("{{FILE:Writing/{{FIELD:work|name:work}}/{{FIELD:work|name:work}}/Characters}}");

		expect(f.fileFolders).toEqual(["Writing/Dune/Dune/Characters"]);
	});

	it("keeps the link in another token's options and in a property capture target", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("work", "[[Dune]]");
		const f = new PickingFormatter(executor);

		await f.formatFileContent("{{FILE:Writing/{{VALUE:work}}|label:{{VALUE:work}}}}");
		const target = await f.formatFileName("property:work={{VALUE:work}}", "captureTarget");

		expect(f.fileFolders).toEqual(["Writing/Dune"]);
		expect(f.fileLabels).toEqual(["[[Dune]]"]);
		expect(target).toBe("property:work=[[Dune]]");
		expect(await f.formatFileName("property:work={{VALUE:work}}|folder:Fiction/{{VALUE:work}}", "captureTarget")).toBe(
			"property:work=[[Dune]]|folder:Fiction/Dune",
		);
	});

	it("keeps text that is not a single link as written in a path", async () => {
		const executor = createChoiceExecutor();
		executor.variables.set("plain", "Dune");
		executor.variables.set("two", "[[Dune]] and [[Emma]]");
		const f = new PickingFormatter(executor);

		expect(await f.formatFolderPath("{{VALUE:plain}}/{{VALUE:two}}")).toBe(
			"Dune/[[Dune]] and [[Emma]]",
		);
	});
});

describe("#2301 one-page form with a placeholder that depends on a pick", () => {
	it("asks for the pick and for the FILE that depends on it, and the run asks for neither again", async () => {
		const collector = new RequirementCollector(app, plugin);
		// The order a Template run collects in: the folder, the file name, the body.
		await collector.collect("Writing/Fiction/{{VALUE:work}}/Fragments", "folder");
		await collector.collect("{{VALUE:title}}", "noteTitle");
		await collector.collect(
			'work: "{{FIELD:work|name:work}}"\ncharacters: {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|multi|link}}\n', "noteBody"
		);

		const fields = [...collector.requirements.values()].map(({ id, type }) => ({ id, type }));
		expect(fields).toEqual([
			{ id: "work", type: "field-suggest" },
			{ id: "title", type: "text" },
			{ id: "FILE:folder=Writing/Fiction/{{VALUE:work}}/Characters|mode=link|multi", type: "file-picker" },
		]);

		const executor = createChoiceExecutor();
		executor.variables.set("work", "[[Dune]]");
		executor.variables.set("title", "Scene");
		const characters = await [...collector.requirements.values()][2].dependsOn?.resolve(executor.variables);
		expect(characters?.options).toEqual([`${FILE_PICK_PREFIX}Writing/Fiction/Dune/Characters/Paul.md`]);
		executor.variables.set(characters?.id ?? "", characters?.options);
		const run = new PickingFormatter(executor);
		expect(await run.formatFolderPath("Writing/Fiction/{{VALUE:work}}/Fragments")).toBe(
			"Writing/Fiction/Dune/Fragments",
		);
		await run.formatFileContent(
			'work: "{{FIELD:work|name:work}}"\ncharacters: {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|multi|link}}\n',
		);
		expect(run.asked).toEqual([]);
	});

	it("upgrades the folder's field when the FIELD's name differs only in case, keeping its default", async () => {
		const collector = new RequirementCollector(app, plugin);
		await collector.collect("Fiction/{{VALUE:work|default:Dune}}", "folder");
		await collector.collect("{{FIELD:fiction-work|name:Work}}", "noteBody");

		expect([...collector.requirements.values()]).toEqual([
			expect.objectContaining({ id: "work", type: "field-suggest", defaultValue: "Dune" }),
		]);
	});

	it("prefills the FIELD's own default over the folder VALUE's when it upgrades the field", async () => {
		const collector = new RequirementCollector(app, plugin);
		await collector.collect("Fiction/{{VALUE:work|default:Dune}}", "folder");
		await collector.collect("{{FIELD:fiction-work|name:work|default:Emma}}", "noteBody");

		expect(collector.requirements.get("work")).toEqual(
			expect.objectContaining({ type: "field-suggest", defaultValue: "Emma" }),
		);
	});

	it("keeps the folder's path context and skips a |default-empty: FIELD default when it upgrades the field", async () => {
		const collector = new RequirementCollector(app, plugin);
		await collector.collect("Fiction/{{VALUE:work|default:Dune}}", "folder");
		await collector.collect("{{FIELD:fiction-work|name:work|default:Emma|default-empty:true}}", "noteBody");

		expect(collector.requirements.get("work")).toEqual(
			expect.objectContaining({ type: "field-suggest", defaultValue: "Dune", pathContext: true }),
		);
	});
});

// #2295 meets #2301: a FIELD's `|link` and `|text` decide what is written, and
// a link that lands in a vault path is still written as its note's name.
describe("a |link or |text FIELD in a vault path", () => {
	it("writes a |link pick as the note name in the folder and as a quoted link in front matter", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|link|name:work", "[[Dune]]");

		const folder = await f.formatFolderPath("Writing/Fiction/{{FIELD:work|link|name:work}}/Fragments");
		const fileName = await f.formatFileName("{{VALUE:work}} - scene", "noteTitle");
		const body = await f.formatFileContent(
			"---\nwork: {{FIELD:work|link|name:work}}\n---\n# {{FIELD:work|text|name:work}}\n",
		);

		expect(folder).toBe("Writing/Fiction/Dune/Fragments");
		expect(fileName).toBe("Dune - scene");
		expect(body).toBe('---\nwork: "[[Dune]]"\n---\n# Dune\n');
		expect(f.asked).toEqual(["FIELD:work|link|name:work"]);
	});

	it("links a plain answer under |link, and still names the note in a file name", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|link", "Dune");

		expect(await f.formatFileName("{{FIELD:work|link}} - scene", "noteTitle")).toBe("Dune - scene");
		expect(await f.formatFileContent("About {{FIELD:work|link}}\n")).toBe("About [[Dune]]\n");
	});

	it("writes the text a link shows under |text, in a path as in a body", async () => {
		const f = new PickingFormatter();
		f.fieldPicks.set("work|text", "[[Fiction/Dune|The saga]]");
		f.fieldPicks.set("work", "[[Fiction/Dune|The saga]]");

		expect(await f.formatFolderPath("Writing/{{FIELD:work|text}}")).toBe("Writing/The saga");
		expect(await f.formatFileContent("# {{FIELD:work|text}}\n")).toBe("# The saga\n");
		// Without a flag, a path names the note the link points at.
		expect(await f.formatFolderPath("Writing/{{FIELD:work}}")).toBe("Writing/Dune");
	});
});
