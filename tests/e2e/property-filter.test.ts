import { afterEach, expect, it } from "vitest";
import { CaptureChoice } from "../../src/types/choices/CaptureChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { closeOpenPrompts, jsLiteral, POLL_OPTS, pressKey } from "./uiHelpers";

// #2303: `|property:` and `|exclude-property:` narrow the {{FILE}} picker and
// the {{FIELD}} suggestions by frontmatter, matching links by the note they
// point to and lists by any entry.
const getContext = createQuickAddE2EHarness("property-filter");

const promptRows = ".prompt .suggestion-item";

afterEach(async () => {
	await closeOpenPrompts(getContext().obsidian);
});

async function seedNovels() {
	const { obsidian, sandbox } = getContext();
	const note = (path: string, frontmatter: string) =>
		seedVaultFile(obsidian, sandbox, path, `---\n${frontmatter}\n---\n`);
	await note("Books/Dune.md", "type: work");
	await note("Books/Emma.md", "type: work");
	await note("Cast/Paul.md", 'type: character\nwork: "[[Dune|the novel]]"');
	await note("Cast/Chani.md", 'type: character\nwork: "[Dune](Books/Dune.md)"');
	await note("Cast/Jessica.md", 'type: character\nwork:\n  - "[[Books/Dune]]"\narchived: true');
	await note("Cast/Harriet.md", 'Type: Character\nwork: "[[Emma]]"');
	await seedVaultFile(obsidian, sandbox, "Cast/Loose.md", "no frontmatter\n");
	// The metadata cache indexes the new notes a moment after they are created.
	await expect.poll(() => obsidian.dev.evalJson<number>(`
		app.vault.getMarkdownFiles().filter((file) =>
			file.path.startsWith(${jsLiteral(getContext().sandbox.path("Cast"))}) &&
			app.metadataCache.getFileCache(file)?.frontmatter).length
	`), POLL_OPTS).toBe(4);
}

async function seedChoice(name: string, format: string) {
	const { plugin, sandbox } = getContext();
	const choice = new CaptureChoice(name);
	choice.command = true;
	choice.captureTo = sandbox.path(`${name}.md`);
	choice.onePageInput = "never";
	choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: true };
	choice.format = { enabled: true, format };
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = [choice];
	});
	await plugin.reload({ waitUntilReady: true });
	return choice;
}

const rows = () =>
	getContext().obsidian.dev.evalJson<string[]>(`
		Array.from(document.querySelectorAll(${jsLiteral(promptRows)}))
			.map((row) => (row.querySelector(".suggestion-title")?.textContent ?? row.textContent).trim())
			.sort()
	`);

const read = (path: string) =>
	getContext().obsidian.dev.evalJsonAsync<string | null>(
		`(async () => (await app.vault.adapter.exists(${jsLiteral(path)})) ? app.vault.adapter.read(${jsLiteral(path)}) : null)()`,
	);

it("offers only the notes whose property links to the note, and leaves out excluded ones", async () => {
	const { obsidian, sandbox } = getContext();
	await seedNovels();
	const cast = sandbox.path("Cast");
	const choice = await seedChoice(
		"Property file pick",
		`{{FILE:${cast}|property:work=Dune|exclude-property:archived=true|link}}\n`,
	);

	await obsidian.command(`quickadd:choice:${choice.id}`).run();
	// A wikilink with an alias and a Markdown link both point to Dune. Jessica
	// links to it too, but is archived.
	await expect.poll(rows, POLL_OPTS).toEqual(["Chani", "Paul"]);
	await pressKey(obsidian, "Enter");
	await expect.poll(() => read(choice.captureTo), POLL_OPTS).toBe("[[Chani]]\n");
});

it("matches the field name whatever its case, and a bare field name by presence", async () => {
	const { obsidian, sandbox } = getContext();
	await seedNovels();
	const cast = sandbox.path("Cast");

	const byType = await seedChoice("Property type pick", `{{FILE:${cast}|property:type=character}}\n`);
	await obsidian.command(`quickadd:choice:${byType.id}`).run();
	await expect.poll(rows, POLL_OPTS).toEqual(["Chani", "Harriet", "Jessica", "Paul"]);
	await closeOpenPrompts(obsidian);

	const unarchived = await seedChoice("Property presence pick", `{{FILE:${cast}|exclude-property:work}}\n`);
	await obsidian.command(`quickadd:choice:${unarchived.id}`).run();
	await expect.poll(rows, POLL_OPTS).toEqual(["Loose"]);
});

it("suggests a property's values from the matching notes only", async () => {
	const { obsidian, sandbox } = getContext();
	await seedNovels();
	const choice = await seedChoice(
		"Property field values",
		`{{FIELD:work|folder:${sandbox.path("Cast")}|property:type=character|exclude-property:archived=true}}\n`,
	);

	await obsidian.command(`quickadd:choice:${choice.id}`).run();
	await expect.poll(rows, POLL_OPTS).toEqual(["[Dune](Books/Dune.md)", "[[Dune|the novel]]", "[[Emma]]"]);
});

it("filters a picker by an earlier pick shared with |name:", async () => {
	const { obsidian, sandbox } = getContext();
	await seedNovels();
	const cast = sandbox.path("Cast");
	const choice = await seedChoice(
		"Property chained pick",
		`{{FIELD:work|folder:${cast}|exclude-property:archived|name:work}} > {{FILE:${cast}|property:work={{VALUE:work}}}}\n`,
	);

	await obsidian.command(`quickadd:choice:${choice.id}`).run();
	await expect.poll(rows, POLL_OPTS).toEqual(["[Dune](Books/Dune.md)", "[[Dune|the novel]]", "[[Emma]]"]);
	await obsidian.dev.evalJson(`(() => {
		const row = Array.from(document.querySelectorAll(${jsLiteral(promptRows)}))
			.find((candidate) => candidate.textContent.includes("[[Dune|the novel]]"));
		row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
		row.click();
		return true;
	})()`);

	// The picked value is a link with an alias, whose pipe is not a filter
	// separator; the filter finds the notes that link to the same note.
	await expect.poll(rows, POLL_OPTS).toEqual(["Chani", "Jessica", "Paul"]);
	await obsidian.dev.evalJson(`(() => {
		const row = Array.from(document.querySelectorAll(${jsLiteral(promptRows)}))
			.find((candidate) => candidate.textContent.includes("Paul"));
		row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
		row.click();
		return true;
	})()`);
	await expect.poll(() => read(choice.captureTo), POLL_OPTS).toBe("[[Dune|the novel]] > Paul\n");
});
