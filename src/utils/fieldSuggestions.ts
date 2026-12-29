import type { App, TFile } from "obsidian";
import { resolveActiveNoteFieldDefault } from "./activeNoteFieldDefault";
import { type LinkOption, linkOptions, linkText, pickedLink } from "./fieldLinks";
import { FieldSuggestionParser } from "./FieldSuggestionParser";
import { collectFieldValuesProcessedDetailed } from "./FieldValueCollector";
import { FieldValueProcessor } from "./FieldValueProcessor";

/** What a `{{FIELD:...}}` picker offers, wherever it is shown. */
export interface FieldSuggestions {
	/** The property's values. A default comes first. */
	values: string[];
	/** The default the picker names, if it has one to offer. */
	defaultValue?: string;
	/** What `|default-from:active` reads from `activeFile`, or null when there is nothing to read. */
	activeDefault: string | string[] | null;
	/** What a `|multi` picker starts with: the active note's values. */
	preselected: string[];
}

export async function fieldSuggestions(app: App, specifier: string, activeFile: TFile | null): Promise<FieldSuggestions> {
	const { fieldName, filters, multiSelect, output } = FieldSuggestionParser.parse(specifier);
	// `|text` lists and writes each link as the text it shows.
	const asText = output === "text" ? linkText : undefined;

	// Resolve the active-note default before collection but apply it after, so
	// it never enters the collection cache key.
	const activeValue = filters.defaultFrom === "active" ? resolveActiveNoteFieldDefault(app, activeFile, fieldName) : null;
	const activeDefault = !asText || activeValue === null
		? activeValue
		: Array.isArray(activeValue) ? activeValue.map(asText) : asText(activeValue);

	const { values, hasDefaultValue } = await collectFieldValuesProcessedDetailed(app, fieldName, filters, asText);
	if (!multiSelect && typeof activeDefault === "string") {
		// The active note's value goes to the top, so an empty-query Enter accepts
		// it, and it wins over a literal |default: when both are present.
		return {
			values: FieldValueProcessor.promoteValueToFront(values, activeDefault, filters.caseSensitive),
			defaultValue: activeDefault,
			activeDefault,
			preselected: [],
		};
	}
	return {
		values,
		defaultValue: hasDefaultValue ? filters.defaultValue : undefined,
		activeDefault,
		preselected: multiSelect && activeDefault !== null ? [activeDefault].flat() : [],
	};
}

/** The notes a `|link` FIELD offers. The active note's values are among them, also when a filter leaves that note out. */
export function fieldLinkOptions(app: App, { values, defaultValue, preselected }: FieldSuggestions): LinkOption[] {
	return linkOptions(app, [...values, ...preselected], defaultValue === undefined ? undefined : values[0]);
}

/** The property's values as the form stores a pick of each: for a `|link` FIELD, the link it writes. */
export async function fieldOptions(app: App, specifier: string, activeFile: TFile | null): Promise<string[]> {
	const suggestions = await fieldSuggestions(app, specifier, activeFile);
	if (FieldSuggestionParser.parse(specifier).output !== "link") return suggestions.values;
	return fieldLinkOptions(app, suggestions)
		.filter(({ existing }) => existing)
		.map((option) => pickedLink(app, [option], option.key, ""));
}
