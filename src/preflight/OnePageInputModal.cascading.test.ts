// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureObsidianDomPolyfills, modalButton } from "../../tests/helpers/preflight/modal";
import {
	DUNE,
	JESSICA,
	PAUL,
	SCENE_INPUTS,
	scenePreflight,
	sceneTemplateChoice,
} from "../../tests/helpers/typedInputs/sceneForm";
import type { ChoiceInputDefinition } from "../typedInputs/types";
import type * as ModalModule from "./OnePageInputModal";
import type { OnePageInputModal } from "./OnePageInputModal";
import { runOnePagePreflight } from "./runOnePagePreflight";

type PickerOption = { value: string; label: string; path: string };

const { pickers, modals, imagePasteFields } = vi.hoisted(() => ({
	pickers: [] as Array<{ input: HTMLInputElement; getOptions: () => PickerOption[]; onSelect: (option: PickerOption) => void }>,
	modals: [] as unknown[],
	imagePasteFields: [] as HTMLElement[],
}));

vi.mock("obsidian", async (importOriginal) => {
	const { modalObsidianStub } = await import("../../tests/helpers/preflight/modal");
	return { ...(await importOriginal<object>()), ...(await modalObsidianStub()) };
});

// The popover needs a live workspace; the field drives it through these.
vi.mock("src/gui/suggesters/FilePickerInputSuggest", () => ({
	FilePickerInputSuggest: class {
		close = vi.fn();
		destroy = vi.fn();
		constructor(
			_app: unknown,
			input: HTMLInputElement,
			getOptions: () => PickerOption[],
			_isSelected: unknown,
			onSelect: (option: PickerOption) => void,
		) {
			pickers.push({ input, getOptions, onSelect });
		}
	},
}));

vi.mock("./OnePageInputModal", async (importOriginal) => {
	const actual = await importOriginal<typeof ModalModule>();
	class OpenedModal extends actual.OnePageInputModal {
		constructor(...args: ConstructorParameters<typeof actual.OnePageInputModal>) {
			super(...args);
			modals.push(this);
		}
	}
	return { ...actual, OnePageInputModal: OpenedModal };
});

vi.mock("src/gui/suggesters/fileSuggester", () => ({ FileSuggester: class { close() {} destroy() {} } }));
vi.mock("src/gui/suggesters/tagSuggester", () => ({ TagSuggester: class { close() {} destroy() {} } }));
vi.mock("src/gui/imagePasteHandler", () => ({
	attachImagePasteHandler: (_app: unknown, input: HTMLElement) => {
		imagePasteFields.push(input);
		return { isBusy: () => false, whenIdle: () => Promise.resolve(), detach() {} };
	},
}));
vi.mock("src/gui/date-picker/datePicker", () => ({
	createDatePicker: () => ({ setSelectedIso() {}, destroy() {} }),
	attachCalendarToggle: () => () => undefined,
}));
vi.mock("src/quickAddSettingsTab", () => ({ QuickAddSettingsTab: class {} }));
vi.mock("src/main", () => ({ __esModule: true, default: class {} }));

async function openForm(options: Parameters<typeof scenePreflight>[0] = {}, inputs: readonly ChoiceInputDefinition[] = SCENE_INPUTS) {
	const run = scenePreflight(options);
	const submitted = runOnePagePreflight(run.app, run.plugin, run.executor, sceneTemplateChoice(inputs));
	await vi.waitFor(() => expect(modals).toHaveLength(1));
	const modal = modals[0] as OnePageInputModal;

	const field = (id: string) => {
		const label = modal.contentEl.querySelector(`#qa-onepage-label-${id}`);
		const setting = label?.closest(".setting-item");
		if (!(setting instanceof HTMLElement)) throw new Error(`No field ${id}`);
		return setting;
	};
	const picker = (id: string) => {
		const found = pickers.find((candidate) => field(id).contains(candidate.input));
		if (!found) throw new Error(`No picker in ${id}`);
		return found;
	};
	return {
		...run,
		modal,
		submitted,
		field,
		title: () => modal.contentEl.querySelector("h2.qa-onepage-title")?.textContent ?? null,
		hint: (id: string) => field(id).querySelector(".qa-onepage-field-hint:not(.qa-hidden)")?.textContent ?? null,
		placeholder: (id: string) => field(id).querySelector<HTMLInputElement>(".qa-onepage-file-picker__input")?.placeholder ?? null,
		quickPicks: (id: string) =>
			Array.from(field(id).querySelectorAll<HTMLButtonElement>(".qa-note-quick-picks:not(.qa-hidden) .qa-note-quick-pick"), (btn) => btn.textContent?.replace(/^\+\s*/, "")),
		clickQuickPick: (id: string, label: string) => {
			const pill = Array.from(field(id).querySelectorAll<HTMLButtonElement>(".qa-note-quick-pick")).find(
				(btn) => btn.textContent?.replace(/^\+\s*/, "") === label,
			);
			if (!pill) throw new Error(`No quick-pick ${label} in ${id}`);
			pill.click();
		},
		offered: (id: string) => picker(id).getOptions().map((option) => option.label),
		chips: (id: string) => Array.from(field(id).querySelectorAll(".qa-onepage-file-picker__chip-label"), (chip) => chip.textContent),
		pick: (id: string, label: string) => {
			const option = picker(id).getOptions().find((candidate) => candidate.label === label);
			if (!option) throw new Error(`${id} offers no ${label}`);
			picker(id).onSelect(option);
		},
		type: (id: string, text: string) => {
			const input = field(id).querySelector("input")!;
			input.value = text;
			input.dispatchEvent(new Event("input"));
		},
		destination: () => {
			const preview = modal.modalEl.querySelector(".qa-modal-footer .qa-onepage-destination-preview");
			return preview?.classList.contains("qa-hidden") ? null : (preview?.querySelector(".qa-onepage-destination-path")?.textContent ?? null);
		},
		destinationFlagged: () => modal.modalEl.querySelector(".qa-onepage-destination-preview")?.classList.contains("is-error"),
	};
}

describe("one-page form with declared inputs", () => {
	beforeEach(() => {
		ensureObsidianDomPolyfills();
		pickers.length = 0;
		modals.length = 0;
		imagePasteFields.length = 0;
	});

	it("re-scopes characters, updates 1-click quick-picks, and moves the destination without raw braces", async () => {
		const form = await openForm({ activeFile: "Templates/Scene.md" });
		expect(form.title()).toBe("New Scene");
		expect(form.hint("characters")).toBeNull();
		expect(form.placeholder("characters")).toBe("Select Work first...");
		expect(form.quickPicks("characters")).toEqual([]);
		expect(form.offered("characters")).toEqual([]);
		await vi.waitFor(() => expect(form.destination()).toBe("<Work folder>/Fragments/Untitled.md"));

		form.pick("work", "Dune");
		expect(form.hint("characters")).toBeNull();
		expect(form.offered("characters")).toEqual(["Jessica", "Paul"]);
		expect(form.quickPicks("characters")).toEqual(["Jessica", "Paul"]);
		expect(form.field("work").querySelector<HTMLInputElement>(".qa-onepage-file-picker__input")?.hidden).toBe(true);
		await vi.waitFor(() => expect(form.destination()).toBe("Writing/Fiction/Dune/Fragments/Untitled.md"));

		form.type("title", "Opening Scene");
		await vi.waitFor(() => expect(form.destination()).toBe("Writing/Fiction/Dune/Fragments/Opening Scene.md"));
		expect(form.destinationFlagged()).toBe(false);

		form.clickQuickPick("characters", "Paul");
		expect(form.chips("characters")).toEqual(["Paul"]);
		expect(form.quickPicks("characters")).toEqual(["Jessica"]);

		form.pick("work", "Foundation");
		expect(form.chips("work")).toEqual(["Foundation"]);
		expect(form.chips("characters")).toEqual([]);
		expect(form.offered("characters")).toEqual(["Gaal Dornick", "Hari Seldon"]);
		expect(form.quickPicks("characters")).toEqual(["Gaal Dornick", "Hari Seldon"]);
		await vi.waitFor(() => expect(form.destination()).toBe("Writing/Fiction/Foundation/Fragments/Opening Scene.md"));
	});

	it("starts from the work the run was started in", async () => {
		const form = await openForm({ activeFile: DUNE });
		expect(form.chips("work")).toEqual(["Dune"]);
		expect(form.hint("characters")).toBeNull();
		expect(form.offered("characters")).toEqual(["Jessica", "Paul"]);
		expect(form.quickPicks("characters")).toEqual(["Jessica", "Paul"]);

		form.clickQuickPick("characters", "Jessica");
		form.type("title", "Opening Scene");
		await vi.waitFor(() => expect(form.destination()).toBe("Writing/Fiction/Dune/Fragments/Opening Scene.md"));
		modalButton(form.modal, "Create").click();
		await expect(form.submitted).resolves.toBe(true);
		const characters = form.executor.variables.get("characters") as { items: Array<{ path: string }> };
		expect(form.executor.variables.get("work")).toMatchObject({ path: DUNE });
		expect(characters.items.map((item) => item.path)).toEqual([JESSICA]);
	});

	it("keeps a pick the new work still lists", async () => {
		const form = await openForm({ activeFile: DUNE });
		form.pick("characters", "Paul");
		form.pick("work", "Dune");
		expect(form.chips("characters")).toEqual(["Paul"]);
		expect(form.offered("characters")).toContain("Paul");
		expect(form.executor.variables.has("characters")).toBe(false);
		modalButton(form.modal, "Create").click();
		await form.submitted;
		const characters = form.executor.variables.get("characters") as { items: Array<{ path: string }> };
		expect(characters.items.map((item) => item.path)).toEqual([PAUL]);
	});

	it("takes no pasted image in a field the note's name is built from", async () => {
		const form = await openForm({ activeFile: DUNE }, [
			...SCENE_INPUTS,
			{ id: "summary", name: "summary", label: "Summary", type: "text", multiline: true },
		]);
		expect(imagePasteFields).toEqual([form.field("summary").querySelector("textarea")]);
	});

	it("draws a control for every input type", async () => {
		const form = await openForm({ activeFile: DUNE }, [
			...SCENE_INPUTS,
			{ id: "mood", name: "mood", label: "Mood", type: "option", source: "static", options: ["Tense", "Calm"] },
			{ id: "tags", name: "tags", label: "Tags", type: "option", source: "static", options: ["draft", "final"], multi: true },
			{ id: "due", name: "due", label: "Due", type: "date" },
			{ id: "words", name: "words", label: "Words", type: "number", min: 0 },
			{ id: "draft", name: "draft", label: "Draft", type: "toggle" },
		]);

		expect(form.field("work").querySelector<HTMLInputElement>(".qa-onepage-file-picker__input")?.placeholder).toBe("Switch note...");
		expect(form.field("characters").querySelector<HTMLInputElement>(".qa-onepage-file-picker__input")?.placeholder).toBe("Search or click below...");
		expect(form.field("title").querySelector("input")).not.toBeNull();
		expect(Array.from(form.field("mood").querySelectorAll("option"), (option) => option.value)).toEqual(["Tense", "Calm"]);
		expect(form.field("tags").querySelector(".qa-onepage-multi-suggester__input")).not.toBeNull();
		expect(form.field("due").querySelector(".qa-date-input")).not.toBeNull();
		const words = form.field("words").querySelector<HTMLInputElement>('input[type="number"]');
		expect(words?.min).toBe("0");
		const toggle = form.field("draft").querySelector<HTMLInputElement>('input[type="checkbox"]');
		expect(toggle?.checked).toBe(false);

		toggle!.checked = true;
		toggle!.dispatchEvent(new Event("change"));
		form.type("words", "1200");
		form.type("title", "Opening Scene");
		modalButton(form.modal, "Create").click();
		await form.submitted;
		expect(form.executor.variables.get("draft")).toBe(true);
		expect(form.executor.variables.get("words")).toBe(1200);
		expect(form.executor.variables.get("mood")).toBe("Tense");
	});
});
