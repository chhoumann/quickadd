// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render, within } from "@testing-library/svelte";
import { Menu } from "obsidian";
import { WRITING_VAULT, fakeVault } from "../../../../tests/helpers/typedInputs/fakeVault";
import { templateChoice } from "../../../../tests/helpers/settings/choices";
import { settingNames } from "../../../../tests/helpers/settings/fields";
import { reactiveProps } from "../../svelte/reactiveProps.svelte";
import { createChoiceFormProps } from "../choiceFormProps.svelte";
import TemplateChoiceForm from "../TemplateChoiceForm.svelte";
import InputsSection from "./InputsSection.svelte";
import type ITemplateChoice from "../../../types/choices/ITemplateChoice";
import type QuickAdd from "../../../main";
import type { ChoiceInputDefinition } from "../../../typedInputs/types";

const { app } = fakeVault(WRITING_VAULT);
// The test stub records the menu it last showed; Obsidian's Menu does not.
const MenuStub = Menu as unknown as {
	lastShown: { items: Array<{ title: string; clickHandler: (() => void) | null }> } | null;
};

function mountSection(inputs?: ChoiceInputDefinition[], extra?: { formatSources?: string[] }) {
	const props = reactiveProps<{
		inputs: ChoiceInputDefinition[] | undefined;
		app: typeof app;
		formatSources?: string[];
	}>({ inputs, app, ...(extra ?? {}) });
	const result = render(InputsSection, { props });
	return { ...result, props };
}

async function addInput(container: HTMLElement, type: string) {
	await fireEvent.click(within(container).getByRole("button", { name: "Add input" }));
	const item = MenuStub.lastShown?.items.find((entry) => entry.title === type);
	if (!item?.clickHandler) throw new Error(`No ${type} item in the Add input menu`);
	item.clickHandler();
	await Promise.resolve();
}

function card(container: HTMLElement, name: string): HTMLElement {
	const found = Array.from(container.querySelectorAll<HTMLElement>(".qa-input-card")).find(
		(el) => el.dataset.inputName === name,
	);
	if (!found) throw new Error(`No input card named ${name}`);
	return found;
}

const matchCount = (el: HTMLElement) =>
	el.querySelector(".qa-input-match-count")?.textContent?.trim() ??
	el.querySelector(".qa-input-row-count")?.textContent?.trim() ??
	null;

async function renameDisplayName(container: HTMLElement, fromKey: string, toDisplay: string) {
	await fireEvent.input(card(container, fromKey).querySelector(".qa-input-name") as HTMLInputElement, {
		target: { value: toDisplay },
	});
}

async function addPropertyFilter(container: HTMLElement, name: string, property: string, value: string) {
	const el = card(container, name);
	await fireEvent.click(within(el).getByRole("button", { name: "Property" }));
	const rows = el.querySelectorAll(".qa-input-prop-filter-row");
	const row = rows[rows.length - 1] as HTMLElement;
	await fireEvent.input(within(row).getByLabelText("Property name"), { target: { value: property } });
	await fireEvent.input(within(row).getByLabelText("Property value"), { target: { value } });
}

describe("InputsSection", () => {
	it("shows one quiet row while the choice has no inputs, and leaves the choice untouched", () => {
		const { container, props } = mountSection();
		expect(settingNames(container)).toEqual(["Inputs", "Typed inputs"]);
		expect(within(container).getByRole("button", { name: "Add input" })).toBeTruthy();
		expect(container.querySelector(".qa-input-card")).toBeNull();
		expect(props.inputs).toBeUndefined();
	});

	it("detects undeclared template variables and adds them on click", async () => {
		const { container, props } = mountSection(undefined, {
			formatSources: ["{{work.folder}}/Fragments/{{title}}", "{{characters}}"],
		});
		const chips = Array.from(container.querySelectorAll(".qa-inputs-detected-chip"), (el) =>
			el.textContent?.replace(/^\+\s*/, "").trim(),
		);
		expect(chips).toEqual(["work", "title", "characters"]);

		await fireEvent.click(within(container).getByRole("button", { name: /\+\s*work/i }));
		expect(props.inputs).toHaveLength(1);
		expect(props.inputs?.[0]).toMatchObject({ name: "work", label: "Work", type: "note" });

		await fireEvent.click(within(container).getByRole("button", { name: /\+\s*characters/i }));
		expect(props.inputs?.[1]).toMatchObject({ name: "characters", label: "Characters", type: "note", multi: true });
	});

	it("adds a Note input with auto-slugified key, live compact count, and visual variable chip", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Note");

		expect(props.inputs).toHaveLength(1);
		expect(props.inputs?.[0]).toMatchObject({ type: "note", name: "note1" });
		await renameDisplayName(container, "note1", "Work");
		expect(props.inputs?.[0]).toMatchObject({ name: "work", label: "Work" });

		const el = card(container, "work");
		expect(matchCount(el)).toBe("11 notes");
		// Folders box is hidden until added via + Folder.
		expect(within(el).queryByLabelText("Folders")).toBeNull();
		await fireEvent.click(within(el).getByRole("button", { name: "Folder" }));
		await fireEvent.input(within(el).getByLabelText("Folders"), { target: { value: "Writing/Fiction, " } });
		expect(props.inputs?.[0]).toMatchObject({ filters: { folders: ["Writing/Fiction"] } });
		expect(matchCount(el)).toBe("6 notes");
		await addPropertyFilter(container, "work", "type", "work");
		expect(matchCount(el)).toBe("3 notes");

		// Inline clickable {{work}} badge sits in the expanded header.
		expect(el.querySelector(".qa-input-var-chip")?.textContent?.trim()).toBe("{{work}}");

		// Inline Single | Multi segmented toggle updates multi without extra rows.
		await fireEvent.click(within(el).getByRole("button", { name: "Multi" }));
		expect(props.inputs?.[0]).toMatchObject({ multi: true });
	});

	it("renders a visual variable chip in cascading filters, humanizes collapsed rows, and flags cycles", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Note");
		await renameDisplayName(container, "note1", "Work");
		await addPropertyFilter(container, "work", "type", "work");

		await addInput(container, "Note");
		await renameDisplayName(container, "note1", "Characters");
		await addPropertyFilter(container, "characters", "type", "character");
		// Use visual variable picker to bind property value to Work.
		const charCard = card(container, "characters");
		await fireEvent.click(within(charCard).getByRole("button", { name: "Property" }));
		const rows = charCard.querySelectorAll(".qa-input-prop-filter-row");
		const lastRow = rows[rows.length - 1] as HTMLElement;
		await fireEvent.input(within(lastRow).getByLabelText("Property name"), { target: { value: "work" } });
		await fireEvent.click(within(lastRow).getByRole("button", { name: "Pick input variable" }));
		const workMenuItem = MenuStub.lastShown?.items.find((entry) => entry.title === "Work");
		if (!workMenuItem?.clickHandler) throw new Error("No Work option in variable picker");
		workMenuItem.clickHandler();
		await Promise.resolve();

		expect(props.inputs?.[1]).toMatchObject({
			filters: {
				properties: [
					{ property: "type", operator: "equals", value: "character" },
					{ property: "work", operator: "equals", value: "{{work}}" },
				],
			},
		});
		expect(charCard.querySelector(".qa-input-var-pill")?.textContent?.trim()).toBe("Work");
		expect(matchCount(charCard)).toBe("e.g. 1 note");
		expect(container.querySelector(".qa-input-cycle-warning")).toBeNull();

		// Collapsed Work row renders 1-line metadata with no raw {{...}}.
		const workCollapsed = card(container, "work");
		expect(workCollapsed.querySelector(".qa-input-row-meta")?.textContent).toBe("Note · type is work");
		expect(matchCount(workCollapsed)).toBe("3 notes");

		// Expand Work -> Characters collapses and shows humanized summary ("Note · work is Work") + "dynamic".
		await fireEvent.click(within(workCollapsed).getByRole("button", { name: "Expand Work" }));
		const charCollapsed = card(container, "characters");
		expect(charCollapsed.querySelector(".qa-input-row-meta")?.textContent).toBe("Note · work is Work");
		expect(matchCount(charCollapsed)).toBe("dynamic");

		await addPropertyFilter(container, "work", "lead", "{{characters}}");
		expect(container.querySelector(".qa-input-cycle-warning")?.textContent).toContain("work → characters → work");
		expect(matchCount(card(container, "work"))).toBe("dynamic");
	});

	it("switches an input's type and drops settings inside Options that the new type cannot use", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Note");
		const el = card(container, "note1");
		await fireEvent.change(within(el).getByLabelText("Default"), { target: { value: "active-note" } });
		expect(props.inputs?.[0].default).toEqual({ kind: "active-note" });
		expect(el.querySelector(".qa-input-options-meta")?.textContent).toBe("Default: active note");
		expect(within(el).getByLabelText("Default property").getAttribute("placeholder")).toBe(
			"Fallback property (default: note1)",
		);

		await fireEvent.change(within(el).getByLabelText("Input type"), { target: { value: "option" } });
		expect(props.inputs?.[0]).toMatchObject({ id: expect.any(String), name: "note1", type: "option", source: "static" });
		expect(props.inputs?.[0].default).toBeUndefined();
		expect(matchCount(card(container, "note1"))).toBeNull();
		const defaults = within(card(container, "note1")).getByLabelText<HTMLSelectElement>("Default");
		expect(Array.from(defaults.options, (option) => option.value)).toEqual(["none", "static", "active-property"]);

		await fireEvent.input(within(card(container, "note1")).getByLabelText("Options"), {
			target: { value: "draft, review," },
		});
		expect(props.inputs?.[0]).toMatchObject({ options: ["draft", "review"] });
	});

	it("flags a custom variable key another input already uses", async () => {
		const { container } = mountSection();
		await addInput(container, "Text");
		await addInput(container, "Text");
		const second = card(container, "text2");
		await fireEvent.input(within(second).getByLabelText("Variable key"), { target: { value: "TEXT1" } });
		expect(card(container, "TEXT1").querySelector(".qa-input-name-error")?.textContent).toBe(
			"Another input already uses this name.",
		);
	});

	it("reorders inputs", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Text");
		await addInput(container, "Date");
		await fireEvent.click(within(container).getByRole("button", { name: "Move Date1 up" }));
		expect(props.inputs?.map((input) => input.name)).toEqual(["date1", "text1"]);
	});

	it("restores inputs to undefined when the last input is removed", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Text");
		await addInput(container, "Toggle");
		await fireEvent.click(within(container).getByRole("button", { name: "Delete Text1" }));
		expect(props.inputs?.map((input) => input.name)).toEqual(["toggle1"]);
		await fireEvent.click(within(container).getByRole("button", { name: "Delete Toggle1" }));
		expect(props.inputs).toBeUndefined();
		expect(settingNames(container)).toEqual(["Inputs", "Typed inputs"]);
	});
});

describe("Template choice form inputs", () => {
	const plugin = { getTemplateFiles: () => [], settings: { choices: [] } } as unknown as QuickAdd;

	it("writes no inputs key for a choice that never adds one", () => {
		const choice = templateChoice();
		const before = JSON.stringify(choice);
		const props = createChoiceFormProps<ITemplateChoice>({ choice, app, plugin });
		const { container } = render(TemplateChoiceForm, { props: { choice: props.choice, app, plugin } });
		expect(settingNames(container)).toContain("Typed inputs");
		expect(JSON.stringify(props.choice)).toBe(before);
	});
});
