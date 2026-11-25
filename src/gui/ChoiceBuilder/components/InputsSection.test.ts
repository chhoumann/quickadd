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

function mountSection(inputs?: ChoiceInputDefinition[]) {
	const props = reactiveProps<{ inputs: ChoiceInputDefinition[] | undefined; app: typeof app }>({ inputs, app });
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
		(el) => el.querySelector<HTMLInputElement>(".qa-input-name")?.value === name,
	);
	if (!found) throw new Error(`No input card named ${name}`);
	return found;
}

const badge = (el: HTMLElement) => el.querySelector(".qa-input-match-badge")?.textContent ?? null;

async function rename(container: HTMLElement, from: string, to: string) {
	await fireEvent.input(card(container, from).querySelector(".qa-input-name") as HTMLInputElement, {
		target: { value: to },
	});
}

/** Fills the last property-filter row of `name`'s card. */
async function addPropertyFilter(container: HTMLElement, name: string, property: string, value: string) {
	const el = card(container, name);
	await fireEvent.click(within(el).getByRole("button", { name: "Add property filter" }));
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

	it("adds a Note input with a live match count and the tokens it provides", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Note");

		expect(props.inputs).toHaveLength(1);
		expect(props.inputs?.[0]).toMatchObject({ type: "note", name: "note1" });
		await rename(container, "note1", "work");
		expect(props.inputs?.[0].name).toBe("work");

		const el = card(container, "work");
		// Every markdown note in the vault, before any filter.
		expect(badge(el)).toBe("11 matching notes");
		await fireEvent.input(within(el).getByLabelText("Folders"), { target: { value: "Writing/Fiction, " } });
		expect(props.inputs?.[0]).toMatchObject({ filters: { folders: ["Writing/Fiction"] } });
		expect(badge(el)).toBe("6 matching notes");
		await addPropertyFilter(container, "work", "type", "work");
		expect(badge(el)).toBe("3 matching notes");

		const chips = Array.from(el.querySelectorAll(".qa-input-var-chip"), (chip) => chip.textContent);
		expect(chips).toEqual(["{{work}}", "{{work.folder}}", "{{work.<prop>}}"]);
	});

	it("previews a cascading filter with a sample answer and flags a circular one", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Note");
		await rename(container, "note1", "work");
		await addPropertyFilter(container, "work", "type", "work");

		await addInput(container, "Note");
		await rename(container, "note1", "characters");
		await addPropertyFilter(container, "characters", "type", "character");
		await addPropertyFilter(container, "characters", "work", "{{work}}");
		// The vault lists Foundation first; Hari is its only character.
		expect(badge(card(container, "characters"))).toBe("Dynamic · e.g. 1 matching note");
		expect(container.querySelector(".qa-input-cycle-warning")).toBeNull();

		await fireEvent.click(within(card(container, "work")).getByRole("button", { name: "Expand work" }));
		await addPropertyFilter(container, "work", "lead", "{{characters}}");
		expect(container.querySelector(".qa-input-cycle-warning")?.textContent).toContain("work → characters → work");
		expect(badge(card(container, "work"))).toBe("Dynamic (uses characters)");
		expect(props.inputs?.map((input) => input.name)).toEqual(["work", "characters"]);
	});

	it("switches an input's type and drops the settings the new type cannot use", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Note");
		const el = card(container, "note1");
		await fireEvent.change(within(el).getByLabelText("Default"), { target: { value: "active-note" } });
		expect(props.inputs?.[0].default).toEqual({ kind: "active-note" });
		expect(within(el).getByLabelText("Default property").getAttribute("placeholder")).toBe(
			"Fallback property (default: note1)",
		);

		await fireEvent.change(within(el).getByLabelText("Input type"), { target: { value: "option" } });
		expect(props.inputs?.[0]).toMatchObject({ id: expect.any(String), name: "note1", type: "option", source: "static" });
		expect(props.inputs?.[0].default).toBeUndefined();
		expect(badge(card(container, "note1"))).toBeNull();
		const defaults = within(card(container, "note1")).getByLabelText<HTMLSelectElement>("Default");
		expect(Array.from(defaults.options, (option) => option.value)).toEqual(["none", "static", "active-property"]);

		await fireEvent.input(within(card(container, "note1")).getByLabelText("Options"), {
			target: { value: "draft, review," },
		});
		expect(props.inputs?.[0]).toMatchObject({ options: ["draft", "review"] });
	});

	it("flags a name another input already uses", async () => {
		const { container } = mountSection();
		await addInput(container, "Text");
		await addInput(container, "Text");
		await rename(container, "text2", "TEXT1");
		expect(card(container, "TEXT1").querySelector(".qa-input-name-error")?.textContent).toBe(
			"Another input already uses this name.",
		);
	});

	it("reorders inputs", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Text");
		await addInput(container, "Date");
		await fireEvent.click(within(container).getByRole("button", { name: "Move date1 up" }));
		expect(props.inputs?.map((input) => input.name)).toEqual(["date1", "text1"]);
	});

	it("restores inputs to undefined when the last input is removed", async () => {
		const { container, props } = mountSection();
		await addInput(container, "Text");
		await addInput(container, "Toggle");
		await fireEvent.click(within(container).getByRole("button", { name: "Delete text1" }));
		expect(props.inputs?.map((input) => input.name)).toEqual(["toggle1"]);
		await fireEvent.click(within(container).getByRole("button", { name: "Delete toggle1" }));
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
