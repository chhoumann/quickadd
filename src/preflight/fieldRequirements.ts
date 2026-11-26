import type { SearchMatches } from "obsidian";
import type { ChoiceInputDefinition } from "src/typedInputs/types";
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
	| "suggester"
	| "toggle";

export interface FieldRequirement {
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
	/** The choice input this field answers, when the choice declares it. */
	typedInput?: ChoiceInputDefinition;
	/** Quiet text beside the control, when a non-placeholder message is needed. */
	hint?: string;
	/** Calm placeholder shown while waiting on an unselected parent input (e.g. "Select Work first..."). */
	gatedPlaceholder?: string;
}

/** New options for a field whose choices depend on another field's answer. */
export interface DynamicFieldOptionsUpdate {
	options: string[];
	displayOptions: string[];
	optionAliases?: string[][];
	/** Empty hides the hint. */
	hint: string;
	/** Present while waiting on an unselected parent input. */
	gatedPlaceholder?: string;
	/** The field's picks after the change, as option values. */
	selectedValues: string[];
	/** Whether the change dropped a pick the field held. */
	selectionChanged: boolean;
}

export interface FieldGroup {
	id: string;
	label: string;
}

/**
 * Folds another step's requirement into the field an earlier step already asks
 * for. It stays optional only when every step leaves it optional, it is a path
 * or runtime-only field when any step's is, and a text field several steps
 * share gets the wider text area, which also takes one line.
 */
export function mergeRepeatedRequirement(existing: FieldRequirement, requirement: FieldRequirement): void {
	existing.optional = Boolean(existing.optional && requirement.optional);
	if (requirement.pathContext) existing.pathContext = true;
	if (requirement.runtimeOnly) existing.runtimeOnly = true;
	if (existing.type === "text" && requirement.type === "textarea") existing.type = "textarea";
}
