import { uuidv4 } from "../utils/uuid";

export type PropertyFilterOperator = "equals" | "notEquals" | "contains" | "exists" | "notExists";

export interface PropertyFilterClause {
	property: string;
	operator: PropertyFilterOperator;
	value?: string;
}

export interface NoteFilterSpec {
	folders?: string[];
	tags?: string[];
	excludeFolders?: string[];
	excludeTags?: string[];
	excludeFiles?: string[];
	properties?: PropertyFilterClause[];
	basePath?: string;
}

export type InputDefaultConfig =
	| { kind: "none" }
	| { kind: "static"; value: string }
	| { kind: "active-note"; fallbackProperty?: string }
	| { kind: "active-property"; property: string };

interface InputDefinitionBase {
	id: string;
	name: string;
	label?: string;
	required?: boolean;
	placeholder?: string;
	default?: InputDefaultConfig;
}

export interface TextInputDefinition extends InputDefinitionBase {
	type: "text";
	multiline?: boolean;
}

export interface OptionInputDefinition extends InputDefinitionBase {
	type: "option";
	source: "static" | "property";
	options?: string[];
	propertyName?: string;
	multi?: boolean;
	allowCustom?: boolean;
	filters?: NoteFilterSpec;
}

export interface NoteInputDefinition extends InputDefinitionBase {
	type: "note";
	multi?: boolean;
	allowCustom?: boolean;
	suggestFromProperty?: string;
	filters?: NoteFilterSpec;
}

export interface DateInputDefinition extends InputDefinitionBase {
	type: "date";
	dateFormat?: string;
	withTime?: boolean;
}

export interface NumberInputDefinition extends InputDefinitionBase {
	type: "number";
	min?: number;
	max?: number;
	step?: number;
}

export interface ToggleInputDefinition extends InputDefinitionBase {
	type: "toggle";
}

export type ChoiceInputDefinition =
	| TextInputDefinition
	| OptionInputDefinition
	| NoteInputDefinition
	| DateInputDefinition
	| NumberInputDefinition
	| ToggleInputDefinition;

export type ChoiceInputType = ChoiceInputDefinition["type"];

export const OUTPUT_PIPES = [
	"link",
	"text",
	"unlink",
	"path",
	"folder",
	"slug",
	"lower",
	"upper",
	"kebab",
	"snake",
	"camel",
	"pascal",
	"title",
	"trim",
] as const;

export type OutputPipe = (typeof OUTPUT_PIPES)[number];

const OUTPUT_PIPE_SET: ReadonlySet<string> = new Set(OUTPUT_PIPES);

export function isOutputPipe(name: string): name is OutputPipe {
	return OUTPUT_PIPE_SET.has(name);
}

/**
 * The pipes a bare word means on `{{VALUE:}}`, `{{FIELD:}}` and `{{FILE:}}`.
 * Those grammars predate output pipes and read other bare words (a legacy
 * default value, a mode), so they take this shorter list.
 */
const TOKEN_OUTPUT_PIPES: ReadonlySet<string> = new Set<OutputPipe>([
	"link",
	"text",
	"unlink",
	"path",
	"folder",
	"slug",
	"lower",
	"upper",
]);

export function isTokenOutputPipe(name: string): name is OutputPipe {
	return TOKEN_OUTPUT_PIPES.has(name);
}

// `title` is not here: QuickAdd fills it from the note name, but a choice may
// declare an input of that name, which then wins (see Formatter.declaresInput).
const BUILT_IN_TOKENS: ReadonlySet<string> = new Set([
	"date",
	"time",
	"value",
	"name",
	"mvalue",
	"property",
	"selected",
	"clipboard",
	"cursor",
	"linkcurrent",
	"linksection",
	"filenamecurrent",
	"folder",
	"foldercurrent",
	"daily",
	"weekly",
	"monthly",
	"quarterly",
	"yearly",
]);

export function isBuiltInQuickAddToken(root: string): boolean {
	return BUILT_IN_TOKENS.has(root.trim().toLowerCase());
}

const INPUT_NAME_PATTERN = /^[\p{L}_][\p{L}\p{N}_-]*$/u;

export function isValidInputName(name: string): boolean {
	return INPUT_NAME_PATTERN.test(name) && !isBuiltInQuickAddToken(name);
}

export const TYPED_VALUE_BRAND = "__qaTypedValue" as const;

export interface TypedNoteValue {
	readonly [TYPED_VALUE_BRAND]: "note";
	readonly path: string;
	readonly name: string;
	readonly folder: string;
	readonly wikilink: string;
	readonly properties: Record<string, unknown>;
	readonly custom?: boolean;
}

export interface TypedNoteListValue {
	readonly [TYPED_VALUE_BRAND]: "note-list";
	readonly items: readonly TypedNoteValue[];
}

export type TypedValue = TypedNoteValue | TypedNoteListValue;

function brandOf(value: unknown): unknown {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[TYPED_VALUE_BRAND]
		: undefined;
}

export function isTypedNoteValue(value: unknown): value is TypedNoteValue {
	return brandOf(value) === "note";
}

export function isTypedNoteListValue(value: unknown): value is TypedNoteListValue {
	return brandOf(value) === "note-list";
}

export function isTypedValue(value: unknown): value is TypedValue {
	return isTypedNoteValue(value) || isTypedNoteListValue(value);
}

export function createDefaultInputDefinition(
	type: ChoiceInputType,
	existingNames: Iterable<string>,
): ChoiceInputDefinition {
	const taken = new Set(Array.from(existingNames, (name) => name.toLowerCase()));
	let index = 1;
	while (taken.has(`${type}${index}`)) index++;
	const base = { id: uuidv4(), name: `${type}${index}` };
	return type === "option" ? { ...base, type, source: "static", options: [] } : { ...base, type };
}

type RawRecord = Record<string, unknown>;

function isRecord(value: unknown): value is RawRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalStrings(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const strings = value.filter((item): item is string => typeof item === "string");
	return strings.length > 0 ? strings : undefined;
}

function withoutUndefined<T extends object>(value: T): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, entry]) => entry !== undefined),
	) as T;
}

const PROPERTY_OPERATORS: ReadonlySet<string> = new Set<PropertyFilterOperator>([
	"equals",
	"notEquals",
	"contains",
	"exists",
	"notExists",
]);

function parsePropertyClause(raw: unknown): PropertyFilterClause | null {
	if (!isRecord(raw)) return null;
	const property = optionalString(raw.property)?.trim();
	const operator = raw.operator;
	if (!property || typeof operator !== "string" || !PROPERTY_OPERATORS.has(operator)) return null;
	return withoutUndefined({
		property,
		operator: operator as PropertyFilterOperator,
		value: optionalString(raw.value),
	});
}

export function parseNoteFilterSpec(raw: unknown): NoteFilterSpec | undefined {
	if (!isRecord(raw)) return undefined;
	const properties = Array.isArray(raw.properties)
		? raw.properties.map(parsePropertyClause).filter((clause) => clause !== null)
		: [];
	const spec = withoutUndefined<NoteFilterSpec>({
		folders: optionalStrings(raw.folders),
		tags: optionalStrings(raw.tags),
		excludeFolders: optionalStrings(raw.excludeFolders),
		excludeTags: optionalStrings(raw.excludeTags),
		excludeFiles: optionalStrings(raw.excludeFiles),
		properties: properties.length > 0 ? properties : undefined,
		basePath: optionalString(raw.basePath)?.trim() || undefined,
	});
	return Object.keys(spec).length > 0 ? spec : undefined;
}

function parseInputDefault(raw: unknown): InputDefaultConfig | undefined {
	if (!isRecord(raw)) return undefined;
	switch (raw.kind) {
		case "none":
			return { kind: "none" };
		case "static":
			return typeof raw.value === "string" ? { kind: "static", value: raw.value } : undefined;
		case "active-note":
			return withoutUndefined({
				kind: "active-note" as const,
				fallbackProperty: optionalString(raw.fallbackProperty)?.trim() || undefined,
			});
		case "active-property": {
			const property = optionalString(raw.property)?.trim();
			return property ? { kind: "active-property", property } : undefined;
		}
		default:
			return undefined;
	}
}

const INPUT_PARSERS: Record<ChoiceInputType, (raw: RawRecord, base: InputDefinitionBase) => ChoiceInputDefinition> = {
	text: (raw, base) => ({ ...base, type: "text", multiline: optionalBoolean(raw.multiline) }),
	option: (raw, base) => ({
		...base,
		type: "option",
		source: raw.source === "property" ? "property" : "static",
		options: optionalStrings(raw.options),
		propertyName: optionalString(raw.propertyName)?.trim() || undefined,
		multi: optionalBoolean(raw.multi),
		allowCustom: optionalBoolean(raw.allowCustom),
		filters: parseNoteFilterSpec(raw.filters),
	}),
	note: (raw, base) => ({
		...base,
		type: "note",
		multi: optionalBoolean(raw.multi),
		allowCustom: optionalBoolean(raw.allowCustom),
		suggestFromProperty: optionalString(raw.suggestFromProperty)?.trim() || undefined,
		filters: parseNoteFilterSpec(raw.filters),
	}),
	date: (raw, base) => ({
		...base,
		type: "date",
		dateFormat: optionalString(raw.dateFormat),
		withTime: optionalBoolean(raw.withTime),
	}),
	number: (raw, base) => ({
		...base,
		type: "number",
		min: optionalNumber(raw.min),
		max: optionalNumber(raw.max),
		step: optionalNumber(raw.step),
	}),
	toggle: (_raw, base) => ({ ...base, type: "toggle" }),
};

function isInputType(value: unknown): value is ChoiceInputType {
	return typeof value === "string" && Object.hasOwn(INPUT_PARSERS, value);
}

export function parseChoiceInputs(raw: unknown): ChoiceInputDefinition[] {
	if (!Array.isArray(raw)) return [];
	const seenNames = new Set<string>();
	const inputs: ChoiceInputDefinition[] = [];
	for (const entry of raw) {
		if (!isRecord(entry) || !isInputType(entry.type)) continue;
		const name = optionalString(entry.name)?.trim() ?? "";
		if (!isValidInputName(name) || seenNames.has(name.toLowerCase())) continue;
		seenNames.add(name.toLowerCase());
		const base: InputDefinitionBase = {
			id: optionalString(entry.id) || name,
			name,
			label: optionalString(entry.label),
			required: optionalBoolean(entry.required),
			placeholder: optionalString(entry.placeholder),
			default: parseInputDefault(entry.default),
		};
		inputs.push(withoutUndefined(INPUT_PARSERS[entry.type](entry, base)));
	}
	return inputs;
}
