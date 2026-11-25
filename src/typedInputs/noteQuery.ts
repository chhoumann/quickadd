import { TFile, parseYaml } from "obsidian";
import type { App, CachedMetadata } from "obsidian";
import { FieldSuggestionFileFilter } from "../utils/FieldSuggestionFileFilter";
import { isPathWithinFolder, parentFolderPath } from "../utils/pathUtils";
import { normalizeTag, noteTags } from "../utils/tagNormalizer";
import {
	VARIABLE_TOKEN_PATTERN,
	applyOutputPipes,
	parseSoleVariableToken,
	parseVariableToken,
	resolvePropertyPath,
	type ParsedVariableExpression,
} from "./renderValue";
import { extractWikilinkTarget, readProperty, resolveNoteByRef, stripWikilink } from "./typedValue";
import {
	isTypedNoteListValue,
	isTypedNoteValue,
	type NoteFilterSpec,
	type PropertyFilterClause,
	type PropertyFilterOperator,
} from "./types";

function isEmptyValue(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value === "string") return value.trim() === "";
	if (Array.isArray(value)) return value.length === 0;
	return isTypedNoteListValue(value) && value.items.length === 0;
}

type Lookup = { missing: string } | { value: unknown };

function lookupExpression(expr: ParsedVariableExpression, variables: ReadonlyMap<string, unknown>, app?: App): Lookup {
	const root = variables.get(expr.root);
	if (isEmptyValue(root)) return { missing: expr.root };
	return { value: applyOutputPipes(resolvePropertyPath(root, expr.path, app), expr.pipes, { app }) };
}

export type FilterTextMode = "path" | "value";

function filterText(value: unknown, mode: FilterTextMode): string {
	if (value === undefined || value === null) return "";
	if (isTypedNoteValue(value)) return value.name;
	if (isTypedNoteListValue(value)) return value.items.map((item) => item.name).join(", ");
	if (Array.isArray(value)) return value.map((item) => filterText(item, mode)).join(", ");
	if (typeof value === "object") return "";
	const text = String(value);
	return mode === "path" ? stripWikilink(text).replace(/\[\[|\]\]/g, "") : text;
}

export interface InterpolatedFilterTemplate {
	resolved: string;
	hasUnresolved: boolean;
	missingVars: string[];
}

export function interpolateFilterTemplateDetailed(
	template: string,
	variables: ReadonlyMap<string, unknown>,
	app?: App,
	mode: FilterTextMode = "path",
): InterpolatedFilterTemplate {
	const missing = new Set<string>();
	const resolved = template.replace(VARIABLE_TOKEN_PATTERN, (token, body: string) => {
		const expr = parseVariableToken(body);
		if (!expr) return token;
		const lookup = lookupExpression(expr, variables, app);
		if ("missing" in lookup) {
			missing.add(lookup.missing);
			return "";
		}
		return filterText(lookup.value, mode);
	});
	return { resolved, hasUnresolved: missing.size > 0, missingVars: [...missing] };
}

export function interpolateFilterTemplate(template: string, variables: ReadonlyMap<string, unknown>, app?: App): string {
	return interpolateFilterTemplateDetailed(template, variables, app).resolved;
}

/** A template with its variables resolved. A sole `{{token}}` keeps its typed value, so a picked note matches by path. */
export function resolveTemplateValue(
	template: string,
	variables: ReadonlyMap<string, unknown> | undefined,
	app?: App,
): { value: unknown; missing: string[] } {
	if (!variables) return { value: template, missing: [] };
	const sole = parseSoleVariableToken(template);
	if (sole) {
		const lookup = lookupExpression(sole, variables, app);
		return "missing" in lookup ? { value: undefined, missing: [lookup.missing] } : { value: lookup.value, missing: [] };
	}
	const interpolated = interpolateFilterTemplateDetailed(template, variables, app, "value");
	return { value: interpolated.resolved, missing: interpolated.missingVars };
}

interface Ref {
	key: string;
	isLink: boolean;
}

function normalizeRefKey(text: string): string {
	return text.trim().toLowerCase().replace(/\.md$/, "");
}

function toRefs(value: unknown): Ref[] {
	if (value === undefined || value === null) return [];
	if (isTypedNoteValue(value)) return [{ key: normalizeRefKey(value.path), isLink: true }];
	if (isTypedNoteListValue(value)) return value.items.flatMap(toRefs);
	if (Array.isArray(value)) return value.flatMap(toRefs);
	if (typeof value === "object") return [];
	const text = String(value);
	const target = extractWikilinkTarget(text);
	return [{ key: normalizeRefKey(target ?? text), isLink: target !== null }];
}

function lastSegment(key: string): string {
	return key.slice(key.lastIndexOf("/") + 1);
}

function sameRef(a: Ref, b: Ref): boolean {
	if (a.key === b.key) return true;
	if (!a.isLink && !b.isLink) return false;
	return (!a.key.includes("/") && a.key === lastSegment(b.key)) || (!b.key.includes("/") && b.key === lastSegment(a.key));
}

type MatchMode = "equals" | "contains";

function valueMatches(raw: unknown, needles: readonly Ref[], mode: MatchMode): boolean {
	const found = toRefs(raw);
	if (found.some((ref) => needles.some((needle) => sameRef(ref, needle)))) return true;
	if (mode === "equals" || Array.isArray(raw) || typeof raw !== "string") return false;
	const haystack = raw.toLowerCase();
	return needles.some((needle) => haystack.includes(needle.isLink ? lastSegment(needle.key) : needle.key));
}

interface ResolvedClause {
	property: string;
	operator: PropertyFilterOperator;
	needles: Ref[] | null;
}

function matchesResolvedClause(frontmatter: Record<string, unknown> | undefined, clause: ResolvedClause): boolean {
	const { found, value } = readProperty(frontmatter, clause.property);
	const presence = clause.operator === "exists" || clause.operator === "notExists" || clause.needles === null;
	const positive = presence
		? found
		: found && valueMatches(value, clause.needles ?? [], clause.operator === "contains" ? "contains" : "equals");
	return clause.operator === "notEquals" || clause.operator === "notExists" ? !positive : positive;
}

function resolveClause(
	clause: PropertyFilterClause,
	variables: ReadonlyMap<string, unknown> | undefined,
	app?: App,
): { clause: ResolvedClause; missing: string[] } {
	const template = clause.value?.trim() ?? "";
	const { value, missing } = template ? resolveTemplateValue(template, variables, app) : { value: undefined, missing: [] };
	const needles = isEmptyValue(value) ? null : toRefs(value);
	return { clause: { property: clause.property, operator: clause.operator, needles }, missing };
}

export function matchesPropertyClause(
	frontmatter: Record<string, unknown> | undefined,
	clause: PropertyFilterClause,
	variables?: ReadonlyMap<string, unknown>,
	app?: App,
): boolean {
	const resolved = resolveClause(clause, variables, app);
	return resolved.missing.length === 0 && matchesResolvedClause(frontmatter, resolved.clause);
}

const NEGATED_OPERATOR: Partial<Record<PropertyFilterOperator, PropertyFilterOperator>> = {
	equals: "notEquals",
	notEquals: "equals",
	exists: "notExists",
	notExists: "exists",
};

export function parseInlinePropertyFilter(raw: string, negated = false): PropertyFilterClause | null {
	const segment = raw.trim().replace(/^\|/, "");
	const colon = segment.indexOf(":");
	if (colon === -1) return null;
	const kind = segment.slice(0, colon).trim().toLowerCase();
	if (kind !== "property" && kind !== "exclude-property" && kind !== "where") return null;
	const body = segment.slice(colon + 1);
	const eq = body.indexOf("=");
	const marker = eq > 0 ? body[eq - 1] : "";
	const operatorMarker = kind === "where" && (marker === "!" || marker === "~") ? marker : "";
	const property = (eq === -1 ? body : body.slice(0, eq - operatorMarker.length)).trim();
	if (!property) return null;
	const value = eq === -1 ? "" : body.slice(eq + 1).trim();
	const operator: PropertyFilterOperator = !value
		? "exists"
		: operatorMarker === "!" ? "notEquals" : operatorMarker === "~" ? "contains" : "equals";
	const finalOperator = negated !== (kind === "exclude-property") ? NEGATED_OPERATOR[operator] : operator;
	if (!finalOperator) return null;
	return value ? { property, operator: finalOperator, value } : { property, operator: finalOperator };
}

interface BaseLiteral {
	text: string;
	isLink: boolean;
}

const LITERAL_PATTERN =
	/\s*(?:link\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(-?\d+(?:\.\d+)?|true|false))\s*(?:,|$)/y;

function unquote(quoted: string): string {
	return quoted.slice(1, -1).replace(/\\(.)/g, "$1");
}

function parseLiterals(args: string): BaseLiteral[] | null {
	const literals: BaseLiteral[] = [];
	LITERAL_PATTERN.lastIndex = 0;
	while (LITERAL_PATTERN.lastIndex < args.length) {
		const start = LITERAL_PATTERN.lastIndex;
		const match = LITERAL_PATTERN.exec(args);
		if (!match || LITERAL_PATTERN.lastIndex === start) return null;
		const [, link, quoted, bare] = match;
		literals.push(link ? { text: unquote(link), isLink: true } : { text: quoted ? unquote(quoted) : bare, isLink: false });
	}
	return literals;
}

function literalRefs(literals: readonly BaseLiteral[]): Ref[] {
	return literals.map((literal) => ({ key: normalizeRefKey(literal.text), isLink: literal.isLink }));
}

interface BaseSubject {
	found: boolean;
	value: unknown;
}

const PROPERTY_REF_PATTERN = /^(?:note\.)?([\p{L}_][\p{L}\p{N}_-]*)$|^note\[\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\]$/u;

function resolveSubject(subject: string, file: TFile, metadata: CachedMetadata | null): BaseSubject | null {
	const fileFields: Record<string, string> = {
		"file.name": file.name,
		"file.basename": file.basename,
		"file.path": file.path,
		"file.ext": file.extension,
		"file.folder": parentFolderPath(file.path),
	};
	if (Object.hasOwn(fileFields, subject)) return { found: true, value: fileFields[subject] };
	const match = PROPERTY_REF_PATTERN.exec(subject);
	if (!match || subject === "file") return null;
	return readProperty(metadata?.frontmatter, match[1] ?? unquote(match[2]));
}

function hasAnyTag(metadata: CachedMetadata | null, tags: readonly BaseLiteral[]): boolean {
	const fileTags = noteTags(metadata);
	return tags.some(({ text }) => {
		const wanted = normalizeTag(text);
		return fileTags.some((tag) => tag === wanted || tag.startsWith(`${wanted}/`));
	});
}

const CALL_PATTERN = /^(.+?)\.(inFolder|hasTag|startsWith|endsWith|contains|isEmpty)\((.*)\)$/;
const COMPARE_PATTERN = /^(.+?)\s*(==|!=)\s*(.+)$/;

function evaluateCall(
	subject: string,
	method: string,
	literals: readonly BaseLiteral[],
	file: TFile,
	metadata: CachedMetadata | null,
): boolean | null {
	if (subject === "file") {
		if (method === "inFolder") return literals.length === 1 && isPathWithinFolder(file.path, literals[0].text);
		if (method === "hasTag") return hasAnyTag(metadata, literals);
		return null;
	}
	const resolved = resolveSubject(subject, file, metadata);
	if (!resolved) return null;
	const { found, value } = resolved;
	switch (method) {
		case "isEmpty":
			return !found || isEmptyValue(value);
		case "contains":
			return found && valueMatches(value, literalRefs(literals), "contains");
		case "startsWith":
			return typeof value === "string" && literals.some(({ text }) => value.startsWith(text));
		case "endsWith":
			return typeof value === "string" && literals.some(({ text }) => value.endsWith(text));
		default:
			return null;
	}
}

function evaluateExpression(expression: string, file: TFile, metadata: CachedMetadata | null): boolean | null {
	const trimmed = expression.trim();
	if (trimmed.startsWith("!") && !trimmed.startsWith("!=")) {
		const inner = evaluateExpression(trimmed.slice(1), file, metadata);
		return inner === null ? null : !inner;
	}
	const call = CALL_PATTERN.exec(trimmed);
	if (call) {
		const literals = parseLiterals(call[3]);
		return literals ? evaluateCall(call[1].trim(), call[2], literals, file, metadata) : null;
	}
	const compare = COMPARE_PATTERN.exec(trimmed);
	if (!compare) return null;
	const subject = resolveSubject(compare[1].trim(), file, metadata);
	const literals = parseLiterals(compare[3]);
	if (!subject || literals?.length !== 1) return null;
	const equal = subject.found && valueMatches(subject.value, literalRefs(literals), "equals");
	return compare[2] === "==" ? equal : !equal;
}

function evaluateFilterNode(node: unknown, file: TFile, metadata: CachedMetadata | null): boolean | null {
	if (typeof node === "string") return evaluateExpression(node, file, metadata);
	if (typeof node !== "object" || node === null || Array.isArray(node)) return null;
	const record = node as Record<string, unknown>;
	const combinator = (["and", "or", "not"] as const).find((key) => Array.isArray(record[key]));
	if (!combinator) return null;
	const results = (record[combinator] as unknown[])
		.map((child) => evaluateFilterNode(child, file, metadata))
		.filter((result) => result !== null);
	if (results.length === 0) return null;
	if (combinator === "and") return results.every(Boolean);
	if (combinator === "or") return results.some(Boolean);
	return !results.some(Boolean);
}

/** Applies a `.base` file's top-level and first-view `filters`. Expressions it cannot read leave the result unchanged. */
export function filterFilesByBaseYaml(
	yamlContent: string,
	files: readonly TFile[],
	getMetadata: (file: TFile) => CachedMetadata | null,
): TFile[] {
	const parsed: unknown = parseYaml(yamlContent);
	const base = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
	const firstView: unknown = Array.isArray(base.views) ? base.views[0] : undefined;
	const viewFilters = typeof firstView === "object" && firstView !== null ? (firstView as Record<string, unknown>).filters : undefined;
	const roots = [base.filters, viewFilters].filter((node) => node !== undefined && node !== null);
	return files.filter((file) => {
		const metadata = getMetadata(file);
		return roots.every((node) => evaluateFilterNode(node, file, metadata) !== false);
	});
}

function findBaseFile(app: App, basePath: string): TFile | null {
	for (const path of [basePath, `${basePath}.base`]) {
		const file = app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) return file;
	}
	return null;
}

export async function evaluateBaseFilter(app: App, basePath: string, files: readonly TFile[]): Promise<TFile[]> {
	const baseFile = findBaseFile(app, basePath);
	if (!baseFile) return [];
	const content = await app.vault.cachedRead(baseFile);
	return filterFilesByBaseYaml(content, files, (file) => app.metadataCache.getFileCache(file));
}

export interface NoteQueryOptions {
	variables?: ReadonlyMap<string, unknown>;
	suggestFromProperty?: string;
	/** Content of the `.base` file named by `filters.basePath`, read by the caller. */
	baseContent?: string;
}

export interface NoteQueryResult {
	files: TFile[];
	suggestedPaths: Set<string>;
	unresolvedDeps: string[];
}

function interpolateList(
	values: readonly string[] | undefined,
	variables: ReadonlyMap<string, unknown>,
	missing: Set<string>,
	app: App,
): string[] | undefined {
	return values?.map((value) => {
		const result = interpolateFilterTemplateDetailed(value, variables, app);
		result.missingVars.forEach((name) => missing.add(name));
		return result.resolved;
	});
}

function suggestedFiles(app: App, property: string, candidates: readonly TFile[]): TFile[] {
	const candidatePaths = new Set(candidates.map((file) => file.path));
	const counts = new Map<string, { count: number; sourcePath: string }>();
	for (const source of app.vault.getMarkdownFiles()) {
		const { value } = readProperty(app.metadataCache.getFileCache(source)?.frontmatter, property);
		for (const item of Array.isArray(value) ? value : [value]) {
			if (typeof item !== "string" || !item.trim()) continue;
			const entry = counts.get(item.trim()) ?? { count: 0, sourcePath: source.path };
			entry.count++;
			counts.set(item.trim(), entry);
		}
	}
	const scores = new Map<TFile, number>();
	for (const [ref, { count, sourcePath }] of counts) {
		const file = resolveNoteByRef(app, ref, undefined, sourcePath);
		if (file && candidatePaths.has(file.path)) scores.set(file, (scores.get(file) ?? 0) + count);
	}
	return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([file]) => file);
}

export function queryNotes(app: App, filters: NoteFilterSpec | undefined, options: NoteQueryOptions = {}): NoteQueryResult {
	const variables = options.variables ?? new Map<string, unknown>();
	const spec = filters ?? {};
	const missing = new Set<string>();
	const fileFilter = {
		folders: interpolateList(spec.folders, variables, missing, app),
		tags: interpolateList(spec.tags, variables, missing, app),
		excludeFolders: interpolateList(spec.excludeFolders, variables, missing, app),
		excludeTags: interpolateList(spec.excludeTags, variables, missing, app),
		excludeFiles: interpolateList(spec.excludeFiles, variables, missing, app),
	};
	if (spec.basePath) interpolateList([spec.basePath], variables, missing, app);
	const clauses = (spec.properties ?? []).map((clause) => {
		const resolved = resolveClause(clause, variables, app);
		resolved.missing.forEach((name) => missing.add(name));
		return resolved.clause;
	});
	if (missing.size > 0) return { files: [], suggestedPaths: new Set(), unresolvedDeps: [...missing] };

	const getMetadata = (file: TFile) => app.metadataCache.getFileCache(file);
	let files = FieldSuggestionFileFilter.filterFiles(app.vault.getMarkdownFiles(), fileFilter, getMetadata);
	if (clauses.length > 0) {
		files = files.filter((file) => clauses.every((clause) => matchesResolvedClause(getMetadata(file)?.frontmatter, clause)));
	}
	if (spec.basePath && options.baseContent !== undefined) {
		files = filterFilesByBaseYaml(options.baseContent, files, getMetadata);
	}
	if (!options.suggestFromProperty) return { files, suggestedPaths: new Set(), unresolvedDeps: [] };

	const suggested = suggestedFiles(app, options.suggestFromProperty, files);
	const suggestedPaths = new Set(suggested.map((file) => file.path));
	return {
		files: [...suggested, ...files.filter((file) => !suggestedPaths.has(file.path))],
		suggestedPaths,
		unresolvedDeps: [],
	};
}
