import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCaptureChoice, createMacroChoice, createTemplateChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createNestedChoiceCommand, createUserScript } from "../../src/types/macros/createCommand";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { expectNoPrompt, jsLiteral, POLL_OPTS, pressKey, typeInto, waitForElement } from "./uiHelpers";

// The one-page form asks for what the run asks for, in the order the texts
// read, and the run then asks for nothing more.
const getContext = createQuickAddE2EHarness("one-page-form-matches-run");

type QuickAddData = {
	choices: IChoice[];
	onePageInputEnabled: boolean;
	globalVariables: Record<string, string>;
};

const FIELD = ".modal-container .setting-item";
const PROMPT_INPUT = ".qaInputPrompt input, .qaInputPrompt textarea";
const today = () => {
	const now = new Date();
	return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
};

async function closeOpenPrompts() {
	const { obsidian } = getContext();
	for (let remaining = 10; remaining > 0; remaining--) {
		if (!await obsidian.dev.evalJson<boolean>('Boolean(document.querySelector(".modal-container, .prompt"))')) break;
		await pressKey(obsidian, "Escape");
	}
	await expectNoPrompt(obsidian);
}

async function run(choice: IChoice, globalVariables: Record<string, string> = {}, prepare = async (): Promise<unknown> => undefined) {
	const { obsidian, plugin } = getContext();
	choice.command = true;
	choice.onePageInput = "always";
	await plugin.data<QuickAddData>().patch((data) => {
		data.onePageInputEnabled = false;
		data.globalVariables = globalVariables;
		data.choices.push(choice);
	});
	await plugin.reload({ waitUntilReady: true });
	await prepare();
	await obsidian.exec("command", { id: `quickadd:choice:${choice.id}` });
	await waitForElement(obsidian, FIELD);
}

/** The form's fields as shown: each label with what its control holds. */
const shownFields = () => getContext().obsidian.dev.evalJson<Array<[string, string]>>(
	`[...document.querySelectorAll(${jsLiteral(FIELD)})].map((field) => [
		field.querySelector(".setting-item-name")?.textContent ?? "",
		field.querySelector("input, textarea, select")?.value ?? "",
	])`,
);

async function fillIn(answers: Record<string, string>) {
	const { obsidian } = getContext();
	for (const [label, text] of Object.entries(answers)) {
		expect(await obsidian.dev.evalJson<boolean>(`(() => {
			const field = [...document.querySelectorAll(${jsLiteral(FIELD)})]
				.find((item) => item.querySelector(".setting-item-name")?.textContent === ${jsLiteral(label)});
			field?.querySelector("input, textarea")?.focus();
			return Boolean(field);
		})()`), label).toBe(true);
		await obsidian.exec("dev:cdp", { method: "Input.insertText", params: JSON.stringify({ text }) });
	}
	await obsidian.dev.evalJson(`(() => {
		[...document.querySelectorAll(".modal-container button")].find((button) => button.textContent === "Submit")?.click();
		return true;
	})()`);
}

const offeredNotes = async () => (await getContext().obsidian.dev.evalJson<string[]>(
	'[...document.querySelectorAll(".prompt .suggestion-item")].map((item) => item.textContent.trim())',
)).sort();

/** Runs `steps` with these Daily notes settings, and puts the vault's own back. */
async function withDailyNotes(options: { folder: string; format: string }, steps: () => Promise<void>) {
	const { obsidian } = getContext();
	const apply = (enabled: boolean, next: unknown) => obsidian.dev.evalJsonAsync<{ enabled: boolean; options: unknown }>(`(async () => {
		const plugin = app.internalPlugins.getPluginById("daily-notes");
		const before = { enabled: plugin.enabled, options: plugin.instance.options };
		if (${enabled} !== plugin.enabled) await plugin[${enabled} ? "enable" : "disable"](true);
		plugin.instance.options = ${JSON.stringify(next)};
		return before;
	})()`);
	const before = await apply(true, options);
	try {
		await steps();
	} finally {
		await apply(before.enabled, before.options);
	}
}

async function expectNote(path: string, content: string) {
	const { sandbox, obsidian } = getContext();
	await expect.poll(() => sandbox.read(path).catch(() => ""), POLL_OPTS).toBe(content);
	await expectNoPrompt(obsidian);
}

beforeEach(closeOpenPrompts);
afterEach(closeOpenPrompts);

describe("the one-page form and the run", () => {
	const meeting = async () => {
		const { obsidian, sandbox } = getContext();
		await seedVaultFile(obsidian, sandbox, "Atlas.md", "---\nproject: Atlas\n---\n");
		await seedVaultFile(obsidian, sandbox, "Header.md", "# {{VALUE:topic}} on {{VDATE:when,YYYY-MM-DD}}");
		await seedVaultFile(obsidian, sandbox, "Meeting.md", [
			"---", "project: {{FIELD:project}}", "---",
			`{{TEMPLATE:${sandbox.path("Header.md")}}}`,
			"{{VALUE:owner}}: {{VALUE:summary|default:Notes from {{DATE:YYYY-MM-DD}}}}", "",
		].join("\n"));
		const choice = createTemplateChoice("New meeting");
		choice.templatePath = sandbox.path("Meeting.md");
		choice.folder = { ...choice.folder, enabled: true, folders: [sandbox.path("Meetings")] };
		choice.fileNameFormat = { enabled: true, format: "{{VALUE:topic}} {{VDATE:when,YYYY-MM-DD}}" };
		return choice;
	};
	const meetingNote = (topic: string) => [
		"---", "project: Atlas", "---",
		`# ${topic} on 2026-10-02`, `Ann: Notes from ${today()}`, "",
	].join("\n");

	it("lists a Template's fields, its include's among them, and prefills a default that holds the date", async () => {
		await run(await meeting());

		expect(await shownFields()).toEqual([
			["topic", ""], ["when", ""], ["project", ""], ["owner", ""], ["summary", `Notes from ${today()}`],
		]);
		await fillIn({ topic: "Kickoff", when: "2026-10-02", project: "Atlas", owner: "Ann" });
		await expectNote("Meetings/Kickoff 2026-10-02.md", meetingNote("Kickoff"));
	});

	it("lists the fields of a template that a Capture's global snippet includes", async () => {
		const { obsidian, sandbox } = getContext();
		await seedVaultFile(obsidian, sandbox, "Footer.md", "\n  - by {{VALUE:signature}}, due {{VDATE:due,DD.MM.YYYY}}\n");
		const choice = createCaptureChoice("Log");
		choice.captureTo = sandbox.path("log.md");
		choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: true };
		choice.format = { enabled: true, format: "- {{VALUE}}{{GLOBAL_VAR:footer}}" };
		await run(choice, { footer: `{{TEMPLATE:${sandbox.path("Footer.md")}}}` });

		expect((await shownFields()).map(([label]) => label)).toEqual(["Enter value", "signature", "due"]);
		await fillIn({ "Enter value": "Shipped", signature: "Ann", due: "2026-10-02" });
		await expectNote("log.md", "- Shipped\n  - by Ann, due 02.10.2026\n");
	});

	it("asks once for what a Macro's steps share, whatever the letter case", async () => {
		const { sandbox } = getContext();
		const log = createCaptureChoice("Log meeting");
		log.captureTo = sandbox.path("meetings.md");
		log.createFileIfItDoesntExist = { ...log.createFileIfItDoesntExist, enabled: true };
		log.format = { enabled: true, format: "- {{VALUE:Topic}} ({{VDATE:when,MMM D}}): {{VALUE:outcome}}\n" };
		const macro = createMacroChoice("Meeting and log");
		macro.macro.commands = [await meeting(), log].map((step) => createNestedChoiceCommand(step));
		await run(macro);

		expect((await shownFields()).map(([label]) => label))
			.toEqual(["topic", "when", "project", "owner", "summary", "outcome"]);
		await fillIn({ topic: "Review", when: "2026-10-02", project: "Atlas", owner: "Ann", outcome: "Approved" });
		await expectNote("Meetings/Review 2026-10-02.md", meetingNote("Review"));
		await expectNote("meetings.md", "- Review (Oct 2): Approved\n");
	});

	it("keeps a field in a Macro's form when a later step gives its name a default from the clipboard", async () => {
		const { obsidian, sandbox } = getContext();
		await seedVaultFile(obsidian, sandbox, "Page.md", "x\n");
		const page = createTemplateChoice("New page");
		page.templatePath = sandbox.path("Page.md");
		page.folder = { ...page.folder, enabled: true, folders: [sandbox.path("Pages")] };
		page.fileNameFormat = { enabled: true, format: "{{VALUE:title}}" };
		const log = createCaptureChoice("Log page");
		log.captureTo = sandbox.path("pages.md");
		log.createFileIfItDoesntExist = { ...log.createFileIfItDoesntExist, enabled: true };
		log.format = { enabled: true, format: "- {{VALUE:title|default:{{CLIPBOARD}}}} {{VALUE:status}}\n" };
		const macro = createMacroChoice("Page and log");
		macro.macro.commands = [page, log].map((step) => createNestedChoiceCommand(step));
		await run(macro);

		expect((await shownFields()).map(([label]) => label)).toEqual(["title", "status"]);
		await fillIn({ title: "Atlas", status: "draft" });
		await expectNote("Pages/Atlas.md", "x\n");
		await expectNote("pages.md", "- Atlas draft\n");
	});

	it("leaves what holds the daily note's path to the run when the form asks for the day", async () => {
		const { obsidian, sandbox } = getContext();
		await seedVaultFile(obsidian, sandbox, `Files/${today()}/Today.md`, "");
		await seedVaultFile(obsidian, sandbox, "Files/2026-10-02/Picked.md", "");
		const choice = createCaptureChoice("Log source");
		choice.captureTo = sandbox.path("sources.md");
		choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: true };
		choice.dateOrigin = { kind: "ask" };
		choice.format = { enabled: true, format: `- {{VALUE:source|default:{{DAILY|link}}}}: {{FILE:${sandbox.path("Files")}/{{DAILY}}}}\n` };
		await withDailyNotes({ folder: "", format: "YYYY-MM-DD" }, async () => {
			await run(choice);

			expect((await shownFields()).map(([label]) => label)).toEqual(["Date for Log source"]);
			await fillIn({ "Date for Log source": "2026-10-02" });
			await waitForElement(obsidian, PROMPT_INPUT);
			expect(await obsidian.dev.evalJson<string>(`document.querySelector(${jsLiteral(PROMPT_INPUT)}).value`)).toBe("[[2026-10-02]]");
			await pressKey(obsidian, "Enter");
			await waitForElement(obsidian, ".prompt .suggestion-item");
			expect(await offeredNotes()).toEqual(["Picked"]);
			await pressKey(obsidian, "Enter");
			await expectNote("sources.md", "- [[2026-10-02]]: Picked\n");
		});
	});

	/** A Macro that makes and opens a project note, then captures to a log whose new-note template asks for the owner. */
	const projectAndLog = async (name: string, { captureTo = "{{FILENAMECURRENT}}", nodeId = "", projectText = "project\n" } = {}) => {
		const { obsidian, sandbox } = getContext();
		await seedVaultFile(obsidian, sandbox, `Logs/${name} start.md`, "old log\n");
		const project = createTemplateChoice("New project");
		project.templatePath = await seedVaultFile(obsidian, sandbox, `${name} template.md`, projectText);
		project.folder = { ...project.folder, enabled: true, folders: [sandbox.path("Projects")] };
		project.fileNameFormat = { enabled: true, format: `${name} project` };
		project.openFile = true;
		const log = createCaptureChoice("Start its log");
		log.captureTo = `${sandbox.path("Logs")}/${captureTo}`;
		log.captureToCanvasNodeId = nodeId;
		log.createFileIfItDoesntExist = {
			enabled: true, createWithTemplate: true,
			template: await seedVaultFile(obsidian, sandbox, `${name} log.md`, "owner: {{VALUE:owner}}\n"),
		};
		log.format = { enabled: true, format: "- {{VALUE:text}}\n" };
		const macro = createMacroChoice("Project and log");
		macro.macro.commands = [project, log].map((step) => createNestedChoiceCommand(step));
		const start = await seedVaultFile(obsidian, sandbox, `${name} start.md`, "start\n");
		return { macro, open: () => obsidian.dev.evalJsonAsync(`(async () => {
			await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${jsLiteral(start)}));
			return true;
		})()`) };
	};

	it("asks for a new log's template in a Macro that opens the note the log is named after", async () => {
		const { macro, open } = await projectAndLog("filled");
		await run(macro, {}, open);

		await fillIn({ text: "Kickoff", owner: "Ann" });
		await expectNote("Logs/filled project.md", "- Kickoff\nowner: Ann\n");
	});

	it.each([
		["is named after the note a step opens", async () => projectAndLog("opened")],
		["was there until a step's script renamed it", async () => {
			const { obsidian, sandbox } = getContext();
			const log = await seedVaultFile(obsidian, sandbox, "Logs/Current.md", "old log\n");
			return projectAndLog("renamed", {
				captureTo: "Current.md",
				projectText: `\`\`\`js quickadd\nawait this.app.fileManager.renameFile(this.app.vault.getAbstractFileByPath(${jsLiteral(log)}), ${jsLiteral(sandbox.path("Logs/Old.md"))});\nreturn "";\n\`\`\`project\n`,
			});
		}],
		["is a missing note on a Canvas card", async () => {
			const { obsidian, sandbox } = getContext();
			const card = { id: "card", type: "file", file: sandbox.path("Logs/On the card.md"), x: 0, y: 0, width: 400, height: 400 };
			await seedVaultFile(obsidian, sandbox, "Logs/Board.canvas", JSON.stringify({ nodes: [card], edges: [] }));
			return projectAndLog("card", { captureTo: "Board.canvas", nodeId: "card" });
		}],
	])("asks up front what a new log needs when the log %s, and starts no run without it", async (_name, prepare) => {
		const { obsidian } = getContext();
		const { macro, open } = await prepare();
		await run(macro, {}, open);
		expect((await shownFields()).map(([label]) => label)).toEqual(["text", "owner"]);
		await closeOpenPrompts();

		const files = () => obsidian.dev.evalJson<string[]>("app.vault.getFiles().map((file) => file.path).sort()");
		const before = await files();
		type Reply = { ok: boolean; missing?: Array<{ id: string }> };
		for (const command of ["quickadd:check", "quickadd:run"]) {
			expect(await obsidian.execJson<Reply>(command, { id: macro.id, "value-text": "Kickoff" }), command)
				.toMatchObject({ ok: false, missing: [expect.objectContaining({ id: "owner" })] });
		}
		expect(await files()).toEqual(before);
	});

	it("keeps the default picks of a multi-select whose name is used again", async () => {
		const { sandbox } = getContext();
		const choice = createCaptureChoice("Tag");
		choice.captureTo = sandbox.path("tags.md");
		choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: true };
		choice.format = { enabled: true, format: "{{VALUE:a,b,c|name:tags|multi|default:a, b}} / {{VALUE:tags}}\n" };
		await run(choice);

		await fillIn({});
		await expectNote("tags.md", "a,b / a,b\n");
	});

	it("leaves a list that a macro returns to the run, which offers it after the form", async () => {
		const { obsidian, sandbox, plugin } = getContext();
		const projects = createMacroChoice("projects");
		projects.macro.commands = [createUserScript("list", await seedVaultFile(obsidian, sandbox, "projects.js", 'module.exports = () => "Atlas,Borealis";'))];
		await plugin.data<QuickAddData>().patch((data) => { data.choices.push(projects); });
		const choice = createCaptureChoice("Update");
		choice.captureTo = sandbox.path("updates.md");
		choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: true };
		choice.format = { enabled: true, format: "{{VALUE:{{MACRO:projects}}|name:project}}: {{VALUE:update}}\n" };
		await run(choice);

		expect((await shownFields()).map(([label]) => label)).toEqual(["update"]);
		expect(await obsidian.execJson("quickadd:check", { id: choice.id })).toMatchObject({
			ok: false, missing: [expect.objectContaining({ id: "project" }), expect.objectContaining({ id: "update" })],
		});
		await fillIn({ update: "shipped" });
		await waitForElement(obsidian, ".prompt .suggestion-item");
		expect(await offeredNotes()).toEqual(["Atlas", "Borealis"]);
		await pressKey(obsidian, "Enter");
		await expectNote("updates.md", "Atlas: shipped\n");
	});

	it("asks for a script's other inputs when one of them cannot be read", async () => {
		const { obsidian, sandbox } = getContext();
		const inputs = '{ id: "before", type: "text" }, { id: "faulty", type: "dropdown", options: ["x"], displayOptions: () => { throw new Error("no labels"); } }, { id: "after", type: "text" }';
		const macro = createMacroChoice("Script");
		macro.macro.commands = [createUserScript("script", await seedVaultFile(obsidian, sandbox, "inputs.js", `module.exports = { entry: () => {}, quickadd: { inputs: [${inputs}] } };`))];
		await run(macro);

		expect((await shownFields()).map(([label]) => label)).toEqual(["before", "after"]);
		expect(await obsidian.execJson("quickadd:check", { id: macro.id })).toMatchObject({
			ok: false, missing: [expect.objectContaining({ id: "before" }), expect.objectContaining({ id: "after" })],
		});
	});

	it("lists the files for the answer a picker depends on, and the run asks for nothing more", async () => {
		const { obsidian, sandbox } = getContext();
		for (const name of ["Dune/Paul.md", "Dune/Chani.md", "Emma/Emma.md"]) {
			await seedVaultFile(obsidian, sandbox, `Cast/${name}`, "");
		}
		const choice = createCaptureChoice("Scene");
		choice.captureTo = sandbox.path("scenes.md");
		choice.createFileIfItDoesntExist = { ...choice.createFileIfItDoesntExist, enabled: true };
		choice.format = { enabled: true, format: `- {{VALUE:work}}: {{FILE:${sandbox.path("Cast")}/{{VALUE:work}}}}\n` };
		await run(choice);

		const labels = async () => (await shownFields()).map(([label]) => label);
		expect(await labels()).toEqual(["work", `File from ${sandbox.path("Cast")}/…`]);
		await typeInto(obsidian, `${FIELD} input`, "Dune");
		const files = `File from ${sandbox.path("Cast")}/Dune`;
		await expect.poll(labels, POLL_OPTS).toEqual(["work", files]);
		await typeInto(obsidian, `${FIELD} [aria-label="Choose file for ${files}"]`, "Paul");
		await waitForElement(obsidian, ".suggestion-container .suggestion-item");
		await pressKey(obsidian, "Enter");
		await pressKey(obsidian, "Enter", true);
		await expectNote("scenes.md", "- Dune: Paul\n");
	});
});
