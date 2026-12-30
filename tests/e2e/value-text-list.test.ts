import { afterEach, describe, expect, it } from "vitest";
import { createTemplateChoice } from "../../src/types/choices/createChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { clickWhenStill, closeOpenPrompts, expectNoPrompt, insertText, jsLiteral, POLL_OPTS, pressKey, waitForElement } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("value-text-list");

afterEach(async () => {
	await closeOpenPrompts(getContext().obsidian);
});

const read = <T>(code: string) => getContext().obsidian.dev.evalJson<T>(code);
const chips = () => read<string[]>('Array.from(document.querySelectorAll(".qa-chip-input__chip-label"), (el) => el.textContent)');
const boxText = () => read<string>('document.querySelector(".qa-chip-input__input").value');
const boxHasFocus = () => read<boolean>('document.activeElement === document.querySelector(".qa-chip-input__input")');

/** Runs a Template whose content is `body`, and returns the path of the note it creates. */
async function run(name: string, body: string, onePageInput: "always" | "never"): Promise<string> {
	const { obsidian, plugin, sandbox } = getContext();
	const choice = createTemplateChoice(name);
	choice.templatePath = await seedVaultFile(obsidian, sandbox, `Templates/${name}.md`, body);
	choice.fileNameFormat = { enabled: true, format: name };
	choice.folder = { ...choice.folder, enabled: true, folders: [sandbox.path("out")] };
	choice.onePageInput = onePageInput;
	await plugin.data<{ choices: unknown[] }>().patch((data) => {
		data.choices = [choice];
	});
	await plugin.reload({ waitUntilReady: true });
	await read(`(() => { app.plugins.plugins.quickadd.api.executeChoice(${jsLiteral(name)}).catch(() => {}); return true; })()`);
	await waitForElement(obsidian, ".qa-chip-input__input");
	await expect.poll(boxHasFocus, POLL_OPTS).toBe(true);
	return `out/${name}.md`;
}

async function enter(text: string, expected: string[]) {
	const { obsidian } = getContext();
	await insertText(obsidian, text);
	await pressKey(obsidian, "Enter");
	await expect.poll(chips, POLL_OPTS).toEqual(expected);
	expect(await boxText()).toBe("");
}

async function expectNote(path: string, text: string) {
	const { sandbox } = getContext();
	await expect.poll(() => sandbox.read(path).catch(() => ""), POLL_OPTS).toBe(text);
}

describe("{{VALUE:<name>|multi}}", () => {
	it.each([
		{ prompt: "the one-page form", name: "one-page", onePageInput: "always" as const, modal: ".onePageInputModal", submit: ".onePageInputModal .qa-prompt-actions-primary .mod-cta" },
		{ prompt: "a prompt of its own", name: "standalone", onePageInput: "never" as const, modal: ".qaInputPrompt", submit: ".qaInputPrompt .qa-prompt-actions-primary .mod-cta" },
	])("writes the values typed into $prompt as a YAML list", async ({ name, onePageInput, modal, submit }) => {
		const { obsidian } = getContext();
		const note = await run(name, "---\naliases: {{VALUE:aliases|multi}}\n---\nbody\n", onePageInput);
		await waitForElement(obsidian, modal);
		// The row of chips takes no room until it has one.
		expect(await read<number>(`(() => {
			const top = (selector) => document.querySelector(selector).getBoundingClientRect().top;
			return top(".qa-chip-input__input") - top(".qa-chip-input");
		})()`)).toBe(0);

		await enter("Doe, Jane", ["Doe, Jane"]);
		await enter("Mistake", ["Doe, Jane", "Mistake"]);
		await enter("Second alias", ["Doe, Jane", "Mistake", "Second alias"]);
		await enter("Slip", ["Doe, Jane", "Mistake", "Second alias", "Slip"]);
		await pressKey(obsidian, "Backspace");
		await expect.poll(chips, POLL_OPTS).toEqual(["Doe, Jane", "Mistake", "Second alias"]);
		await clickWhenStill(obsidian, 'button[aria-label="Remove Mistake"]');
		await expect.poll(chips, POLL_OPTS).toEqual(["Doe, Jane", "Second alias"]);
		expect(await boxHasFocus()).toBe(true);

		await clickWhenStill(obsidian, submit);
		await expectNote(note, "---\naliases:\n  - Doe, Jane\n  - Second alias\n---\nbody\n");
		await expectNoPrompt(obsidian);
	});

	it("submits a prompt of its own with Enter in the empty box", async () => {
		const { obsidian } = getContext();
		const note = await run("enter", "---\naliases: {{VALUE:aliases|multi|default:JD}}\n---\n", "never");
		expect(await chips()).toEqual(["JD"]);
		await enter("Doe, Jane", ["JD", "Doe, Jane"]);
		await pressKey(obsidian, "Enter");
		await expectNote(note, "---\naliases:\n  - JD\n  - Doe, Jane\n---\n");
	});

	it.each(["always", "never"] as const)("completes a [[ link with Enter before it adds the entry (one-page form: %s)", async (onePageInput) => {
		const { obsidian, sandbox } = getContext();
		await seedVaultFile(obsidian, sandbox, "Quillfeather.md", "");
		const note = await run(`link-${onePageInput}`, "---\nrelated: {{VALUE:related|multi}}\n---\n", onePageInput);

		await insertText(obsidian, "[[Quillf");
		await waitForElement(obsidian, ".suggestion-container .suggestion-item");
		await pressKey(obsidian, "Enter");
		await expect.poll(boxText, POLL_OPTS).toBe("[[Quillfeather]]");
		expect(await chips()).toEqual([]);

		await pressKey(obsidian, "Enter");
		await expect.poll(chips, POLL_OPTS).toEqual(["[[Quillfeather]]"]);
		await pressKey(obsidian, "Enter", true);
		await expectNote(note, '---\nrelated:\n  - "[[Quillfeather]]"\n---\n');
	});
});
