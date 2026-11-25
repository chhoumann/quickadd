import { extractWikilinkTarget, readProperty } from "./typedValue";
import {
	isTypedNoteListValue,
	isTypedNoteValue,
	type PropertyFilterClause,
	type PropertyFilterOperator,
} from "./types";

export function isEmptyValue(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value === "string") return value.trim() === "";
	if (Array.isArray(value)) return value.length === 0;
	return isTypedNoteListValue(value) && value.items.length === 0;
}

export interface Ref {
	key: string;
	isLink: boolean;
}

export function normalizeRefKey(text: string): string {
	return text.trim().toLowerCase().replace(/\.md$/, "");
}

export function toRefs(value: unknown): Ref[] {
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

export function valueMatches(raw: unknown, needles: readonly Ref[], mode: MatchMode): boolean {
	const found = toRefs(raw);
	if (found.some((ref) => needles.some((needle) => sameRef(ref, needle)))) return true;
	if (mode === "equals" || Array.isArray(raw) || typeof raw !== "string") return false;
	const haystack = raw.toLowerCase();
	return needles.some((needle) => haystack.includes(needle.isLink ? lastSegment(needle.key) : needle.key));
}

/** A clause whose value is resolved; `needles: null` asks only whether the property is there. */
export interface ResolvedClause {
	property: string;
	operator: PropertyFilterOperator;
	needles: Ref[] | null;
}

export function matchesResolvedClause(frontmatter: Record<string, unknown> | undefined, clause: ResolvedClause): boolean {
	const { found, value } = readProperty(frontmatter, clause.property);
	const presence = clause.operator === "exists" || clause.operator === "notExists" || clause.needles === null;
	const positive = presence
		? found
		: found && valueMatches(value, clause.needles ?? [], clause.operator === "contains" ? "contains" : "equals");
	return clause.operator === "notEquals" || clause.operator === "notExists" ? !positive : positive;
}

/** A clause written inline in a token, whose value is literal text. */
export function matchesLiteralPropertyClause(
	frontmatter: Record<string, unknown> | undefined,
	clause: PropertyFilterClause,
): boolean {
	const value = clause.value?.trim() ?? "";
	return matchesResolvedClause(frontmatter, {
		property: clause.property,
		operator: clause.operator,
		needles: value ? toRefs(value) : null,
	});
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
