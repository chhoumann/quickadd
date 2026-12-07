import { createCaptureChoice, createPreflightPlugin, createTemplateChoice } from "../../tests/helpers/preflight/choices";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type IChoice from "src/types/choices/IChoice";
import type IMacroChoice from "src/types/choices/IMacroChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import { CommandType } from "src/types/macros/CommandType";
import type { ICommand } from "src/types/macros/ICommand";
import type { IUserScript } from "src/types/macros/IUserScript";
import type { INestedChoiceCommand } from "src/types/macros/QuickCommands/INestedChoiceCommand";
import { QA_INTERNAL_CAPTURE_TARGET_FILE_PATH, QA_INTERNAL_DATE_ORIGIN } from "src/constants";
import { collectChoiceRequirements, getUnresolvedRequirements } from "./collectChoiceRequirements";
import { buildDiscoveryFormPlan, resolveDiscoveryFieldRequirement } from "./discoveryFormPlan";
import type { FieldRequirement } from "./fieldRequirements";
import { captureTargetKeyFor, isCaptureTargetKey, readPreselectedCaptureTarget } from "./captureTargetKey";

const { isFolderMock, loadUserScriptMock } = vi.hoisted(() => ({
	isFolderMock: vi.fn((_app: unknown, _path: string) => false),
	loadUserScriptMock: vi.fn(),
}));
vi.mock("src/utils/vaultQueries", () => ({
	getMarkdownFilesInFolder: () => [],
	getMarkdownFilesMatchingFilter: () => [],
	getMarkdownFilesWithTag: () => [],
	getMarkdownFilesWithProperty: () => [],
	isFolder: isFolderMock,
}));
vi.mock("src/utils/templateFolderUtils", () => ({
	getTemplateFile: (_app: App, path: string) => ({ path }),
}));
vi.mock("src/logger/logManager", () => ({ log: { logMessage: vi.fn(), logWarning: vi.fn() } }));
vi.mock("src/utils/userScript", async (importOriginal) => ({
	...(await importOriginal<object>()),
	loadUserScript: loadUserScriptMock,
}));

const FOLDERS = new Set(["Projects", "Inbox"]);
let selection = "";
let templateBody = "";
const app = {
	vault: {
		cachedRead: async () => templateBody,
		getAbstractFileByPath: () => null,
		getMarkdownFiles: () => [],
	},
	metadataCache: { getFileCache: () => null },
	workspace: {
		getActiveViewOfType: () => ({ editor: { getSelection: () => selection } }),
		getActiveFile: () => null,
	},
} as unknown as App;
const plugin = { ...createPreflightPlugin(), findChoiceById: () => null } as never;

function executor(variables: Record<string, unknown> = {}): IChoiceExecutor {
	return {
		...createChoiceExecutor(),
		execute: vi.fn(),
		variables: new Map(Object.entries(variables)),
	};
}

function nested(choice: IChoice, id: string): INestedChoiceCommand {
	return { id, name: choice.name, type: CommandType.NestedChoice, choice };
}

function script(id: string): IUserScript {
	return { id, name: "Script", type: CommandType.UserScript, path: "script.js", settings: {} };
}

function macro(...commands: ICommand[]): IMacroChoice {
	return {
		id: "macro", name: "Macro", type: "Macro", command: false, runOnStartup: false,
		macro: { id: "macro", name: "Macro", commands },
	};
}

function note(overrides: Partial<ITemplateChoice> = {}): ITemplateChoice {
	return {
		...createTemplateChoice("Templates/Note.md"),
		id: "tpl", name: "Note", discoverExistingNotesBeforeCreate: true,
		...overrides,
	};
}

function capture(id: string, captureTo: string, format: string, overrides: Partial<ICaptureChoice> = {}): ICaptureChoice {
	return {
		...createCaptureChoice(captureTo),
		id, name: `Capture ${id}`, format: { enabled: true, format },
		...overrides,
	};
}

function fieldLine(field: FieldRequirement): string {
	const flags = [
		field.optional ? "optional" : "",
		field.pathContext ? "path" : "",
		field.runtimeOnly ? "runtimeOnly" : "",
		field.defaultValue ? `default=${field.defaultValue}` : "",
	].filter(Boolean).join(",");
	return `${field.id} | ${field.type} | group=${field.group?.id ?? "-"}${flags ? ` | ${flags}` : ""}`;
}

/** Everything a discovery form plan decides, as text a diff can read. */
async function describeDiscoveryForm(choice: IChoice, variables: Record<string, unknown> = {}) {
	const plan = await buildDiscoveryFormPlan(app, plugin, executor(variables), choice);
	if (!plan) return null;
	return {
		fields: plan.requirements.map(fieldLine),
		steps: plan.steps.map((step) => {
			const bindings = [...step.bindings].map(([id, { variable, condition }]) => {
				const when = condition ? ` when ${condition.noteId}${condition.includeExisting ? " or existing" : ""}` : "";
				return `${id} -> ${variable}${when}`;
			});
			return `${step.occurrenceId} (${step.choiceId})${step.noteId ? ` picks ${step.noteId}` : ""}: ${bindings.join("; ")}`;
		}),
		hiddenUntilPicked: [...plan.config.visibleForNotes.keys()],
		usages: [...plan.config.fieldUsages].map(([id, usages]) =>
			`${id}: ${usages.map((usage) => usage.kind === "always"
				? "always"
				: `${usage.noteId}${usage.existing ? "+existing" : ""}`).join(", ")}`),
	};
}

async function describeFlatForm(choice: IChoice, variables: Record<string, unknown> = {}) {
	const run = executor(variables);
	const requirements = await collectChoiceRequirements(app, plugin, run, choice);
	return getUnresolvedRequirements(requirements, run.variables).map(fieldLine);
}

beforeEach(() => {
	selection = "";
	templateBody = "{{VALUE}} {{VALUE:shared}} {{VALUE:body|optional}}";
	isFolderMock.mockImplementation((_app, path) => FOLDERS.has(path));
	loadUserScriptMock.mockResolvedValue({
		script: { quickadd: { inputs: [{ id: "fromScript", type: "text" }, { id: "shared", type: "text" }] } },
		settings: undefined,
	});
});

describe("what the two one-page forms ask for", () => {
	const everyStepKind = () => {
		const choice = macro(
			nested(note({
				existingNoteAction: "appendBottom",
				folder: { ...note().folder, enabled: true, folders: ["Notes/{{VALUE:area}}"] },
			}), "note"),
			nested(capture("cap-a", "Projects", "{{VALUE}} {{VALUE:shared|optional}}", { dateOrigin: { kind: "ask" } }), "first"),
			nested(capture("cap-b", "Inbox.md", "{{VALUE}} {{VALUE:body|type:multiline}}"), "second"),
			script("script"),
		);
		choice.dateOrigin = { kind: "ask" };
		return choice;
	};

	it("pins the discovery form of a macro with every kind of step", async () => {
		selection = "Selected text";
		expect(await describeDiscoveryForm(everyStepKind())).toMatchInlineSnapshot(`
			{
			  "fields": [
			    "__qa.dateOrigin | date | group=-",
			    "__qa.note.note | text | group=note | path",
			    "area | text | group=note | path",
			    "shared | text | group=note",
			    "body | textarea | group=note",
			    "__qa.captureTargetFilePath.cap-a | dropdown | group=first",
			    "__qa.value.first | text | group=first | default=Selected text",
			    "__qa.value.second | text | group=second | default=Selected text",
			    "fromScript | text | group=script",
			  ],
			  "hiddenUntilPicked": [
			    "area",
			  ],
			  "steps": [
			    "macro (macro): __qa.dateOrigin -> __qa.dateOrigin",
			    "note (tpl) picks __qa.note.note: area -> area when __qa.note.note; shared -> shared when __qa.note.note or existing; body -> body when __qa.note.note or existing",
			    "first (cap-a): __qa.dateOrigin -> __qa.dateOrigin; __qa.captureTargetFilePath.cap-a -> __qa.captureTargetFilePath.cap-a; __qa.value.first -> value; shared -> shared",
			    "second (cap-b): __qa.value.second -> value; body -> body",
			    "script (script): fromScript -> fromScript; shared -> shared",
			  ],
			  "usages": [
			    "__qa.dateOrigin: always, always",
			    "area: __qa.note.note",
			    "shared: __qa.note.note+existing, always, always",
			    "body: __qa.note.note+existing, always",
			    "__qa.captureTargetFilePath.cap-a: always",
			    "__qa.value.first: always",
			    "__qa.value.second: always",
			    "fromScript: always",
			  ],
			}
		`);
	});

	it("pins the flat form of the same macro", async () => {
		expect(await describeFlatForm(everyStepKind())).toMatchInlineSnapshot(`
			[
			  "__qa.dateOrigin | date | group=-",
			  "area | text | group=tpl | path",
			  "value | text | group=tpl | runtimeOnly",
			  "shared | text | group=tpl",
			  "body | textarea | group=tpl",
			  "__qa.captureTargetFilePath.cap-a | dropdown | group=cap-a",
			  "fromScript | text | group=script",
			]
		`);
	});

	it("pins both forms once some inputs are already answered", async () => {
		const answered = { shared: "Ada", [QA_INTERNAL_DATE_ORIGIN]: "@date:2026-09-07" };
		expect(await describeDiscoveryForm(everyStepKind(), answered)).toMatchInlineSnapshot(`
			{
			  "fields": [
			    "__qa.note.note | text | group=note | path",
			    "area | text | group=note | path",
			    "body | textarea | group=note",
			    "__qa.captureTargetFilePath.cap-a | dropdown | group=first",
			    "__qa.value.first | text | group=first",
			    "__qa.value.second | text | group=second",
			    "fromScript | text | group=script",
			  ],
			  "hiddenUntilPicked": [
			    "area",
			  ],
			  "steps": [
			    "note (tpl) picks __qa.note.note: area -> area when __qa.note.note; body -> body when __qa.note.note or existing",
			    "first (cap-a): __qa.captureTargetFilePath.cap-a -> __qa.captureTargetFilePath.cap-a; __qa.value.first -> value",
			    "second (cap-b): __qa.value.second -> value; body -> body",
			    "script (script): fromScript -> fromScript",
			  ],
			  "usages": [
			    "area: __qa.note.note",
			    "body: __qa.note.note+existing, always",
			    "__qa.captureTargetFilePath.cap-a: always",
			    "__qa.value.first: always",
			    "__qa.value.second: always",
			    "fromScript: always",
			  ],
			}
		`);
		expect(await describeFlatForm(everyStepKind(), answered)).toMatchInlineSnapshot(`
			[
			  "area | text | group=tpl | path",
			  "value | text | group=tpl | runtimeOnly",
			  "body | textarea | group=tpl",
			  "__qa.captureTargetFilePath.cap-a | dropdown | group=cap-a",
			  "fromScript | text | group=script",
			]
		`);
	});

	it("pins the discovery form of a Template run on its own, under a caller's picked day", async () => {
		const choice = note({
			existingNoteAction: "overwrite",
			templatePath: "Templates/{{VALUE:source}}.md",
			folder: { ...note().folder, enabled: true, folders: ["Notes/{{VALUE:area}}"] },
		});
		const run = executor();
		run.callerDay = "pick";
		const plan = await buildDiscoveryFormPlan(app, plugin, run, choice);
		expect(plan?.requirements.map(fieldLine)).toMatchInlineSnapshot(`
			[
			  "__qa.note.tpl | text | group=tpl | path",
			  "__qa.dateOrigin | date | group=tpl",
			  "source | text | group=tpl | path",
			  "area | text | group=tpl | path",
			]
		`);
		expect([...plan?.config.visibleForNotes ?? []].map(([id, conditions]) =>
			`${id}: ${conditions.map((condition) => condition.includeExisting ? "create or existing" : "create").join(", ")}`,
		)).toMatchInlineSnapshot(`
			[
			  "__qa.dateOrigin: create or existing",
			  "source: create or existing",
			  "area: create",
			]
		`);
	});

	it("asks for both capture targets in either form when the one-target alias is set", async () => {
		const choice = macro(
			nested(note(), "note"),
			nested(capture("cap-a", "Projects", "{{VALUE}}"), "first"),
			nested(capture("cap-b", "Inbox", "{{VALUE}}"), "second"),
		);
		const targets = [captureTargetKeyFor("cap-a"), captureTargetKeyFor("cap-b")];
		const alias = { [QA_INTERNAL_CAPTURE_TARGET_FILE_PATH]: "Projects/Shared.md" };

		const run = executor(alias);
		const plan = await buildDiscoveryFormPlan(app, plugin, run, choice);
		expect(plan?.requirements.map((field) => field.id).filter(isCaptureTargetKey)).toEqual(targets);
		// Neither Capture may take the alias, or both would write to one note.
		expect(readPreselectedCaptureTarget(run.variables, "cap-a")).toBeUndefined();
		expect(readPreselectedCaptureTarget(run.variables, "cap-b")).toBeUndefined();

		const flat = await collectChoiceRequirements(app, plugin, executor(alias), choice);
		expect(getUnresolvedRequirements(flat, new Map(Object.entries(alias)))
			.map((field) => field.id).filter(isCaptureTargetKey)).toEqual(targets);
	});
	it("gives a text field two steps share the wider text area in either form", async () => {
		const choice = macro(
			nested(note(), "note"),
			nested(capture("cap-a", "Inbox.md", "{{VALUE:detail}}"), "first"),
			nested(capture("cap-b", "Inbox.md", "{{VALUE:detail|type:multiline}}"), "second"),
		);

		const plan = await buildDiscoveryFormPlan(app, plugin, executor(), choice);
		const usages = plan?.config.fieldUsages.get("detail");
		if (!usages) throw new Error("Expected the shared field");
		// What the modal renders: the field as the picked notes leave it.
		expect(resolveDiscoveryFieldRequirement(usages, new Map())?.type).toBe("textarea");

		const flat = await collectChoiceRequirements(app, plugin, executor(), choice);
		expect(flat.find((field) => field.id === "detail")?.type).toBe("textarea");
	});

	const bothForms = async (choice: IChoice) => {
		const plan = await buildDiscoveryFormPlan(app, plugin, executor(), choice);
		const flat = await describeFlatForm(choice);
		return {
			bound: [...new Set(plan?.steps.flatMap((step) =>
				[...step.bindings.values()].map((binding) => binding.variable)))].sort(),
			flat: flat.map((line) => line.split(" | ")[0]).sort(),
		};
	};

	it("binds, step by step, exactly the inputs the flat form asks for", async () => {
		const { bound, flat } = await bothForms(everyStepKind());
		expect(bound).toEqual(flat);
	});

	it("asks for a step's own day in the discovery form only, which prepares each step apart", async () => {
		const choice = macro(
			nested(note(), "note"),
			nested(capture("cap-a", "Inbox.md", "{{VALUE}}", { dateOrigin: { kind: "ask" } }), "first"),
		);

		const plan = await buildDiscoveryFormPlan(app, plugin, executor(), choice);
		expect(plan?.steps.map((step) => [step.occurrenceId, step.bindings.has(QA_INTERNAL_DATE_ORIGIN)]))
			.toEqual([["note", false], ["first", true]]);

		// The flat form leaves that day to the step, which asks when it runs.
		const flat = await collectChoiceRequirements(app, plugin, executor(), choice);
		expect(flat.map((field) => field.id)).not.toContain(QA_INTERNAL_DATE_ORIGIN);
	});

	it("leaves out only the title of a Template run on its own, which the note picker answers", async () => {
		const { bound, flat } = await bothForms(note({
			folder: { ...note().folder, enabled: true, folders: ["Notes/{{VALUE:area}}"] },
		}));
		expect(flat).toContain("value");
		expect(bound).toEqual(flat.filter((id) => id !== "value"));
	});
});

describe("one place decides what a run needs", () => {
	const SRC = join(__dirname, "..");
	const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sources(path);
		return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
	});
	const callers = (call: string) => sources(SRC)
		.filter((path) => readFileSync(path, "utf8").includes(call))
		.map((path) => relative(SRC, path).split(sep).join("/"));

	// A second scanner or a second walk over a macro's steps is a second answer
	// to "what does this run need?", and the two forms would drift apart again.
	it("scans format strings for inputs in collectRunRequirements' module only", () => {
		expect(callers("new RequirementCollector(")).toEqual(["preflight/collectChoiceRequirements.ts"]);
	});

	it("walks a macro's steps for inputs in collectRunRequirements' module only", () => {
		expect(callers("buildFormRoster(")).toEqual([
			"preflight/collectChoiceRequirements.ts",
			"preflight/macroFormRoster.ts",
		]);
	});
});
