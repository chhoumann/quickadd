import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import realMoment from "moment";
import { parse } from "yaml";
import { WRITING_VAULT, fakeVault } from "../../tests/helpers/typedInputs/fakeVault";
import type { ChoiceInputDefinition } from "./types";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import type ITemplateChoice from "../types/choices/ITemplateChoice";

vi.mock("../gui/choiceList/ChoiceView.svelte", () => ({}));
vi.mock("../gui/GlobalVariables/GlobalVariablesView.svelte", () => ({}));
vi.mock("../main", () => ({ __esModule: true, default: class QuickAddMock {} }));
vi.mock("../quickAddSettingsTab", async () => {
	const { engineSettingsMock } = await import("../../tests/helpers/engines/settings");
	return engineSettingsMock();
});
vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	parseYaml: (yaml: string) => parse(yaml) as unknown,
}));

const { ChoiceExecutor } = await import("../choiceExecutor");
const { TemplateChoice } = await import("../types/choices/TemplateChoice");
const { CaptureChoice } = await import("../types/choices/CaptureChoice");
const { MacroChoice } = await import("../types/choices/MacroChoice");
const { ChoiceCommand } = await import("../types/macros/ChoiceCommand");
const { settingsStore } = await import("../settingsStore");
const { prepareDeclaredInputs } = await import("./prepareInputs");
const { CompleteFormatter } = await import("../formatters/completeFormatter");
const { createChoiceExecutor } = await import("../../tests/helpers/createChoiceExecutor");

const SCENE_TEMPLATE = [
	"---",
	"work: {{work}}",
	"characters: {{characters}}",
	"genre: {{work.genre}}",
	"---",
	"# {{title}}",
	"",
	"Book: {{work}}",
	"Cast: {{characters}}",
	"Unknown: {{mustache}}",
	"",
].join("\n");

const SCENE_INPUTS: ChoiceInputDefinition[] = [
	{ id: "work", name: "work", type: "note", filters: { properties: [{ property: "type", operator: "equals", value: "work" }] } },
	{ id: "characters", name: "characters", type: "note", multi: true },
	{ id: "title", name: "title", type: "text" },
];

function newSceneChoice() {
	const scene: ITemplateChoice = new TemplateChoice("New Scene");
	scene.templatePath = "Templates/Scene.md";
	scene.folder = {
		enabled: true,
		folders: ["{{work.folder}}/Fragments"],
		chooseWhenCreatingNote: false,
		createInSameFolderAsActiveFile: false,
		chooseFromSubfolders: false,
	};
	scene.fileNameFormat = { enabled: true, format: "{{title}}" };
	scene.inputs = SCENE_INPUTS;
	return scene;
}

function logSceneChoice() {
	const log: ICaptureChoice = new CaptureChoice("Log Scene");
	log.captureTo = "{{work}}";
	log.format = { enabled: true, format: "- [[{{createdNote}}]]\n" };
	log.inputs = [SCENE_INPUTS[0]];
	return log;
}

function writingRun() {
	const vault = fakeVault([...WRITING_VAULT, { path: "Templates/Scene.md", content: SCENE_TEMPLATE }]);
	const scene = newSceneChoice();
	const log = logSceneChoice();
	const macro = new MacroChoice("Scene and log");
	macro.macro.commands = [new ChoiceCommand("New Scene", scene.id), new ChoiceCommand("Log Scene", log.id)];
	const choices = new Map([scene, log, macro].map((choice) => [choice.id, choice]));
	const plugin = {
		settings: settingsStore.getState(),
		findChoiceById: (id: string) => choices.get(id) ?? null,
	};
	const executor = new ChoiceExecutor(vault.app, plugin as never);
	return { ...vault, executor, scene, log, macro };
}

describe("a macro that creates a scene and logs it in its work", () => {
	it("types partial inputs, files the scene by its work, and links it from the work note", async () => {
		const run = writingRun();
		// As `executeChoice("Scene and log", { work: "Dune", ... })` passes them.
		run.executor.variables.set("work", "Dune");
		run.executor.variables.set("characters", "Paul, Jessica");
		run.executor.variables.set("title", "Opening Scene");

		await run.executor.execute(run.macro);

		const scenePath = "Writing/Fiction/Dune/Fragments/Opening Scene.md";
		const written = run.read(scenePath);
		const frontmatter = parse(/^---\n([\s\S]*?)\n---/.exec(written)?.[1] ?? "") as Record<string, unknown>;
		expect(frontmatter).toEqual({
			work: "[[Dune]]",
			characters: ["[[Paul]]", "[[Jessica]]"],
			genre: "Science Fiction",
		});
		expect(written.slice(written.indexOf("\n---\n") + 5)).toBe(
			"# Opening Scene\n\nBook: [[Dune]]\nCast: [[Paul]], [[Jessica]]\nUnknown: {{mustache}}\n",
		);
		expect(run.read("Writing/Fiction/Dune/Dune.md")).toBe("- [[Opening Scene]]\n");
	});
});

describe("prepareDeclaredInputs", () => {
	const stubMoment = window.moment;
	beforeAll(() => { window.moment = realMoment; });
	afterAll(() => { window.moment = stubMoment; });

	function formatterFor(app: never, variables: Map<string, unknown>, declared: string[] = []) {
		const executor = { ...createChoiceExecutor(), variables };
		const formatter = new CompleteFormatter(app, { settings: { enableTemplatePropertyTypes: false, globalVariables: {} } } as never, executor);
		formatter.setPromptRunContext({ declaredInputNames: declared });
		return formatter;
	}

	it("turns a note name a caller passed into the note, so its folder and properties resolve", async () => {
		const { app } = fakeVault(WRITING_VAULT);
		const variables = new Map<string, unknown>([["Work", "Dune"]]);
		prepareDeclaredInputs(app, [SCENE_INPUTS[0]], variables, null);

		const formatter = formatterFor(app as never, variables);
		expect(await formatter.formatFolderPath("{{work.folder}}/Fragments")).toBe("Writing/Fiction/Dune/Fragments");
		expect(await formatter.formatFileContent("{{work.genre}}, {{work.pages}} pages")).toBe("Science Fiction, 412 pages");
	});

	it("types numbers, toggles and dates, and writes a date in its declared format", async () => {
		const { app } = fakeVault(WRITING_VAULT);
		const inputs: ChoiceInputDefinition[] = [
			{ id: "n", name: "words", type: "number" },
			{ id: "t", name: "draft", type: "toggle" },
			{ id: "d", name: "due", type: "date", dateFormat: "DD/MM/YYYY" },
		];
		const variables = new Map<string, unknown>([["words", "1200"], ["draft", "true"], ["due", "2026-11-25"]]);
		prepareDeclaredInputs(app, inputs, variables, null);

		expect(variables.get("words")).toBe(1200);
		expect(variables.get("draft")).toBe(true);
		const output = await formatterFor(app as never, variables).formatFileContent(
			"---\nwords: {{words}}\ndraft: {{draft}}\n---\nDue {{due}}",
		);
		expect(parse(/^---\n([\s\S]*?)\n---/.exec(output)?.[1] ?? "")).toEqual({ words: 1200, draft: true });
		expect(output.slice(output.lastIndexOf("\n") + 1)).toBe("Due 25/11/2026");
	});

	it("leaves inputs nobody answered for the form to ask", () => {
		const { app } = fakeVault(WRITING_VAULT);
		const variables = new Map<string, unknown>();
		prepareDeclaredInputs(app, SCENE_INPUTS, variables, null);
		expect([...variables.keys()]).toEqual([]);
	});

	it("names a note after a declared title input, and still refuses {{title}} otherwise", async () => {
		const { app } = fakeVault(WRITING_VAULT);
		const variables = new Map<string, unknown>([["title", "Opening Scene"]]);
		expect(await formatterFor(app as never, variables, ["title"]).formatFileName("{{title}}", "noteTitle")).toBe("Opening Scene");
		await expect(formatterFor(app as never, variables).formatFileName("{{title}}", "noteTitle")).rejects.toThrow(
			"{{title}} cannot be used in file names",
		);
	});

	it("leaves every existing token as it was when typed inputs are present", async () => {
		const { app } = fakeVault(WRITING_VAULT);
		const variables = new Map<string, unknown>([["work", "Dune"], ["value", "answer"], ["name", "Ada"]]);
		prepareDeclaredInputs(app, [SCENE_INPUTS[0]], variables, null);
		const formatter = formatterFor(app as never, variables);
		formatter.setTitle("Note");
		expect(await formatter.formatFileContent("{{VALUE}} {{VALUE:name}} {{name}} {{title}} {{mustache}} {{work.nope}}")).toBe(
			"answer Ada answer Note {{mustache}} ",
		);
	});
});
