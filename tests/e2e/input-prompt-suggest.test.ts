import { afterEach, beforeEach, expect, it } from "vitest";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { clickWhenStill, closeOpenPrompts, insertText, jsLiteral, POLL_OPTS, pressKey, waitForElement } from "./uiHelpers";

const getContext = createQuickAddE2EHarness("input-prompt-suggest");

const FIELD = ".quickAddModal :is(input, textarea)";
const ROW = ".qa-prompt-suggestion";

/** Opens the prompt the way a script does. `window.__qaAnswer` holds its outcome. */
async function openPrompt(method: "inputPrompt" | "wideInputPrompt") {
	const { obsidian } = getContext();
	await obsidian.dev.evalJson(`(() => {
		const dates = [{ label: "today", detail: "Sat 12/26" }, { label: "tomorrow", detail: "Sun 12/27" }];
		window.__qaAnswer = "pending";
		void app.plugins.plugins.quickadd.api.${method}("Add task", "", "", {
			suggest: async ({ matchBefore }) => {
				const token = matchBefore(/\\B\\^([^\\^#]*)/);
				if (!token) return;
				return dates.filter(({ label }) => label.startsWith(token[1]))
					.map((date) => ({ ...date, insertText: "^" + date.label + " ", replace: token }));
			},
			preview: ({ value }) => value && createEl("strong", { text: "Creates: " + value.trim() }),
		}).then((answer) => { window.__qaAnswer = answer; }, () => { window.__qaAnswer = "cancelled"; });
		return true;
	})()`);
	await waitForElement(obsidian, FIELD);
}

const page = <T>(code: string) => getContext().obsidian.dev.evalJson<T>(code);
const fieldValue = () => page<string>(`document.querySelector(${jsLiteral(FIELD)}).value`);
const answer = () => page<string>("window.__qaAnswer");
const previewText = () => page<string>('document.querySelector(".qa-prompt-preview").textContent');
const rows = () => page<string[]>('[...document.querySelectorAll(".suggestion-item")].map((row) => row.textContent)');

beforeEach(async () => {
	await getContext().obsidian.exec("dev:errors", { clear: true });
});

afterEach(async () => {
	await closeOpenPrompts(getContext().obsidian);
});

it.each([
	{ method: "inputPrompt", pickKey: "Enter", submitWithMod: false },
	{ method: "wideInputPrompt", pickKey: "Tab", submitWithMod: true },
] as const)("$method: completes the token at the cursor, previews it and submits", async ({ method, pickKey, submitWithMod }) => {
	const { obsidian } = getContext();
	await openPrompt(method);
	expect(await page<string>('getComputedStyle(document.querySelector(".qa-prompt-preview")).display')).toBe("none");

	await insertText(obsidian, "pay rent ^tom");
	await expect.poll(rows, POLL_OPTS).toEqual(["tomorrowSun 12/27"]);
	expect(await previewText()).toBe("Creates: pay rent ^tom");
	await pressKey(obsidian, pickKey);
	await expect.poll(fieldValue, POLL_OPTS).toBe("pay rent ^tomorrow ");
	expect(await previewText()).toBe("Creates: pay rent ^tomorrow");
	expect(await rows()).toEqual([]);
	expect(await answer()).toBe("pending");

	await insertText(obsidian, "^to");
	await expect.poll(rows, POLL_OPTS).toHaveLength(2);
	await pressKey(obsidian, "Escape");
	// Longer than the list's debounce: it must stay closed, not close and reopen.
	await obsidian.sleep(300);
	expect(await rows()).toEqual([]);
	expect(await answer()).toBe("pending");

	await pressKey(obsidian, "Enter", submitWithMod);
	await expect.poll(answer, POLL_OPTS).toBe("pay rent ^tomorrow ^to");
	expect(await page<number>('document.querySelectorAll(".suggestion-container, .modal-container").length')).toBe(0);
	expect((await obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
});

it.each(["inputPrompt", "wideInputPrompt"] as const)("%s: Escape closes QuickAdd's own list, then the prompt", async (method) => {
	const { obsidian, sandbox } = getContext();
	const note = await seedVaultFile(obsidian, sandbox, "Tagged.md", "#household");
	// Escape that reaches the page would focus this note's editor.
	await obsidian.dev.evalJsonAsync(`app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${jsLiteral(note)})).then(() => true)`);
	await openPrompt(method);
	await insertText(obsidian, "#house");
	await waitForElement(obsidian, ".suggestion-item");
	await pressKey(obsidian, "Escape");
	await obsidian.sleep(300);
	expect(await rows()).toEqual([]);
	expect(await answer()).toBe("pending");
	await pressKey(obsidian, "Escape");
	await expect.poll(answer, POLL_OPTS).toBe("cancelled");
});

it("picks a clicked row and keeps the field focused", async () => {
	const { obsidian } = getContext();
	await openPrompt("inputPrompt");
	await insertText(obsidian, "^to");
	await clickWhenStill(obsidian, `${ROW}:nth-child(2)`);
	await expect.poll(fieldValue, POLL_OPTS).toBe("^tomorrow ");
	expect(await page<boolean>(`document.activeElement === document.querySelector(${jsLiteral(FIELD)})`)).toBe(true);
	expect(await answer()).toBe("pending");
});

it("keeps [[ and # working beside a script that filters its own list", async () => {
	const { obsidian, sandbox } = getContext();
	await seedVaultFile(obsidian, sandbox, "Household budget.md", "#household");
	await page(`(() => {
		const books = ["Dune", "Emma"];
		window.__qaAnswer = "pending";
		void app.plugins.plugins.quickadd.api.inputPrompt("Book", "", "", {
			suggest: ({ value }) => books.filter((title) => title.includes(value)),
		}).then((answer) => { window.__qaAnswer = answer; }, () => { window.__qaAnswer = "cancelled"; });
		return true;
	})()`);
	await waitForElement(obsidian, FIELD);
	await insertText(obsidian, "[[Household bud");
	await waitForElement(obsidian, ".qaFileSuggestionItem");
	await pressKey(obsidian, "Tab");
	await expect.poll(fieldValue, POLL_OPTS).toMatch(/^\[\[.*Household budget.*\]\]$/);
	const link = await fieldValue();
	await insertText(obsidian, " #househ");
	await expect.poll(rows, POLL_OPTS).toEqual(["#household"]);
	await pressKey(obsidian, "Tab");
	await expect.poll(fieldValue, POLL_OPTS).toBe(`${link} #household`);
	expect(await answer()).toBe("pending");
});

it.each(["inputPrompt", "wideInputPrompt"] as const)("%s: builtinSuggestions: false keeps QuickAdd's lists off, whatever suggest does", async (method) => {
	const { obsidian, sandbox } = getContext();
	await seedVaultFile(obsidian, sandbox, "Household budget.md", "#household");
	const open = async (options: string) => {
		await page(`(() => {
			window.__qaAnswer = "pending";
			void app.plugins.plugins.quickadd.api.${method}("Meeting", "", "", ${options})
				.then((answer) => { window.__qaAnswer = answer; }, () => { window.__qaAnswer = "cancelled"; });
			return true;
		})()`);
		await waitForElement(obsidian, FIELD);
	};
	const role = () => page<string | null>(`document.querySelector(${jsLiteral(FIELD)}).getAttribute("role")`);

	await open("{ suggest: () => [] }");
	await insertText(obsidian, "pans #househ");
	await expect.poll(rows, POLL_OPTS).toEqual(["#household"]);
	expect(await role()).toBe("combobox");
	// The list is open: it keeps Enter for the pick, and leaves Mod+Enter to the prompt.
	await pressKey(obsidian, "Enter", true);
	await expect.poll(answer, POLL_OPTS).toBe("pans #househ");

	for (const { suggest, expectedRole } of [
		{ suggest: "", expectedRole: null },
		{ suggest: "suggest: () => [],", expectedRole: "combobox" },
		{ suggest: 'suggest: () => { throw new Error("broken script"); },', expectedRole: "combobox" },
	]) {
		await open(`{ ${suggest} builtinSuggestions: false }`);
		for (const text of ["pans #househ", " [[Household bud"]) {
			await insertText(obsidian, text);
			// Longer than the list's debounce.
			await obsidian.sleep(300);
			expect(await rows(), `${suggest} after ${text}`).toEqual([]);
		}
		expect(await role(), suggest).toBe(expectedRole);
		await pressKey(obsidian, "Enter", true);
		await expect.poll(answer, POLL_OPTS).toBe("pans #househ [[Household bud");
	}
});

it("leaves [[ to QuickAdd's note suggestions, in one list", async () => {
	const { obsidian, sandbox } = getContext();
	await seedVaultFile(obsidian, sandbox, "Household budget.md", "# Budget");
	await openPrompt("inputPrompt");
	await insertText(obsidian, "see [[Household budget");
	await waitForElement(obsidian, ".qaFileSuggestionItem");
	await insertText(obsidian, "]] ^tom");
	await expect.poll(rows, POLL_OPTS).toEqual(["tomorrowSun 12/27"]);
	expect(await page<number>('document.querySelectorAll(".suggestion-container").length')).toBe(1);
});

it.each(["inputPrompt", "wideInputPrompt"] as const)("%s: keeps the list clear of the preview, the buttons and a phone's edges", async (method) => {
	const { obsidian } = getContext();
	const metrics = { width: 390, height: 844, deviceScaleFactor: 1, mobile: false };
	await obsidian.execText("dev:cdp", { method: "Emulation.setDeviceMetricsOverride", params: JSON.stringify(metrics) });
	try {
		await openPrompt(method);
		await insertText(obsidian, "pay rent ^to");
		await waitForElement(obsidian, ROW);
		expect(await page<Record<string, boolean>>(`(() => {
			const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
			const list = rect(".qa-text-input-suggest");
			const apart = (other) => list.bottom <= other.top || list.top >= other.bottom;
			return {
				onScreen: list.left >= 0 && list.top >= 0 && list.right <= innerWidth && list.bottom <= innerHeight,
				clearOfPreview: apart(rect(".qa-prompt-preview")),
				clearOfButtons: apart(rect(".qa-prompt-actions")),
				clearOfField: apart(rect(${jsLiteral(FIELD)})),
			};
		})()`)).toEqual({ onScreen: true, clearOfPreview: true, clearOfButtons: true, clearOfField: true });
	} finally {
		await obsidian.execText("dev:cdp", { method: "Emulation.clearDeviceMetricsOverride", params: "{}" });
	}
});
