import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type IChoice from "../../src/types/choices/IChoice";
import { createTemplateChoice } from "../../src/types/choices/createChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { closeOpenPrompts, expectNoPrompt, insertText, jsLiteral, POLL_OPTS, pressKey, setVaultConfig, waitForElement } from "./uiHelpers";

// #2394: a link picked in the one-page form decides which files a FILE picker in
// the same form offers, and every answer is given in that one form.
const getContext = createQuickAddE2EHarness("one-page-live-pickers");

const FORM = ".onePageInputModal";

beforeEach(() => closeOpenPrompts(getContext().obsidian));
afterEach(() => closeOpenPrompts(getContext().obsidian));

/** Two works with characters of their own, and a scene of each that links to its work. */
async function openSceneForm(name: string, body: string): Promise<string> {
	const { obsidian, plugin, sandbox } = getContext();
	const fiction = sandbox.path("Writing/Fiction");
	const characters = { Dune: ["Jessica", "Paul"], Emma: ["Harriet", "Knightley"] };
	for (const [work, names] of Object.entries(characters)) {
		await seedVaultFile(obsidian, sandbox, `Works/${work}.md`, `# ${work}\n`);
		await seedVaultFile(obsidian, sandbox, `Writing/Fiction/${work}/Scenes/Opening.md`, `---\nwork: "[[${work}]]"\n---\n`);
		for (const character of names) await seedVaultFile(obsidian, sandbox, `Writing/Fiction/${work}/Characters/${character}.md`, "");
	}
	// Obsidian reads properties from its metadata cache, which trails the vault.
	await expect.poll(() => obsidian.dev.evalJson<number>(
		`app.vault.getMarkdownFiles().filter((file) => file.basename === "Opening" && file.path.startsWith(${jsLiteral(fiction)}) && app.metadataCache.getFileCache(file)?.frontmatter?.work).length`,
	), POLL_OPTS).toBe(2);

	const template = createTemplateChoice(name);
	template.command = true;
	template.onePageInput = "always";
	template.templatePath = await seedVaultFile(obsidian, sandbox, `${name}.template.md`, body.replaceAll("FICTION", fiction));
	template.fileNameFormat = { enabled: true, format: name };
	template.folder = { ...template.folder, enabled: true, folders: [`${fiction}/{{VALUE:work}}/Scenes`] };
	await plugin.data<{ choices: IChoice[] }>().patch((data) => { data.choices.push(template); });
	await plugin.reload({ waitUntilReady: true });
	// Every dialog the run opens from here on.
	await obsidian.dev.evalJson(`(() => {
		window.qaDialogs = [];
		window.qaDialogObserver?.disconnect();
		window.qaDialogObserver = new MutationObserver((changes) => {
			for (const node of changes.flatMap((change) => [...change.addedNodes])) {
				if (node instanceof HTMLElement && node.matches(".modal-container")) window.qaDialogs.push(node.className);
			}
		});
		window.qaDialogObserver.observe(document.body, { childList: true, subtree: true });
		return true;
	})()`);
	await obsidian.exec("command", { id: `quickadd:choice:${template.id}` });
	await waitForElement(obsidian, FORM);
	return `Writing/Fiction/Emma/Scenes/${name}.md`;
}

/** The form's fields: each label with its picks, and what its input says. */
const shown = () => getContext().obsidian.dev.evalJson<Array<{ label: string; picks: string[]; input: string; waits: boolean }>>(
	`[...document.querySelectorAll(${jsLiteral(`${FORM} .setting-item`)})].map((field) => {
		const input = field.querySelector("input");
		return {
			label: field.querySelector(".setting-item-name").textContent,
			picks: [...field.querySelectorAll(".qa-onepage-file-picker__chip-label")].map((chip) => chip.textContent),
			input: input.value || input.placeholder,
			waits: input.disabled,
		};
	})`,
);

async function focusField(label: string) {
	const { obsidian } = getContext();
	expect(await obsidian.dev.evalJson<boolean>(`(() => {
		const field = [...document.querySelectorAll(${jsLiteral(`${FORM} .setting-item`)})]
			.find((item) => item.querySelector(".setting-item-name").textContent === ${jsLiteral(label)});
		field.querySelector("input").focus();
		return document.activeElement === field.querySelector("input");
	})()`), label).toBe(true);
}

const offered = () => getContext().obsidian.dev.evalJson<string[]>(
	`[...document.querySelectorAll(".suggestion-container .suggestion-item")].map((row) =>
		(row.querySelector(".qa-onepage-file-suggestion__label") ?? row).textContent)`,
);

async function pick(label: string, typed: string, expected: string) {
	const { obsidian } = getContext();
	await focusField(label);
	await insertText(obsidian, typed);
	await expect.poll(async () => (await offered())[0], POLL_OPTS).toBe(expected);
	await pressKey(obsidian, "Enter");
	await expect.poll(async () => (await shown()).find((field) => field.label === label)?.picks, POLL_OPTS).toContain(expected);
}

async function expectNote(path: string, content: string) {
	const { obsidian, sandbox } = getContext();
	await expectNoPrompt(obsidian);
	await expect.poll(() => sandbox.read(path).catch(() => ""), POLL_OPTS).toBe(content);
	expect(await obsidian.dev.evalJson<string[]>("window.qaDialogs")).toHaveLength(1);
}

describe("a FILE picker that depends on a link picked in the same form (#2394)", () => {
	it("follows the picked work, drops the other work's characters, and asks for everything at once", async () => {
		const { obsidian } = getContext();
		const note = await openSceneForm("Follow", [
			"---",
			'work: "{{FIELD:work|name:work|link}}"',
			'description: "{{VALUE:Description}}"',
			"pov: {{FILE:FICTION/{{VALUE:work}}/Characters|label:pov|multi|link}}",
			"---",
			"",
		].join("\n"));
		expect(await shown()).toEqual([
			{ label: "work", picks: [], input: "Search notes...", waits: false },
			{ label: "Description", picks: [], input: "", waits: false },
			{ label: "pov", picks: [], input: "Fill in “work” first", waits: true },
		]);
		// A picker without picks lines up like a text field.
		const [work, description, pov] = await obsidian.dev.evalJson<number[]>(
			`[...document.querySelectorAll(${jsLiteral(`${FORM} .setting-item`)})].map((field) =>
				field.querySelector("input").getBoundingClientRect().top - field.getBoundingClientRect().top)`,
		);
		expect([work, pov]).toEqual([description, description]);

		await pick("work", "Dun", "Dune");
		await focusField("pov");
		await expect.poll(async () => (await offered()).sort(), POLL_OPTS).toEqual(["Jessica", "Paul"]);
		await pick("pov", "Pau", "Paul");
		expect((await shown())[2]).toEqual({ label: "pov", picks: ["Paul"], input: "Search and add files...", waits: false });

		await pick("work", "Emm", "Emma");
		expect((await shown()).map(({ picks }) => picks)).toEqual([["Emma"], [], []]);
		await focusField("pov");
		await expect.poll(async () => (await offered()).sort(), POLL_OPTS).toEqual(["Harriet", "Knightley"]);
		await pick("pov", "Har", "Harriet");
		await focusField("Description");
		await insertText(obsidian, "A ball at Highbury");
		await pressKey(obsidian, "Enter", true);

		await expectNote(note, '---\nwork: "[[Emma]]"\ndescription: A ball at Highbury\npov:\n  - "[[Harriet]]"\n---\n');
	});

	it("is submitted together with a typed list, also with text left in its box", async () => {
		const { obsidian } = getContext();
		const note = await openSceneForm("Typed", [
			"---",
			'work: "{{FIELD:work|name:work|link}}"',
			"aliases: {{VALUE:aliases|multi}}",
			"pov: {{FILE:FICTION/{{VALUE:work}}/Characters|label:pov|multi|link}}",
			"---",
			"",
		].join("\n"));
		const entries = () => obsidian.dev.evalJson<string[]>(
			`[...document.querySelectorAll(${jsLiteral(`${FORM} .qa-chip-input__chip-label`)})].map((chip) => chip.textContent)`,
		);
		await focusField("aliases");
		await insertText(obsidian, "Doe, Jane");
		await pressKey(obsidian, "Enter");
		await expect.poll(entries, POLL_OPTS).toEqual(["Doe, Jane"]);
		await pick("work", "Dun", "Dune");
		await pick("pov", "Pau", "Paul");
		await pick("work", "Emm", "Emma");
		await pick("pov", "Har", "Harriet");
		expect(await entries()).toEqual(["Doe, Jane"]);

		await focusField("aliases");
		await insertText(obsidian, "JD");
		await pressKey(obsidian, "Enter", true);

		await expectNote(note, '---\nwork: "[[Emma]]"\naliases:\n  - Doe, Jane\n  - JD\npov:\n  - "[[Harriet]]"\n---\n');
	});

	it("links from the new note when the vault writes relative Markdown links", async () => {
		const { obsidian } = getContext();
		const configured = await obsidian.dev.evalJson<unknown[]>('[app.vault.getConfig("useMarkdownLinks"), app.vault.getConfig("newLinkFormat")]');
		const configure = (markdown: unknown, format: unknown) =>
			obsidian.dev.evalJson(`(() => { ${setVaultConfig("useMarkdownLinks", markdown)}; ${setVaultConfig("newLinkFormat", format)}; return true; })()`);
		try {
			await configure(true, "relative");
			const note = await openSceneForm("Relative", "{{FIELD:work|name:work|link}}\n{{FILE:FICTION/{{VALUE:work}}/Characters|label:pov|link}}\n");
			await pick("work", "Emm", "Emma");
			await pick("pov", "Har", "Harriet");
			await pressKey(obsidian, "Enter", true);

			await expectNote(note, "[Emma](../../../../Works/Emma.md)\n[Harriet](../Characters/Harriet.md)\n");
		} finally {
			await configure(configured[0], configured[1]);
		}
	});
});
