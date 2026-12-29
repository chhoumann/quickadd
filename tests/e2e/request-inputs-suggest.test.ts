import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { centerWhenStill, closeOpenPrompts, emulatePhone, jsLiteral, POLL_OPTS, pressKey, typeInto, waitForElement } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("request-inputs-suggest");

const LINE = '.onePageInputModal [aria-labelledby="qa-onepage-label-line"]';
const NOTES = '.onePageInputModal [aria-labelledby="qa-onepage-label-notes"]';
type FieldType = "text" | "textarea";

/** A script's functions: `#` is its own symbol with six matches, and the preview reads the text back. */
const SCRIPT = `
	const topics = ["bills", "birthday", "books", "budget", "building", "bus"];
	const suggest = ({ matchBefore }) => {
		const topic = matchBefore(/#(\\w*)/);
		return topic && topics.filter((name) => name.startsWith(topic[1]))
			.map((name) => ({ label: name, insertText: "#" + name + " ", replace: topic }));
	};
	const preview = ({ value }) => value && "Creates: " + value.trim();
`;

/** Opens a form the way a script does. \`window.__qaAnswer\` holds its outcome. */
async function openForm(fields: string) {
	const { obsidian } = getContext();
	await obsidian.dev.evalJson(`(() => {
		${SCRIPT}
		window.__qaAnswer = "pending";
		void app.plugins.plugins.quickadd.api.requestInputs(${fields})
			.then((answer) => { window.__qaAnswer = answer; }, () => { window.__qaAnswer = "cancelled"; });
		return true;
	})()`);
	await waitForElement(obsidian, ".onePageInputModal");
}

const meeting = (type: FieldType) => `[
	{ id: "line", label: "Meeting", type: "${type}", suggest, preview, builtinSuggestions: false },
	{ id: "start", label: "Start", type: "text" },
	{ id: "end", label: "End", type: "text" },
	{ id: "place", label: "Place", type: "text" },
]`;
/** The scripted field last, so its list has no room between it and the buttons. */
const lastField = (type: FieldType) => `[
	{ id: "title", label: "Title", type: "text" },
	{ id: "line", label: "Meeting", type: "${type}", suggest, preview, builtinSuggestions: false },
]`;

const page = <T>(code: string) => getContext().obsidian.dev.evalJson<T>(code);
const valueOf = (field: string) => page<string>(`document.querySelector(${jsLiteral(field)}).value`);
const answer = () => page<unknown>("window.__qaAnswer");
const previewText = () => page<string>('document.querySelector(".qa-prompt-preview").textContent');
const rows = () => page<string[]>('[...document.querySelectorAll(".suggestion-item")].map((row) => row.textContent)');

type Box = { left: number; top: number; right: number; bottom: number };
type Layout = Record<"label" | "field" | "preview" | "list" | "actions", Box> & { window: { width: number; height: number } };

const layout = () => page<Layout>(`(() => {
	const field = document.querySelector(${jsLiteral(LINE)});
	const box = (el) => {
		const { left, top, right, bottom } = el.getBoundingClientRect();
		return { left, top, right, bottom };
	};
	const row = field.closest(".setting-item");
	return {
		label: box(row.querySelector(".setting-item-name")),
		field: box(field),
		preview: box(row.querySelector(".qa-prompt-preview")),
		list: box(document.querySelector(".qa-text-input-suggest")),
		actions: box(document.querySelector(".onePageInputModal .qa-prompt-actions")),
		window: { width: innerWidth, height: innerHeight },
	};
})()`);

const overlap = (a: Box, b: Box) =>
	a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The list covers nothing that belongs to its field, nor the buttons, and is all on screen. */
function expectClearList({ list, window, ...parts }: Layout) {
	expect(list.bottom - list.top).toBeGreaterThan(30);
	for (const [name, part] of Object.entries(parts)) expect(overlap(list, part), `the list over the ${name}`).toBe(false);
	expect([list.left >= 0, list.top >= 0, list.right <= window.width, list.bottom <= window.height]).toEqual([true, true, true, true]);
}

beforeEach(async () => {
	const { obsidian, sandbox } = getContext();
	await seedVaultFile(obsidian, sandbox, "Household budget.md", "#foobar #foodlog");
	await obsidian.exec("dev:errors", { clear: true });
});

afterEach(async () => {
	const { obsidian } = getContext();
	await closeOpenPrompts(obsidian);
	expect((await obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
});

it.each(["text", "textarea"] as const)("%s: Enter picks, the preview follows, and Mod+Enter submits with the list open", async (type) => {
	const { obsidian } = getContext();
	await openForm(meeting(type));
	expect(await page<string>('getComputedStyle(document.querySelector(".qa-prompt-preview")).display')).toBe("none");

	await typeInto(obsidian, LINE, "standup #bi");
	await expect.poll(rows, POLL_OPTS).toEqual(["bills", "birthday"]);
	expect(await previewText()).toBe("Creates: standup #bi");
	await pressKey(obsidian, "Enter");
	await expect.poll(() => valueOf(LINE), POLL_OPTS).toBe("standup #bills ");
	expect(await previewText()).toBe("Creates: standup #bills");
	expect(await rows()).toEqual([]);
	expect(await answer()).toBe("pending");

	await typeInto(obsidian, '.onePageInputModal [aria-labelledby="qa-onepage-label-start"]', "09:00");
	await typeInto(obsidian, LINE, "standup #bu");
	await expect.poll(rows, POLL_OPTS).toEqual(["budget", "building", "bus"]);
	await pressKey(obsidian, "Enter", true);
	await expect.poll(answer, POLL_OPTS).toEqual({ line: "standup #bu", start: "09:00", end: "", place: "" });
	expect(await page<number>('document.querySelectorAll(".suggestion-container, .modal-container").length')).toBe(0);
});

it.each(["text", "textarea"] as const)("%s: keeps QuickAdd's tags out of a field that turns them off, not out of the others", async (type) => {
	const { obsidian } = getContext();
	await openForm(`[
		{ id: "line", label: "Meeting", type: "${type}", suggest, builtinSuggestions: false },
		{ id: "plain", label: "Plain", type: "${type}", builtinSuggestions: false },
		{ id: "notes", label: "Notes", type: "${type}" },
	]`);
	await typeInto(obsidian, NOTES, "pans #foo");
	await expect.poll(async () => (await rows()).sort(), POLL_OPTS).toEqual(["#foobar", "#foodlog"]);
	await typeInto(obsidian, LINE, "pans #foo");
	// Longer than the list's debounce.
	await obsidian.sleep(300);
	expect(await rows()).toEqual([]);
	expect(await page<Array<string | null>>(`["line", "plain", "notes"].map((id) =>
		document.querySelector('.onePageInputModal [aria-labelledby="qa-onepage-label-' + id + '"]').getAttribute("role"))`))
		.toEqual(["combobox", null, "combobox"]);
});

it.each([
	{ type: "text", form: "first", fields: meeting, side: "below" },
	{ type: "textarea", form: "first", fields: meeting, side: "below" },
	{ type: "text", form: "last", fields: lastField, side: "above" },
	{ type: "textarea", form: "last", fields: lastField, side: "above" },
] as const)("$type, $form in the form: lines the preview up under the field and opens the list $side both", async ({ type, fields, side }) => {
	const { obsidian } = getContext();
	await openForm(fields(type));
	await typeInto(obsidian, LINE, "standup #b");
	await expect.poll(rows, POLL_OPTS).toHaveLength(6);
	const boxes = await layout();
	expectClearList(boxes);
	expect(boxes.preview.left).toBeCloseTo(boxes.field.left, 0);
	expect(boxes.preview.right).toBeCloseTo(boxes.field.right, 0);
	expect(boxes.preview.top - boxes.field.bottom).toBeCloseTo(8, 0);
	expect(boxes.label.right).toBeLessThanOrEqual(boxes.field.left);
	const gap = side === "below" ? boxes.list.top - boxes.preview.bottom : boxes.field.top - boxes.list.bottom;
	expect(gap).toBeCloseTo(4, 0);
});

describe("on a phone, with the label above the field", () => {
	let restoreDesktop: () => Promise<void>;
	beforeAll(async () => {
		restoreDesktop = await emulatePhone(getContext().obsidian);
	}, 60_000);
	afterAll(() => restoreDesktop(), 60_000);

	it.each([
		{ type: "text", keyboard: 0 },
		{ type: "textarea", keyboard: 0 },
		{ type: "text", keyboard: 336 },
		{ type: "textarea", keyboard: 336 },
	] as const)("$type, keyboard $keyboard px: keeps the list clear of its own field", async ({ type, keyboard }) => {
		const { obsidian } = getContext();
		await page(`document.documentElement.style.setProperty("--keyboard-height", "${keyboard}px"), true`);
		for (const fields of [meeting, lastField]) {
			await openForm(fields(type));
			// The form slides in, and a list opened on the way would be placed for where the field was.
			await centerWhenStill(obsidian, LINE);
			await typeInto(obsidian, LINE, "standup #b");
			await expect.poll(rows, POLL_OPTS).toHaveLength(6);
			const boxes = await layout();
			expect(boxes.label.bottom).toBeLessThanOrEqual(boxes.field.top);
			expectClearList(boxes);
			await closeOpenPrompts(obsidian);
		}
	});
});
