import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type IChoice from "../../src/types/choices/IChoice";
import { createTemplateChoice } from "../../src/types/choices/createChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { POLL_OPTS, clickWhenStill, closeOpenPrompts, expectNoPrompt, jsLiteral, pressKey, typeInto, waitForElement } from "./uiHelpers";

// #2295: `{{FIELD:...|link}}` picks a note and writes a link, and `|text`
// writes a link as the text it shows.
const getContext = createQuickAddE2EHarness("field-link");

beforeEach(() => closeOpenPrompts(getContext().obsidian));
afterEach(() => closeOpenPrompts(getContext().obsidian));

/**
 * Seeds people and books whose `author` and `categories` are links written
 * several ways, then runs a Template with `content`, where `SCOPE` limits a
 * FIELD's values to those books. Returns the path the note is written to.
 */
async function runTemplate(name: string, content: string) {
	const { obsidian, plugin, sandbox } = getContext();
	const people = sandbox.path("People");
	await seedVaultFile(obsidian, sandbox, "People/Ted Chiang.md", "---\naliases: [Chiang]\n---\n");
	await seedVaultFile(obsidian, sandbox, "People/Ted.md");
	await seedVaultFile(obsidian, sandbox, "Shelves/Books.md");
	await seedVaultFile(obsidian, sandbox, "Books/Exhalation.md", '---\nauthor: "[[Ted Chiang]]"\ncategories:\n  - "[[Books]]"\n  - "[[Sci-Fi]]"\n---\n');
	await seedVaultFile(obsidian, sandbox, "Books/Stories.md", `---\nauthor: "[[${people}/Ted Chiang|Chiang, T.]]"\ncategories:\n  - "[[Books]]"\n---\n`);
	await seedVaultFile(obsidian, sandbox, "Books/Arrival.md", `---\nauthor: "[TC](${encodeURI(`${people}/Ted Chiang.md`)})"\n---\n`);
	await seedVaultFile(obsidian, sandbox, "Books/Ghost.md", '---\nauthor: "[[Nobody Yet]]"\n---\n');
	// Obsidian reads properties and aliases from its metadata cache, which trails the vault.
	await expect.poll(() => obsidian.dev.evalJson<number>(
		`${jsLiteral([sandbox.path("Books/"), people])}.flatMap((folder) => app.vault.getMarkdownFiles().filter((file) => file.path.startsWith(folder) && app.metadataCache.getFileCache(file)?.frontmatter)).length`,
	), POLL_OPTS).toBe(5);

	const template = createTemplateChoice(name);
	template.command = true;
	template.templatePath = await seedVaultFile(
		obsidian,
		sandbox,
		`${name}-template.md`,
		content.replaceAll("SCOPE", `folder:${sandbox.path("Books")}`),
	);
	template.fileNameFormat = { enabled: true, format: name };
	template.folder = { ...template.folder, enabled: true, folders: [sandbox.path("out")] };
	await plugin.data<{ choices: IChoice[]; onePageInputEnabled: boolean }>().patch((data) => {
		data.onePageInputEnabled = false;
		data.choices.push(template);
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.exec("command", { id: `quickadd:choice:${template.id}` });
	return `out/${name}.md`;
}

const PICKER = ".prompt.qa-link-picker";

type Row = { title: string; note: string; linkColored: boolean; dimmed: boolean };

/** The picker's rows: an alias row's `note` is the note the alias names. */
function pickerRows(): Promise<Row[]> {
	return getContext().obsidian.dev.evalJson<Row[]>(`(() => {
		const probe = document.body.createDiv();
		probe.style.color = "var(--link-color)";
		const linkColor = getComputedStyle(probe).color;
		probe.remove();
		return Array.from(document.querySelectorAll(${jsLiteral(`${PICKER} .suggestion-item`)}), (row) => ({
			title: (row.querySelector(".suggestion-title") ?? row).textContent,
			note: row.querySelector(".suggestion-note")?.textContent ?? "",
			linkColored: getComputedStyle(row.querySelector(".suggestion-title") ?? row).color === linkColor,
			dimmed: Number(getComputedStyle(row).opacity) < 1,
		}));
	})()`);
}

async function typeInPicker(text: string, firstTitle: string) {
	const { obsidian } = getContext();
	await typeInto(obsidian, `${PICKER} input`, text);
	await expect.poll(async () => (await pickerRows())[0]?.title, POLL_OPTS).toBe(firstTitle);
}

async function expectNote(path: string, content: string) {
	const { obsidian, sandbox } = getContext();
	await expectNoPrompt(obsidian);
	await expect.poll(() => sandbox.read(path).catch(() => ""), POLL_OPTS).toBe(content);
}

describe("FIELD |link", () => {
	it("lists the property's links by note, finds other notes as you type, and writes a quoted link", async () => {
		const { obsidian } = getContext();
		const note = await runTemplate("link pick", "---\nauthor: {{FIELD:author|SCOPE|link}}\n---\nBy {{FIELD:author|SCOPE|link}}\n");
		await waitForElement(obsidian, `${PICKER} input`);

		// Three spellings of Ted Chiang are one row; a link to no note is dimmed.
		await expect.poll(pickerRows, POLL_OPTS).toEqual([
			{ title: "Nobody Yet", note: "", linkColored: true, dimmed: true },
			{ title: "Ted Chiang", note: "", linkColored: true, dimmed: false },
		]);

		// "Ted" is another note of exactly that name; the property's own value follows.
		await typeInPicker("ted", "Ted");
		expect((await pickerRows()).slice(0, 2).map((row) => row.title)).toEqual(["Ted", "Ted Chiang"]);

		// An alias finds its note, and offers no link to a note named after the alias.
		await typeInPicker("chiang", "Chiang");
		expect(await pickerRows()).toEqual([{ title: "Chiang", note: "Ted Chiang", linkColored: true, dimmed: false }]);

		await pressKey(obsidian, "Enter");
		await expectNote(note, '---\nauthor: "[[Ted Chiang]]"\n---\nBy [[Ted Chiang]]\n');
	});

	it("links a name no note has without creating the note", async () => {
		const { obsidian } = getContext();
		const note = await runTemplate("link new", "---\nauthor: {{FIELD:author|SCOPE|link}}\n---\n");
		await waitForElement(obsidian, `${PICKER} input`);

		await typeInPicker("Brand New Person", "Link to [[Brand New Person]]");
		expect(await pickerRows()).toHaveLength(1);
		await pressKey(obsidian, "Enter");

		await expectNote(note, '---\nauthor: "[[Brand New Person]]"\n---\n');
		expect(await obsidian.dev.evalJson<boolean>(
			'app.vault.getMarkdownFiles().some((file) => file.basename === "Brand New Person")',
		)).toBe(false);
	});

	it("ticks existing links and suggests other notes in a multi-select", async () => {
		const { obsidian } = getContext();
		const note = await runTemplate("link multi", "---\ncategories: {{FIELD:categories|SCOPE|multi|link}}\n---\n");
		const modal = ".qaMultiSuggester.qa-link-picker";
		await waitForElement(obsidian, `${modal} .qa-searchable-multi-select__option`);

		expect(await obsidian.dev.evalJson<string[]>(
			`Array.from(document.querySelectorAll(${jsLiteral(`${modal} .qa-searchable-multi-select__option-label`)}), (label) => label.textContent)`,
		)).toEqual(["Books", "Sci-Fi"]);
		await clickWhenStill(obsidian, `${modal} .qa-searchable-multi-select__option input`);

		// The custom-value field suggests a note the property does not link to yet.
		await typeInto(obsidian, `${modal} .qa-multi-custom-input`, "ted ch");
		await expect.poll(() => obsidian.dev.evalJson<string>(
			'document.querySelector(".suggestion-container .suggestion-item")?.textContent ?? ""',
		), POLL_OPTS).toBe("Ted Chiang");
		await pressKey(obsidian, "Enter");
		await expect.poll(() => obsidian.dev.evalJson<string>(
			`document.querySelector(${jsLiteral(`${modal} .qa-multi-custom-input`)}).value`,
		), POLL_OPTS).toBe("Ted Chiang");
		await pressKey(obsidian, "Enter");
		await expect.poll(() => obsidian.dev.evalJson<number>(
			`document.querySelectorAll(${jsLiteral(`${modal} .qa-searchable-multi-select__option`)}).length`,
		), POLL_OPTS).toBe(3);
		await clickWhenStill(obsidian, `${modal} .qa-multi-actions button.mod-cta`);

		await expectNote(note, '---\ncategories:\n  - "[[Books]]"\n  - "[[Ted Chiang]]"\n---\n');
	});
});

describe("FIELD |text", () => {
	it("lists and writes each link as the text it shows", async () => {
		const { obsidian } = getContext();
		const note = await runTemplate("text pick", "author: {{FIELD:author|SCOPE|text}}\n");
		await waitForElement(obsidian, ".prompt input");

		await expect.poll(() => obsidian.dev.evalJson<string[]>(
			'Array.from(document.querySelectorAll(".prompt .suggestion-item"), (row) => row.textContent)',
		), POLL_OPTS).toEqual(["Chiang, T.", "Nobody Yet", "TC", "Ted Chiang"]);

		await typeInto(obsidian, ".prompt input", "chiang, t");
		await expect.poll(() => obsidian.dev.evalJson<string>(
			'document.querySelector(".prompt .suggestion-item")?.textContent ?? ""',
		), POLL_OPTS).toBe("Chiang, T.");
		await pressKey(obsidian, "Enter");

		await expectNote(note, "author: Chiang, T.\n");
	});
});
