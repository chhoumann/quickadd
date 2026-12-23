import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTemplateChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { POLL_OPTS, closeOpenPrompts, expectNoPrompt, jsLiteral, pressKey, typeInto, waitForElement } from "./uiHelpers";

// The one-page form previews the file name with the answers typed so far. The
// preview and the run format the name through one pipeline, so the row must
// read exactly what the run then creates.
const getContext = createQuickAddE2EHarness("one-page-file-name-preview");

type QuickAddData = {
	choices: IChoice[];
	onePageInputEnabled: boolean;
};

beforeEach(() => closeOpenPrompts(getContext().obsidian));
afterEach(() => closeOpenPrompts(getContext().obsidian));

function formField(id: string): string {
	return `.onePageInputModal [aria-labelledby=${JSON.stringify(`qa-onepage-label-${id}`)}]`;
}

async function previewRow() {
	return getContext().obsidian.dev.evalJson<{ label: string; text: string } | null>(`(() => {
		const row = document.querySelector(".onePageInputModal .qa-onepage-preview-row");
		if (!row) return null;
		return {
			label: row.querySelector(".qa-preview-key")?.textContent ?? "",
			text: row.querySelector(".qa-preview-val")?.textContent ?? "",
		};
	})()`);
}

describe("one-page form file-name preview", () => {
	it("shows an answer that reads like a token as typed, which is the name the run creates", async () => {
		const { obsidian, plugin, sandbox } = getContext();
		const folder = sandbox.path("named");
		const template = createTemplateChoice("Name from an answer");
		template.command = true;
		template.onePageInput = "always";
		template.templatePath = await seedVaultFile(obsidian, sandbox, "named/template.md", "Body\n");
		template.fileNameFormat = { enabled: true, format: "{{VALUE:title}}" };
		template.folder = { ...template.folder, enabled: true, folders: [folder] };
		template.openFile = false;
		await plugin.data<QuickAddData>().patch((data) => {
			data.onePageInputEnabled = true;
			data.choices.push(template);
		});
		await plugin.reload({ waitUntilReady: true });

		await obsidian.exec("command", { id: `quickadd:choice:${template.id}` });
		await waitForElement(obsidian, formField("title"));
		const answer = "{{FOLDER}} plan";
		await typeInto(obsidian, formField("title"), answer);
		await expect.poll(previewRow, POLL_OPTS).toEqual({ label: "File name:", text: answer });

		await pressKey(obsidian, "Enter", true);
		await expectNoPrompt(obsidian);
		await expect.poll(
			() => obsidian.dev.evalJson<boolean>(
				`Boolean(app.vault.getAbstractFileByPath(${jsLiteral(`${folder}/${answer}.md`)}))`,
			),
			POLL_OPTS,
		).toBe(true);
	});
});
