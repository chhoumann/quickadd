import { describe, expect, it } from "vitest";
import type ICaptureChoice from "../../src/types/choices/ICaptureChoice";
import { createCaptureChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";

const getContext = createQuickAddE2EHarness("property-capture");
const BODY = "\n# Project\n\nBody stays exactly here.\n";

async function saveChoice(choice: ICaptureChoice) {
	const { plugin } = getContext();
	await plugin.data<{ choices: IChoice[] }>().patch((data) => { data.choices.push(choice); });
	await plugin.reload({ waitUntilReady: true });
}

function choiceFor(path: string) {
	const choice = createCaptureChoice("Property capture E2E");
	choice.captureTo = path;
	choice.onePageInput = "never";
	choice.format = { enabled: true, format: "{{VALUE:input}}" };
	choice.propertyCapture = { property: { kind: "named", format: "{{VALUE:property}}" }, action: "set", createIfMissing: true, sort: "none" };
	return choice;
}

async function readNote(path: string) {
	const { obsidian } = getContext();
	const content = await obsidian.dev.evalJsonAsync<string>(`app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(path)}))`);
	const properties = await obsidian.metadata.frontmatter(path);
	return { properties: properties ?? {}, body: content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "") };
}

describe("property capture in native Obsidian", () => {
	it("sets text, zero, false and arrays through CLI vars without altering the body", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "types.md", `---\nstatus: active\nqa_capture_count: 7\nqa_capture_done: true\nqa_capture_sources: [old]\nkeep: unchanged\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.task = true;
		choice.insertAfter.enabled = true;
		choice.insertAfter.after = "{{VALUE:dormant}}";
		await saveChoice(choice);
		for (const [property, input] of Object.entries({ status: "001", qa_capture_count: 0, qa_capture_done: false, qa_capture_sources: ["a,b", "c"] })) {
			const outcome = await obsidian.execJson<{ ok: boolean }>("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ property, input }) });
			expect(outcome).toMatchObject({ ok: true, verified: true });
		}
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 }).toEqual({ properties: { status: "001", qa_capture_count: 0, qa_capture_done: false, qa_capture_sources: ["a,b", "c"], keep: "unchanged" }, body: BODY });
	});

	it("adds a whole typed list through executeChoice and skips exact duplicates", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "list.md", `---\nqa_capture_sources: [old]\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.propertyCapture = { property: { kind: "named", format: "qa_capture_sources" }, action: "addToList", createIfMissing: true, sort: "none" };
		await saveChoice(choice);
		await obsidian.dev.evalJsonAsync(`(async () => {
			await app.plugins.plugins.quickadd.api.executeChoice(${JSON.stringify(choice.name)}, { input: ["old", "a,b", "new", "new"] });
			return true;
		})()`);
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 }).toEqual({ properties: { qa_capture_sources: ["old", "a,b", "new"] }, body: BODY });
		const outcome = await obsidian.execJson<{ ok: boolean; effect: string }>("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ input: ["old", "a,b", "new"] }) });
		expect(outcome).toMatchObject({ ok: true, effect: "unchanged" });
	});

	it("sorts the list after adding a date, and adding it again leaves the note unchanged", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "sorted.md", `---\ncomplete_instances:\n  - 2026-10-10\n  - 2026-10-12\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.propertyCapture = { property: { kind: "named", format: "complete_instances" }, action: "addToList", createIfMissing: true, sort: "asc" };
		await saveChoice(choice);
		for (const effect of ["changed", "unchanged"]) {
			const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ input: "2026-10-11" }) });
			expect(outcome).toMatchObject({ ok: true, effect });
		}
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 })
			.toEqual({ properties: { complete_instances: ["2026-10-10", "2026-10-11", "2026-10-12"] }, body: BODY });
	});

	it("adds one item per line of a literal format plus the typed value, keeping commas inside a line", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "lines.md", `---\ntags: [old]\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.format = { enabled: true, format: "{{VALUE:input}}\nwork\n\nSmith, John\nold\n" };
		choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		await saveChoice(choice);
		const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ input: "personal" }) });
		expect(outcome).toMatchObject({ ok: true, verified: true, effect: "changed" });
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 })
			.toEqual({ properties: { tags: ["old", "personal", "work", "Smith, John"] }, body: BODY });
	});

	it("adds each multi-select pick as its own item next to other lines, whatever its |format:", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "multi-picks.md", `---\ntags: [old]\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.format = { enabled: true, format: "{{VALUE:work,home,urgent|multi|format:markdown}}\ninbox" };
		choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		await saveChoice(choice);
		const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ "work,home,urgent": ["work", "urgent"] }) });
		expect(outcome).toMatchObject({ ok: true, verified: true, effect: "changed" });
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 })
			.toEqual({ properties: { tags: ["old", "work", "urgent", "inbox"] }, body: BODY });
	});

	it("adds each multi-select pick in an included template as its own item", async () => {
		const { obsidian, sandbox } = getContext();
		const template = await seedVaultFile(obsidian, sandbox, "tags-template.md", "{{VALUE:business,pricing,marketing|multi}}\nto-read");
		const path = await seedVaultFile(obsidian, sandbox, "included-picks.md", `---\ntags: [clippings]\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.format = { enabled: true, format: `{{TEMPLATE:${template}}}` };
		choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		await saveChoice(choice);
		const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ "business,pricing,marketing": ["business", "pricing"] }) });
		expect(outcome).toMatchObject({ ok: true, verified: true, effect: "changed" });
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 })
			.toEqual({ properties: { tags: ["clippings", "business", "pricing", "to-read"] }, body: BODY });
	});

	it("sets each line as an item on a property Obsidian already knows as a list", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "set-lines.md", `---\ntags: [old]\n---\n${BODY}`);
		const choice = choiceFor(path);
		await saveChoice(choice);
		const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ property: "tags", input: "work\r\npersonal\r\n" }) });
		expect(outcome).toMatchObject({ ok: true, verified: true, effect: "changed" });
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 })
			.toEqual({ properties: { tags: ["work", "personal"] }, body: BODY });
	});

	it("refuses to set several lines into a property the vault has never seen, without creating the note", async () => {
		const { obsidian, sandbox } = getContext();
		const path = sandbox.path("guardrail/absent.md");
		const choice = choiceFor(path);
		choice.createFileIfItDoesntExist.enabled = true;
		await saveChoice(choice);
		// A key no note has ever held, so Obsidian's vault-wide type registry has no type for it.
		const property = `qa_capture_untyped_lines_${choice.id.slice(0, 8)}`;
		const outcome = await obsidian.execJson<{ ok: boolean; error?: string }>("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ property, input: "work\npersonal" }) });
		expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining("Add to list") });
		expect(await obsidian.dev.evalJson<boolean>(`Boolean(app.vault.getAbstractFileByPath(${JSON.stringify(sandbox.path("guardrail"))}))`)).toBe(false);
	});

	it("creates a new typed property and preserves a prepared template", async () => {
		const { obsidian, sandbox } = getContext();
		const template = await seedVaultFile(obsidian, sandbox, "template.md", `---\nkeep: template\n---\n${BODY}`);
		const path = sandbox.path("created.md");
		const choice = choiceFor(path);
		choice.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template };
		await saveChoice(choice);
		const outcome = await obsidian.execJson<{ ok: boolean; effect: string }>("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ property: "qa_capture_new_typed_number", input: 0 }) });
		expect(outcome).toMatchObject({ ok: true, effect: "created" });
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 }).toEqual({ properties: { keep: "template", qa_capture_new_typed_number: 0 }, body: BODY });
	});

	it("rejects a runtime property picker headlessly without creating its target", async () => {
		const { obsidian, sandbox } = getContext();
		const path = sandbox.path("must-not-exist.md");
		const choice = choiceFor(path);
		choice.propertyCapture = { property: { kind: "prompt" }, action: "set", createIfMissing: true, sort: "none" };
		choice.createFileIfItDoesntExist.enabled = true;
		await saveChoice(choice);
		const outcome = await obsidian.execJson<{ ok: boolean; error?: string }>("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ input: "done" }) });
		expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining("property selection") });
		expect(await obsidian.dev.evalJson<boolean>(`Boolean(app.vault.getAbstractFileByPath(${JSON.stringify(path)}))`)).toBe(false);
	});

	it("updates the existing property spelling when its configured name differs in case", async () => {
		const { obsidian, sandbox } = getContext();
		const path = await seedVaultFile(obsidian, sandbox, "casing.md", `---\nStatus: active\n---\n${BODY}`);
		const choice = choiceFor(path);
		choice.propertyCapture = { property: { kind: "named", format: "status" }, action: "set", createIfMissing: false, sort: "none" };
		await saveChoice(choice);
		const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ input: "done" }) });
		expect(outcome).toMatchObject({ ok: true, verified: true, effect: "changed" });
		await expect.poll(() => readNote(path), { timeout: 10000, interval: 100 })
			.toEqual({ properties: { Status: "done" }, body: BODY });
	});

	it.each([{ input: "" }, { input: [] }])("leaves a missing target absent for an empty Add value $input", async ({ input }) => {
		const { obsidian, sandbox } = getContext();
		const path = sandbox.path("empty-add/absent.md");
		const choice = choiceFor(path);
		choice.propertyCapture = { property: { kind: "named", format: "tags" }, action: "addToList", createIfMissing: true, sort: "none" };
		choice.createFileIfItDoesntExist.enabled = true;
		await saveChoice(choice);
		const outcome = await obsidian.execJson("quickadd:run", { id: choice.id, verify: true, vars: JSON.stringify({ input }) });
		expect(outcome).toMatchObject({ ok: true, verified: true, effect: "unchanged" });
		expect(await obsidian.dev.evalJson<boolean>(`Boolean(app.vault.getAbstractFileByPath(${JSON.stringify(sandbox.path("empty-add"))}))`)).toBe(false);
	});
});
