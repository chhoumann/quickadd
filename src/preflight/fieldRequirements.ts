import type { SearchMatches } from "obsidian";
import { hasAnswer } from "src/formatters/inputTokens";
import type { TextFieldOptions } from "src/types/inputPrompt";
import type { NumericInputConfig, SliderConfig } from "src/utils/valueSyntaxTypes";

export type FieldType =
	| "text"
	| "number"
	| "textarea"
	| "dropdown"
	| "slider"
	| "date"
	| "field-suggest"
	| "file-picker"
	| "suggester";

/** The `TextFieldOptions` are for text and textarea fields. */
export interface FieldRequirement extends TextFieldOptions {
	id: string; // variable key or special input id
	label: string; // user-facing label
	type: FieldType;
	description?: string;
	placeholder?: string;
	defaultValue?: string;
	defaultValues?: string[];
	numericConfig?: NumericInputConfig;
	sliderConfig?: SliderConfig;
	options?: string[]; // for dropdowns and suggesters
	displayOptions?: string[]; // visible labels for mapped VALUE lists
	optionAliases?: string[][]; // file-picker: each option's note aliases, also matched
	dateFormat?: string; // for VDATE
	withTime?: boolean; // VDATE |time/|datetime: render a date AND time picker
	multiEmit?: "text" | "linklist"; // |multi:linklist wraps picks as [[name]]
	/** field-suggest: the `{{FIELD:...}}` specifier, when `id` is the run variable its `|name:` names. */
	fieldSpecifier?: string;
	source?: "collected" | "script"; // provenance for UX badges
	/** Any path usage disables image paste for every occurrence of this field. */
	pathContext?: boolean;
	/** Prompt at runtime instead of the one-page form when the form has no safe widget. */
	runtimeOnly?: boolean;
	/** Only the run knows its name, so no answer can be given up front. `id` is a stand-in. */
	unnamed?: boolean;
	/** The `{{VALUE}}` of a step that has to ask for its own, such as a new note's title. */
	asksItself?: boolean;
	/**
	 * file-picker: a custom value names a new note, so a name a note in the
	 * field ("scope") or anywhere in the vault ("vault") has is not offered.
	 */
	newNoteName?: "scope" | "vault";
	/** True only when EVERY scanned occurrence of the variable is |optional. */
	optional?: boolean;
	suggesterConfig?: {
		allowCustomInput?: boolean;
		caseSensitive?: boolean;
		multiSelect?: boolean;
		returnArray?: boolean;
		separator?: string;
	};
	renderOption?: (value: string, el: HTMLElement, matches: SearchMatches) => void;
	group?: FieldGroup;
}

export interface FieldGroup {
	id: string;
	label: string;
}

/** A VDATE and a script's requestInputs look up their own name only. Any other name matches in any letter case. */
export function looksUpOwnNameOnly({ type, source }: FieldRequirement): boolean {
	return type === "date" || source === "script";
}

/**
 * Whether the form's answer for `id` would also answer a field in `fields` that
 * waits for the run, such as a {{VALUE:due}} and a date or a script's input named `Due`.
 */
export function answersWaitingField(
	id: string,
	fields: ReadonlyMap<string, unknown>,
	answers: ReadonlyMap<string, unknown>,
): boolean {
	return [...fields].some(([name, value]) => {
		if (name === id || name.toLowerCase() !== id.toLowerCase() || hasAnswer(answers, name)) return false;
		const field = value as FieldRequirement | null;
		return field?.runtimeOnly === true && !looksUpOwnNameOnly(field);
	});
}

/**
 * Folds another step's requirement into the field an earlier step already asks
 * for. It stays optional only when every step leaves it optional, it is a path
 * field when any step's is, and a text field several steps share gets the wider
 * text area, which also takes one line.
 *
 * Whether the form can ask is up to the step that asks first: the later one
 * reuses that answer and never prompts. Only {{VALUE}} is asked by every step.
 * The form's one answer stands for all of them, so it cannot be given when a
 * step has to ask for its own.
 */
export function mergeRepeatedRequirement(existing: FieldRequirement, requirement: FieldRequirement): void {
	existing.optional = Boolean(existing.optional && requirement.optional);
	if (requirement.pathContext) existing.pathContext = true;
	if (requirement.asksItself) existing.runtimeOnly = true;
	if (existing.type === "text" && requirement.type === "textarea") existing.type = "textarea";
}
