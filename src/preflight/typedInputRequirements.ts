import type { App, TFile } from "obsidian";
import { analyzeInputDependencies, pruneInvalidSelection, resolveSmartDefault } from "src/typedInputs/dependencyGraph";
import { findBaseFile, queryNotes, type NoteQueryResult } from "src/typedInputs/noteQuery";
import { isEmptyValue } from "src/typedInputs/propertyMatch";
import { readProperty } from "src/typedInputs/typedValue";
import {
	isTypedNoteListValue,
	isTypedNoteValue,
	type ChoiceInputDefinition,
	type OptionInputDefinition,
	type TypedNoteValue,
} from "src/typedInputs/types";
import { defaultDateVariableFormat } from "src/utils/dateTokenCodec";
import { buildFileDisplayInfos, FILE_PICK_PREFIX } from "src/utils/fileSyntax";
import { orderFilesForPicker } from "src/utils/fileOrdering";
import { buildPickerOrderingDeps } from "src/utils/pickerOrderingDeps";
import { resolveExistingVariableKey } from "src/utils/valueSyntax";
import type { FieldRequirement } from "./fieldRequirements";

type BaseContents = ReadonlyMap<string, string>;

/** Reads the `.base` files the inputs filter by, keyed by the path the input names. */
export async function loadBaseContentsForInputs(
	app: App,
	inputs: readonly ChoiceInputDefinition[],
): Promise<Map<string, string>> {
	const contents = new Map<string, string>();
	for (const def of inputs) {
		const basePath = def.type === "note" || def.type === "option" ? def.filters?.basePath : undefined;
		if (!basePath || contents.has(basePath)) continue;
		const file = findBaseFile(app, basePath);
		if (file) contents.set(basePath, await app.vault.cachedRead(file));
	}
	return contents;
}

function baseContentFor(def: ChoiceInputDefinition, baseContents: BaseContents | undefined): string | undefined {
	const basePath = def.type === "note" || def.type === "option" ? def.filters?.basePath : undefined;
	return basePath ? baseContents?.get(basePath) : undefined;
}

export function queryOptionValuesForInput(
	app: App,
	def: OptionInputDefinition,
	variables: ReadonlyMap<string, unknown>,
	baseContents?: BaseContents,
): { options: string[]; unresolvedDeps: string[] } {
	if (def.source === "static") return { options: def.options ?? [], unresolvedDeps: [] };
	const result = queryNotes(app, def.filters, { variables, baseContent: baseContentFor(def, baseContents) });
	const values = new Set<string>();
	for (const file of def.propertyName ? result.files : []) {
		const { value } = readProperty(app.metadataCache.getFileCache(file)?.frontmatter, def.propertyName ?? "");
		for (const item of Array.isArray(value) ? value : [value]) {
			if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") continue;
			const text = String(item).trim();
			if (text) values.add(text);
		}
	}
	return { options: [...values].sort((a, b) => a.localeCompare(b)), unresolvedDeps: result.unresolvedDeps };
}

/** What a note or option input offers, given the answers its filters read. */
export interface TypedInputChoices {
	options: string[];
	displayOptions: string[];
	optionAliases?: string[][];
	/** Empty when there is nothing to say. */
	hint: string;
	/** Calm placeholder while gated on unselected parent input(s). */
	gatedPlaceholder?: string;
	/** What a pick must be to stay: a note's path, or an option's value. */
	validValues: Set<string>;
	candidateFiles?: TFile[];
}

/** Suggested notes first, then the rest the way the Quick Switcher orders them. */
function orderedNotes(app: App, result: NoteQueryResult): TFile[] {
	const suggested = result.files.filter((file) => result.suggestedPaths.has(file.path));
	const rest = result.files.filter((file) => !result.suggestedPaths.has(file.path));
	return [...suggested, ...orderFilesForPicker(rest, buildPickerOrderingDeps(app))];
}

function missingAnswersPlaceholder(unresolvedDeps: readonly string[], labelOf: (name: string) => string): string {
	return `Select ${unresolvedDeps.map(labelOf).join(" and ")} first...`;
}

export function resolveInputChoices(
	app: App,
	def: ChoiceInputDefinition,
	variables: ReadonlyMap<string, unknown>,
	baseContents: BaseContents | undefined,
	labelOf: (name: string) => string,
): TypedInputChoices | null {
	if (def.type === "note") {
		const result = queryNotes(app, def.filters, {
			variables,
			suggestFromProperty: def.suggestFromProperty,
			baseContent: baseContentFor(def, baseContents),
		});
		const files = orderedNotes(app, result);
		const infos = buildFileDisplayInfos(files, (file) => app.metadataCache.getFileCache(file));
		const gatedPlaceholder = result.unresolvedDeps.length > 0
			? missingAnswersPlaceholder(result.unresolvedDeps, labelOf)
			: undefined;
		return {
			options: files.map((file) => `${FILE_PICK_PREFIX}${file.path}`),
			displayOptions: infos.map((info) => info.label),
			optionAliases: infos.map((info) => info.aliases),
			hint: "",
			...(gatedPlaceholder ? { gatedPlaceholder } : {}),
			validValues: new Set(files.map((file) => file.path)),
			candidateFiles: files,
		};
	}
	if (def.type === "option") {
		const { options, unresolvedDeps } = queryOptionValuesForInput(app, def, variables, baseContents);
		const gatedPlaceholder = unresolvedDeps.length > 0
			? missingAnswersPlaceholder(unresolvedDeps, labelOf)
			: undefined;
		return {
			options,
			displayOptions: options,
			hint: "",
			...(gatedPlaceholder ? { gatedPlaceholder } : {}),
			validValues: new Set(options),
		};
	}
	return null;
}

function noteWidgetValue(note: TypedNoteValue): string {
	return note.custom ? note.path : `${FILE_PICK_PREFIX}${note.path}`;
}

/** A typed value as the picks or text the form's widget holds for it. */
export function encodeWidgetValues(value: unknown): string[] {
	if (isEmptyValue(value)) return [];
	if (isTypedNoteValue(value)) return [noteWidgetValue(value)];
	if (isTypedNoteListValue(value)) return value.items.map(noteWidgetValue);
	if (Array.isArray(value)) return value.map(String);
	return [String(value)];
}

export function inputLabel(def: ChoiceInputDefinition): string {
	return def.label?.trim() || def.name;
}

export function isMultiInput(def: ChoiceInputDefinition): boolean {
	return (def.type === "note" || def.type === "option") && def.multi === true;
}

/** The value a caller already gave the input, or undefined when it still needs an answer. */
export function providedInputValue(variables: ReadonlyMap<string, unknown>, name: string): unknown {
	const key = resolveExistingVariableKey(variables, name);
	return key === null ? undefined : (variables.get(key) ?? undefined);
}

function fieldShape(def: ChoiceInputDefinition, choices: TypedInputChoices | null): Pick<
	FieldRequirement,
	"type" | "options" | "displayOptions" | "optionAliases" | "suggesterConfig" | "dateFormat" | "withTime" | "numericConfig"
> {
	const listed = {
		options: choices?.options ?? [],
		displayOptions: choices?.displayOptions ?? [],
		...(choices?.optionAliases ? { optionAliases: choices.optionAliases } : {}),
	};
	switch (def.type) {
		case "text":
			return { type: def.multiline ? "textarea" : "text" };
		case "note":
			return {
				type: "file-picker",
				...listed,
				suggesterConfig: { allowCustomInput: def.allowCustom ?? false, caseSensitive: false, multiSelect: def.multi ?? false },
			};
		case "option":
			return def.multi || def.allowCustom
				? {
						type: "suggester",
						...listed,
						suggesterConfig: { allowCustomInput: def.allowCustom ?? false, caseSensitive: false, multiSelect: def.multi ?? false },
					}
				: { type: "dropdown", ...listed };
		case "date":
			return {
				type: "date",
				dateFormat: def.dateFormat ?? defaultDateVariableFormat(def.withTime ?? false),
				...(def.withTime ? { withTime: true } : {}),
			};
		case "number":
			return { type: "number", numericConfig: { min: def.min, max: def.max, step: def.step } };
		case "toggle":
			return { type: "toggle" };
	}
}

function toRequirement(def: ChoiceInputDefinition, choices: TypedInputChoices | null, initial: unknown): FieldRequirement {
	const picks = encodeWidgetValues(initial);
	return {
		id: def.name,
		label: inputLabel(def),
		...fieldShape(def, choices),
		optional: def.required === false,
		typedInput: def,
		...(def.placeholder ? { placeholder: def.placeholder } : {}),
		...(choices?.hint ? { hint: choices.hint } : {}),
		...(choices?.gatedPlaceholder ? { gatedPlaceholder: choices.gatedPlaceholder } : {}),
		...(picks.length === 0 ? {} : isMultiInput(def) ? { defaultValues: picks } : { defaultValue: picks[0] }),
	};
}

export interface TypedInputRequirementOptions {
	existingVariables: ReadonlyMap<string, unknown>;
	activeFile: TFile | null;
	baseContents?: BaseContents;
}

/**
 * The one-page fields for a choice's declared inputs, in the order the author
 * declared them. Inputs resolve in dependency order, so a pre-supplied answer
 * or a default from the note the run started in scopes the inputs that read it.
 */
export function buildTypedInputRequirements(
	app: App,
	inputs: readonly ChoiceInputDefinition[],
	options: TypedInputRequirementOptions,
): { requirements: FieldRequirement[]; seededDefaults: Map<string, unknown> } {
	const byName = new Map(inputs.map((def) => [def.name, def]));
	const labelOf = (name: string) => {
		const def = byName.get(name);
		return def ? inputLabel(def) : name;
	};
	const working = new Map(options.existingVariables);
	const seededDefaults = new Map<string, unknown>();
	const built = new Map<string, FieldRequirement>();
	for (const name of analyzeInputDependencies(inputs).order) {
		const def = byName.get(name);
		if (!def) continue;
		const choices = resolveInputChoices(app, def, working, options.baseContents, labelOf);
		let initial = providedInputValue(working, def.name);
		if (initial === undefined) {
			const smart = resolveSmartDefault(app, def, {
				activeFile: options.activeFile,
				variables: working,
				candidateFiles: choices?.candidateFiles,
			});
			const valid = choices && !isEmptyValue(smart) ? pruneInvalidSelection(smart, def, choices.validValues).value : smart;
			if (!isEmptyValue(valid)) {
				working.set(def.name, valid);
				seededDefaults.set(def.name, valid);
				initial = valid;
			}
		}
		built.set(def.name, toRequirement(def, choices, initial));
	}
	return {
		requirements: inputs.flatMap((def) => built.get(def.name) ?? []),
		seededDefaults,
	};
}
