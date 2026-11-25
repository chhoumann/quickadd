import type { App } from "obsidian";
import { analyzeInputDependencies } from "../../../typedInputs/dependencyGraph";
import { queryNotes, type NoteQueryResult } from "../../../typedInputs/noteQuery";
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
