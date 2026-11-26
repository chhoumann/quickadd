import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCaptureChoice } from "../../tests/helpers/preflight/choices";
import {
	DUNE,
	JESSICA,
	PAUL,
	SCENE_INPUTS,
	WORK_INPUT,
	file,
	scenePreflight,
	sceneTemplateChoice,
} from "../../tests/helpers/typedInputs/sceneForm";
import type { PromptProvider } from "../interactive/promptProvider";
import { isTypedNoteListValue, isTypedNoteValue, type ChoiceInputDefinition } from "../typedInputs/types";
import type IMacroChoice from "../types/choices/IMacroChoice";
import { ChoiceCommand } from "../types/macros/ChoiceCommand";
import type { FieldRequirement } from "./fieldRequirements";
import type { OnePageInputModalOptions } from "./OnePageInputModal";
import { runOnePagePreflight } from "./runOnePagePreflight";

const form = vi.hoisted(() => ({
	answers: {} as Record<string, string>,
	fileSelections: new Map<string, string[]>(),
	multiSelections: new Map<string, string[]>(),
	opened: [] as Array<{ requirements: FieldRequirement[]; options: OnePageInputModalOptions }>,
}));

vi.mock("./OnePageInputModal", () => ({
	OnePageInputModal: class {
		waitForClose = Promise.resolve(form.answers);
		fileSelections = form.fileSelections;
		multiSelections = form.multiSelections;
		discoverySelections = new Map();
		constructor(_app: unknown, requirements: FieldRequirement[], _initial: unknown, options: OnePageInputModalOptions) {
			form.opened.push({ requirements, options });
		}
	},
}));
vi.mock("src/quickAddSettingsTab", () => ({ QuickAddSettingsTab: class {} }));
vi.mock("src/main", () => ({ __esModule: true, default: class {} }));

const EXTRA_INPUTS: ChoiceInputDefinition[] = [
	{ id: "pov", name: "pov", label: "Point of view", type: "note", required: false },
	{ id: "tags", name: "tags", type: "option", source: "static", options: ["draft", "final"], multi: true },
	{ id: "due", name: "due", type: "date", dateFormat: "DD/MM/YYYY" },
	{ id: "words", name: "words", type: "number" },
	{ id: "draft", name: "draft", type: "toggle" },
];

function paths(value: unknown): string[] | undefined {
	return isTypedNoteListValue(value) ? value.items.map((item) => item.path) : undefined;
}

describe("one-page preflight with declared inputs", () => {
	beforeEach(() => {
		form.answers = {};
		form.fileSelections.clear();
		form.multiSelections.clear();
		form.opened.length = 0;
	});

	it("stores each answer in its typed shape", async () => {
		const run = scenePreflight({ activeFile: DUNE });
		form.answers = {
			work: file(DUNE),
			characters: `${file(PAUL)}, ${file(JESSICA)}`,
			title: "Opening Scene",
			pov: file(PAUL),
			tags: "draft, final",
			due: "@date:2026-11-25T00:00:00.000Z",
			words: "1200",
			draft: "true",
		};
		form.fileSelections.set("work", [file(DUNE)]);
		form.fileSelections.set("characters", [file(PAUL), file(JESSICA)]);
		form.fileSelections.set("pov", [file(PAUL)]);
		form.multiSelections.set("tags", ["draft", "final"]);

		await expect(runOnePagePreflight(run.app, run.plugin, run.executor, sceneTemplateChoice([...SCENE_INPUTS, ...EXTRA_INPUTS]))).resolves.toBe(true);

		const variables = run.executor.variables;
		expect(isTypedNoteValue(variables.get("work")) && variables.get("work")).toMatchObject({ path: DUNE, name: "Dune", folder: "Writing/Fiction/Dune" });
		expect(paths(variables.get("characters"))).toEqual([PAUL, JESSICA]);
		expect(isTypedNoteValue(variables.get("pov")) && variables.get("pov")).toMatchObject({ path: PAUL });
		expect(variables.get("tags")).toEqual(["draft", "final"]);
		expect(variables.get("due")).toBe("@date:2026-11-25T00:00:00.000Z");
		expect(variables.get("words")).toBe(1200);
		expect(variables.get("draft")).toBe(true);
		expect(variables.get("title")).toBe("Opening Scene");
	});

	it("keeps optional notes left empty as answered, so the run does not ask again", async () => {
		const run = scenePreflight({ activeFile: DUNE });
		form.answers = { work: file(DUNE), characters: "", title: "Opening Scene", pov: "" };
		form.fileSelections.set("work", [file(DUNE)]);
		form.fileSelections.set("characters", []);
		form.fileSelections.set("pov", []);

		await runOnePagePreflight(run.app, run.plugin, run.executor, sceneTemplateChoice([...SCENE_INPUTS, EXTRA_INPUTS[0]]));

		expect(paths(run.executor.variables.get("characters"))).toEqual([]);
		expect(run.executor.variables.get("pov")).toBe("");
	});

	it("asks only for inputs the caller left out, scoped by the ones it supplied", async () => {
		const run = scenePreflight({ variables: { work: "Dune" } });
		form.answers = { characters: file(PAUL), title: "Opening Scene" };
		form.fileSelections.set("characters", [file(PAUL)]);

		await runOnePagePreflight(run.app, run.plugin, run.executor, sceneTemplateChoice());

		const [{ requirements, options }] = form.opened;
		expect(options.title).toBe("New Scene");
		expect(options.submitLabel).toBe("Create");
		expect(requirements.map((requirement) => requirement.id)).toEqual(["characters", "title"]);
		expect(requirements[0]).toMatchObject({ options: [file(JESSICA), file(PAUL)] });
		expect(requirements[0].hint).toBeUndefined();
		const update = options.cascadeController?.setRawValue("title", "Opening Scene");
		expect(update).toEqual([]);
		expect(options.cascadeController?.getTypedVariables().get("work")).toBe("Dune");
		expect(isTypedNoteValue(run.executor.variables.get("work")) && run.executor.variables.get("work")).toMatchObject({ path: DUNE });
		expect(paths(run.executor.variables.get("characters"))).toEqual([PAUL]);
	});

	it("previews the note a capture into the chosen work writes to", async () => {
		const run = scenePreflight();
		const capture = { ...createCaptureChoice("{{work}}"), inputs: [WORK_INPUT] };
		form.answers = { work: file(DUNE) };

		await runOnePagePreflight(run.app, run.plugin, run.executor, capture);

		const { options } = form.opened[0];
		options.cascadeController?.setRawValue("work", file(DUNE));
		const typed = options.cascadeController?.getTypedVariables() ?? new Map();
		await expect(options.computeDestinationPreview?.({ work: file(DUNE) }, typed)).resolves.toEqual({ path: DUNE });
	});

	it("types a remote form's answers the same way", async () => {
		const run = scenePreflight();
		const requestInputs = vi.fn(async (_fields: FieldRequirement[]) => ({
			work: file(DUNE),
			characters: [file(JESSICA)],
			title: "Opening Scene",
			draft: "false",
		}));
		run.executor.promptProvider = { requestInputs } as unknown as PromptProvider;

		await runOnePagePreflight(run.app, run.plugin, run.executor, sceneTemplateChoice([...SCENE_INPUTS, EXTRA_INPUTS[4]]));

		expect(requestInputs.mock.calls[0][0].map((field) => [field.id, field.type])).toEqual([
			["work", "file-picker"],
			["characters", "file-picker"],
			["title", "text"],
			["draft", "toggle"],
		]);
		expect(isTypedNoteValue(run.executor.variables.get("work"))).toBe(true);
		expect(paths(run.executor.variables.get("characters"))).toEqual([JESSICA]);
		expect(run.executor.variables.get("draft")).toBe(false);
	});

	it("reads a declared input where the template's tokens name it, rather than asking again", async () => {
		const run = scenePreflight({
			notes: [{ path: "Templates/Scene in work.md", content: "Book: {{VALUE:work}}\nShelf: {{VALUE:work.folder}}\n" }],
		});
		const requestInputs = vi.fn(async (_fields: FieldRequirement[]) => ({ work: file(DUNE), title: "Opening Scene" }));
		run.executor.promptProvider = { requestInputs } as unknown as PromptProvider;

		const choice = sceneTemplateChoice();
		choice.templatePath = "Templates/Scene in work.md";
		await runOnePagePreflight(run.app, run.plugin, run.executor, choice);

		expect(requestInputs.mock.calls[0][0].map((field) => [field.id, field.type])).toEqual([
			["work", "file-picker"],
			["characters", "file-picker"],
			["title", "text"],
		]);
	});

	it("asks once for a macro's inputs and not for the note an earlier step creates", async () => {
		const scene = sceneTemplateChoice();
		// Reads the scene's work without declaring it.
		const log = {
			...createCaptureChoice("{{work}}"),
			id: "log-scene",
			name: "Log Scene",
			format: { enabled: true, format: "- {{VALUE:createdNote}} in {{VALUE:work.folder}}\n" },
		};
		const macro = {
			id: "scene-and-log",
			name: "Scene and log",
			type: "Macro",
			command: false,
			macro: { id: "macro", name: "Scene and log", commands: [new ChoiceCommand(scene.name, scene.id), new ChoiceCommand(log.name, log.id)] },
		} as unknown as IMacroChoice;
		const run = scenePreflight({ choices: [scene, log, macro] });
		const requestInputs = vi.fn(async (_fields: FieldRequirement[]) => ({ work: file(DUNE), title: "Opening Scene" }));
		run.executor.promptProvider = { requestInputs } as unknown as PromptProvider;

		await runOnePagePreflight(run.app, run.plugin, run.executor, macro);

		expect(requestInputs.mock.calls[0][0].map((field) => field.id)).toEqual(["work", "characters", "title"]);
		expect(isTypedNoteValue(run.executor.variables.get("work"))).toBe(true);
	});

	it("omits the redundant top File name preview when the footer destination preview is active, and passes declaredInputNames when it is not", async () => {
		const run = scenePreflight();
		form.answers = { work: file(DUNE), title: "Opening Scene" };
		form.fileSelections.set("work", [file(DUNE)]);

		const choice = sceneTemplateChoice();
		await runOnePagePreflight(run.app, run.plugin, run.executor, choice);
		expect(form.opened[0].options.computePreview).toBeUndefined();
		const dest = await form.opened[0].options.computeDestinationPreview?.(
			{ title: "Opening Scene" },
			run.executor.variables,
		);
		expect(dest).toEqual({ path: "Writing/Fiction/Dune/Fragments/Opening Scene.md" });

		// When folder is prompted at runtime (no definite footer destination), top preview still knows declared `title`.
		const run2 = scenePreflight();
		const promptFolderChoice = sceneTemplateChoice();
		promptFolderChoice.folder.chooseWhenCreatingNote = true;
		await runOnePagePreflight(run2.app, run2.plugin, run2.executor, promptFolderChoice);
		const rows = await form.opened[1].options.computePreview?.({ title: "Opening Scene" });
		expect(rows?.[0]?.text).toBe("Opening Scene");
		expect(rows?.[0]?.diagnostics).toEqual([]);
	});
});
