// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type QuickAdd from "../main";
import { setQuickAddInstance } from "../quickAddInstance";
import type { FieldRequirement } from "./fieldRequirements";
import { OnePageInputModal } from "./OnePageInputModal";

const { suggesters, vaultSuggestions } = vi.hoisted(() => ({
	suggesters: [] as Array<{
		inputEl: HTMLInputElement | HTMLTextAreaElement;
		sources: unknown;
		destroy: ReturnType<typeof vi.fn>;
	}>,
	vaultSuggestions: vi.fn(() => ["notes", "tags"]),
}));

vi.mock("src/gui/suggesters/vaultSuggestions", () => ({ vaultSuggestions }));

vi.mock("src/gui/suggesters/promptSuggester", () => ({
	PromptSuggester: class {
		destroy = vi.fn();

		constructor(_app: App, inputEl: HTMLInputElement | HTMLTextAreaElement, sources: unknown) {
			suggesters.push({ inputEl, sources, destroy: this.destroy });
		}
	},
}));

vi.mock("src/gui/suggesters/FieldValueInputSuggest", () => ({
	FieldValueInputSuggest: class { destroy = vi.fn(); },
}));

vi.mock("src/gui/suggesters/SuggesterInputSuggest", () => ({
	SuggesterInputSuggest: class { destroy = vi.fn(); },
}));

vi.mock("src/gui/suggesters/FilePickerInputSuggest", () => ({
	FilePickerInputSuggest: class {
		destroy = vi.fn();
	},
}));

function makeFakeApp() {
	return {
		dom: { appContainerEl: document.body },
		keymap: { pushScope: () => {}, popScope: () => {} },
		workspace: {
			containerEl: document.body,
			on: () => ({}),
			getActiveFile: () => null,
			getActiveViewOfType: () => undefined,
		},
		metadataCache: {
			on: () => ({}),
			getTags: () => ({}),
			getFileCache: () => undefined,
			isUserIgnored: () => false,
			unresolvedLinks: {},
		},
		vault: {
			on: () => ({}),
			getMarkdownFiles: () => [],
			getAllLoadedFiles: () => [],
			getFiles: () => [],
			getAbstractFileByPath: () => null,
		},
		fileManager: { getNewFileParent: () => ({ path: "" }) },
	};
}

function ensureToggleClass(): void {
	const proto = HTMLElement.prototype as unknown as {
		toggleClass?: (cls: string, value: boolean) => void;
	};
	proto.toggleClass ??= function toggleClass(
		this: HTMLElement,
		cls: string,
		value: boolean,
	) {
		this.classList.toggle(cls, value);
	};
}

describe("OnePageInputModal link suggesters", () => {
	let fakeApp: ReturnType<typeof makeFakeApp>;

	beforeEach(() => {
		ensureToggleClass();
		suggesters.length = 0;
		vaultSuggestions.mockClear();
		fakeApp = makeFakeApp();
		setQuickAddInstance({
			app: fakeApp,
			registerEvent: () => {},
		} as unknown as QuickAdd);
	});

	afterEach(() => {
		for (const el of Array.from(document.body.children)) el.remove();
	});

	it("suggests notes and tags only in text and textarea fields", () => {
		const requirements: FieldRequirement[] = [
			{ id: "title", label: "Title", type: "text" },
			{ id: "body", label: "Body", type: "textarea" },
			{ id: "count", label: "Count", type: "number" },
			{
				id: "status",
				label: "Status",
				type: "dropdown",
				options: ["open"],
			},
			{
				id: "rating",
				label: "Rating",
				type: "slider",
				sliderConfig: { min: 0, max: 10, step: 1 },
			},
			{ id: "field", label: "Field", type: "field-suggest" },
			{
				id: "pick",
				label: "Pick",
				type: "suggester",
				options: ["alpha"],
			},
			{
				id: "file",
				label: "File",
				type: "file-picker",
			},
		];

		const modal = new OnePageInputModal(fakeApp as never, requirements);
		modal.waitForClose.catch(() => undefined);
		const text = Array.from(
			modal.contentEl.querySelectorAll<HTMLInputElement>("input"),
		).find(
			(input) =>
				input.type === "text" &&
				!input.classList.contains("qa-onepage-file-picker__input"),
		);
		const textarea =
			modal.contentEl.querySelector<HTMLTextAreaElement>("textarea");

		expect(suggesters.map(({ inputEl }) => inputEl)).toEqual([text, textarea]);
		// One set of sources for the form, so the vault is indexed once.
		expect(suggesters.map(({ sources }) => sources)).toEqual([["notes", "tags"], ["notes", "tags"]]);
		expect(vaultSuggestions).toHaveBeenCalledTimes(1);

		modal.close();
	});

	it("names each free-text control from its field label", () => {
		const modal = new OnePageInputModal(fakeApp as never, [
			{ id: "title", label: "Title", type: "text" },
			{ id: "body", label: "Body", type: "textarea" },
		]);
		modal.waitForClose.catch(() => undefined);

		const text = Array.from(
			modal.contentEl.querySelectorAll<HTMLInputElement>("input"),
		).find((input) => input.type === "text");
		const textarea =
			modal.contentEl.querySelector<HTMLTextAreaElement>("textarea");
		const titleLabel = modal.contentEl.querySelector("#qa-onepage-label-title");
		const bodyLabel = modal.contentEl.querySelector("#qa-onepage-label-body");

		expect(titleLabel?.textContent).toBe("Title");
		expect(bodyLabel?.textContent).toBe("Body");
		expect(text?.getAttribute("aria-labelledby")).toBe("qa-onepage-label-title");
		expect(textarea?.getAttribute("aria-labelledby")).toBe(
			"qa-onepage-label-body",
		);

		modal.close();
	});

	it("keeps a label id with spaces as one aria-labelledby reference", () => {
		const modal = new OnePageInputModal(fakeApp as never, [
			{ id: "Due Date", label: "Due Date", type: "text" },
		]);
		modal.waitForClose.catch(() => undefined);

		const input = modal.contentEl.querySelector<HTMLInputElement>("input");
		const id = input?.getAttribute("aria-labelledby") ?? "";
		expect(id).toBe("qa-onepage-label-Due%20Date");
		expect(modal.contentEl.querySelector(`[id="${id}"]`)?.textContent).toBe("Due Date");

		modal.close();
	});

	it("names picker controls from their field label unless they carry their own name", () => {
		const modal = new OnePageInputModal(fakeApp as never, [
			{ id: "company", label: "Company", type: "suggester", options: ["A", "B"] },
			{ id: "FILE:People", label: "Person", type: "file-picker", options: [] },
		]);
		modal.waitForClose.catch(() => undefined);

		const company = modal.contentEl.querySelector<HTMLInputElement>(
			'input[aria-labelledby="qa-onepage-label-company"]',
		);
		expect(company?.placeholder).toBe("Type to search...");
		const picker = modal.contentEl.querySelector<HTMLInputElement>(
			".qa-onepage-file-picker__input",
		);
		expect(picker?.getAttribute("aria-label")).toBe("Choose file for Person");
		expect(picker?.hasAttribute("aria-labelledby")).toBe(false);

		modal.close();
	});

	it("destroys every attached suggester on close", () => {
		const modal = new OnePageInputModal(fakeApp as never, [
			{ id: "title", label: "Title", type: "text" },
			{ id: "body", label: "Body", type: "textarea" },
		]);
		modal.waitForClose.catch(() => undefined);

		modal.close();

		expect(suggesters).toHaveLength(2);
		for (const { destroy } of suggesters) expect(destroy).toHaveBeenCalledTimes(1);
	});
});
