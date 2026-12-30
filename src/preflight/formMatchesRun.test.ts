import moment from "moment";
import type { App, TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
import { ChoiceExecutor } from "src/choiceExecutor";
import { CompleteFormatter } from "src/formatters/completeFormatter";
import type { FieldToken } from "src/formatters/inputTokens";
import type { ParsedFileToken } from "src/utils/fileSyntax";
import type { PromptContext } from "src/formatters/tokenPipeline";
import { FieldSuggestionParser } from "src/utils/FieldSuggestionParser";
import InputSuggester from "src/gui/InputSuggester/inputSuggester";
import { LogManager } from "src/logger/logManager";
import type { ILogger } from "src/logger/ilogger";
import { DEFAULT_SETTINGS } from "src/settings";
import { settingsStore } from "src/settingsStore";
import { createCaptureChoice, createMacroChoice, createTemplateChoice } from "src/types/choices/createChoice";
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type IChoice from "src/types/choices/IChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import type { ICommand } from "src/types/macros/commands";
import { createNestedChoiceCommand, createObsidianCommand, createOpenFileCommand } from "src/types/macros/createCommand";
import type { FieldRequirement } from "./fieldRequirements";
import { collectChoiceRequirements, getUnresolvedRequirements } from "./collectChoiceRequirements";

/**
 * The form is right when it asks what the run would. So every case here runs
 * twice against the same in-memory vault: the form is collected, and the real
 * executor and engines run the choice step by step with each prompt logged.
 */

interface Ask {
	key: string;
	label?: string;
	defaultValue?: string;
}

/** The day every date prompt answers: noon local time, so it is March 4 in any timezone. */
const PICKED_DAY = `@date:${new Date(2025, 2, 4, 12).toISOString()}`;

let asked: Ask[];
let problems: string[];

function answerPrompts(): void {
	const answer = <T>(ask: Ask, value: T): T => {
		asked.push(ask);
		return value;
	};
	const prompts = {
		async promptForValue(this: {
			valuePromptContext?: PromptContext;
			shouldUseSelectionForValue(): boolean;
			getSelectedTextForValue(): Promise<string>;
		}) {
			const selected = this.shouldUseSelectionForValue() ? await this.getSelectedTextForValue() : "";
			if (selected) return selected;
			const { label, defaultValue } = this.valuePromptContext ?? {};
			return answer({ key: "value", label, defaultValue }, "typed value");
		},
		async promptForVariable(name: string, context: PromptContext) {
			const { variableKey = name, label = name, defaultValue } = context;
			const value = context.type === "VDATE" ? PICKED_DAY : `typed ${name}`;
			return answer({ key: variableKey, label, defaultValue: defaultValue || undefined }, value);
		},
		async promptForVariableList(name: string, defaults: string[], { variableKey = name, label = name }: PromptContext) {
			return answer({ key: variableKey, label, defaultValue: defaults.join(" + ") || undefined }, ["typed entry"]);
		},
		async suggestForValue(options: string[], _custom: boolean, { variableKey = "" }: PromptContext) {
			return answer({ key: variableKey }, options[0]);
		},
		async suggestForField(specifier: string) {
			const { name, label } = FieldSuggestionParser.parse(specifier) as FieldToken["parsed"];
			return answer({ key: name ?? `FIELD:${specifier}`, label }, "picked");
		},
		async suggestForFile({ variableKey }: ParsedFileToken) {
			return answer({ key: variableKey }, "@file:People/Ann.md");
		},
		async promptForMathValue() {
			return answer({ key: "mvalue" }, "2");
		},
	};
	for (const [name, prompt] of Object.entries(prompts)) {
		vi.spyOn(CompleteFormatter.prototype as unknown as Record<string, () => unknown>, name)
			.mockImplementation(prompt as () => unknown);
	}
}

interface Scenario {
	choice: IChoice;
	notes?: Record<string, string>;
	globals?: Record<string, string>;
	/** Answers the run already has. */
	variables?: Record<string, unknown>;
	selection?: string;
	/** The note that the caller names with `current=`. */
	current?: string;
	/** What each Obsidian command of the Macro does. */
	commands?: Record<string, (memory: ReturnType<typeof createMemoryApp>) => void>;
}

/** Where the vaults keep their daily and weekly notes. */
const PERIODIC_NOTES = {
	daily: { enabled: true, folder: "Journal", format: "YYYY-MM-DD" },
	weekly: { enabled: true, folder: "Weeks", format: "gggg-[W]ww" },
};

function vaultFor({ choice, notes = {}, globals = {}, variables = {}, selection, current, commands = {} }: Scenario) {
	const memory = createMemoryApp({ "Active.md": "", "Inbox.md": "# Inbox\n", "People/Ann.md": "", "People/2026/Bo.md": "", ...notes });
	memory.spies.workspace.getActiveFile.mockReturnValue(memory.file("Active.md"));
	memory.spies.plugins.plugins["periodic-notes"] = { settings: PERIODIC_NOTES };
	if (selection !== undefined) {
		memory.spies.workspace.getActiveViewOfType.mockReturnValue({
			file: memory.file("Active.md"), getMode: () => "source", editor: { getSelection: () => selection },
		});
	}
	Object.assign(memory.spies.workspace, {
		getLeaf: () => ({
			openFile: async (file: TFile) => {
				memory.spies.workspace.getActiveFile.mockReturnValue(file);
				memory.spies.workspace.getActiveViewOfType.mockReturnValue(null);
			},
			getViewState: () => ({}), setViewState: async () => {},
		}),
		setActiveLeaf: () => {}, revealLeaf: async () => {}, iterateAllLeaves: () => {},
	});
	Object.assign(memory.app, { commands: {
		commands: Object.fromEntries(Object.keys(commands).map((id) => [id, { id }])),
		executeCommandById: (id: string) => { commands[id](memory); return true; },
	} });
	const settings = { ...DEFAULT_SETTINGS, choices: [choice], globalVariables: globals, onePageInputEnabled: false };
	settingsStore.setState(settings);
	const plugin = { app: memory.app, settings, findChoiceById: () => null } as never;
	const executor = new ChoiceExecutor(memory.app as App, plugin);
	for (const [key, value] of Object.entries(variables)) executor.variables.set(key, value);
	if (current) executor.setCurrentFile(memory.file(current));
	return { ...memory, plugin, executor };
}

async function formFor(scenario: Scenario): Promise<FieldRequirement[]> {
	const { app, plugin, executor } = vaultFor(scenario);
	const requirements = await collectChoiceRequirements(app, plugin, executor, structuredClone(scenario.choice), {
		seedCaptureSelectionAsValue: true,
	});
	return getUnresolvedRequirements(requirements, executor.variables);
}

async function askedByRun(scenario: Scenario): Promise<Ask[]> {
	asked = [];
	const { executor } = vaultFor(scenario);
	await executor.execute(structuredClone(scenario.choice));
	return asked;
}

const template = (configure: Partial<ITemplateChoice> & { fileName?: string; folders?: string[] } = {}): ITemplateChoice => {
	const { fileName = "New note", folders, ...rest } = configure;
	const choice = createTemplateChoice("Template");
	return {
		...choice,
		templatePath: "Body.md",
		fileExistsBehavior: { kind: "apply", mode: "increment" },
		fileNameFormat: { enabled: true, format: fileName },
		folder: { ...choice.folder, enabled: !!folders, folders: folders ?? [] },
		...rest,
	};
};

const capture = (format: string, configure: Partial<ICaptureChoice> = {}): ICaptureChoice => ({
	...createCaptureChoice("Capture"),
	captureTo: "Inbox.md",
	prepend: true,
	format: { enabled: true, format },
	createFileIfItDoesntExist: { enabled: true, createWithTemplate: false, template: "" },
	...configure,
});

const macro = (...steps: Array<IChoice | ICommand>): IChoice => {
	const choice = createMacroChoice("Macro");
	choice.macro.commands = steps.map((step) => ("command" in step ? createNestedChoiceCommand(step) : step));
	return choice;
};

const lineTarget = (after: string): Partial<ICaptureChoice> => ({
	prepend: false,
	insertAfter: { ...createCaptureChoice("").insertAfter, enabled: true, after, createIfNotFound: true, createIfNotFoundLocation: "top" },
});

const newNoteFrom = (template: string): Partial<ICaptureChoice> => ({
	createFileIfItDoesntExist: { enabled: true, createWithTemplate: true, template },
});

const FILE_IN = (folder: string) => `FILE:folder=${folder}|mode=name`;
/** What the form lists before any answer is in: a picker that waits for one is listed by its placeholder. */
const listed = async (scenario: Scenario) => (await formFor(scenario)).map((field) => field.id);

/** The run's names for the form's fields, once the form has the run's answers. */
async function answeredForm(scenario: Scenario): Promise<string[]> {
	asked = [];
	const { executor } = vaultFor(scenario);
	await executor.execute(structuredClone(scenario.choice));
	// The run keeps the answer to a plain {{VALUE}} to itself. The form gives it one.
	if (asked.some(({ key }) => key === "value")) executor.variables.set("value", "typed value");
	return Promise.all((await formFor(scenario)).map(async ({ id, dependsOn }) =>
		(await dependsOn?.resolve(executor.variables))?.id ?? id));
}

beforeEach(() => {
	vi.stubGlobal("moment", moment);
	vi.useFakeTimers({ now: new Date(2026, 1, 28, 11, 45), toFake: ["Date"] });
	problems = [];
	LogManager.loggers = [{
		logError: (problem: unknown) => problems.push(String(problem)), logWarning: () => {}, logMessage: () => {},
	} as unknown as ILogger];
	answerPrompts();
});

afterEach(() => {
	expect(problems).toEqual([]);
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("the form lists exactly what the run asks", () => {
	const cases: Array<[string, Scenario, string[]]> = [
		["a typed list, wherever its name is reused in the same text", {
			choice: capture("{{VALUE:Aliases}} {{VALUE:aliases|multi}} {{VALUE:aliases}}"),
		}, ["aliases"]],

		["every kind of placeholder, in the order the text reads", {
			choice: capture("{{VALUE}} {{FILE:People}} {{MVALUE}} {{FIELD:status}} {{VALUE:topic}} {{VDATE:due,YYYY-MM-DD}}"),
		}, ["value", FILE_IN("People"), "mvalue", "FIELD:status", "topic", "due"]],

		["a Template's path, folder, file name and content", {
			choice: template({ templatePath: "Body.md", folders: ["Work/{{VALUE:client}}"], fileName: "{{VDATE:due,YYYY}} {{VALUE}}" }),
			notes: { "Body.md": "{{VALUE:client}} {{VALUE:summary}}" },
		}, ["client", "due", "value", "summary"]],

		// An included template's fields used to be listed after the including text's.
		["an included template's fields where the template is included", {
			choice: template(),
			notes: { "Body.md": "{{TEMPLATE:Header.md}} {{VALUE:summary}}", "Header.md": "{{VALUE:heading}} {{VDATE:day,YYYY}}" },
		}, ["heading", "day", "summary"]],

		["a template included by a Capture's global snippet", {
			choice: capture("{{GLOBAL_VAR:footer}}"),
			notes: { "Footer.md": "{{VALUE:signature}}" },
			globals: { footer: "{{TEMPLATE:Footer.md}}" },
		}, ["signature"]],

		["one field for a name written in two letter cases", {
			choice: template({ fileName: "{{VALUE:Topic}}" }),
			notes: { "Body.md": "{{VALUE:topic}} {{FIELD:subject|name:TOPIC}}" },
		}, ["Topic"]],

		["one field for a name two steps of a Macro write in different letter cases", {
			choice: macro(capture("{{VALUE:Topic}}"), capture("{{VALUE:topic}} {{VALUE:more}}")),
		}, ["Topic", "more"]],

		["two fields for dates whose names differ in letter case", {
			choice: capture("{{VDATE:start,YYYY}} {{VDATE:Start,YYYY}}"),
		}, ["start", "Start"]],

		["a date whose name was answered up front in another letter case", {
			choice: capture("{{VDATE:Due,YYYY}} {{VALUE:TOPIC}}"),
			variables: { due: "2025-01-02", topic: "given" },
		}, ["Due"]],

		["a picker whose folder holds a date", {
			choice: capture("{{FILE:People/{{DATE:YYYY}}}}"),
		}, [FILE_IN("People/2026")]],

		["a picker whose folder holds a periodic note's path", {
			choice: capture("{{FILE:People/{{DAILY}}}}"),
		}, [FILE_IN("People/Journal/2026-02-28")]],

		["a name that holds a date", {
			choice: capture("{{VALUE:note {{DATE:YYYY}}}}"),
		}, ["note 2026"]],

		["a date whose default no parser understands", {
			choice: capture("{{VDATE:due,YYYY|one of these days}}"),
		}, ["due"]],

		["a picker around an answer that was given up front", {
			choice: capture("{{FILE:People/{{VALUE:year}}}}"),
			variables: { year: "2026" },
		}, [FILE_IN("People/2026")]],

		["a picker around a date that was given up front, in the format of its {{VDATE}}", {
			choice: capture("{{VDATE:when,YYYY}} {{FILE:People/{{VALUE:when}}}}"),
			variables: { when: "2026-10-02" },
		}, [FILE_IN("People/2026")]],

		["a picker around a date that was given up front, in the format an earlier step writes it", {
			choice: macro(capture("{{VDATE:when,YYYY}}"), capture("{{FILE:People/{{VALUE:when}}}}")),
			variables: { when: "2026-10-02" },
		}, [FILE_IN("People/2026")]],

		["nothing for a placeholder inside the selected text", {
			choice: capture("{{SELECTED}} {{VALUE:text}}"),
			selection: "quotes {{VALUE:x}}",
		}, ["text"]],

		["a date around whose answer a later picker is read, not around one given up front in another letter case", {
			choice: capture("{{VDATE:Team,YYYY}} {{FILE:People/{{VALUE:Team}}}}"),
			variables: { team: "2026" },
		}, ["Team", "FILE:folder=People/{{VALUE:Team}}|mode=name"]],

		["a math expression that was given up front as an empty text", {
			choice: capture("{{MVALUE}}"),
			variables: { mvalue: "" },
		}, ["mvalue"]],

		["a picker around the selected text a Capture takes as its {{VALUE}}", {
			choice: capture("{{VALUE}} {{FILE:People/{{VALUE}}}}"),
			selection: "2026",
		}, [FILE_IN("People/2026")]],

		["a picker around the selected text a Macro's Capture takes, in the step before it as well", {
			choice: macro(template({ fileName: "{{FILE:People/{{VALUE}}}}" }), capture("{{VALUE}}")),
			notes: { "Body.md": "" },
			selection: "2026",
		}, [FILE_IN("People/2026")]],

		["nothing from settings a Capture to the active note does not use", {
			choice: capture("{{VALUE:text}}", {
				captureTo: "{{VALUE:unused target}}",
				captureToActiveFile: true,
				activeFileWritePosition: "bottom",
				...newNoteFrom("Body.md"),
			}),
			notes: { "Body.md": "{{VALUE:unused template}}" },
		}, ["text"]],

		["a new note's template between the capture text and the line it goes after", {
			choice: capture("{{VALUE:text}}", {
				captureTo: "Fresh.md",
				...newNoteFrom("Body.md"),
				...lineTarget("## {{VALUE:heading}}"),
			}),
			notes: { "Body.md": "{{VALUE:owner}}" },
		}, ["text", "owner", "heading"]],

		...["Inbox.md", "Inbox", " /Inbox ", "{{GLOBAL_VAR:inbox}}", "{{VALUE:note}}", "{{VALUE:sale}}", "Log {{DATE:YYYY}}"]
			.map((captureTo): [string, Scenario, string[]] => [`nothing from a new note's template when "${captureTo}" names a note that exists`, {
				choice: capture("{{VALUE:text}}", { captureTo, ...newNoteFrom("Body.md") }),
				notes: { "Body.md": "{{VALUE:owner}}", "Log 2026.md": "", "50%> off.md": "" },
				globals: { inbox: "Inbox" },
				variables: { note: "Inbox", sale: "50%> off" },
			}, ["text"]]),

		["nothing from a new note's template in a Macro's first step, to a note that exists", {
			choice: macro(capture("{{VALUE:text|default:{{SELECTED}}}}", newNoteFrom("Body.md")), capture("{{VALUE:more}}")),
			notes: { "Body.md": "{{VALUE:owner}}" },
			selection: "words",
		}, ["text", "more"]],

		["nothing from a new note's template for a property of a note that exists", {
			choice: capture("{{VALUE:text}}", { ...newNoteFrom("Body.md"), propertyCapture: { property: { kind: "named", format: "mood" }, action: "set", createIfMissing: true, sort: "none" } }),
			notes: { "Body.md": "{{VALUE:owner}}" },
		}, ["text"]],
	];

	it.each(cases)("%s", async (_name, scenario, expected) => {
		expect(await listed(scenario)).toEqual(expected);
		expect((await askedByRun(scenario)).map((ask) => ask.key).sort()).toEqual((await answeredForm(scenario)).sort());
	});
});

// The form opens before the first step. It must list what a later Capture asks for, or `quickadd:run` starts a run that it cannot finish.
describe("a new note's template, when the note that is there now is not the one the run captures to", () => {
	const log = (captureTo: string) => capture("{{VALUE:text}}", { captureTo, ...newNoteFrom("Log.md") });
	const clearInbox = createObsidianCommand("Clear inbox", "test:clear-inbox");
	const commands: Scenario["commands"] = {
		"test:clear-inbox": (memory) => void memory.app.fileManager.trashFile(memory.file("Inbox.md")),
	};
	const clearingScript = "```js quickadd\nawait this.app.fileManager.trashFile(this.app.vault.getAbstractFileByPath('Inbox.md'));\nreturn '';\n```";
	const onCard = (id: string): IChoice => ({ ...log("Board.canvas"), captureToCanvasNodeId: id }) as IChoice;
	const notes = {
		"Body.md": "", "Log.md": "{{VALUE:owner}}", "Logs/Active.md": "", "Logs/Log Active.md": "", "Clear.md": clearingScript,
		"Board.canvas": JSON.stringify({ nodes: [
			{ id: "missing", type: "file", file: "Cards/New.md", x: 0, y: 0, width: 9, height: 9 },
			{ id: "text", type: "text", text: "", x: 0, y: 20, width: 9, height: 9 },
		], edges: [] }),
	};

	it.each([
		["a Template opens another note", { choice: macro(template({ openFile: true, fileName: "Project" }), log("Logs/{{FILENAMECURRENT}}")) }],
		["a step opens another note", { choice: macro(createOpenFileCommand("Inbox.md"), log("Logs/{{FILENAMECURRENT}}")) }],
		["the caller names another note", { choice: log("Logs/{{FILENAMECURRENT}}"), current: "Inbox.md" }],
		["a Template opens a note without a selection", { choice: macro(template({ openFile: true }), log("Logs/Log {{SELECTED}}")), selection: "Active" }],
		["a command deletes the note", { choice: macro(clearInbox, log("Inbox.md")), commands }],
		["a command deletes the note before another step", { choice: macro(clearInbox, template(), log("Inbox.md")), commands }],
		["a command deletes the active note", {
			choice: macro(clearInbox, { ...log(""), captureToActiveFile: true, activeFileWritePosition: "bottom" } as IChoice), commands, current: "Inbox.md",
		}],
		["a Template's script deletes the note", { choice: macro(template({ templatePath: "Clear.md" }), log("Inbox.md")) }],
		["a Capture's script deletes the note", { choice: macro(capture(clearingScript, { captureTo: "Active.md" }), log("Inbox.md")) }],
		["the capture goes to a Canvas card whose note is missing", { choice: onCard("missing") }],
	] as Array<[string, Scenario]>)("is read when %s", async (_name, scenario) => {
		const seeded = { ...scenario, notes };

		expect((await formFor(seeded)).map((field) => field.id)).toEqual(["text", "owner"]);
		expect((await askedByRun(seeded)).map((ask) => ask.key)).toEqual(["text", "owner"]);
	});

	it("is read when random text in the path can name another note", async () => {
		const seeded = { choice: log("Logs/{{RANDOM:1}}"), notes: { ...notes, "Logs/A.md": "" } };

		vi.spyOn(Math, "random").mockReturnValue(0);
		expect((await formFor(seeded)).map((field) => field.id)).toEqual(["text", "owner"]);
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		expect((await askedByRun(seeded)).map((ask) => ask.key)).toEqual(["text", "owner"]);
	});

	it("is read when the target is a tag that a note is named after", async () => {
		const seeded = { choice: log("#inbox"), notes: { ...notes, "#inbox.md": "" } };
		vi.spyOn(InputSuggester, "Suggest").mockResolvedValue("Logs/New.md");

		expect((await formFor(seeded)).map((field) => field.id)).toEqual([expect.stringContaining("captureTarget"), "text", "owner"]);
		expect((await askedByRun(seeded)).map((ask) => ask.key)).toEqual(["text", "owner"]);
	});

	// The form cannot rule out that the template is needed, so it asks one question too many rather than one too few.
	it.each([
		["a Macro's later step", macro(template(), log("Inbox.md"))],
		["a Canvas text card", onCard("text")],
	])("is read for %s, although the run does not use it there", async (_name, choice) => {
		expect((await formFor({ choice, notes })).map((field) => field.id)).toEqual(["text", "owner"]);
		expect((await askedByRun({ choice, notes })).map((ask) => ask.key)).toEqual(["text"]);
	});
});

describe("the form asks in the run's words", () => {
	const cases: Array<[string, Scenario, Partial<FieldRequirement> & { id: string }]> = [
		["a default that holds a date", {
			choice: capture("{{VALUE:entry|default:Log {{DATE:YYYY-MM-DD}}}}"),
		}, { id: "entry", label: "entry", defaultValue: "Log 2026-02-28" }],

		["a default that holds a date, with One entry per line", {
			choice: capture("- {{VALUE|label:Tasks|default:Log {{DATE:YYYY-MM-DD}}}}", { eachLine: true }),
		}, { id: "value", label: "Tasks", defaultValue: "Log 2026-02-28" }],

		["a default that holds the time, with One entry per line", {
			choice: capture("- {{VALUE|label:Tasks|default:At {{TIME}}}}", { eachLine: true }),
		}, { id: "value", label: "Tasks", defaultValue: "At 11:45" }],

		["a default that holds a link to the daily note", {
			choice: capture("{{VALUE:source|default:{{DAILY|link}}}}"),
		}, { id: "source", label: "source", defaultValue: "[[Journal/2026-02-28]]" }],

		["a default that includes a template", {
			choice: capture("{{VALUE:entry|default:{{TEMPLATE:Bit.md}}}}"),
			notes: { "Bit.md": "from {{DATE:YYYY}}" },
		}, { id: "entry", label: "entry", defaultValue: "from 2026" }],

		["the default of a plain {{VALUE}} that includes a template", {
			choice: capture("{{VALUE|label:Entry|default:{{TEMPLATE:Bit.md}}}}"),
			notes: { "Bit.md": "from {{DATE:YYYY}}" },
		}, { id: "value", label: "Entry", defaultValue: "from 2026" }],

		["a default that holds the selected text", {
			choice: capture("{{VALUE:quote|default:{{SELECTED}}}}"),
			selection: "picked words",
		}, { id: "quote", label: "quote", defaultValue: "picked words" }],

		["a default that holds the selected text a Capture takes as its {{VALUE}}", {
			choice: capture("{{VALUE}} {{VALUE:quote|default:{{VALUE}}}}"),
			selection: "picked words",
		}, { id: "quote", label: "quote", defaultValue: "picked words" }],

		["the wording of the included template that asks first", {
			choice: template(),
			notes: { "Body.md": "{{VALUE:who|label:Outer}} {{TEMPLATE:Part.md}}", "Part.md": "{{VALUE:who|label:Inner|default:Ann}}" },
		}, { id: "who", label: "Inner", defaultValue: "Ann" }],
	];

	it.each(cases)("%s", async (_name, scenario, expected) => {
		const { id, label, defaultValue } = expected;
		expect(await formFor(scenario)).toEqual([expect.objectContaining(expected)]);
		expect((await formFor(scenario))[0].runtimeOnly).toBeFalsy();
		expect(await askedByRun(scenario)).toEqual([{ key: id, label, defaultValue }]);
	});
});

describe("a plain {{VALUE}} in a template and in one it includes", () => {
	it.each([
		["", "{{VALUE|label:Summary|default:none}}"],
		[" in a global snippet", "{{GLOBAL_VAR:own}}"],
	])("is one field, in the words of the including template%s, for the run's two prompts", async (_name, own) => {
		const scenario = {
			choice: template(),
			notes: { "Body.md": `{{TEMPLATE:Part.md}} ${own}`, "Part.md": "{{VALUE}}" },
			globals: { own: "{{VALUE|label:Summary|default:none}}" },
		};

		expect(await formFor(scenario)).toEqual([expect.objectContaining({ id: "value", label: "Summary", defaultValue: "none" })]);
		expect((await askedByRun(scenario)).map(({ key, label }) => [key, label])).toEqual([["value", undefined], ["value", "Summary"]]);
	});
});

describe("a plain {{VALUE}} in an included template", () => {
	it("is a field when the including text has none", async () => {
		const scenario = { choice: capture("{{TEMPLATE:Part.md}}"), notes: { "Part.md": "{{VALUE|label:Part}}" } };

		expect(await formFor(scenario)).toEqual([expect.objectContaining({ id: "value", label: "Part" })]);
		expect(await askedByRun(scenario)).toEqual([{ key: "value", label: "Part", defaultValue: undefined }]);
	});

	it("leaves the field in the words of an earlier text", async () => {
		const scenario = {
			choice: template({ fileName: "{{VALUE|label:Name}}" }),
			notes: { "Body.md": "{{TEMPLATE:Part.md}} {{VALUE|label:Body}}", "Part.md": "{{VALUE|label:Part}}" },
		};

		expect(await formFor(scenario)).toEqual([expect.objectContaining({ id: "value", label: "Name" })]);
		expect((await askedByRun(scenario)).map((ask) => ask.label)).toEqual(["Name", "Part"]);
	});
});

describe("a plain {{VALUE}} whose default includes a template with a {{VALUE}} of its own", () => {
	it("waits for the run, which asks for the template's first", async () => {
		const scenario = { choice: capture("{{VALUE|default:{{TEMPLATE:Bit.md}}}}"), notes: { "Bit.md": "Re: {{VALUE}}" } };

		expect(await formFor(scenario)).toEqual([expect.objectContaining({ id: "value", runtimeOnly: true })]);
		expect((await askedByRun(scenario)).map(({ key, defaultValue }) => [key, defaultValue]))
			.toEqual([["value", undefined], ["value", "Re: typed value"]]);
	});
});

describe("a named list that only the run can know", () => {
	it.each([
		["is a macro's output", "{{VALUE:{{MACRO:projects}}|name:project}} {{VALUE:project}}"],
		["is a macro's output, with a label", "{{VALUE:{{MACRO:projects}}|name:project|label:Project}}"],
		["is a macro's output, shown as another macro's", "{{VALUE:{{MACRO:projects}}|name:project|text:{{MACRO:names}}}}"],
		["comes after a use of its name", "{{VALUE:project}} {{VALUE:{{MACRO:projects}}|name:project}}"],
	])("is asked after the form when it %s", async (_name, list) => {
		const scenario = { choice: capture(`${list}: {{VALUE:other}}`) };
		vi.spyOn(CompleteFormatter.prototype as unknown as { getMacroValue(): Promise<string> }, "getMacroValue").mockResolvedValue("Atlas,Borealis");

		expect((await formFor(scenario)).map(({ id, runtimeOnly }) => [id, Boolean(runtimeOnly)])).toEqual([["project", true], ["other", false]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["project", "other"]);
	});

	it("is not asked for when it was answered up front", async () => {
		const scenario = { choice: capture("{{VALUE:{{MACRO:projects}}|name:project|text:{{MACRO:names}}}}: {{VALUE:other}}"), variables: { project: "Atlas" } };
		vi.spyOn(CompleteFormatter.prototype as unknown as { getMacroValue(): Promise<string> }, "getMacroValue").mockResolvedValue("Atlas,Borealis");

		expect((await formFor(scenario)).map(({ id }) => id)).toEqual(["other"]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["other"]);
	});

	it("is asked after the form when one of its labels holds an answer", async () => {
		const scenario = { choice: capture("{{VALUE:a,b|name:size|text:{{VDATE:day,YYYY}},Big}}") };

		expect(await formFor(scenario)).toEqual([
			expect.objectContaining({ id: "size", runtimeOnly: true, options: ["a", "b"], displayOptions: ["…", "Big"] }),
			expect.objectContaining({ id: "day", type: "date" }),
		]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["day", "size"]);
	});
});

describe("a placeholder that depends on an answer in the form", () => {
	it.each<[string, Scenario, string[]]>([
		["a FILE's folder and a FIELD's property", {
			choice: capture("{{FILE:People/{{VALUE:team}}}} {{FIELD:{{VALUE:team}} role}}"),
		}, ["team", "FILE:folder=People/{{VALUE:team}}|mode=name", "FIELD:{{VALUE:team}} role"]],
		["a FILE's folder, a text's {{VALUE}}", {
			choice: capture("{{VALUE}} {{FILE:People/{{VALUE}}}}"),
		}, ["value", "FILE:folder=People/{{VALUE}}|mode=name"]],
		["a FILE's label", {
			choice: capture("{{FILE:People|label:Lead of {{VALUE:team}}}}"),
		}, ["team", "FILE:folder=People|mode=name|label=Lead of {{VALUE:team}}"]],
		["the filter of a FIELD that has a name", {
			choice: capture("{{FIELD:role|folder:{{VALUE:team}}|name:role}}"),
		}, ["team", "role"]],
		["a FILE's folder that reuses a date, in the date's format", {
			choice: capture("{{VDATE:when,YYYY-MM}} {{FILE:People/{{VALUE:when}}}}"),
		}, ["when", "FILE:folder=People/{{VALUE:when}}|mode=name"]],
		["a FILE's folder that reuses a date to which a later VDATE adds a time", {
			choice: capture("{{VDATE:when}} {{VDATE:when|time}} {{FILE:People/{{VALUE:when}}}}"),
		}, ["when", "FILE:folder=People/{{VALUE:when}}|mode=name"]],
		["a FILE's folder that reuses the date of an earlier step", {
			choice: macro(capture("{{VDATE:when,YYYY-MM}}"), capture("{{FILE:People/{{VALUE:when}}}}")),
		}, ["when", "FILE:folder=People/{{VALUE:when}}|mode=name"]],
		["a FILE's folder that holds a FIELD, which depends on an answer itself", {
			choice: capture("{{FILE:Work/{{FIELD:role|folder:{{VALUE:team}}|name:role}}}}"),
		}, ["team", "role", "FILE:folder=Work/{{FIELD:role|folder:{{VALUE:team}}|name:role}}|mode=name"]],
		["a FILE's folder that is written before the field it needs", {
			choice: template(),
			notes: { "Body.md": "{{FILE:Fiction/{{VALUE:work}}|label:pov}} {{FIELD:work|name:work|link}}" },
		}, ["work", "FILE:folder=Fiction/{{VALUE:work}}|mode=name|label=pov"]],
	])("is listed after it when it is part of %s, and is what the run then asks", async (_name, scenario, expected) => {
		expect(await listed(scenario)).toEqual(expected);
		expect((await askedByRun(scenario)).map((ask) => ask.key).sort()).toEqual((await answeredForm(scenario)).sort());
	});

	it("only depends on fields before it, also when two placeholders name each other", async () => {
		const scenario = { choice: capture("{{FIELD:a|folder:{{VALUE:b}}|name:a}} {{FIELD:b|folder:{{VALUE:a}}|name:b}}") };
		const form = await formFor(scenario);

		expect(form.map(({ id, dependsOn }) => [id, dependsOn?.ids])).toEqual([["a", undefined], ["b", undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["b", "a"]);
	});

	it("is one field for placeholders that share its pick", async () => {
		const scenario = { choice: capture("{{FILE:People/{{VALUE:team}}|name:lead|optional}} {{FILE:People/{{VALUE:team}}|name:lead|link}}") };
		const [, lead] = await formFor(scenario);

		expect(await listed(scenario)).toEqual(["team", "FILE:name=lead|folder=People/{{VALUE:team}}"]);
		expect(lead.optional).toBe(false);
		expect(await lead.dependsOn?.resolve(new Map([["team", "2026"]]))).toMatchObject({ options: ["@file:People/2026/Bo.md"], optional: false });
	});

	it("has no options until every answer it needs is in", async () => {
		const [, lead] = await formFor({ choice: capture("{{FILE:People/{{VALUE:team}}}}") });

		// `quickadd:check` lists it, without a flag that could answer it.
		expect(lead.unnamed).toBe(true);
		for (const team of [undefined, null, "", "  ", []]) {
			expect(await lead.dependsOn?.resolve(new Map([["team", team]]))).toBeUndefined();
		}
	});

	it("does not change the field that already asks for its name", async () => {
		const scenario = { choice: capture("{{VALUE:who}} {{FIELD:{{VALUE:team}}|name:who}}") };

		expect((await formFor(scenario)).map(({ id, type }) => [id, type])).toEqual([["who", "text"], ["team", "text"]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["who", "team"]);
	});

	it("keeps its place, and that of the field inside it", async () => {
		const scenario = { choice: capture("{{VDATE:day,YYYY}} {{VALUE:link|default:{{VALUE}}}} {{VALUE:end}}") };

		expect((await formFor(scenario)).map((field) => field.id)).toEqual(["day", "link", "value", "end"]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["value", "day", "link", "end"]);
	});

	it("keeps the place of a field inside a placeholder that is already answered", async () => {
		const scenario = {
			choice: capture("{{VDATE:day,YYYY}} {{VALUE:known|default:{{VALUE}}}}"),
			variables: { known: "given" },
		};

		expect((await formFor(scenario)).map((field) => field.id)).toEqual(["day", "value"]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["value", "day"]);
	});

	it.each([
		["the clipboard", capture("{{VALUE:link|default:{{CLIPBOARD}}}}"), "clip"],
		["another answer", capture("{{VALUE:link|default:{{VALUE}}}}"), "typed value"],
		["the day the form asks for", { ...capture("{{VALUE:link|default:{{DATE:YYYY-MM-DD}}}}"), dateOrigin: { kind: "ask" } }, "2025-03-04"],
	] as Array<[string, IChoice, string]>)("waits for the run when its default is %s", async (_name, choice, defaultValue) => {
		vi.stubGlobal("navigator", { clipboard: { readText: async () => "clip" } });
		const VDateInputPrompt = (await import("src/gui/VDateInputPrompt/VDateInputPrompt")).default;
		vi.spyOn(VDateInputPrompt, "Prompt").mockResolvedValue(PICKED_DAY);

		const link = (await formFor({ choice })).find((field) => field.id === "link");
		// Listed, so `quickadd:check` reports it. The form shows no run-only field.
		expect(link).toMatchObject({ runtimeOnly: true });
		expect(link?.defaultValue).toBeUndefined();
		expect((await askedByRun({ choice })).at(-1)).toEqual({ key: "link", label: "link", defaultValue });
	});
});

describe("a default that holds the selected text, in a Macro's later step", () => {
	it("waits for the run, because an earlier step can select other text", async () => {
		const scenario: Scenario = {
			choice: macro(createObsidianCommand("Select line", "test:select-line"), capture("{{VALUE:quote|default:{{TEMPLATE:Part.md}}}}")),
			notes: { "Part.md": "{{SELECTED}}" },
			selection: "old words",
			commands: { "test:select-line": (memory) => memory.spies.workspace.getActiveViewOfType.mockReturnValue({
				file: memory.file("Active.md"), getMode: () => "source", editor: { getSelection: () => "new words" },
			}) },
		};

		expect((await formFor(scenario)).filter((field) => !field.runtimeOnly)).toEqual([]);
		expect(await askedByRun(scenario)).toEqual([{ key: "quote", label: "quote", defaultValue: "new words" }]);
	});
});

// `quickadd:check` would otherwise find nothing missing, and `quickadd:run` stop halfway.
describe("a placeholder whose name only the run can know", () => {
	it.each([
		["the clipboard", capture("{{VALUE:note {{CLIPBOARD}}}}"), "note …", "note clip"],
		["the clipboard, in a folder", capture("{{FILE:People/{{CLIPBOARD}}}}"), FILE_IN("People/…"), FILE_IN("People/clip")],
		["the text a later step finds selected", macro(capture("x"), capture("{{VALUE:note {{SELECTED}}}}")), "note …", "note words"],
	])("is listed for quickadd:check and left out of the form when it holds %s", async (_name, choice, listed, key) => {
		vi.stubGlobal("navigator", { clipboard: { readText: async () => "clip" } });
		const scenario = { choice, selection: "words" };

		// An answer for the stand-in would only hide the question.
		for (const variables of [{}, { [listed]: "given" }]) {
			expect(await formFor({ ...scenario, variables })).toEqual([expect.objectContaining({ id: listed, runtimeOnly: true, unnamed: true })]);
		}
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual([key]);
	});
});

describe("a plain {{VALUE}} whose default holds the day the form asks for", () => {
	it("waits for the run, which prefills the picked day", async () => {
		const choice: IChoice = { ...capture("{{VALUE|default:{{DATE:YYYY-MM-DD}}}}"), dateOrigin: { kind: "ask" } };
		const VDateInputPrompt = (await import("src/gui/VDateInputPrompt/VDateInputPrompt")).default;
		vi.spyOn(VDateInputPrompt, "Prompt").mockResolvedValue(PICKED_DAY);

		expect((await formFor({ choice })).filter((field) => !field.runtimeOnly).map((field) => field.type)).toEqual(["date"]);
		expect(await askedByRun({ choice })).toEqual([{ key: "value", label: undefined, defaultValue: "2025-03-04" }]);
	});
});

describe("a periodic note named by the day the form asks for", () => {
	const askDay = (choice: IChoice): IChoice => ({ ...choice, dateOrigin: { kind: "ask" } });

	beforeEach(async () => {
		const VDateInputPrompt = (await import("src/gui/VDateInputPrompt/VDateInputPrompt")).default;
		vi.spyOn(VDateInputPrompt, "Prompt").mockResolvedValue(PICKED_DAY);
	});

	// The form cannot name the note yet, so whatever holds its path is asked by the run, for the picked day.
	it.each([
		["a default", askDay(capture("{{VALUE:source|default:{{DAILY|link}}}}")), { key: "source", label: "source", defaultValue: "[[Journal/2025-03-04]]" }],
		["the default of a plain {{VALUE}}", askDay(capture("{{VALUE|default:{{DAILY}}}}")), { key: "value", defaultValue: "Journal/2025-03-04" }],
		["a label", askDay(capture("{{VALUE:source|label:After {{WEEKLY}}}}")), { key: "source", label: "After Weeks/2025-W10" }],
		["a name", askDay(capture("{{VALUE:on {{DAILY}}}}")), { key: "on Journal/2025-03-04", label: "on Journal/2025-03-04" }],
		["a picker's folder", askDay(capture("{{FILE:People/{{DAILY}}}}")), { key: FILE_IN("People/Journal/2025-03-04") }],
		["a picker's folder from a global snippet", askDay(capture("{{FILE:People/{{GLOBAL_VAR:note}}}}")), { key: FILE_IN("People/Journal/2025-03-04") }],
		["a default in a Macro that asks for the day", askDay(macro(capture("{{VALUE:source|default:{{DAILY|link}}}}"))), { key: "source", label: "source", defaultValue: "[[Journal/2025-03-04]]" }],
		["a picker's folder in a Macro that asks for the day", askDay(macro(capture("{{FILE:People/{{DAILY}}}}"))), { key: FILE_IN("People/Journal/2025-03-04") }],
	] as Array<[string, IChoice, Ask]>)("waits for the run in %s", async (_name, choice, ask) => {
		const scenario = { choice, globals: { note: "{{DAILY}}" } };

		expect((await formFor(scenario)).filter((field) => !field.runtimeOnly).map((field) => field.type)).toEqual(["date"]);
		expect(await askedByRun(scenario)).toEqual([ask]);
	});
});

describe("a name an earlier prompt already asks for", () => {
	const shownBy = async (scenario: Scenario) =>
		(await formFor(scenario)).filter((field) => !field.runtimeOnly).map(({ id, type, defaultValue }) => [id, type, defaultValue]);
	const askEachTime = { dateOrigin: { kind: "ask" } } as const;

	beforeEach(async () => {
		vi.stubGlobal("navigator", { clipboard: { readText: async () => "clip" } });
		const VDateInputPrompt = (await import("src/gui/VDateInputPrompt/VDateInputPrompt")).default;
		vi.spyOn(VDateInputPrompt, "Prompt").mockResolvedValue(PICKED_DAY);
	});

	// A later prompt that has to wait for the run only reuses the answer, so it cannot take the field away.
	it.each([
		["a default from the clipboard", capture("{{VALUE:topic|default:{{CLIPBOARD}}}} {{VALUE:status}}")],
		["a default from a macro", capture("{{VALUE:topic|default:{{MACRO:none}}}} {{VALUE:status}}")],
		["a default from a day it asks for", { ...capture("{{VALUE:topic|default:{{DATE}}}} {{VALUE:status}}"), ...askEachTime }],
		["a |link picker", capture("{{FIELD:tags|link|name:Topic}} {{VALUE:status}}")],
		["a |multi picker", capture("{{FIELD:tags|multi|name:topic}} {{VALUE:status}}")],
	] as Array<[string, IChoice]>)("stays in a Macro's form when a later step gives it %s", async (_name, later) => {
		vi.spyOn(CompleteFormatter.prototype as unknown as { getMacroValue: () => unknown }, "getMacroValue").mockResolvedValue("made");
		const scenario = { choice: macro(template({ fileName: "{{VALUE:topic}}" }), later), notes: { "Body.md": "x" } };

		expect(await shownBy(scenario)).toEqual([["topic", "text", undefined], ["status", "text", undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["topic", "status"]);
	});

	it("stays in the form for a plain {{VALUE}}, which it asks once for every step", async () => {
		const later = { ...capture("{{VALUE|default:{{DATE}}}}"), ...askEachTime } as IChoice;
		expect(await shownBy({ choice: macro(capture("{{VALUE}}"), later) })).toEqual([["value", "text", undefined]]);
	});

	it("leaves a plain {{VALUE}} to the run when a later property of unknown type has to ask for its own", async () => {
		const property = capture("{{VALUE}}", { propertyCapture: { property: { kind: "named", format: "mood" }, action: "set", createIfMissing: true, sort: "none" } });
		const scenario = { choice: macro(capture("{{VALUE}}"), property) };

		expect(await shownBy(scenario)).toEqual([]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["value", "value"]);
	});

	it("stays in the form for a name that a later property of unknown type reuses", async () => {
		const property = capture("{{VALUE:mood}}", { propertyCapture: { property: { kind: "named", format: "mood" }, action: "set", createIfMissing: true, sort: "none" } });
		const scenario = { choice: macro(capture("{{VALUE:mood}}"), property) };

		expect(await shownBy(scenario)).toEqual([["mood", "text", undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["mood"]);
	});

	it("waits for the run when the first of a Macro's steps has a default from the clipboard", async () => {
		const scenario = { choice: macro(capture("{{VALUE:topic|default:{{CLIPBOARD}}}}"), capture("{{VALUE:topic}}")) };

		expect(await shownBy(scenario)).toEqual([]);
		expect(await askedByRun(scenario)).toEqual([{ key: "topic", label: "topic", defaultValue: "clip" }]);
	});

	const fromNewNote = (captureTo: string): Scenario => ({
		choice: capture("{{VALUE:text}}", { captureTo, ...newNoteFrom("Body.md"), ...lineTarget("## {{VALUE:topic}}") }),
		notes: { "Body.md": "{{VALUE:topic|default:{{CLIPBOARD}}}}" },
	});

	it("stays in the form when the template that gives it a default from the clipboard is for a note that exists", async () => {
		expect(await shownBy(fromNewNote("Inbox.md"))).toEqual([["text", "text", undefined], ["topic", "text", undefined]]);
		expect((await askedByRun(fromNewNote("Inbox.md"))).map(({ key, defaultValue }) => [key, defaultValue]))
			.toEqual([["text", undefined], ["topic", undefined]]);
	});

	it("waits for the run when an answer decides whether that template is used", async () => {
		expect((await shownBy(fromNewNote("Inbox{{VALUE:note}}"))).map(([id]) => id)).toEqual(["note", "text"]);
		expect((await askedByRun(fromNewNote("Inbox{{VALUE:note}}"))).map(({ key, defaultValue }) => [key, defaultValue]))
			.toEqual([["note", undefined], ["text", undefined], ["topic", "clip"]]);
	});

	// Answered in the form, the date would also answer the {{VALUE}}, which takes a name in any letter case.
	it("waits for the run with a {{VALUE}} of the same name in another letter case", async () => {
		const scenario = { choice: template({ fileName: "{{VALUE:due|default:{{CLIPBOARD}}}}" }), notes: { "Body.md": "{{VDATE:Due,YYYY}} {{VALUE:status}}" } };

		expect(await shownBy(scenario)).toEqual([["status", "text", undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["due", "Due", "status"]);
	});

	it("stays in the form with a {{VALUE}} of the same name in another letter case that does not wait", async () => {
		const scenario = { choice: template({ fileName: "{{VALUE:due}}" }), notes: { "Body.md": "{{VDATE:Due,YYYY}}" } };

		expect(await shownBy(scenario)).toEqual([["due", "text", undefined], ["Due", "date", undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["due", "Due"]);
	});

	it("stays in the form when a {{VALUE}} of the same name in another letter case was answered up front", async () => {
		const scenario = { choice: macro(capture("{{VALUE:Due|default:{{CLIPBOARD}}}}"), capture("{{VDATE:Due,YYYY}}")), variables: { due: "2025-01-02" } };

		expect(await shownBy(scenario)).toEqual([["Due", "date", undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["Due"]);
	});

	it("waits for the run with an earlier step's {{VALUE}} of the same name that a date of its step reads too", async () => {
		const scenario = {
			choice: macro(template({ fileName: "{{VALUE:due|default:{{CLIPBOARD}}}}" }), capture("{{VDATE:Due,YYYY}}")),
			notes: { "Body.md": "{{VDATE:due,YYYY}}" },
		};

		expect(await shownBy(scenario)).toEqual([]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["due", "Due"]);
	});

	it.each([
		["a later text of the next step", [template({ fileName: "{{VALUE:due}}" })]],
		["a later step", [capture("{{VALUE:due}}"), capture("{{VDATE:Due,YYYY}}")]],
	])("waits for the run with an earlier step's {{VALUE}} of the same name in another letter case, in %s", async (_name, later) => {
		const scenario = {
			choice: macro(capture("{{VALUE:due|default:{{CLIPBOARD}}}}"), ...later),
			notes: { "Body.md": "{{VDATE:Due,YYYY}}" },
		};

		expect(await shownBy(scenario)).toEqual([]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["due", "Due"]);
	});

	it.each([
		["stays text when a later text of the choice reads it with a picker the form cannot show", "multi", "text"],
		["becomes the |link picker that a later text of the choice has for it", "link", "field-suggest"],
	])("%s", async (_name, flag, type) => {
		const scenario = { choice: template({ fileName: "{{VALUE:who}}" }), notes: { "Body.md": `{{FIELD:tags|${flag}|name:who}}` } };

		expect(await shownBy(scenario)).toEqual([["who", type, undefined]]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["who"]);
	});

	it("waits for the run when a later text of the choice has a picker for it", async () => {
		const scenario = {
			choice: template({ fileName: "{{VALUE:who|default:{{CLIPBOARD}}}}" }),
			notes: { "Body.md": "{{FIELD:status|name:who}}" },
		};

		expect(await shownBy(scenario)).toEqual([]);
		expect(await askedByRun(scenario)).toEqual([{ key: "who", label: "who", defaultValue: "clip" }]);
	});

	it("is one field when a later step's template includes it in another letter case", async () => {
		const scenario = {
			choice: macro(capture("{{VALUE:Topic}}"), template()),
			notes: { "Body.md": "{{TEMPLATE:Part.md}}", "Part.md": "{{VALUE:topic}}" },
		};

		expect((await shownBy(scenario)).map(([id]) => id)).toEqual(["Topic"]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["Topic"]);
	});
});

describe("a prompt that reads the same whatever the answer inside its placeholder is", () => {
	it("is in the form", async () => {
		vi.stubGlobal("navigator", { clipboard: { readText: async () => "clip" } });
		const scenario = { choice: capture("{{VALUE:link|default:{{CLIPBOARD}}|default:none}}") };

		expect(await formFor(scenario)).toEqual([expect.objectContaining({ id: "link", defaultValue: "none" })]);
		expect((await formFor(scenario))[0].runtimeOnly).toBeFalsy();
		expect(await askedByRun(scenario)).toEqual([{ key: "link", label: "link", defaultValue: "none" }]);
	});
});

describe("an include cycle", () => {
	it("ends when a global snippet in a template includes that template", async () => {
		const scenario = {
			choice: template(),
			notes: { "Body.md": "{{TEMPLATE:Loop.md}}", "Loop.md": "{{VALUE:once}} {{GLOBAL_VAR:again}}" },
			globals: { again: "{{TEMPLATE:Loop.md}}" },
		};

		expect((await formFor(scenario)).map((field) => field.id)).toEqual(["once"]);
		expect((await askedByRun(scenario)).map((ask) => ask.key)).toEqual(["once"]);
		expect(problems).toEqual([expect.stringContaining('template inclusion cycle detected at "Loop.md"')]);
		problems = [];
	});
});
