import type { App } from "obsidian";
import { analyzeInputDependencies } from "../../../typedInputs/dependencyGraph";
import { queryNotes, type NoteQueryResult } from "../../../typedInputs/noteQuery";
import { parseSoleVariableToken, parseVariableToken, VARIABLE_TOKEN_PATTERN } from "../../../typedInputs/renderValue";
import { createTypedNoteFromFile } from "../../../typedInputs/typedValue";
import {
	isBuiltInQuickAddToken,
	isValidInputName,
	parseNoteFilterSpec,
	type ChoiceInputDefinition,
	type ChoiceInputType,
	type InputDefaultConfig,
	type NoteInputDefinition,
	type PropertyFilterOperator,
} from "../../../typedInputs/types";
import { uuidv4 } from "../../../utils/uuid";

interface SelectOption<T extends string> {
	value: T;
	label: string;
}

export type DefaultKind = InputDefaultConfig["kind"];

export const INPUT_TYPE_OPTIONS: (SelectOption<ChoiceInputType> & { icon: string })[] = [
	{ value: "text", label: "Text", icon: "text-cursor-input" },
	{ value: "option", label: "Option", icon: "list" },
	{ value: "note", label: "Note", icon: "file-text" },
	{ value: "date", label: "Date", icon: "calendar" },
	{ value: "number", label: "Number", icon: "hash" },
	{ value: "toggle", label: "Toggle", icon: "toggle-left" },
];

export function defaultKindOptionsFor(type: ChoiceInputType): SelectOption<DefaultKind>[] {
	return [
		{ value: "none", label: "None" },
		{ value: "static", label: "Static value" },
		...(type === "note" ? [{ value: "active-note" as const, label: "From active note" }] : []),
		{ value: "active-property", label: "From active note property" },
	];
}

/** The config a newly picked default kind starts with. `none` is stored as no default at all. */
export function defaultConfigFor(kind: DefaultKind, type: ChoiceInputType): InputDefaultConfig | undefined {
	switch (kind) {
		case "none":
			return undefined;
		case "static":
			return { kind, value: type === "toggle" ? "true" : "" };
		case "active-note":
			return { kind };
		case "active-property":
			return { kind, property: "" };
	}
}

export const PROPERTY_OPERATOR_OPTIONS: SelectOption<PropertyFilterOperator>[] = [
	{ value: "equals", label: "is" },
	{ value: "contains", label: "contains" },
	{ value: "notEquals", label: "is not" },
	{ value: "exists", label: "exists" },
	{ value: "notExists", label: "does not exist" },
];

export function operatorTakesValue(operator: PropertyFilterOperator): boolean {
	return operator !== "exists" && operator !== "notExists";
}

/** A comma-separated field's entries, or undefined when it holds none. */
export function parseListField(text: string): string[] | undefined {
	const entries = text
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	return entries.length > 0 ? entries : undefined;
}

export function parseNumberField(text: string): number | undefined {
	const value = text.trim() === "" ? Number.NaN : Number(text);
	return Number.isFinite(value) ? value : undefined;
}

export function variableHintsForInput(input: ChoiceInputDefinition): string[] {
	const { name } = input;
	if (!isValidInputName(name)) return [];
	return input.type === "note" ? [`{{${name}}}`, `{{${name}.folder}}`, `{{${name}.<prop>}}`] : [`{{${name}}}`];
}

export function validateInputName(
	name: string,
	id: string,
	allInputs: readonly ChoiceInputDefinition[],
): string | null {
	if (!name.trim()) return "Give this input a name.";
	if (isBuiltInQuickAddToken(name)) return `{{${name.trim()}}} is a built-in QuickAdd token. Choose another name.`;
	if (!isValidInputName(name)) return "Use letters, numbers, _ and -, starting with a letter or _.";
	const lower = name.toLowerCase();
	if (allInputs.some((other) => other.id !== id && other.name.toLowerCase() === lower)) {
		return "Another input already uses this name.";
	}
	return null;
}

function keptDefault(config: InputDefaultConfig | undefined, nextType: ChoiceInputType): InputDefaultConfig | undefined {
	if (config?.kind === "active-note" && nextType !== "note") return undefined;
	if (config?.kind === "static" && nextType === "toggle" && config.value !== "true" && config.value !== "false") {
		return undefined;
	}
	return config;
}

/** Switches an input's type, keeping its shared settings and dropping what the new type cannot use. */
export function convertInputType(current: ChoiceInputDefinition, nextType: ChoiceInputType): ChoiceInputDefinition {
	if (current.type === nextType) return current;
	const base = {
		id: current.id,
		name: current.name,
		label: current.label,
		required: current.required,
		placeholder: current.placeholder,
		default: keptDefault(current.default, nextType),
	};
	const picks =
		current.type === "note" || current.type === "option"
			? { multi: current.multi, allowCustom: current.allowCustom }
			: {};
	switch (nextType) {
		case "option":
			return { ...base, ...picks, type: nextType, source: "static", options: [] };
		case "note":
			return { ...base, ...picks, type: nextType };
		default:
			return { ...base, type: nextType };
	}
}

/** A dependency cycle as the loop it forms, e.g. `work → scene → work`. */
export function describeCycle(cycle: readonly string[]): string {
	return [...cycle, cycle[0]].join(" → ");
}

export interface NoteMatchFeedback {
	kind: "count" | "dynamic" | "empty";
	label: string;
	count?: number;
	/** The sample answers a dynamic count assumed, e.g. `work = Dune`. */
	sample?: string;
}

type BaseContents = ReadonlyMap<string, string>;

/** The note query the run would make, so a half-typed property row does not empty the count. */
function runQuery(
	app: App,
	input: NoteInputDefinition,
	variables: ReadonlyMap<string, unknown>,
	baseContents: BaseContents | undefined,
): NoteQueryResult {
	const filters = parseNoteFilterSpec(input.filters);
	const baseContent = filters?.basePath ? baseContents?.get(filters.basePath) : undefined;
	return queryNotes(app, filters, { variables, baseContent });
}

function transitiveDependencies(dependencies: ReadonlyMap<string, string[]>, name: string): Set<string> {
	const seen = new Set<string>();
	const queue = [...(dependencies.get(name) ?? [])];
	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		if (seen.has(next)) continue;
		seen.add(next);
		queue.push(...(dependencies.get(next) ?? []));
	}
	seen.delete(name);
	return seen;
}

/** Picks the first matching note for each note input `input` depends on, in dependency order. */
function sampleAnswers(
	app: App,
	input: NoteInputDefinition,
	allInputs: readonly ChoiceInputDefinition[],
	baseContents: BaseContents | undefined,
): { variables: Map<string, unknown>; picks: string[] } {
	const analysis = analyzeInputDependencies(allInputs);
	const needed = transitiveDependencies(analysis.dependencies, input.name);
	const byName = new Map(allInputs.map((def) => [def.name, def]));
	const variables = new Map<string, unknown>();
	const picks: string[] = [];
	for (const name of analysis.order) {
		const def = byName.get(name);
		if (!needed.has(name) || def?.type !== "note") continue;
		const first = runQuery(app, def, variables, baseContents).files[0];
		if (!first) continue;
		variables.set(name, createTypedNoteFromFile(app, first));
		picks.push(`${name} = ${first.basename}`);
	}
	return { variables, picks };
}

function matchCountLabel(count: number): string {
	return count === 1 ? "1 matching note" : `${count} matching notes`;
}

/** How many notes a Note input would offer, or, when its filters read other inputs, how many it would for a sample answer. */
export function noteMatchFeedback(
	app: App,
	input: NoteInputDefinition,
	allInputs: readonly ChoiceInputDefinition[],
	baseContents?: BaseContents,
): NoteMatchFeedback {
	const direct = runQuery(app, input, new Map(), baseContents);
	if (direct.unresolvedDeps.length === 0) {
		const count = direct.files.length;
		return { kind: count === 0 ? "empty" : "count", count, label: matchCountLabel(count) };
	}
	const { variables, picks } = sampleAnswers(app, input, allInputs, baseContents);
	const sampled = runQuery(app, input, variables, baseContents);
	if (sampled.unresolvedDeps.length > 0) {
		return { kind: "dynamic", label: `Dynamic (uses ${direct.unresolvedDeps.join(", ")})` };
	}
	return {
		kind: "dynamic",
		count: sampled.files.length,
		label: `Dynamic · e.g. ${matchCountLabel(sampled.files.length)}`,
		sample: picks.join(", "),
	};
}

/** Turns a snake_case, kebab-case, or camelCase variable key into a natural label. */
export function humanizeInputName(name: string): string {
	const spaced = name
		.trim()
		.replace(/[_-]+/g, " ")
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/\s+/g, " ")
		.trim();
	if (!spaced) return "";
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Display title shown in collapsed rows, filter chips, and the Name field. */
export function inputDisplayName(input: ChoiceInputDefinition): string {
	return input.label?.trim() || humanizeInputName(input.name) || input.name || "Untitled";
}

/** Derives a valid, unique variable key from a natural display name (e.g. "Scene title" -> "scene_title"). */
export function slugifyInputName(
	displayName: string,
	allInputs: readonly ChoiceInputDefinition[],
	selfId: string,
): string {
	let slug = displayName
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}_-]+/gu, "_")
		.replace(/^_+|_+$/g, "");
	if (!slug || !/^[\p{L}_]/u.test(slug)) slug = `input_${slug || "1"}`;
	if (isBuiltInQuickAddToken(slug)) slug = `${slug}_input`;
	const taken = new Set(
		allInputs
			.filter((other) => other.id !== selfId)
			.map((other) => other.name.toLowerCase()),
	);
	if (!taken.has(slug.toLowerCase())) return slug;
	let index = 2;
	while (taken.has(`${slug}${index}`.toLowerCase())) index++;
	return `${slug}${index}`;
}

export interface DetectedTemplateVariable {
	name: string;
	suggestedType: ChoiceInputType;
	suggestedMulti?: boolean;
	suggestedLabel: string;
}

const NOTE_LIKE_NAMES = new Set([
	"work",
	"works",
	"project",
	"projects",
	"book",
	"books",
	"series",
	"author",
	"authors",
	"person",
	"people",
	"character",
	"characters",
	"note",
	"notes",
	"parent",
	"source",
	"sources",
	"client",
	"clients",
	"meeting",
	"meetings",
]);

const PLURAL_NOTE_NAMES = new Set([
	"works",
	"projects",
	"books",
	"authors",
	"people",
	"characters",
	"notes",
	"sources",
	"clients",
	"meetings",
]);

const DATE_LIKE_NAMES = new Set([
	"due",
	"duedate",
	"due_date",
	"deadline",
	"start_date",
	"end_date",
	"birthday",
]);

/**
 * Scans template / format strings for bare `{{var}}` / `{{var.prop}}` tokens that
 * aren't built-in tokens and aren't yet declared in `declaredInputs`.
 */
export function detectUndeclaredVariables(
	texts: readonly string[],
	declaredInputs: readonly ChoiceInputDefinition[],
): DetectedTemplateVariable[] {
	const declaredLower = new Set(declaredInputs.map((input) => input.name.toLowerCase()));
	const seen = new Map<string, { name: string; hasPropertyAccess: boolean }>();

	for (const text of texts) {
		if (!text) continue;
		for (const match of text.matchAll(VARIABLE_TOKEN_PATTERN)) {
			const expr = parseVariableToken(match[1]);
			if (!expr) continue;
			const lower = expr.root.toLowerCase();
			if (lower === "creatednote" || declaredLower.has(lower)) continue;
			const existing = seen.get(lower);
			if (existing) {
				if (expr.path.length > 0) existing.hasPropertyAccess = true;
			} else {
				seen.set(lower, { name: expr.root, hasPropertyAccess: expr.path.length > 0 });
			}
		}
	}

	const result: DetectedTemplateVariable[] = [];
	for (const [lower, info] of seen) {
		let suggestedType: ChoiceInputType = "text";
		let suggestedMulti: boolean | undefined;
		if (info.hasPropertyAccess || NOTE_LIKE_NAMES.has(lower)) {
			suggestedType = "note";
			if (PLURAL_NOTE_NAMES.has(lower)) suggestedMulti = true;
		} else if (DATE_LIKE_NAMES.has(lower)) {
			suggestedType = "date";
		}
		result.push({
			name: info.name,
			suggestedType,
			...(suggestedMulti ? { suggestedMulti } : {}),
			suggestedLabel: humanizeInputName(info.name),
		});
	}
	return result;
}

/** Creates a sensible initial input definition from a template-detected variable. */
export function createDetectedInputDefinition(detected: DetectedTemplateVariable): ChoiceInputDefinition {
	const base = {
		id: uuidv4(),
		name: detected.name,
		label: detected.suggestedLabel,
	};
	switch (detected.suggestedType) {
		case "note":
			return { ...base, type: "note", ...(detected.suggestedMulti ? { multi: true } : {}) };
		case "option":
			return { ...base, type: "option", source: "static", options: [] };
		default:
			return { ...base, type: detected.suggestedType };
	}
}

export interface CompactMatchLabels {
	collapsed: string;
	expanded: string;
	kind: NoteMatchFeedback["kind"];
	sample?: string;
}

function shortNotesCount(count: number): string {
	return count === 1 ? "1 note" : `${count} notes`;
}

export function compactMatchLabels(feedback: NoteMatchFeedback): CompactMatchLabels {
	if (feedback.kind !== "dynamic") {
		const text = shortNotesCount(feedback.count ?? 0);
		return { collapsed: text, expanded: text, kind: feedback.kind };
	}
	return {
		collapsed: "dynamic",
		expanded: feedback.count !== undefined ? `e.g. ${shortNotesCount(feedback.count)}` : "dynamic",
		kind: "dynamic",
		sample: feedback.sample,
	};
}

export interface VariableChipRef {
	input: ChoiceInputDefinition;
	property?: string;
	label: string;
}

/** Recognizes when a filter value is a sole reference to another declared input (`{{work}}` or `{{work.folder}}`). */
export function resolveVariableChip(
	value: string | undefined,
	allInputs: readonly ChoiceInputDefinition[],
	selfId: string,
): VariableChipRef | null {
	if (!value) return null;
	const parsed = parseSoleVariableToken(value);
	if (!parsed) return null;
	const lower = parsed.root.toLowerCase();
	const match = allInputs.find((other) => other.id !== selfId && other.name.toLowerCase() === lower);
	if (!match) return null;
	const property = parsed.path.length > 0 ? parsed.path.join(".") : undefined;
	const base = inputDisplayName(match);
	return {
		input: match,
		property,
		label: property ? `${base} → ${property}` : base,
	};
}

export interface VariablePickerItem {
	token: string;
	label: string;
	inputName: string;
	kind: "input" | "folder";
}

/** Other inputs available to insert visually into a filter value or folder path. */
export function availableVariableReferences(
	allInputs: readonly ChoiceInputDefinition[],
	selfId: string,
	options?: { foldersOnly?: boolean },
): VariablePickerItem[] {
	const items: VariablePickerItem[] = [];
	for (const other of allInputs) {
		if (other.id === selfId || !isValidInputName(other.name)) continue;
		const label = inputDisplayName(other);
		if (!options?.foldersOnly) {
			items.push({ token: `{{${other.name}}}`, label, inputName: other.name, kind: "input" });
		}
		if (other.type === "note") {
			items.push({
				token: `{{${other.name}.folder}}`,
				label: `${label} → folder`,
				inputName: other.name,
				kind: "folder",
			});
		}
	}
	return items;
}

const OPERATOR_LABELS: Record<PropertyFilterOperator, string> = {
	equals: "is",
	contains: "contains",
	notEquals: "is not",
	exists: "exists",
	notExists: "missing",
};

function humanizeFilterValue(value: string, allInputs: readonly ChoiceInputDefinition[], selfId: string): string {
	const chip = resolveVariableChip(value, allInputs, selfId);
	if (chip) return chip.label;
	return value.replace(VARIABLE_TOKEN_PATTERN, (raw, inner: string) => {
		const parsed = parseVariableToken(inner);
		if (!parsed) return raw;
		const match = allInputs.find((other) => other.id !== selfId && other.name.toLowerCase() === parsed.root.toLowerCase());
		if (!match) return raw;
		const base = inputDisplayName(match);
		return parsed.path.length > 0 ? `${base} → ${parsed.path.join(".")}` : base;
	});
}

/** Single-line muted metadata summary shown on a collapsed input row (zero raw `{{...}}` syntax). */
export function collapsedRowSummary(
	input: ChoiceInputDefinition,
	allInputs: readonly ChoiceInputDefinition[],
): string {
	const parts: string[] = [];
	switch (input.type) {
		case "note": {
			parts.push(input.multi ? "Notes" : "Note");
			const props = (input.filters?.properties ?? []).filter((clause) => clause.property.trim());
			// Prefer a dynamic clause first if there are multiple, otherwise the first property clause.
			const dynamicClause = props.find((clause) => resolveVariableChip(clause.value, allInputs, input.id) !== null);
			const primaryClause = dynamicClause ?? props[0];
			if (primaryClause) {
				const op = OPERATOR_LABELS[primaryClause.operator];
				if (operatorTakesValue(primaryClause.operator) && primaryClause.value?.trim()) {
					const val = humanizeFilterValue(primaryClause.value.trim(), allInputs, input.id);
					parts.push(`${primaryClause.property.trim()} ${op} ${val}`);
				} else {
					parts.push(`${primaryClause.property.trim()} ${op}`);
				}
			} else if (input.filters?.folders?.length) {
				parts.push(humanizeFilterValue(input.filters.folders[0], allInputs, input.id));
			} else if (input.filters?.tags?.length) {
				const tag = input.filters.tags[0];
				parts.push(tag.startsWith("#") ? tag : `#${tag}`);
			} else if (input.filters?.basePath) {
				parts.push(input.filters.basePath);
			}
			break;
		}
		case "option": {
			parts.push(input.multi ? "Options" : "Option");
			if (input.source === "property" && input.propertyName) {
				parts.push(`from ${input.propertyName}`);
			} else if (input.options?.length) {
				const shown = input.options.slice(0, 3).join(", ");
				parts.push(input.options.length > 3 ? `${shown}, …` : shown);
			}
			break;
		}
		case "text":
			parts.push(input.multiline ? "Text · multiline" : "Text");
			break;
		case "date":
			parts.push(input.dateFormat ? `Date · ${input.dateFormat}` : "Date");
			break;
		case "number":
			parts.push("Number");
			break;
		case "toggle":
			parts.push("Toggle");
			break;
	}
	if (input.required === false) parts.push("Optional");
	return parts.join(" · ");
}

/** Tiny muted summary shown on the collapsed Options disclosure when non-default settings exist. */
export function optionsSummary(input: ChoiceInputDefinition): string {
	const parts: string[] = [];
	if (input.default) {
		switch (input.default.kind) {
			case "active-note":
				parts.push("Default: active note");
				break;
			case "active-property":
				parts.push(input.default.property ? `Default: ${input.default.property}` : "Default: active property");
				break;
			case "static":
				if (input.default.value) parts.push(`Default: ${input.default.value}`);
				break;
		}
	}
	if (input.required === false) parts.push("Optional");
	if ((input.type === "note" || input.type === "option") && input.allowCustom) parts.push("Allow custom");
	if (input.type === "note" && input.suggestFromProperty) parts.push(`Suggest: ${input.suggestFromProperty}`);
	if (input.type === "note" && input.filters?.basePath) parts.push("Base file");
	return parts.join(" · ");
}
