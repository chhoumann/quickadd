import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createCaptureChoice,
	createMacroChoice,
	createMultiChoice,
	createTemplateChoice,
} from "../../src/types/choices/createChoice";
import type ICaptureChoice from "../../src/types/choices/ICaptureChoice";
import type IChoice from "../../src/types/choices/IChoice";
import {
	createNestedChoiceCommand,
	createObsidianCommand,
	createUserScript,
} from "../../src/types/macros/createCommand";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { closeOpenPrompts, insertText, POLL_OPTS, pressKey, waitForElement } from "./uiHelpers";

// One plain run of each choice type, checked against the exact files it leaves.
const getContext = createQuickAddE2EHarness("everyday-choices");

beforeEach(() => closeOpenPrompts(getContext().obsidian));
afterEach(async () => {
	const { obsidian } = getContext();
	await closeOpenPrompts(obsidian);
	expect((await obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
});

async function install(...choices: IChoice[]) {
	const { obsidian, plugin } = getContext();
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = choices;
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.exec("dev:errors", { clear: true });
}

async function run(choice: IChoice, values: Record<string, string> = {}) {
	const result = await getContext().obsidian.execJson<{ ok: boolean; effect: string; file?: string; error?: string }>(
		"quickadd:run",
		{ id: choice.id, verify: true, ...values },
	);
	expect(result).toMatchObject({ ok: true });
	return result;
}

const today = () => getContext().obsidian.dev.evalJson<string>('moment().format("YYYY-MM-DD")');

/** Answers the prompt that is open: types into its focused input and submits. */
async function answer(text: string) {
	const { obsidian } = getContext();
	await expect.poll(() => obsidian.dev.evalJson<boolean>(
		'Boolean(document.activeElement?.closest(".modal, .prompt"))',
	), POLL_OPTS).toBe(true);
	await insertText(obsidian, text);
	await pressKey(obsidian, "Enter");
}

it("creates a note from a template", async () => {
	const { obsidian, sandbox } = getContext();
	const template = createTemplateChoice("New meeting");
	template.templatePath = await seedVaultFile(obsidian, sandbox, "Templates/Meeting.md",
		"---\nowner: {{VALUE:owner}}\ncreated: {{DATE}}\n---\n# {{VALUE:topic}}\n\nFiled as {{title}} in {{FOLDER}}.\n");
	template.fileNameFormat = { enabled: true, format: "{{DATE:YYYY}}/{{DATE}} {{VALUE:topic}}" };
	template.folder = { ...template.folder, enabled: true, folders: [sandbox.path("Meetings")] };
	await install(template);

	const day = await today();
	const path = `Meetings/${day.slice(0, 4)}/${day} Budget.md`;
	expect(await run(template, { "value-topic": "Budget", "value-owner": "Ann" }))
		.toMatchObject({ effect: "created", file: sandbox.path(path) });
	expect(await sandbox.read(path)).toBe(
		`---\nowner: Ann\ncreated: ${day}\n---\n# Budget\n\nFiled as ${day} Budget in ${sandbox.path(`Meetings/${day.slice(0, 4)}`)}.\n`,
	);
});

describe("capturing", () => {
	const NOTE = "---\ntags: log\n---\n# Log\n\n## Today\n- woke up\n\n## Later\n";
	const captureTo = (path: string, configure: (choice: ICaptureChoice) => void) => {
		const capture = createCaptureChoice("Log");
		capture.captureTo = path;
		capture.format = { enabled: true, format: "- {{VALUE}} on {{DATE}}\n" };
		configure(capture);
		return capture;
	};

	it.each([
		["at the top", () => {}, "---\ntags: log\n---\n- tea on DAY\n# Log\n\n## Today\n- woke up\n\n## Later\n"],
		["at the bottom", (choice: ICaptureChoice) => { choice.prepend = true; }, `${NOTE}- tea on DAY\n`],
		["under a heading", (choice: ICaptureChoice) => {
			choice.insertAfter = { ...choice.insertAfter, enabled: true, after: "## Today", insertAtEnd: false };
		}, NOTE.replace("## Today\n", "## Today\n- tea on DAY\n")],
		["at the end of a section", (choice: ICaptureChoice) => {
			choice.insertAfter = { ...choice.insertAfter, enabled: true, after: "## Today", insertAtEnd: true };
		}, NOTE.replace("- woke up\n", "- woke up\n- tea on DAY\n")],
	])("writes %s of a named note", async (_where, configure, expected) => {
		const { obsidian, sandbox } = getContext();
		const capture = captureTo(await seedVaultFile(obsidian, sandbox, "Log.md", NOTE), configure);
		await install(capture);

		expect(await run(capture, { "value-value": "tea" })).toMatchObject({ effect: "changed" });
		expect(await sandbox.read("Log.md")).toBe(expected.replace("DAY", await today()));
	});

	it("writes to the active note", async () => {
		const { obsidian, sandbox } = getContext();
		const note = await seedVaultFile(obsidian, sandbox, "Active.md", NOTE);
		const capture = captureTo("", (choice) => {
			choice.captureToActiveFile = true;
			choice.activeFileWritePosition = "bottom";
		});
		await install(capture);
		await obsidian.dev.evalJsonAsync(
			`app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(${JSON.stringify(note)})).then(() => true)`,
		);

		await run(capture, { "value-value": "tea" });
		expect(await sandbox.read("Active.md")).toBe(`${NOTE}- tea on ${await today()}\n`);
	});
});

it("runs a macro of a script, an Obsidian command and a capture", async () => {
	const { obsidian, sandbox } = getContext();
	const script = await seedVaultFile(obsidian, sandbox, "Scripts/book.js", `module.exports = async ({ app, quickAddApi, variables }) => {
	variables.title = await quickAddApi.inputPrompt("Book title");
	variables.status = await quickAddApi.suggester((status) => status.toUpperCase(), ["reading", "finished"]);
	const heading = await quickAddApi.format("# {{VALUE:title}} ({{VALUE:status}})", variables, false);
	await app.vault.create(${JSON.stringify(sandbox.path("Dune.md"))}, heading + "\\n");
};\n`);
	const log = createCaptureChoice("Log book");
	log.captureTo = await seedVaultFile(obsidian, sandbox, "Books.md", "# Books\n");
	log.prepend = true;
	log.format = { enabled: true, format: "- [[{{VALUE:title}}]] is {{VALUE:status}}\n" };
	const macro = createMacroChoice("Add book");
	macro.command = true;
	macro.macro.commands = [
		createUserScript("book", script),
		createObsidianCommand("Toggle left sidebar", "app:toggle-left-sidebar"),
		createNestedChoiceCommand(log),
	];
	await install(macro);
	const sidebarCollapsed = () => obsidian.dev.evalJson<boolean>("app.workspace.leftSplit.collapsed");
	const collapsedBefore = await sidebarCollapsed();

	try {
		await obsidian.dev.evalJson(`app.commands.executeCommandById("quickadd:choice:${macro.id}")`);
		await answer("Dune");
		await waitForElement(obsidian, ".prompt .suggestion-item");
		await answer("FIN");

		await expect.poll(() => sandbox.read("Books.md"), POLL_OPTS).toBe("# Books\n- [[Dune]] is finished\n");
		expect(await sandbox.read("Dune.md")).toBe("# Dune (finished)\n");
		expect(await sidebarCollapsed()).toBe(!collapsedBefore);
	} finally {
		if ((await sidebarCollapsed()) !== collapsedBefore) {
			await obsidian.dev.evalJson('app.commands.executeCommandById("app:toggle-left-sidebar")');
		}
	}
});

it("runs a choice picked from nested folders, and registers only the commands asked for", async () => {
	const { obsidian, sandbox } = getContext();
	const inbox = await seedVaultFile(obsidian, sandbox, "Inbox.md", "");
	const idea = createCaptureChoice("Idea");
	idea.captureTo = inbox;
	idea.format = { enabled: true, format: "idea: {{VALUE}}" };
	const quote = createCaptureChoice("Quote");
	quote.captureTo = inbox;
	quote.command = true;
	const writing = createMultiChoice("Writing", [idea, quote]);
	const capture = createMultiChoice("Capture", [writing]);
	capture.command = true;
	await install(capture);

	expect(await obsidian.dev.evalJson<string[]>(
		'Object.values(app.commands.commands).filter(({ id }) => id.startsWith("quickadd:choice:")).map(({ id, name }) => `${id} ${name}`).sort()',
	)).toEqual([`quickadd:choice:${capture.id} QuickAdd: Capture`, `quickadd:choice:${quote.id} QuickAdd: Quote`].sort());

	await obsidian.dev.evalJson(`app.commands.executeCommandById("quickadd:choice:${capture.id}")`);
	for (const step of ["Writing", "Idea"]) {
		await expect.poll(() => obsidian.dev.evalJson<string[]>(
			'[...document.querySelectorAll(".prompt .suggestion-item .quickadd-choice-name, .prompt .suggestion-item")].map((row) => row.textContent)',
		), POLL_OPTS).toEqual(expect.arrayContaining([expect.stringContaining(step)]));
		await answer(step);
	}
	await answer("a talking cat");
	await expect.poll(() => sandbox.read("Inbox.md"), POLL_OPTS).toBe("idea: a talking cat");
});
