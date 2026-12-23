import { afterEach, describe, expect, it } from "vitest";
import { createTemplateChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { POLL_OPTS } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("append-link-sidebar-focus");

describe("Append link while a sidebar pane has focus (#2291)", () => {
	afterEach(async () => {
		const { obsidian, sandbox } = getContext();
		await obsidian.dev.evalJsonAsync(`(async () => {
			for (const leaf of app.workspace.getLeavesOfType("markdown")) {
				if (leaf.view.file?.path.startsWith(${JSON.stringify(sandbox.path(""))})) leaf.detach();
			}
			return true;
		})()`);
	});

	it("inserts the link at the cursor of the note the user last worked in", async () => {
		const { obsidian, sandbox, plugin } = getContext();
		const choice = createTemplateChoice("Append link from sidebar");
		choice.onePageInput = "never";
		choice.templatePath = await seedVaultFile(obsidian, sandbox, "template.md", "body\n");
		const created = sandbox.path("created.md");
		choice.fileNameFormat = { enabled: true, format: created.slice(0, -3) };
		choice.appendLink = { enabled: true, placement: "replaceSelection", requireActiveFile: true };
		choice.openFile = false;
		const host = await seedVaultFile(obsidian, sandbox, "host.md", "line one\n\n");
		await plugin.data<{ choices: IChoice[] }>().patch(data => { data.choices.push(choice); });
		await plugin.reload({ waitUntilReady: true });

		const focus = await obsidian.dev.evalJsonAsync<{ activeFile: string; activeView: string }>(`(async () => {
			const leaf = app.workspace.getLeaf(false);
			await leaf.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(host)}), { state: { mode: "source" } });
			app.workspace.setActiveLeaf(leaf, { focus: true });
			leaf.view.editor.setCursor({ line: 1, ch: 0 });
			let sidebar = null;
			app.workspace.iterateAllLeaves(candidate => {
				if (!sidebar && candidate.getRoot() !== app.workspace.rootSplit) sidebar = candidate;
			});
			await app.workspace.revealLeaf(sidebar);
			app.workspace.setActiveLeaf(sidebar, { focus: true });
			return {
				activeFile: app.workspace.getActiveFile()?.path ?? "",
				activeView: app.workspace.activeLeaf?.view.getViewType() ?? "",
			};
		})()`);
		// The precondition the bug needs: Obsidian still names the note as the
		// active file, but the focused pane is not its Markdown view.
		expect(focus.activeFile).toBe(host);
		expect(focus.activeView).not.toBe("markdown");

		const result = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true });
		expect(result).toMatchObject({ ok: true, verified: true });

		await expect.poll(() => obsidian.dev.evalJsonAsync<string>(`(async () => {
			const leaf = app.workspace.getLeavesOfType("markdown")
				.find(candidate => candidate.view.file?.path === ${JSON.stringify(host)});
			return leaf?.view.editor.getValue() ?? "";
		})()`), POLL_OPTS).toBe("line one\n[[created]]\n");
	});
});
