import { POLL_OPTS, waitForElement, typeInto, pressKey, expectNoPrompt } from "./uiHelpers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type ITemplateChoice from "../../src/types/choices/ITemplateChoice";
import { createCaptureChoice, createMacroChoice, createTemplateChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createNestedChoiceCommand } from "../../src/types/macros/createCommand";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";

const getContext = createQuickAddE2EHarness("template-discovery-actions");
const WAIT_OPTS = { timeoutMs: 10_000, intervalMs: 200 };
const INITIAL_CONTENT = "---\nstatus: active\n---\n# Existing note\n";
const VALUE_INPUT = '.qaInputPrompt input[type="text"], .qaInputPrompt textarea';

type QuickAddData = {
	choices: IChoice[];
	onePageInputEnabled: boolean;
};

async function closeOpenPrompts() {
	const { obsidian } = getContext();
	for (let remaining = 10; remaining > 0; remaining--) {
		if (!await obsidian.dev.evalJson<boolean>('Boolean(document.querySelector(".modal-container, .prompt"))')) break;
		await pressKey(obsidian, "Escape");
	}
	await expectNoPrompt(obsidian);
}

beforeEach(closeOpenPrompts);
afterEach(closeOpenPrompts);

function formField(id: string) {
	return `.onePageInputModal [aria-labelledby=${JSON.stringify(`qa-onepage-label-${id}`)}]`;
}

async function seedTemplate(name: string, options: {
	action?: ITemplateChoice["existingNoteAction"];
	body?: string;
	folder?: string;
} = {}) {
	const { obsidian, sandbox } = getContext();
	const noteName = `Existing ${name}`;
	const relativePath = `${name}/original/${noteName}.md`;
	const targetPath = await seedVaultFile(obsidian, sandbox, relativePath, INITIAL_CONTENT);
	const template = createTemplateChoice(`Discover ${name}`);
	template.command = true;
	template.discoverExistingNotesBeforeCreate = true;
	template.existingNoteAction = options.action;
	template.templatePath = await seedVaultFile(
		obsidian, sandbox, `${name}/template.md`, options.body ?? "Owner: {{VALUE:owner}}\n",
	);
	template.fileNameFormat = { enabled: true, format: "{{VALUE}}" };
	template.folder = {
		...template.folder,
		enabled: true,
		folders: [sandbox.path(`${name}/new/${options.folder ?? "{{VALUE:creationFolder}}"}`)],
	};
	template.fileExistsBehavior = { kind: "apply", mode: "overwrite" };
	template.openFile = true;
	return { obsidian, sandbox, template, noteName, relativePath, targetPath, name };
}

async function runChoice(choice: IChoice, onePage: boolean) {
	const { obsidian, plugin } = getContext();
	await plugin.data<QuickAddData>().patch((data) => {
		data.onePageInputEnabled = onePage;
		data.choices.push(choice);
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.exec("command", { id: `quickadd:choice:${choice.id}` });
}

async function chooseExisting(workflow: Awaited<ReturnType<typeof seedTemplate>>, onePage: boolean, verb?: string) {
	const { obsidian, template, noteName, targetPath } = workflow;
	const input = onePage
		? `[aria-label=${JSON.stringify(`Note for ${template.name}`)}]`
		: `input[placeholder=${JSON.stringify(`Search notes or create ${template.name}`)}]`;
	await waitForElement(obsidian, input);
	await typeInto(obsidian, input, noteName);
	if (onePage) {
		await expect.poll(() => obsidian.dev.evalJson<string>(
			'document.querySelector(".qa-onepage-file-suggestion__path")?.textContent ?? ""',
		), POLL_OPTS).toBe(targetPath);
	} else {
		await expect.poll(() => obsidian.dev.evalJson<string>(
			'document.querySelector(".suggestion-item .suggestion-title")?.textContent ?? ""',
		), POLL_OPTS).toContain(verb ? `${verb}: ${noteName}` : noteName);
	}
	await pressKey(obsidian, "Enter");
}

async function notePaths(workflow: Awaited<ReturnType<typeof seedTemplate>>) {
	return workflow.obsidian.dev.evalJson<string[]>(`app.vault.getFiles()
		.filter((file) => file.path.startsWith(${JSON.stringify(`${workflow.sandbox.path(workflow.name)}/`)}))
		.map((file) => file.path).sort()`);
}

describe("Template actions for discovered existing notes", () => {
	it("does not treat a typed internal candidate identifier as a selected note", async () => {
		const workflow = await seedTemplate("typed-candidate-identity", { action: "overwrite", body: "Replacement body\n" });
		await runChoice(workflow.template, false);
		const input = `input[placeholder=${JSON.stringify(`Search notes or create ${workflow.template.name}`)}]`;
		await waitForElement(workflow.obsidian, input);
		await typeInto(workflow.obsidian, input, `@quickadd-existing-note:${workflow.targetPath}`);
		await pressKey(workflow.obsidian, "Enter");
		await expectNoPrompt(workflow.obsidian);
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
	});

	it("opens a selected note when an unused append-link destination is missing", async () => {
		const workflow = await seedTemplate("open-with-missing-link", { action: "open" });
		workflow.template.appendLink = {
			enabled: true,
			placement: "newLine",
			requireActiveFile: false,
			destination: { type: "specifiedFile", path: workflow.sandbox.path("Missing link destination.md") },
		};
		await runChoice(workflow.template, false);
		await chooseExisting(workflow, false);
		await expectNoPrompt(workflow.obsidian);
		await expect.poll(() => workflow.obsidian.dev.evalJson<string>("app.workspace.getActiveFile()?.path ?? ''"), POLL_OPTS).toBe(workflow.targetPath);
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
	});

	it("asks for an Ask-each-time date after the step-by-step picker, only when creating", async () => {
		const workflow = await seedTemplate("date-after-picker", { body: "Date: {{DATE}}\n", folder: "created" });
		workflow.template.dateOrigin = { kind: "ask" };
		await runChoice(workflow.template, false);
		await chooseExisting(workflow, false);
		await expectNoPrompt(workflow.obsidian);
		await expect.poll(() => workflow.obsidian.dev.evalJson<string>("app.workspace.getActiveFile()?.path ?? ''"), POLL_OPTS)
			.toBe(workflow.targetPath);
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);

		await workflow.obsidian.exec("command", { id: `quickadd:choice:${workflow.template.id}` });
		const picker = `input[placeholder=${JSON.stringify(`Search notes or create ${workflow.template.name}`)}]`;
		await waitForElement(workflow.obsidian, picker);
		expect(await workflow.obsidian.dev.evalJson<boolean>('Boolean(document.querySelector(".qaDatePrompt"))')).toBe(false);
		await typeInto(workflow.obsidian, picker, "Dated note");
		await expect.poll(() => workflow.obsidian.dev.evalJson<string>(
			'document.querySelector(".suggestion-item.is-selected .suggestion-title")?.textContent ?? ""',
		), POLL_OPTS).toBe("Create new note: Dated note");
		await pressKey(workflow.obsidian, "Enter");
		await waitForElement(workflow.obsidian, ".qaDatePrompt .qa-vdate-input");
		await typeInto(workflow.obsidian, ".qaDatePrompt .qa-vdate-input", "2026-09-15");
		await pressKey(workflow.obsidian, "Enter");
		const content = await workflow.sandbox.waitForContent(
			`${workflow.name}/new/created/Dated note.md`, (text) => text.includes("Date:"), WAIT_OPTS,
		);
		expect(content).toBe("Date: 2026-09-15\n");
		await expectNoPrompt(workflow.obsidian);
	});

	it("rejects a dynamic template source that resolves to the selected note", async () => {
		const workflow = await seedTemplate("dynamic-source", { action: "appendBottom" });
		workflow.template.templatePath = "{{VALUE:source}}";
		const { plugin } = getContext();
		await plugin.data<QuickAddData>().patch((data) => {
			data.onePageInputEnabled = false;
			data.choices.push(workflow.template);
		});
		await plugin.reload({ waitUntilReady: true });
		const completed = workflow.obsidian.execJson("quickadd:run", {
			id: workflow.template.id, ui: true, verify: true,
			vars: JSON.stringify({ source: workflow.targetPath }),
		});
		await chooseExisting(workflow, false, "Append to");
		const outcome = await completed;
		expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining("template source") });
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
	});

	it("switches a creation dropdown to the existing note's free-text body field", async () => {
		const workflow = await seedTemplate("shared-control", {
			action: "appendBottom", body: "Description: {{VALUE:detail}}\n",
			folder: "{{VALUE:a,b|name:detail}}",
		});
		await runChoice(workflow.template, true);
		await chooseExisting(workflow, true);
		await waitForElement(workflow.obsidian, formField("detail"));
		await typeInto(workflow.obsidian, formField("detail"), "An unrestricted description");
		await workflow.obsidian.dev.evalJson(`document.querySelector('[aria-label="Change note"]').click()`);
		const noteInput = `[aria-label=${JSON.stringify(`Note for ${workflow.template.name}`)}]`;
		await typeInto(workflow.obsidian, noteInput, "New control draft");
		await expect.poll(() => workflow.obsidian.dev.evalJson<string>(
			'document.querySelector(".qa-onepage-file-suggestion__label")?.textContent ?? ""',
		), POLL_OPTS).toBe("Create new note: New control draft");
		await pressKey(workflow.obsidian, "Enter");
		expect(await workflow.obsidian.dev.evalJson<string[]>(
			'Array.from(document.querySelector(".onePageInputModal select").options, option => option.value)',
		)).toEqual(["a", "b"]);
		await workflow.obsidian.dev.evalJson(`document.querySelector('[aria-label="Change note"]').click()`);
		await chooseExisting(workflow, true);
		expect(await workflow.obsidian.dev.evalJson<string>(
			`document.querySelector(${JSON.stringify(formField("detail"))}).value`,
		)).toBe("An unrestricted description");
		await pressKey(workflow.obsidian, "Enter", true);
		const content = await workflow.sandbox.waitForContent(workflow.relativePath,
			(text) => text.includes("Description: An unrestricted description"), WAIT_OPTS);
		expect(content).toBe(`${INITIAL_CONTENT}\nDescription: An unrestricted description\n`);
		await expectNoPrompt(workflow.obsidian);
	});

	it.each([
		{ action: "appendBottom", verb: "Append to", expected: `${INITIAL_CONTENT}\nOwner: Ada\n` },
		{ action: "appendTop", verb: "Insert into", expected: "---\nstatus: active\n---\nOwner: Ada\n\n# Existing note\n" },
		{ action: "overwrite", verb: "Replace", expected: "Owner: Ada\n" },
	] satisfies Array<{ action: ITemplateChoice["existingNoteAction"]; verb: string; expected: string }>)
	("persists $action and updates the selected path without asking where to create", async (scenario) => {
		const workflow = await seedTemplate(`action-${scenario.action}`, { action: scenario.action });
		const pathsBefore = await notePaths(workflow);
		await runChoice(workflow.template, false);
		await chooseExisting(workflow, false, scenario.verb);
		await waitForElement(workflow.obsidian, VALUE_INPUT);
		expect(await workflow.obsidian.dev.evalJson<string>(
			'document.querySelector(".qaInputPrompt")?.textContent ?? ""',
		)).toContain("owner");
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
		await typeInto(workflow.obsidian, VALUE_INPUT, "Ada");
		await pressKey(workflow.obsidian, "Enter");
		const content = await workflow.sandbox.waitForContent(workflow.relativePath, (text) => text.includes("Owner: Ada"), WAIT_OPTS);
		expect(content).toBe(scenario.expected);
		await expectNoPrompt(workflow.obsidian);
		await expect.poll(() => workflow.obsidian.dev.evalJson<string | null>("app.workspace.getActiveFile()?.path ?? null"), POLL_OPTS)
			.toBe(workflow.targetPath);
		expect(await notePaths(workflow)).toEqual(pathsBefore);
	});

	it("cancels replacement at a template question without changing or creating a note", async () => {
		const workflow = await seedTemplate("cancel-replacement", { action: "overwrite" });
		const pathsBefore = await notePaths(workflow);
		await runChoice(workflow.template, false);
		await chooseExisting(workflow, false, "Replace");
		await waitForElement(workflow.obsidian, VALUE_INPUT);
		await typeInto(workflow.obsidian, VALUE_INPUT, "Unsubmitted owner");
		await pressKey(workflow.obsidian, "Escape");
		await expectNoPrompt(workflow.obsidian);
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
		expect(await notePaths(workflow)).toEqual(pathsBefore);
	});

	it("makes a shared folder and body field optional when switching from creation to an existing note", async () => {
		const workflow = await seedTemplate("optional-shared-field", {
			action: "appendBottom",
			body: "Description: {{VALUE:detail|optional}}\n",
			folder: "{{VALUE:detail}}",
		});
		const pathsBefore = await notePaths(workflow);
		await runChoice(workflow.template, true);
		const noteInput = `[aria-label=${JSON.stringify(`Note for ${workflow.template.name}`)}]`;
		await waitForElement(workflow.obsidian, noteInput);
		await typeInto(workflow.obsidian, noteInput, "New optionality test note");
			await expect.poll(() => workflow.obsidian.dev.evalJson<string>(
				'document.querySelector(".qa-onepage-file-suggestion__label")?.textContent ?? ""',
			), POLL_OPTS).toBe("Create new note: New optionality test note");
		await pressKey(workflow.obsidian, "Enter");
		await waitForElement(workflow.obsidian, formField("detail"));
		const hasOptionalBadge = () => workflow.obsidian.dev.evalJson<boolean>(
			`Boolean(document.querySelector(${JSON.stringify(formField("detail"))})?.closest(".setting-item")?.querySelector(".qa-onepage-optional-badge"))`,
		);
		expect(await hasOptionalBadge()).toBe(false);
		expect(await workflow.obsidian.dev.evalJson<boolean>(`(() => {
			const button = document.querySelector('[aria-label="Change note"]');
			if (!button) return false;
			button.click();
			return true;
		})()`)).toBe(true);
		await chooseExisting(workflow, true);
		await expect.poll(hasOptionalBadge, POLL_OPTS).toBe(true);
		expect(await workflow.obsidian.dev.evalJson<string>(
			`document.querySelector(${JSON.stringify(formField("detail"))})?.value ?? "missing"`,
		)).toBe("");
		await pressKey(workflow.obsidian, "Enter", true);
		const content = await workflow.sandbox.waitForContent(workflow.relativePath, (text) => text.includes("Description:"), WAIT_OPTS);
		expect(content.trimEnd()).toBe(`${INITIAL_CONTENT}\nDescription:`);
		await expectNoPrompt(workflow.obsidian);
		expect(await notePaths(workflow)).toEqual(pathsBefore);
	});

	it("shows a field for an existing note when the folder and the body write its name in different letter cases", async () => {
		const workflow = await seedTemplate("letter-case", {
			action: "appendBottom", body: "Owner: {{VALUE:Owner}}\n", folder: "{{VALUE:owner}}",
		});
		await runChoice(workflow.template, true);
		await chooseExisting(workflow, true);
		await waitForElement(workflow.obsidian, formField("owner"));
		await typeInto(workflow.obsidian, formField("owner"), "Ada");
		await pressKey(workflow.obsidian, "Enter", true);
		const content = await workflow.sandbox.waitForContent(workflow.relativePath, (text) => text.includes("Owner:"), WAIT_OPTS);
		expect(content).toBe(`${INITIAL_CONTENT}\nOwner: Ada\n`);
		await expectNoPrompt(workflow.obsidian);
	});

	it("reads a step's template with the day its Macro sets, and asks for no other day", async () => {
		const workflow = await seedTemplate("macro-day", {
			action: "appendBottom", body: "Log: {{VALUE:log of {{DATE:YYYY-MM-DD}}}}\n", folder: "created",
		});
		workflow.template.dateOrigin = { kind: "ask" };
		const macro = createMacroChoice("Log yesterday");
		macro.command = true;
		macro.dateOrigin = { kind: "relative", offset: -1, unit: "days" };
		macro.macro.commands = [createNestedChoiceCommand(workflow.template)];
		await runChoice(macro, true);
		await chooseExisting(workflow, true);
		const yesterday = await workflow.obsidian.dev.evalJson<string>("window.moment().subtract(1, 'day').format('YYYY-MM-DD')");
		const log = formField(encodeURIComponent(`log of ${yesterday}`));
		await waitForElement(workflow.obsidian, log);
		expect(await workflow.obsidian.dev.evalJson<number>(
			'document.querySelectorAll(".onePageInputModal .qa-date-field").length',
		)).toBe(0);
		await typeInto(workflow.obsidian, log, "Shipped");
		await pressKey(workflow.obsidian, "Enter", true);
		const content = await workflow.sandbox.waitForContent(workflow.relativePath, (text) => text.includes("Log:"), WAIT_OPTS);
		expect(content).toBe(`${INITIAL_CONTENT}\nLog: Shipped\n`);
		await expectNoPrompt(workflow.obsidian);
	});

	it("submits one combined form, applies the template once, and continues Capture with its own value", async () => {
		const workflow = await seedTemplate("macro-append", { action: "appendBottom" });
		const capture = createCaptureChoice("Capture after applying template");
		capture.captureToActiveFile = true;
		capture.activeFileWritePosition = "bottom";
		capture.useSelectionAsCaptureValue = false;
		capture.format = { enabled: true, format: "{{VALUE}} ({{VALUE:owner}})" };
		const captureCommand = createNestedChoiceCommand(capture);
		const macro = createMacroChoice("Apply discovered template then capture");
		macro.command = true;
		macro.macro.commands = [createNestedChoiceCommand(workflow.template), captureCommand];
		await runChoice(macro, true);
		await chooseExisting(workflow, true);
		await waitForElement(workflow.obsidian, formField("owner"));
		expect(await workflow.obsidian.dev.evalJson<boolean>(
			`Boolean(document.querySelector(${JSON.stringify(formField("creationFolder"))})?.getClientRects().length)`,
		)).toBe(false);
		await typeInto(workflow.obsidian, formField("owner"), "Ada");
		await typeInto(workflow.obsidian, formField(`__qa.value.${captureCommand.id}`), "Follow-up");
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
		await pressKey(workflow.obsidian, "Enter", true);
		const content = await workflow.sandbox.waitForContent(workflow.relativePath, (text) => text.includes("Follow-up (Ada)"), WAIT_OPTS);
		expect(content.trimEnd()).toBe(`${INITIAL_CONTENT}\nOwner: Ada\nFollow-up (Ada)`);
		await expectNoPrompt(workflow.obsidian);
		expect(await workflow.obsidian.dev.evalJson<string | null>("app.workspace.getActiveFile()?.path ?? null"))
			.toBe(workflow.targetPath);
	});

	it("keeps the released open-only default even when the collision policy replaces files", async () => {
		const workflow = await seedTemplate("default-open");
		const pathsBefore = await notePaths(workflow);
		await runChoice(workflow.template, true);
		await chooseExisting(workflow, true);
		expect(await workflow.obsidian.dev.evalJson<boolean>(
			`Boolean(document.querySelector(${JSON.stringify(formField("owner"))})?.getClientRects().length)`,
		)).toBe(false);
		await pressKey(workflow.obsidian, "Enter", true);
		await expectNoPrompt(workflow.obsidian);
		await expect.poll(() => workflow.obsidian.dev.evalJson<string | null>(
			"app.workspace.getActiveFile()?.path ?? null",
		), POLL_OPTS).toBe(workflow.targetPath);
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
		expect(await notePaths(workflow)).toEqual(pathsBefore);
	});

	it("does not interpret custom text as a reserved selection that replaces a canvas", async () => {
		const workflow = await seedTemplate("reserved-selection", {
			action: "overwrite", body: "THIS MUST NOT REPLACE THE CANVAS\n", folder: "created",
		});
		const canvasRelativePath = `${workflow.name}/Protected.canvas`;
		const canvasContent = JSON.stringify({ nodes: [], edges: [] });
		const canvasPath = await seedVaultFile(workflow.obsidian, workflow.sandbox, canvasRelativePath, canvasContent);
		await runChoice(workflow.template, false);
		const input = `input[placeholder=${JSON.stringify(`Search notes or create ${workflow.template.name}`)}]`;
		await waitForElement(workflow.obsidian, input);
		await typeInto(workflow.obsidian, input, `@quickadd-existing-note:${canvasPath}`);
		await pressKey(workflow.obsidian, "Enter");
		await expectNoPrompt(workflow.obsidian);
		await expect.poll(() => workflow.obsidian.dev.evalJson<string>(
			'Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("\\n")',
		), POLL_OPTS).toMatch(/cannot create|cannot contain|Markdown note/i);
		expect(await workflow.sandbox.read(canvasRelativePath)).toBe(canvasContent);
		expect(await workflow.sandbox.read(workflow.relativePath)).toBe(INITIAL_CONTENT);
	});
});
