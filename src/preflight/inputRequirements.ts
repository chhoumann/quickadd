import type { App, TFile } from "obsidian";
import type { DateToken, FieldToken, FileToken, InputToken, VariableToken } from "src/formatters/inputTokens";
import { describeValuePrompt, type PromptScopeKind } from "src/formatters/promptScope";
import type { PromptContext } from "src/formatters/tokenPipeline";
import { resolveActiveNoteFieldDefault } from "src/utils/activeNoteFieldDefault";
import { defaultDateVariableFormat } from "src/utils/dateTokenCodec";
import { FieldSuggestionParser } from "src/utils/FieldSuggestionParser";
import { buildFileDisplayInfos, FILE_PICK_PREFIX } from "src/utils/fileSyntax";
import { quotedListItems } from "src/utils/valueQuotedList";
import { isFreeTextList, type ParsedValueToken, unwrapQuotedValue } from "src/utils/valueSyntax";
import type { ValueInputType } from "src/utils/valueSyntaxTypes";
import { getFileTokenFiles } from "src/utils/vaultQueries";
import type { FieldRequirement, FieldType } from "./fieldRequirements";

/** What a field depends on besides its own placeholder. */
export interface InputContext {
	app: App;
	/** Whether the settings ask for text in a multi-line box. */
	multilineByDefault: boolean;
	/** The note `|default-from:active` reads. */
	activeFile: TFile | null;
	/** What the text becomes, and whether its {{VALUE}} is all of it. */
	scope: PromptScopeKind;
	soleValue: boolean;
	/** What the text's {{VALUE}}s say about the one prompt they share. */
	value?: PromptContext;
}

/** The field that asks for `token`, as the run's prompt for it would. */
export function requirementFor(token: InputToken, context: InputContext): FieldRequirement {
	switch (token.kind) {
		case "value":
			return valueRequirement(context);
		case "math":
			return { id: token.key, label: "Math expression", type: "text", placeholder: "e.g., 2+2*3" };
		case "variable":
			return variableRequirement(token, context);
		case "date":
			return dateRequirement(token);
		case "field":
			return fieldRequirement(token, context);
		case "file":
			return fileRequirement(token, context);
	}
}

/**
 * The field once `token` reuses its answer. The placeholder that asks first
 * decides the field. The form makes one exception, because it shows every text
 * at once: a text field becomes the date, the property picker, the option list
 * or the typed list that a later text defines for its name.
 */
export function repeatRequirement(
	field: FieldRequirement,
	token: InputToken,
	context: InputContext,
): FieldRequirement {
	switch (token.kind) {
		case "variable":
			return repeatVariable(field, token);
		case "date":
			return repeatDate(field, token);
		case "field":
			return isPlainText(field) ? pickerForText(field, token, context) : field;
		case "file":
			return repeatFile(field, token);
		case "value":
		case "math":
			return field;
	}
}

function isPlainText(field: FieldRequirement): boolean {
	return field.type === "text" || field.type === "textarea";
}

/** A field may stay empty only if every placeholder that uses it says so. */
function staysOptional(field: FieldRequirement, optional: boolean): boolean {
	return Boolean(field.optional) && optional;
}

// == {{VALUE}} and {{VALUE:<name>}} == //

function inputFieldType(inputType: ValueInputType | undefined, multilineByDefault: boolean): FieldType {
	switch (inputType) {
		case "checkbox":
			return "dropdown";
		case "number":
			return "number";
		case "slider":
			return "slider";
		case "multiline":
			return "textarea";
		default:
			return multilineByDefault ? "textarea" : "text";
	}
}

function inputControl(
	{ inputTypeOverride, numericConfig, sliderConfig }: Pick<PromptContext, "inputTypeOverride" | "numericConfig" | "sliderConfig">,
	{ multilineByDefault }: InputContext,
) {
	const type = inputFieldType(inputTypeOverride, multilineByDefault);
	return { type, numericConfig, sliderConfig, options: type === "dropdown" ? ["true", "false"] : undefined };
}

function valueRequirement(context: InputContext): FieldRequirement {
	const { value = {}, scope, soleValue } = context;
	const derived = describeValuePrompt(scope, soleValue);
	return {
		id: "value",
		label: value.label || derived.title || "Enter value",
		placeholder: derived.placeholder,
		defaultValue: value.defaultValue,
		optional: value.optional,
		source: "collected",
		...inputControl(value, context),
	};
}

const OPTION_LIST_LABEL_MAX = 30;

/** "happy / sad"; whole options only, then "…" once past the limit. */
function optionListLabel(options: string[]): string {
	let label = options[0];
	for (const option of options.slice(1)) {
		const next = `${label} / ${option}`;
		if (next.length > OPTION_LIST_LABEL_MAX) return `${label}…`;
		label = next;
	}
	return label;
}

/** An unnamed option list is named by its options: "happy,sad" is its id, not a readable label. */
function variableLabel({ label, hasOptions, aliasName, displayValues, suggestedValues, variableName }: ParsedValueToken): string {
	if (label) return label;
	return hasOptions ? (aliasName ?? optionListLabel(displayValues ?? suggestedValues)) : variableName;
}

function optionControl({ suggestedValues, displayValues, allowCustomInput, multiSelect, multiEmit }: ParsedValueToken) {
	// A dropdown takes one of the listed values and nothing else.
	const needsSuggester = allowCustomInput || multiSelect;
	const type: FieldType = needsSuggester ? "suggester" : "dropdown";
	return {
		type,
		options: suggestedValues,
		displayOptions: displayValues,
		multiEmit: multiSelect ? multiEmit : undefined,
		suggesterConfig: needsSuggester ? { allowCustomInput, caseSensitive: false, multiSelect } : undefined,
	};
}

/** A suggester without options, so every entry is typed. Entries that differ only in case are different ones. */
function textListControl({ multiEmit }: ParsedValueToken) {
	const type: FieldType = "suggester";
	return {
		type,
		options: [],
		multiEmit,
		suggesterConfig: { allowCustomInput: true, caseSensitive: true, multiSelect: true },
	};
}

function pickerControl(parsed: ParsedValueToken) {
	return isFreeTextList(parsed) ? textListControl(parsed) : optionControl(parsed);
}

/** A typed list starts with every entry of its default, not with the text as one entry. */
function withListDefault(field: FieldRequirement): FieldRequirement {
	if (field.type !== "suggester" || field.options?.length || field.defaultValue === undefined) return field;
	return { ...field, defaultValues: quotedListItems(field.defaultValue) };
}

function variableRequirement({ key, parsed }: VariableToken, context: InputContext): FieldRequirement {
	return withListDefault({
		id: key,
		label: variableLabel(parsed),
		defaultValue: parsed.defaultValue || undefined,
		optional: parsed.optional,
		...(parsed.hasOptions || parsed.multiSelect ? pickerControl(parsed) : inputControl(parsed, context)),
	});
}

function repeatVariable(field: FieldRequirement, { parsed }: VariableToken): FieldRequirement {
	// The VDATE of this name asks, and the VALUE writes the day it was given.
	if (field.type === "date") return field;

	const optional = staysOptional(field, parsed.optional);
	const definesPicker = isFreeTextList(parsed)
		? isPlainText(field)
		: parsed.hasOptions && !field.options?.length && field.type !== "field-suggest";
	const defined: FieldRequirement = definesPicker
		? { id: field.id, label: variableLabel(parsed), pathContext: field.pathContext, ...pickerControl(parsed) }
		: field;
	return withListDefault({
		...defined,
		optional,
		defaultValue: ownDefault(field)
			?? listedDefault(defined, field.defaultValue)
			?? listedDefault(defined, parsed.defaultValue || undefined),
	});
}

/**
 * `value` as a default of `field`. A dropdown would show its first option for one
 * it does not offer, so that is none. A suggester finds its picks in the text itself.
 */
function listedDefault(field: FieldRequirement, value: string | undefined): string | undefined {
	if (value === undefined || !field.options?.length) return value;
	// Read without its list, it is still quoted.
	const option = unwrapQuotedValue(value);
	return field.type !== "dropdown" || field.options.includes(option) ? option : undefined;
}

// == {{VDATE:<name>}} == //

function dateRequirement({ key, label, defaultValue, dateFormat, withTime, optional }: DateToken): FieldRequirement {
	return { id: key, label: label ?? key, type: "date", defaultValue, dateFormat, withTime, optional, source: "collected" };
}

function repeatDate(field: FieldRequirement, token: DateToken): FieldRequirement {
	const optional = staysOptional(field, token.optional);
	if (isPlainText(field)) {
		// The VDATE parses whatever was typed for the VALUE, so ask for a date.
		return {
			...field,
			type: "date",
			label: token.label ?? field.label,
			dateFormat: token.dateFormat,
			withTime: token.withTime,
			defaultValue: field.defaultValue ?? token.defaultValue,
			optional,
		};
	}
	if (field.type !== "date") return { ...field, optional };
	// One control for every use of the day, so it takes a time when any of them writes one.
	const gainsTime = token.withTime && !field.withTime;
	return {
		...field,
		optional,
		defaultValue: field.defaultValue ?? token.defaultValue,
		withTime: field.withTime || token.withTime,
		...(gainsTime && token.usesDefaultFormat
			? { dateFormat: defaultDateVariableFormat(true), reuseFormat: field.reuseFormat ?? field.dateFormat }
			: {}),
	};
}

// == {{FIELD:<property>}} == //

function fieldRequirement({ key, specifier, parsed }: FieldToken, { app, activeFile }: InputContext): FieldRequirement {
	const readsActiveNote = !parsed.multiSelect && parsed.filters.defaultFrom === "active";
	const activeValue = readsActiveNote ? resolveActiveNoteFieldDefault(app, activeFile, parsed.fieldName) : null;
	const { multiSelect = false, output, filters } = parsed;
	const picksLink = !multiSelect && output === "link";
	// The other pickers list their default first. This one takes no typed text, so it starts with it.
	const linkDefault = picksLink && !filters.defaultEmpty ? filters.defaultValue : undefined;
	return {
		id: key,
		label: parsed.label ?? (parsed.fieldName || specifier),
		type: "field-suggest",
		source: "collected",
		// A multi-select is its own prompt, opened after the form.
		runtimeOnly: multiSelect,
		picksLink: picksLink || undefined,
		fieldSpecifier: specifier,
		defaultValue: readsActiveNote
			? (typeof activeValue === "string" ? activeValue : filters.defaultValue)
			: linkDefault,
	};
}

/** The picker for a name another text only typed. One that the form cannot show leaves the text field as it is. */
function pickerForText(field: FieldRequirement, token: FieldToken, context: InputContext): FieldRequirement {
	const picker = fieldRequirement(token, context);
	if (picker.runtimeOnly) return field;
	return {
		...picker,
		id: field.id,
		pathContext: field.pathContext,
		defaultValue: picker.defaultValue ?? ownDefault(picker) ?? field.defaultValue,
	};
}

/** A FIELD's `|default:`, which prefills it where it shares its name with a VALUE. `|default-empty:` keeps it for an empty vault. */
function ownDefault({ fieldSpecifier, defaultValue }: FieldRequirement): string | undefined {
	if (fieldSpecifier === undefined) return undefined;
	const { filters } = FieldSuggestionParser.parse(fieldSpecifier);
	return defaultValue ?? (filters.defaultEmpty ? undefined : filters.defaultValue);
}

// == {{FILE:<folder>}} == //

function fileRequirement({ key, parsed }: FileToken, { app }: InputContext): FieldRequirement {
	const files = getFileTokenFiles(app, parsed);
	const infos = buildFileDisplayInfos(files, (file) => app.metadataCache.getFileCache(file));
	// Tells same-folder pickers apart, such as an image and a PDF link from one folder.
	const qualifiers = [...parsed.types, ...(parsed.mode === "name" ? [] : [parsed.mode])];
	return {
		id: key,
		label: parsed.label ?? `File from ${parsed.folderPath}${qualifiers.length ? ` (${qualifiers.join(", ")})` : ""}`,
		type: "file-picker",
		source: "collected",
		// The stored value is the encoded path, which the run decodes back to the file.
		options: files.map((file) => `${FILE_PICK_PREFIX}${file.path}`),
		displayOptions: infos.map((info) => info.label),
		optionAliases: infos.map((info) => info.aliases),
		optional: parsed.optional,
		suggesterConfig: {
			// A folder without files has nothing to pick, so it takes text.
			allowCustomInput: parsed.allowCustomInput || files.length === 0,
			caseSensitive: false,
			multiSelect: parsed.multiSelect,
		},
	};
}

function repeatFile(field: FieldRequirement, { parsed }: FileToken): FieldRequirement {
	return {
		...field,
		optional: staysOptional(field, parsed.optional),
		suggesterConfig: {
			...field.suggesterConfig,
			allowCustomInput: Boolean(field.suggesterConfig?.allowCustomInput) || parsed.allowCustomInput,
			multiSelect: Boolean(field.suggesterConfig?.multiSelect) || parsed.multiSelect,
		},
	};
}
