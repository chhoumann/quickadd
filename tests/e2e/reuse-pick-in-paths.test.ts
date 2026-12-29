import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type ITemplateChoice from "../../src/types/choices/ITemplateChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createTemplateChoice } from "../../src/types/choices/createChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { POLL_OPTS, closeOpenPrompts, expectNoPrompt, pressKey, typeInto, waitForElement } from "./uiHelpers";

// #2301: a pick named with |name: is reused in the folder and inside a later
// placeholder. A link pick (`[[Dune]]`) is written there as the note's name.
const getContext = createQuickAddE2EHarness("reuse-pick-in-paths");

type QuickAddData = {
	choices: IChoice[];
	onePageInputEnabled: boolean;
};

beforeEach(() => closeOpenPrompts(getContext().obsidian));
afterEach(() => closeOpenPrompts(getContext().obsidian));

/** Two works, each with its own characters, and fragments whose `fiction-work` property links the work. */
async function seedWorks() {
	const { obsidian, sandbox } = getContext();
	for (const work of ["Dune", "Emma"]) {
		await seedVaultFile(obsidian, sandbox, `Fiction/${work}/${work}.md`, `# ${work}\n`);
		await seedVaultFile(obsidian, sandbox, `Fiction/${work}/Fragments/Old.md`, `---\nfiction-work: "[[${work}]]"\n---\n`);
	}
	await seedVaultFile(obsidian, sandbox, "Fiction/Dune/Characters/Paul.md", "");
	await seedVaultFile(obsidian, sandbox, "Fiction/Emma/Characters/Harriet.md", "");
}

async function fragmentChoice(name: string, folder: string, body: string): Promise<ITemplateChoice> {
	const { obsidian, sandbox } = getContext();
	const template = createTemplateChoice(name);
	template.command = true;
	template.templatePath = await seedVaultFile(obsidian, sandbox, `${name}.template.md`, body);
	template.fileNameFormat = { enabled: true, format: "{{VALUE:scene}}" };
	template.folder = { ...template.folder, enabled: true, folders: [folder] };
	return template;
}

async function install(choice: IChoice, onePage: boolean) {
	const { plugin } = getContext();
	await plugin.data<QuickAddData>().patch((data) => {
		data.onePageInputEnabled = onePage;
		data.choices.push(choice);
	});
	await plugin.reload({ waitUntilReady: true });
}

const firstSuggestion = () => getContext().obsidian.dev.evalJson<string>(
	'document.querySelector(".suggestion-container .suggestion-item, .prompt .suggestion-item")?.textContent ?? ""',
);

async function pick(selector: string, typed: string, expected: string) {
	const { obsidian } = getContext();
	await waitForElement(obsidian, selector);
	await typeInto(obsidian, selector, typed);
	await expect.poll(firstSuggestion, POLL_OPTS).toBe(expected);
	await pressKey(obsidian, "Enter");
}

/** Answers the text prompt titled `title`, once it has replaced the previous prompt. */
async function answer(title: string, text: string) {
	const { obsidian } = getContext();
	await expect.poll(() => obsidian.dev.evalJson<string>(
		'document.querySelector(".modal-container .modal-title")?.textContent ?? ""',
	), POLL_OPTS).toBe(title);
	await typeInto(obsidian, ".modal-container input", text);
	await pressKey(obsidian, "Enter");
}

async function expectNote(path: string, content: string) {
	const { sandbox } = getContext();
	await expect.poll(() => sandbox.read(path).catch(() => ""), POLL_OPTS).toBe(content);
}

describe("reuse a named pick in paths (#2301)", () => {
	it("files the note under the picked work's name and offers that work's characters", async () => {
		const { obsidian, sandbox } = getContext();
		await seedWorks();
		const choice = await fragmentChoice(
			"fragment one by one",
			sandbox.path("Fiction/{{FIELD:fiction-work|name:work}}/Fragments"),
			`---\nfiction-work: "{{VALUE:work}}"\ncharacter: "{{FILE:${sandbox.path("Fiction/{{VALUE:work}}/Characters")}|link}}"\n---\n`,
		);
		await install(choice, false);

		await obsidian.exec("command", { id: `quickadd:choice:${choice.id}` });

		await pick(".prompt input", "Dun", "[[Dune]]");
		await answer("scene", "Arrival");
		await pick(".prompt input", "Pau", "Paul");
		await expectNote("Fiction/Dune/Fragments/Arrival.md", '---\nfiction-work: "[[Dune]]"\ncharacter: "[[Paul]]"\n---\n');
		await expectNoPrompt(obsidian);
	});

	it("asks for the work and for a character of that work in the one-page form", async () => {
		const { obsidian, sandbox } = getContext();
		await seedWorks();
		const choice = await fragmentChoice(
			"fragment one page",
			sandbox.path("Fiction/{{VALUE:work}}/Fragments"),
			`---\nfiction-work: "{{FIELD:fiction-work|name:work}}"\ncharacter: "{{FILE:${sandbox.path("Fiction/{{VALUE:work}}/Characters")}|link}}"\n---\n`,
		);
		await install(choice, true);

		await obsidian.exec("command", { id: `quickadd:choice:${choice.id}` });

		const field = (index: number) => `.onePageInputModal .setting-item[data-field="${index}"] input:not(:disabled)`;
		await waitForElement(obsidian, ".onePageInputModal");
		// A FILE without a label is named by its folder, which the work decides.
		expect(await obsidian.dev.evalJson<string[]>(
			`Array.from(document.querySelectorAll(".onePageInputModal .setting-item"), (row, index) => {
				row.dataset.field = index;
				return row.querySelector(".setting-item-name").textContent;
			})`,
		)).toEqual(["fiction-work", "scene", `File from ${sandbox.path("Fiction/…/Characters")} (link)`]);
		await pick(field(0), "Emm", "[[Emma]]");
		await typeInto(obsidian, field(1), "Ball");
		await waitForElement(obsidian, field(2));
		await typeInto(obsidian, field(2), "Har");
		await expect.poll(() => obsidian.dev.evalJson<string>(
			'document.querySelector(".suggestion-container .qa-onepage-file-suggestion__label")?.textContent ?? ""',
		), POLL_OPTS).toBe("Harriet");
		await pressKey(obsidian, "Enter");
		await pressKey(obsidian, "Enter", true);

		await expectNote("Fiction/Emma/Fragments/Ball.md", '---\nfiction-work: "[[Emma]]"\ncharacter: "[[Harriet]]"\n---\n');
		await expectNoPrompt(obsidian);
	});
});
