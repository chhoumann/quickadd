// @vitest-environment jsdom
import moment from "moment";
import type { App, TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryApp } from "../../tests/helpers/memoryApp";
import { ensureObsidianDomPolyfills, modalButton } from "../../tests/helpers/preflight/modal";
import { ChoiceExecutor } from "src/choiceExecutor";
import { CompleteFormatter } from "src/formatters/completeFormatter";
import type { TextInputSuggest } from "src/gui/suggesters/suggest";
import type * as FieldValues from "src/gui/suggesters/FieldValueInputSuggest";
import type * as FilePicker from "src/gui/suggesters/FilePickerInputSuggest";
import type * as LinkPicker from "src/gui/suggesters/LinkPickerInputSuggest";
import { DEFAULT_SETTINGS } from "src/settings";
import { suggestForField } from "src/formatters/helpers/vaultPrompts";
import { settingsStore } from "src/settingsStore";
import { FieldSuggestionCache } from "src/utils/FieldSuggestionCache";
import { createCaptureChoice, createMacroChoice, createTemplateChoice } from "src/types/choices/createChoice";
import type IChoice from "src/types/choices/IChoice";
import { createNestedChoiceCommand } from "src/types/macros/createCommand";
import type { FieldRequirement } from "./fieldRequirements";
import { OnePageInputModal } from "./OnePageInputModal";

/**
 * The real executor, form, pickers and engines against a vault in memory, so a
 * case answers the form and then reads the note the run wrote.
 */

type Suggester = TextInputSuggest<unknown>;
const { suggesters, notices } = vi.hoisted(() => ({
	suggesters: new Map<HTMLInputElement, unknown>(),
	notices: [] as string[],
}));
const recorded = vi.hoisted(() => <T extends new (...args: never[]) => object>(Base: T): T =>
	class extends (Base as unknown as new (...args: unknown[]) => object) {
		constructor(...args: unknown[]) {
			super(...args);
			suggesters.set(args[1] as HTMLInputElement, this);
		}
	} as unknown as T);

vi.mock("src/gui/suggesters/FieldValueInputSuggest", async (load) => {
	const actual = await load<typeof FieldValues>();
	return { ...actual, FieldValueInputSuggest: recorded(actual.FieldValueInputSuggest) };
});
vi.mock("src/gui/suggesters/FilePickerInputSuggest", async (load) => {
	const actual = await load<typeof FilePicker>();
	return { ...actual, FilePickerInputSuggest: recorded(actual.FilePickerInputSuggest) };
});
vi.mock("src/gui/suggesters/LinkPickerInputSuggest", async (load) => {
	const actual = await load<typeof LinkPicker>();
	return { ...actual, LinkPickerInputSuggest: recorded(actual.LinkPickerInputSuggest) };
});
vi.mock("src/gui/suggesters/vaultSuggestions", () => ({ vaultSuggestions: () => [] }));
vi.mock("src/gui/imagePasteHandler", () => ({ attachImagePasteHandler: () => ({ isBusy: () => false, detach() {} }) }));
vi.mock("src/gui/promptPeek/stylePeekButton", () => ({ applyCompactPromptChrome() {}, stylePeekButton() {} }));
vi.mock("obsidian", async (load) => {
	const { modalObsidianStub } = await import("../../tests/helpers/preflight/modal");
	return { ...(await load<object>()), ...(await modalObsidianStub(notices)) };
});

const VAULT = {
	"Works/Dune.md": "---\naliases: [Arrakis]\n---\n",
	"Works/Emma.md": "",
	"Works/Ubik.md": "",
	"Writing/Old.md": '---\nwork: "[[Dune]]"\n---\n',
	"Writing/Older.md": '---\nwork: "[[Works/Emma|Miss Emma]]"\n---\n',
	"Writing/Fiction/Dune/Characters/Paul.md": "",
	"Writing/Fiction/Dune/Characters/Jessica.md": "",
	"Writing/Fiction/Emma/Characters/Harriet.md": "",
};
const POV = "{{FILE:Writing/Fiction/{{VALUE:work}}/Characters|label:pov|multi|link}}";

let form: OnePageInputModal;
let done: Promise<void> | undefined;
let asked: string[];
const opened = (modal: OnePageInputModal) => { form = modal; };

/** Runs `choice` until its form is open. What the run prompts for besides the form goes to `asked`. */
async function openForm(choice: IChoice, notes: Record<string, string> = {}, adjust: (memory: ReturnType<typeof createMemoryApp>) => void = () => {}) {
	const memory = createMemoryApp({ ...VAULT, ...notes });
	Object.assign(memory.spies, {
		dom: { appContainerEl: document.body },
		keymap: { pushScope() {}, popScope() {} },
	});
	adjust(memory);
	const settings = { ...DEFAULT_SETTINGS, choices: [choice], onePageInputEnabled: true };
	settingsStore.setState(settings);
	const executor = new ChoiceExecutor(memory.app, { app: memory.app, settings, findChoiceById: () => null } as never);
	done = executor.execute(choice);
	done.catch(() => {});
	await settled();
	return { ...memory, executor };
}

const templateWith = (body: string, folder?: string) => {
	const choice = createTemplateChoice("Scene");
	return {
		choice: {
			...choice,
			templatePath: "Body.md",
			fileNameFormat: { enabled: true, format: "Scene" },
			folder: { ...choice.folder, enabled: Boolean(folder), folders: folder ? [folder] : [] },
		},
		notes: { "Body.md": body },
	};
};
const captureOf = (format: string, captureTo = "Inbox.md") => ({
	...createCaptureChoice("Log"),
	captureTo,
	prepend: true,
	format: { enabled: true, format },
	createFileIfItDoesntExist: { enabled: true, createWithTemplate: false, template: "" },
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const rows = () => [...form.contentEl.querySelectorAll<HTMLElement>(".setting-item")].filter((row) => !row.hidden);
const labels = () => rows().map((row) => row.querySelector(".setting-item-name")?.textContent);
const row = (label: string) => {
	const found = rows().find((candidate) => candidate.querySelector(".setting-item-name")?.textContent === label);
	if (!found) throw new Error(`No field "${label}" among ${labels().join(", ")}`);
	return found;
};
const input = (label: string) => row(label).querySelector("input") as HTMLInputElement;
const chips = (label: string) => [...row(label).querySelectorAll("[class$=chip-label]")].map((chip) => chip.textContent);
const picker = (label: string) => suggesters.get(input(label)) as Suggester;
const optionName = (option: unknown) => typeof option === "string" ? option
	: (option as { label?: string }).label ?? (option as { option?: { label: string } }).option?.label ?? `new ${(option as { item: string }).item}`;
const offered = async (label: string, typed = "") => (await picker(label).getSuggestions(typed)).map(optionName);
const type = (label: string, text: string) => {
	input(label).value = text;
	input(label).dispatchEvent(new Event("input"));
};
/** Picks the first suggestion for `typed` without waiting for the fields that depend on it. */
async function pickNow(label: string, typed: string) {
	const [first] = await picker(label).getSuggestions(typed);
	picker(label).selectSuggestion(first, new MouseEvent("click"));
}
async function pick(label: string, typed: string) {
	await pickNow(label, typed);
	await settled();
}
const submit = () => modalButton(form).click();

beforeEach(() => {
	ensureObsidianDomPolyfills();
	vi.stubGlobal("moment", moment);
	suggesters.clear();
	FieldSuggestionCache.getInstance().clear();
	notices.length = 0;
	asked = [];
	const open = OnePageInputModal.prototype.open;
	vi.spyOn(OnePageInputModal.prototype, "open").mockImplementation(function (this: OnePageInputModal) {
		opened(this);
		open.call(this);
	});
	const prompts = {
		promptForVariable: async (name: string) => { asked.push(name); return `run ${name}`; },
		suggestForField: async (specifier: string) => { asked.push(`FIELD:${specifier}`); return "run pick"; },
		suggestForFile: async ({ folderPath }: { folderPath: string }) => { asked.push(`FILE:${folderPath}`); return ""; },
	};
	for (const [name, prompt] of Object.entries(prompts)) {
		vi.spyOn(CompleteFormatter.prototype as unknown as Record<string, () => unknown>, name).mockImplementation(prompt as () => unknown);
	}
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

describe("a FILE picker whose folder holds another field's pick", () => {
	const scene = templateWith(
		`---\nwork: "{{FIELD:work|name:work|link}}"\ndescription: "{{VALUE:Description}}"\npov: ${POV}\n---\n`,
		"Writing/Fiction/{{VALUE:work}}/Scenes",
	);

	it("is answered in the one form, with the files of the work that is picked now", async () => {
		const { read } = await openForm(scene.choice, scene.notes);
		expect(labels()).toEqual(["work", "Description", "pov"]);
		const field = input("pov");
		expect([field.disabled, field.placeholder]).toEqual([true, "Fill in “work” first"]);

		// Before anything is typed, the works the property already has.
		expect(await offered("work")).toEqual(["Dune", "Emma"]);
		await pick("work", "Dune");
		expect([field.disabled, field.placeholder]).toEqual([false, "Search and add files..."]);
		expect(await offered("pov")).toEqual(["Paul", "Jessica"]);
		await pick("pov", "Paul");
		expect(chips("pov")).toEqual(["Paul"]);

		await pick("work", "Emma");
		expect(chips("work")).toEqual(["Emma"]);
		expect(chips("pov")).toEqual([]);
		expect(await offered("pov")).toEqual(["Harriet"]);
		// The same field, so the user keeps their place in it.
		expect(input("pov")).toBe(field);

		await pick("pov", "Harriet");
		type("Description", "The ball");
		submit();
		await done;

		expect(read("Writing/Fiction/Emma/Scenes/Scene.md")).toBe('---\nwork: "[[Emma]]"\ndescription: The ball\npov:\n  - "[[Harriet]]"\n---\n');
		expect(asked).toEqual([]);
	});

	it("has a work's picks back when that work is picked again", async () => {
		await openForm(scene.choice, scene.notes);
		await pick("work", "Dune");
		await pick("pov", "Paul");
		await pick("work", "Emma");
		await pick("pov", "Harriet");

		await pick("work", "Dune");

		expect(chips("pov")).toEqual(["Paul"]);
	});

	it("waits again when the work is removed, and submits nothing for it", async () => {
		await openForm(scene.choice, scene.notes);
		await pick("work", "Dune");
		await pick("pov", "Paul");

		row("work").querySelector("button")?.click();
		await settled();

		expect([input("pov").disabled, chips("pov")]).toEqual([true, []]);
		submit();
		await settled();
		expect(notices).toEqual(['QuickAdd: Choose a note for "work".']);
	});

	it.each([
		["a link with other text", "[[Fiction/Dune|The saga]]"],
		["plain text", "Dune"],
		["a Markdown link", "[The saga](Works/Dune.md)"],
	])("reads %s as the note's name", async (_name, work) => {
		await openForm(captureOf(`{{VALUE:work}} ${POV}`));
		type("work", work);
		await settled();

		expect(await offered("pov")).toEqual(["Paul", "Jessica"]);
	});

	it("is left to the run when the answer it needs is left empty", async () => {
		await openForm(captureOf(`{{VALUE:work}} ${POV}`));
		submit();
		await done;

		expect(asked).toEqual(["FILE:Writing/Fiction//Characters"]);
	});

	it("keeps the picks that the new folder has too", async () => {
		await openForm(captureOf("{{VALUE:folder}} {{FILE:{{VALUE:folder}}|label:pov|multi}}"));
		type("folder", "Writing/Fiction/Dune/Characters");
		await settled();
		await pick("pov", "Paul");

		type("folder", "Writing/Fiction");
		await settled();

		expect(chips("pov")).toEqual(["Paul"]);
	});

	it("says so when an answer leaves no folder to read, which the run asks nothing for either", async () => {
		await openForm(captureOf(`{{VALUE:work}} ${POV}`));
		type("work", "{{VALUE:x}}");
		await settled();

		expect([input("pov").disabled, input("pov").placeholder]).toEqual([true, "No options"]);
		submit();
		await done;
		expect(asked).toEqual([]);
	});
});

// One rule for every kind of picker: a pick shows while it is offered, and the user's own value while those are taken.
describe.each([
	["a FIELD", "{{FIELD:work|folder:{{VALUE:folder}}}}", "[[Shared]]", "[[OnlyB]]"],
	["a FIELD |link", "{{FIELD:work|folder:{{VALUE:folder}}|link}}", "Shared", "OnlyB"],
	["a FILE", "{{FILE:{{VALUE:folder}}|label:work|type:any|custom}}", "Shared", "OnlyB"],
	["a FILE |multi", "{{FILE:{{VALUE:folder}}|label:work|type:any|custom|multi}}", "Shared", "OnlyB"],
])("a pick in %s, when the answer it depends on changes", (kind, placeholder, shared, onlyB) => {
	const isFile = kind.startsWith("a FILE");
	// A FILE offers the same file for a folder and one inside it. A FIELD offers the same value for two folders.
	const [A, B] = isFile ? ["Both/A", "Both"] : ["A", "B"];
	const scene = (work: string) => `---\nwork: "[[${work}]]"\n---\n`;
	const NOTES: Record<string, string> = isFile
		? { "Both/A/Shared.md": "", "Both/OnlyB.md": "", "Elsewhere/OnlyC.md": "" }
		: { "A/1.md": scene("Shared"), "A/2.md": scene("OnlyA"), "B/1.md": scene("Shared"), "B/2.md": scene("OnlyB"), "Elsewhere/3.md": scene("OnlyC") };
	const picked = () => kind === "a FIELD" ? [input("work").value].filter(Boolean) : chips("work");
	const go = async (folder: string) => {
		type("folder", folder);
		await settled();
	};
	const own = async (text: string) => {
		if (kind !== "a FIELD") return pick("work", text);
		type("work", text);
		await settled();
	};
	const open = () => openForm(captureOf(`{{VALUE:folder}} ${placeholder}`), NOTES);

	it("stays when the new answer offers it too, and is submitted", async () => {
		const { read } = await open();
		await go(A);
		await pick("work", "Shared");
		await go(B);

		expect(picked()).toEqual([shared]);
		submit();
		await done;
		expect(read("Inbox.md")).toContain("Shared");
		expect(asked).toEqual([]);
	});

	it("goes when it is not offered, and is back when it is, also after another pick", async () => {
		await open();
		await go(B);
		await pick("work", "OnlyB");
		await go("Elsewhere");
		expect(picked()).toEqual([]);
		await pick("work", "OnlyC");
		await go("");
		expect(picked()).toEqual([]);

		await go(B);
		expect(picked()).toEqual([onlyB]);
	});

	it("does not come back once it is replaced or removed", async () => {
		await open();
		await go(B);
		await pick("work", "OnlyB");
		if (kind === "a FIELD") type("work", "");
		else row("work").querySelector("button")?.click();
		await go("Elsewhere");
		await go(B);

		expect(picked()).toEqual([]);
	});

	it("stays when it is the user's own", async () => {
		await open();
		await go(A);
		await own("Mine");
		await go(B);

		expect(picked()).toEqual(["Mine"]);
	});
});

it("keeps a typed file name only for a folder that takes one", async () => {
	await openForm(captureOf("{{VALUE:work}} {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|label:pov|multi}}"));
	type("work", "Neuromancer");
	await settled();
	// A folder without files takes a name instead.
	await pick("pov", "Case");
	type("work", "Emma");
	await settled();
	expect(chips("pov")).toEqual([]);

	type("work", "Neuromancer");
	await settled();
	expect(chips("pov")).toEqual(["Case"]);
});

describe("a list that is open while the answer it depends on changes", () => {
	const inFolder = (folder: string, work: string) => ({ [`${folder}/${work}.scene.md`]: `---\nwork: "[[${work}]]"\n---\n` });
	const listed = () => [...document.querySelectorAll(".suggestion-item")]
		.map((item) => (item.querySelector(".qa-onepage-file-suggestion__label") ?? item).textContent);
	/** Focuses the field and lets its list open, which waits for a moment without typing. */
	async function openList(label: string) {
		document.body.append(form.containerEl);
		input(label).focus();
		await expect.poll(() => listed().length).toBeGreaterThan(0);
	}

	it("lists the new folder's files", async () => {
		await openForm(captureOf(`{{VALUE:work}} ${POV}`));
		type("work", "Dune");
		await settled();
		await openList("pov");
		expect(listed()).toEqual(["Paul", "Jessica"]);

		type("work", "Emma");
		await expect.poll(listed).toEqual(["Harriet"]);
	});

	it("lists the notes the property has now", async () => {
		await openForm(captureOf("{{VALUE:folder}} {{FIELD:work|folder:{{VALUE:folder}}|link}}"), { ...inFolder("A", "Emma"), ...inFolder("B", "Dune") });
		type("folder", "A");
		await settled();
		await openList("work");
		expect(listed()).toEqual(["Emma"]);

		type("folder", "B");
		await expect.poll(listed).toEqual(["Dune"]);
	});
});

describe("submitting while the options change", () => {
	it("submits nothing that was picked for the earlier answer", async () => {
		const { read } = await openForm(captureOf(`{{VALUE:work}}: ${POV}`));
		type("work", "Dune");
		await settled();
		await pick("pov", "Paul");

		type("work", "Emma");
		submit();
		await done;

		expect(read("Inbox.md")).toBe("Emma: ");
		expect(asked).toEqual([]);
	});

	it("holds back for a required pick that the change takes away", async () => {
		await openForm(captureOf("{{VALUE:work}}: {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|label:pov}}"));
		type("work", "Dune");
		await settled();
		await pick("pov", "Paul");

		type("work", "Emma");
		submit();
		await settled();

		expect(notices).toEqual(['QuickAdd: Choose a file for "pov".']);
	});

	const filesOf = (work: string): FieldRequirement => ({
		id: `FILE:${work}`, label: "pov", type: "file-picker", options: [`@file:${work}.md`], displayOptions: [work], suggesterConfig: { multiSelect: true },
	});
	const bareApp = () => ({ dom: { appContainerEl: document.body }, workspace: {}, vault: {}, metadataCache: {} }) as unknown as App;

	it("ignores options that arrive after those of a newer answer", async () => {
		const pending = new Map<unknown, (field: FieldRequirement) => void>();
		const modal = new OnePageInputModal(bareApp(), [
			{ id: "work", label: "work", type: "text" },
			{ ...filesOf("?"), id: "pov", dependsOn: {
				ids: ["work"],
				resolve: (answers) => new Promise((resolve) => pending.set(answers.get("work"), resolve)),
			} },
		]);
		type("work", "Dune");
		type("work", "Emma");
		submit();

		pending.get("Emma")?.(filesOf("Emma"));
		await settled();
		pending.get("Dune")?.(filesOf("Dune"));
		await expect(modal.waitForClose).resolves.toEqual({ work: "Emma", pov: "" });
		expect(modal.activeRequirements.map(({ answerKey, options }) => [answerKey, options])).toEqual([
			[undefined, undefined], ["FILE:Emma", ["@file:Emma.md"]],
		]);
	});

	it("reads the options again only when an answer they depend on changes", async () => {
		const resolve = vi.fn(async (answers: Map<string, unknown>) => filesOf(String(answers.get("work"))));
		new OnePageInputModal(bareApp(), [
			{ id: "work", label: "work", type: "text" },
			{ id: "note", label: "note", type: "text" },
			{ ...filesOf("?"), id: "pov", dependsOn: { ids: ["work"], resolve } },
		]);
		type("work", "Emma");
		await settled();
		resolve.mockClear();

		type("note", "Unrelated");
		await settled();
		expect(resolve).not.toHaveBeenCalled();

		type("work", "Dune");
		await settled();
		expect(resolve).toHaveBeenCalledOnce();
	});

	it("waits for options that are still on their way", async () => {
		let arrive: (field: FieldRequirement) => void = () => {};
		const modal = new OnePageInputModal(bareApp(), [
			{ id: "work", label: "work", type: "text" },
			{ ...filesOf("?"), id: "pov", dependsOn: { ids: ["work"], resolve: () => new Promise((resolve) => { arrive = resolve; }) } },
		]);
		const closed = vi.fn();
		void modal.waitForClose.then(closed);
		submit();
		await settled();
		expect(closed).not.toHaveBeenCalled();

		arrive(filesOf("Emma"));
		await settled();
		expect(closed).toHaveBeenCalledOnce();
	});

	it("does not loop when two fields are given that depend on each other", async () => {
		const resolve = vi.fn(async (answers: Map<string, unknown>) => filesOf(`${answers.get("a")}${answers.get("b")}`));
		const modal = new OnePageInputModal(bareApp(), ["a", "b"].map((id) => (
			{ ...filesOf("?"), id, label: id, dependsOn: { ids: [id === "a" ? "b" : "a"], resolve } })));
		await settled();

		expect(resolve.mock.calls.length).toBeLessThanOrEqual(4);
		submit();
		await expect(modal.waitForClose).resolves.toBeDefined();
	});
});

describe("fields that depend on fields that depend on answers", () => {
	const SERIES = {
		"Writing/Fiction/Dune/a.md": "---\nseries: Atreides\n---\n",
		"Writing/Fiction/Emma/b.md": "---\nseries: Highbury\n---\n",
		"Atreides/Leto.md": "",
		"Highbury/Knightley.md": "",
	};
	const chain = () => captureOf("{{VALUE:work}} {{FILE:{{FIELD:series|folder:Writing/Fiction/{{VALUE:work}}|name:series}}|label:lead|multi}}");

	it("settles from the first one to the last", async () => {
		const { read } = await openForm(chain(), SERIES);
		expect(labels()).toEqual(["work", "series", "lead"]);
		expect([input("series").placeholder, input("lead").placeholder]).toEqual(["Fill in “work” first", "Fill in “work” first"]);

		type("work", "Dune");
		await settled();
		expect(input("lead").placeholder).toBe("Fill in “series” first");
		expect(await offered("series")).toEqual(["Atreides"]);
		await pick("series", "Atr");
		await pick("lead", "Leto");

		// A value of the other work's series goes, and its files with it.
		type("work", "Emma");
		await settled();
		expect([input("series").value, input("lead").disabled]).toEqual(["", true]);
		expect(await offered("series")).toEqual(["Highbury"]);
		await pick("series", "High");
		await pick("lead", "Kni");
		submit();
		await done;

		expect(read("Inbox.md")).toBe("Emma Knightley");
		expect(asked).toEqual([]);
	});

	it("keeps a value the user typed", async () => {
		await openForm(chain(), SERIES);
		type("work", "Dune");
		await settled();
		type("series", "Highbury");
		await settled();
		expect(await offered("lead")).toEqual(["Knightley"]);

		type("work", "Emma");
		await settled();

		expect(input("series").value).toBe("Highbury");
	});
});

describe("placeholders that turn out to be the same one", () => {
	it("are one field, because the run asks once", async () => {
		const { read } = await openForm(captureOf(
			"{{VALUE:work}} {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|label:pov|multi}} {{FILE:Writing/Fiction/{{VALUE:Work}}/Characters|label:pov|multi}}",
		));
		type("work", "Dune");
		await settled();
		expect(labels()).toEqual(["work", "pov"]);
		await pick("pov", "Paul");
		submit();
		await done;

		expect(read("Inbox.md")).toBe("Dune Paul Paul");
		expect(asked).toEqual([]);
	});

	it.each([
		["the folder comes from an answer first", "{{VALUE:work}}", "Dune"],
		["the folder is written out first", "Dune", "{{VALUE:work}}"],
	])("are one field when %s", async (_name, first, second) => {
		const pov = (work: string) => `{{FILE:Writing/Fiction/${work}/Characters|label:pov|multi}}`;
		const { read } = await openForm(captureOf(`{{VALUE:work}} ${pov(first)} ${pov(second)}`));
		expect(labels()).toEqual(["work", "pov", "pov"]);
		type("work", "Dune");
		await settled();
		expect(labels()).toEqual(["work", "pov"]);
		await pick("pov", "Paul");

		type("work", "Emma");
		await settled();
		expect(labels()).toEqual(["work", "pov", "pov"]);
		type("work", "Dune");
		await settled();
		submit();
		await done;

		expect(read("Inbox.md")).toBe("Dune Paul Paul");
		expect(asked).toEqual([]);
	});

	it("keep what was picked in the field that always asks", async () => {
		const pov = (work: string) => `{{FILE:Writing/Fiction/${work}/Characters|label:pov|multi}}`;
		const { read } = await openForm(captureOf(`{{VALUE:work}} ${pov("{{VALUE:work}}")} ${pov("Dune")}`));
		// The first one still waits for the work.
		const dune = suggesters.get(row("work").parentElement?.querySelectorAll<HTMLInputElement>(".qa-onepage-file-picker__input")[1] as HTMLInputElement) as Suggester;
		dune.selectSuggestion((await dune.getSuggestions("Paul"))[0], new MouseEvent("click"));

		type("work", "Dune");
		await settled();
		expect(chips("pov")).toEqual(["Paul"]);
		submit();
		await done;

		expect(read("Inbox.md")).toBe("Dune Paul Paul");
		expect(asked).toEqual([]);
	});

	it("still answer the fields that depend on the later one", async () => {
		const series = (work: string) => `{{FIELD:series|folder:Writing/Fiction/{{VALUE:${work}}}}}`;
		const { read } = await openForm(captureOf(`{{VALUE:work}} ${series("work")} ${series("Work")} {{FILE:${series("Work")}|label:lead|multi}}`), {
			"Writing/Fiction/Dune/a.md": "---\nseries: Atreides\n---\n",
			"Atreides/Leto.md": "",
		});
		type("work", "Dune");
		await settled();
		expect(labels()).toEqual(["work", "series", "lead"]);
		expect(input("lead").placeholder).toBe("Fill in “series” first");
		await pick("series", "Atr");
		await pick("lead", "Leto");
		submit();
		await done;

		expect(read("Inbox.md")).toBe("Dune Atreides Atreides Leto");
		expect(asked).toEqual([]);
	});

	it("wait only for what the first one needs, because that one asks", async () => {
		await openForm(captureOf("{{VALUE:a}} {{VALUE:b}} {{FIELD:work|folder:{{VALUE:a}}|name:pick}} {{FIELD:work|folder:{{VALUE:b}}|name:pick}}"));
		type("a", "Writing");
		await settled();

		expect(input("work").disabled).toBe(false);
	});
});

describe("a FIELD |link picker in the form", () => {
	const one = captureOf("{{FIELD:work|link}}");

	it("offers what its own prompt does", async () => {
		await openForm(one);

		expect(await offered("work")).toEqual(["Dune", "Emma"]);
		// Another note is found by name, a note by its alias, and any other name is a new link.
		expect((await offered("work", "Ubik"))[0]).toBe("Ubik");
		expect(await offered("work", "Arrakis")).toEqual(["Dune"]);
		expect(await offered("work", "Neuromancer")).toEqual(["new Neuromancer"]);
	});

	it.each([
		["an existing link", "Emma", "Emma", "[[Emma]]"],
		["an alias", "Arrakis", "Dune", "[[Dune]]"],
		["a name no note has", "Neuromancer", "Neuromancer", "[[Neuromancer]]"],
	])("writes a link for %s", async (_name, typed, chip, link) => {
		const { read } = await openForm(one);
		await pick("work", typed);
		expect(chips("work")).toEqual([chip]);
		submit();
		await done;

		expect(read("Inbox.md")).toBe(link);
	});

	it("keeps a pick that the new answer offers too, and one the property never had", async () => {
		const inFolder = (folder: string, work: string) => ({ [`${folder}/${work}.scene.md`]: `---\nwork: "[[${work}]]"\n---\n` });
		await openForm(captureOf("{{VALUE:folder}} {{FIELD:work|folder:{{VALUE:folder}}|link|default:Dune}}"), {
			...inFolder("A", "Emma"), ...inFolder("B", "Emma"), ...inFolder("B", "Dune"), ...inFolder("C", "Dune"),
		});
		const go = async (folder: string) => {
			type("folder", folder);
			await settled();
		};
		await go("A");
		expect(chips("work")).toEqual(["Dune"]);
		await pick("work", "Emma");
		await go("B");
		expect(chips("work")).toEqual(["Emma"]);
		await go("C");
		expect(chips("work")).toEqual(["Dune"]);
		await go("A");
		expect(chips("work")).toEqual(["Emma"]);

		await pick("work", "Ubik");
		await go("C");
		expect(chips("work")).toEqual(["Ubik"]);

		// The user does not want the default either.
		row("work").querySelector("button")?.click();
		await go("B");
		expect(chips("work")).toEqual([]);
	});

	it("writes a default with a heading as its own prompt does when that row is taken", async () => {
		const { read } = await openForm(captureOf("{{FIELD:work|link|default:[[Dune#Plot]]}}"));
		submit();
		await done;

		const { app } = createMemoryApp(VAULT);
		const executor = { promptProvider: { suggester: async (_labels: string[], keys: string[]) => keys[0] } } as never;
		const prompted = await suggestForField({ app, executor, getSourcePath: () => null }, "work|link|default:[[Dune#Plot]]");
		expect(read("Inbox.md")).toBe(prompted);
	});

	it("starts with its default", async () => {
		const { read } = await openForm(captureOf("{{FIELD:work|link|default:Emma}}"));
		expect(chips("work")).toEqual(["Emma"]);
		submit();
		await done;

		expect(read("Inbox.md")).toBe("[[Emma]]");
	});

	/** A vault with "Use [[Wikilinks]]" off and "New link format" set to a relative path. */
	const relativeLinks = ({ spies }: ReturnType<typeof createMemoryApp>) => {
		spies.fileManager.generateMarkdownLink = (file: TFile, sourcePath = "") => {
			const up = "../".repeat(sourcePath.split("/").length - 1);
			return `[${file.basename}](${up}${file.path})`;
		};
	};

	it("links from the note a Capture writes to", async () => {
		const { read } = await openForm(captureOf("{{FIELD:work|link}}", "Logs/2026/{{VALUE:month}}.md"), {}, relativeLinks);
		type("month", "May");
		await pick("work", "Dune");
		submit();
		await done;

		expect(read("Logs/2026/May.md")).toBe("[Dune](../../Works/Dune.md)");
	});

	it.each([
		["the note", "{{FIELD:work|name:work|link}}", "{{VALUE:work}}"],
		["the folder", "{{VALUE:work}}", "{{FIELD:work|name:work|link}}"],
	])("links from the note a Template creates in the picked work's folder, with the picker in %s", async (_name, body, folder) => {
		const scene = templateWith(`${body} ${POV}`, `Writing/Fiction/${folder}/Scenes`);
		const { read } = await openForm(scene.choice, scene.notes, relativeLinks);
		await pick("work", "Dune");
		expect(await offered("pov")).toEqual(["Paul", "Jessica"]);
		await pick("pov", "Paul");
		submit();
		await done;

		expect(read("Writing/Fiction/Dune/Scenes/Scene.md")).toBe(
			"[Dune](../../../../Works/Dune.md) [Paul](../../../../Writing/Fiction/Dune/Characters/Paul.md)",
		);
	});
});

describe("a typed list in the same form", () => {
	const add = (label: string, text: string) => {
		input(label).value = text;
		input(label).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
	};

	it("is submitted with the pickers that depend on another answer", async () => {
		const scene = templateWith(
			`---\nwork: "{{FIELD:work|name:work|link}}"\naliases: {{VALUE:aliases|multi}}\npov: ${POV}\n---\n`,
			"Writing/Fiction/{{VALUE:work}}/Scenes",
		);
		const { read } = await openForm(scene.choice, scene.notes);
		expect(labels()).toEqual(["work", "aliases", "pov"]);
		add("aliases", "Doe, Jane");
		await pick("work", "Dune");
		await pick("pov", "Paul");
		await pick("work", "Emma");
		await pick("pov", "Harriet");
		expect([chips("aliases"), chips("pov")]).toEqual([["Doe, Jane"], ["Harriet"]]);
		// Text left in the box is the last entry.
		type("aliases", "JD");
		submit();
		await Promise.race([done, new Promise((_, reject) => setTimeout(reject, 500, new Error("still open")))]);

		expect(read("Writing/Fiction/Emma/Scenes/Scene.md")).toBe('---\nwork: "[[Emma]]"\naliases:\n  - Doe, Jane\n  - JD\npov:\n  - "[[Harriet]]"\n---\n');
		expect(asked).toEqual([]);
	});

	it("decides what a picker offers, also with the text that Submit adds", async () => {
		const { read } = await openForm(captureOf("{{VALUE:work|multi}}: {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|label:pov|multi}}"));
		expect(input("pov").placeholder).toBe("Fill in “work” first");
		add("work", "Dune");
		await settled();
		expect(await offered("pov")).toEqual(["Paul", "Jessica"]);
		await pick("pov", "Paul");

		// "Dune,Emma" is no folder with files, so the pick made for "Dune" does not count.
		type("work", "Emma");
		submit();
		await Promise.race([done, new Promise((_, reject) => setTimeout(reject, 500, new Error("still open")))]);

		expect(read("Inbox.md")).toBe("Dune,Emma: ");
		expect(asked).toEqual([]);
	});
});

describe("fields the form cannot settle", () => {
	it("leaves a FILE to the run when what it needs is asked after the form", async () => {
		await openForm(captureOf("{{VALUE:note}} {{FIELD:work|multi|name:work}} {{FILE:Writing/{{VALUE:work}}|label:pov}}"));

		expect(labels()).toEqual(["note"]);
	});

	it("opens no form for a FILE that depends on a field it does not have", async () => {
		await openForm(captureOf("{{FIELD:work|multi|name:work}} {{FILE:Writing/{{VALUE:work}}|label:pov}}"));
		await done;

		expect(asked).toEqual(["FIELD:work|multi|name:work", "FILE:Writing/run pick"]);
	});

	it("sends a remote client only the fields it can show, and prompts for the rest", async () => {
		const macro = createMacroChoice("Remote");
		macro.macro.commands = [createNestedChoiceCommand(captureOf(`{{VALUE:note}} {{FIELD:work|name:work|link}} ${POV}`))];
		const memory = createMemoryApp(VAULT);
		const settings = { ...DEFAULT_SETTINGS, choices: [macro] };
		settingsStore.setState(settings);
		const executor = new ChoiceExecutor(memory.app, { app: memory.app, settings, findChoiceById: () => null } as never);
		const requestInputs = vi.fn(async (_fields: FieldRequirement[]) => ({ note: "Hi" }));
		executor.promptProvider = { requestInputs } as never;

		await executor.execute(macro);

		expect(requestInputs.mock.calls.map(([fields]) => fields.map(({ id }) => id))).toEqual([["note"]]);
		expect(asked).toEqual(["FIELD:work|name:work|link", "FILE:Writing/Fiction/run pick/Characters"]);
	});
});
