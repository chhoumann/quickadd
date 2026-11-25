import type { PreflightPlugin } from "src/preflight/collectChoiceRequirements";
import type { ChoiceInputDefinition, NoteInputDefinition, TextInputDefinition } from "src/typedInputs/types";
import type IChoice from "src/types/choices/IChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import { createChoiceExecutor } from "../createChoiceExecutor";
import { createTemplateChoice } from "../preflight/choices";
import { fakeVault, type FakeNote } from "./fakeVault";

/** Two books with their casts, and a scene filed under one of them. */
export const SCENE_FORM_VAULT: readonly FakeNote[] = [
	{ path: "Writing/Fiction/Dune/Dune.md", frontmatter: { type: "work", genre: "Science Fiction" } },
	{ path: "Writing/Fiction/Foundation/Foundation.md", frontmatter: { type: "work", genre: "Science Fiction" } },
	{ path: "Writing/Fiction/Hyperion/Hyperion.md", frontmatter: { type: "work", genre: "Space Opera" } },
	{ path: "Writing/Fiction/Dune/Characters/Paul.md", frontmatter: { type: "character", work: "[[Dune]]" } },
	{ path: "Writing/Fiction/Dune/Characters/Jessica.md", frontmatter: { type: "character", work: "[[Dune]]" } },
	{ path: "Writing/Fiction/Foundation/Characters/Hari Seldon.md", frontmatter: { type: "character", work: "[[Foundation]]" } },
	{ path: "Writing/Fiction/Foundation/Characters/Gaal Dornick.md", frontmatter: { type: "character", work: "[[Foundation]]" } },
	{ path: "Writing/Fiction/Hyperion/Characters/Sol.md", frontmatter: { type: "character", work: "[[Hyperion]]" } },
	{ path: "Writing/Fiction/Dune/Fragments/Arrival.md", frontmatter: { work: "[[Dune]]", characters: ["[[Paul]]"] } },
	{ path: "Templates/Scene.md", content: "# {{title}}\n" },
];

export const WORK_INPUT: NoteInputDefinition = {
	id: "work",
	name: "work",
	label: "Work",
	type: "note",
	filters: { properties: [{ property: "type", operator: "equals", value: "work" }] },
	default: { kind: "active-note" },
};

export const CHARACTERS_INPUT: NoteInputDefinition = {
	id: "characters",
	name: "characters",
	label: "Characters",
	type: "note",
	multi: true,
	required: false,
	filters: {
		properties: [
			{ property: "type", operator: "equals", value: "character" },
			{ property: "work", operator: "equals", value: "{{work}}" },
		],
	},
};

export const TITLE_INPUT: TextInputDefinition = { id: "title", name: "title", label: "Title", type: "text" };

/** A scene's inputs: which book, who is in it, and its title. */
export const SCENE_INPUTS: readonly ChoiceInputDefinition[] = [WORK_INPUT, CHARACTERS_INPUT, TITLE_INPUT];

export const DUNE = "Writing/Fiction/Dune/Dune.md";
export const FOUNDATION = "Writing/Fiction/Foundation/Foundation.md";
export const PAUL = "Writing/Fiction/Dune/Characters/Paul.md";
export const JESSICA = "Writing/Fiction/Dune/Characters/Jessica.md";
export const HARI = "Writing/Fiction/Foundation/Characters/Hari Seldon.md";
export const GAAL = "Writing/Fiction/Foundation/Characters/Gaal Dornick.md";
export const ARRIVAL = "Writing/Fiction/Dune/Fragments/Arrival.md";

export const file = (path: string) => `@file:${path}`;

/** A Template choice that files each scene under its work: `{{work.folder}}/Fragments/{{title}}.md`. */
export function sceneTemplateChoice(inputs: readonly ChoiceInputDefinition[] = SCENE_INPUTS): ITemplateChoice {
	return {
		...createTemplateChoice("Templates/Scene.md"),
		id: "new-scene",
		name: "New Scene",
		folder: {
			enabled: true,
			folders: ["{{work.folder}}/Fragments"],
			chooseWhenCreatingNote: false,
			createInSameFolderAsActiveFile: false,
			chooseFromSubfolders: false,
		},
		fileNameFormat: { enabled: true, format: "{{title}}" },
		inputs: [...inputs],
	};
}

/** The vault, a run started from `activeFile`, and a plugin that finds `choices`. */
export function scenePreflight(options: {
	activeFile?: string;
	variables?: Record<string, unknown>;
	choices?: readonly IChoice[];
	notes?: readonly FakeNote[];
} = {}) {
	const vault = fakeVault([...SCENE_FORM_VAULT, ...(options.notes ?? [])]);
	const executor = createChoiceExecutor();
	executor.triggerContext = { activeFile: options.activeFile ? vault.file(options.activeFile) : null };
	for (const [key, value] of Object.entries(options.variables ?? {})) executor.variables.set(key, value);
	const choices = new Map((options.choices ?? []).map((choice) => [choice.id, choice]));
	const plugin = {
		settings: {
			inputPrompt: "single-line",
			globalVariables: {},
			useSelectionAsCaptureValue: false,
			enableTemplatePropertyTypes: false,
		},
		findChoiceById: (id: string) => choices.get(id) ?? null,
	} as unknown as PreflightPlugin;
	return { ...vault, executor, plugin };
}
