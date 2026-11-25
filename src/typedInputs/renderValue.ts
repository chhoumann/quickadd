import { TFile, type App } from "obsidian";
import { isPathScope, type PromptScopeKind } from "../formatters/promptScope";
import { transformCase } from "../utils/caseTransform";
import { parseMultiValueFormat, renderExplicitMultiValue, type MultiValueFormat } from "../utils/multiValueFormat";
import { parentFolderPath } from "../utils/pathUtils";
import { findYamlFrontMatterRange, getYamlContextForMatch } from "../utils/yamlContext";
import { quoteYamlDouble } from "../utils/yamlScalarQuoting";
import {
	createTypedNoteFromFile,
	createTypedNoteList,
	extractWikilinkTarget,
	isWikilink,
	readProperty,
	resolveNoteByRef,
	stripWikilink,
} from "./typedValue";
import {
	isOutputPipe,
	isTypedNoteListValue,
	isTypedNoteValue,
	isValidInputName,
	type OutputPipe,
	type TypedNoteValue,
} from "./types";

export interface ParsedVariableExpression {
	root: string;
	path: string[];
	pipes: OutputPipe[];
	multiFormat?: MultiValueFormat;
}

export function parseVariableExpression(raw: string): ParsedVariableExpression | null {
	const [head, ...pipeParts] = raw.split("|");
	const [root, ...path] = head.split(".").map((segment) => segment.trim());
	if (!isValidInputName(root) || path.some((segment) => !segment)) return null;
	const expression: ParsedVariableExpression = { root, path, pipes: [] };
	for (const part of pipeParts.map((pipe) => pipe.trim())) {
		const lower = part.toLowerCase();
		if (lower.startsWith("format:")) {
			const format = parseMultiValueFormat(part.slice("format:".length), raw);
			if (!format) return null;
			expression.multiFormat = format;
		} else if (isOutputPipe(lower)) {
			expression.pipes.push(lower);
		} else {
			return null;
		}
	}
	return expression;
}

export const VARIABLE_TOKEN_PATTERN = /\{\{\s*([^{}\n\r]+?)\s*\}\}/g;

/** Parses the inside of a `{{...}}` token, accepting the `{{VALUE:name}}` spelling. */
export function parseVariableToken(body: string): ParsedVariableExpression | null {
	return parseVariableExpression(body.trim().replace(/^VALUE:/i, ""));
}

export function parseSoleVariableToken(template: string): ParsedVariableExpression | null {
	const sole = /^\{\{\s*([^{}\n\r]+?)\s*\}\}$/.exec(template.trim());
	return sole ? parseVariableToken(sole[1]) : null;
}

function noteSegment(note: TypedNoteValue, segment: string, hopsFurther: boolean, app?: App): unknown {
	switch (segment.toLowerCase()) {
		case "name":
		case "basename":
			return note.name;
		case "path":
			return note.path;
		case "folder":
		case "parent":
			return note.folder;
		case "link":
		case "wikilink":
			return note.wikilink;
	}
	const { value } = readProperty(note.properties, segment);
	return hopsFurther && app ? followLinks(app, value, note.path) : value;
}

function followLinks(app: App, value: unknown, sourcePath: string): unknown {
	const follow = (link: unknown) => {
		const file = typeof link === "string" && isWikilink(link) ? resolveNoteByRef(app, link, undefined, sourcePath) : null;
		return file ? createTypedNoteFromFile(app, file, sourcePath) : null;
	};
	if (Array.isArray(value)) return createTypedNoteList(value.map(follow).filter((note) => note !== null));
	return follow(value) ?? value;
}

function resolveEach(items: readonly unknown[], segments: readonly string[], app?: App): unknown[] {
	return items.flatMap((item) => {
		const resolved = resolvePropertyPath(item, segments, app);
		if (resolved === undefined || resolved === null) return [];
		return Array.isArray(resolved) ? resolved : [resolved];
	});
}

export function resolvePropertyPath(value: unknown, segments: readonly string[], app?: App): unknown {
	let current = value;
	for (let index = 0; index < segments.length; index++) {
		if (isTypedNoteListValue(current)) return resolveEach(current.items, segments.slice(index), app);
		if (Array.isArray(current)) return resolveEach(current, segments.slice(index), app);
		const hopsFurther = index < segments.length - 1;
		current = isTypedNoteValue(current)
			? noteSegment(current, segments[index], hopsFurther, app)
			: readProperty(typeof current === "object" ? (current as Record<string, unknown>) : null, segments[index]).value;
	}
	return current;
}

interface PipeContext {
	app?: App;
	sourcePath?: string | null;
}

/** A link written from `ctx.sourcePath`, so a relative link format points at the right note. */
function linkFrom(file: TFile, ctx: PipeContext & { app: App }): string {
	return ctx.app.fileManager.generateMarkdownLink(file, ctx.sourcePath ?? "");
}

function noteLink(note: TypedNoteValue, ctx: PipeContext): string {
	if (note.custom || !ctx.app || !ctx.sourcePath) return note.wikilink;
	const file = ctx.app.vault.getAbstractFileByPath(note.path);
	return file instanceof TFile ? linkFrom(file, { ...ctx, app: ctx.app }) : note.wikilink;
}

function textLink(text: string, ctx: PipeContext): string {
	const target = text.trim();
	if (!target || isWikilink(text)) return text;
	const file = ctx.app ? resolveNoteByRef(ctx.app, target, undefined, ctx.sourcePath ?? undefined) : null;
	return file && ctx.app ? linkFrom(file, { ...ctx, app: ctx.app }) : `[[${target}]]`;
}

function linkedPath(text: string, ctx: PipeContext): string {
	const target = extractWikilinkTarget(text) ?? text.trim();
	const file = ctx.app && target ? resolveNoteByRef(ctx.app, target, undefined, ctx.sourcePath ?? undefined) : null;
	return file?.path ?? target;
}

function applyTextPipe(text: string, pipe: OutputPipe, ctx: PipeContext): string {
	switch (pipe) {
		case "link":
			return textLink(text, ctx);
		case "text":
		case "unlink":
			return stripWikilink(text);
		case "path":
			return linkedPath(text, ctx);
		case "folder":
			return parentFolderPath(linkedPath(text, ctx));
		case "trim":
			return text.trim();
		default:
			return transformCase(stripWikilink(text), pipe);
	}
}

function applyPipe(value: unknown, pipe: OutputPipe, ctx: PipeContext): unknown {
	if (value === undefined || value === null) return value;
	if (isTypedNoteListValue(value)) return value.items.map((item) => applyPipe(item, pipe, ctx));
	if (Array.isArray(value)) return value.map((item) => applyPipe(item, pipe, ctx));
	if (isTypedNoteValue(value)) {
		if (pipe === "link") return noteLink(value, ctx);
		if (pipe === "path") return value.path;
		if (pipe === "folder") return value.folder;
		return applyTextPipe(value.name, pipe, ctx);
	}
	if (typeof value === "object") return value;
	return applyTextPipe(String(value), pipe, ctx);
}

export function applyOutputPipes(value: unknown, pipes: readonly OutputPipe[], ctx: PipeContext = {}): unknown {
	return pipes.reduce((current, pipe) => applyPipe(current, pipe, ctx), value);
}

export interface RenderContext {
	input: string;
	matchStart: number;
	matchEnd: number;
	scope: PromptScopeKind;
	isSoleCaptureTarget?: boolean;
	app?: App;
	sourcePath?: string | null;
}

export interface RenderedValue {
	text: string;
	consumeQuotes?: boolean;
	structuredValue?: unknown;
}

function scalarText(value: unknown): string {
	if (value === undefined || value === null) return "";
	return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function noteLinkTarget(note: TypedNoteValue): string {
	return extractWikilinkTarget(note.wikilink) ?? note.path.replace(/\.md$/i, "");
}

function propertyLink(note: TypedNoteValue): string {
	return isWikilink(note.wikilink) ? note.wikilink : `[[${noteLinkTarget(note)}]]`;
}

function listTexts(value: unknown, noteText: (note: TypedNoteValue) => string): string[] | null {
	const items = isTypedNoteListValue(value) ? value.items : Array.isArray(value) ? value : null;
	return items?.map((item) => (isTypedNoteValue(item) ? noteText(item) : scalarText(item))) ?? null;
}

function plainText(value: unknown): string {
	if (isTypedNoteValue(value)) return value.name;
	const items = listTexts(value, (note) => note.name);
	if (items) return items.map(stripWikilink).join(", ");
	return stripWikilink(scalarText(value));
}

function renderForPath(value: unknown, ctx: RenderContext): string {
	const text = isTypedNoteValue(value) && ctx.scope === "captureTarget" && ctx.isSoleCaptureTarget
		? value.path
		: plainText(value);
	return text.replace(/\[\[|\]\]/g, "");
}

function isInsideWikilink(ctx: RenderContext): boolean {
	const after = ctx.input.slice(ctx.matchEnd);
	return ctx.input.slice(ctx.matchStart - 2, ctx.matchStart) === "[[" && (after.startsWith("]]") || after.startsWith("|"));
}

function renderInsideWikilink(value: unknown): string {
	if (isTypedNoteValue(value)) return noteLinkTarget(value);
	const items = listTexts(value, noteLinkTarget) ?? [scalarText(value)];
	return items.map((item) => extractWikilinkTarget(item) ?? item).join("]], [[");
}

type YamlMatchContext = ReturnType<typeof getYamlContextForMatch>;

function isFlowListItem(ctx: RenderContext, yaml: YamlMatchContext): boolean {
	const before = ctx.input.slice(yaml.lineStart, ctx.matchStart).replace(/["']$/, "");
	const after = ctx.input.slice(ctx.matchEnd, yaml.lineEnd).replace(/^["']/, "");
	return before.includes("[") && /[[,]\s*$/.test(before) && /^\s*[,\]]/.test(after);
}

function escapeForAuthorQuote(text: string, quote: string): string {
	return quote === '"' ? quoteYamlDouble(text).slice(1, -1) : text.replace(/'/g, "''");
}

function renderForYaml(value: unknown, expr: ParsedVariableExpression, ctx: RenderContext, yaml: YamlMatchContext): RenderedValue {
	const flowItem = isFlowListItem(ctx, yaml);
	const soleValue = yaml.isKeyValuePosition || yaml.isListItemPosition || flowItem;
	const items = listTexts(value, propertyLink);
	if (items) {
		const structuredValue = items;
		if (items.length === 0) return { text: "", structuredValue };
		if (expr.multiFormat && expr.multiFormat !== "auto") {
			const text = renderExplicitMultiValue({ input: ctx.input, matchStart: ctx.matchStart, values: items, format: expr.multiFormat }) ?? "";
			return { text, structuredValue };
		}
		const quoted = items.map(quoteYamlDouble);
		if (yaml.isKeyValuePosition) {
			return { text: quoted.map((item) => `\n${yaml.baseIndent}  - ${item}`).join(""), consumeQuotes: yaml.isQuoted, structuredValue };
		}
		if (yaml.isListItemPosition) return { text: quoted.join(`\n${yaml.baseIndent}- `), consumeQuotes: yaml.isQuoted, structuredValue };
		if (flowItem) return { text: quoted.join(", "), consumeQuotes: yaml.isQuoted, structuredValue };
	}
	if (typeof value === "boolean" || typeof value === "number") {
		return { text: String(value), consumeQuotes: yaml.isQuoted && soleValue };
	}
	const text = isTypedNoteValue(value) ? propertyLink(value) : items ? items.join(", ") : scalarText(value);
	if (yaml.isQuoted) return { text: escapeForAuthorQuote(text, ctx.input[ctx.matchStart - 1]) };
	const needsQuotes = soleValue && (isTypedNoteValue(value) || /^\[\[.*\]\]$/.test(text));
	return { text: needsQuotes ? quoteYamlDouble(text) : text };
}

function renderForBody(value: unknown, expr: ParsedVariableExpression, ctx: RenderContext): RenderedValue {
	const items = listTexts(value, (note) => note.wikilink);
	if (items) {
		const explicit = expr.multiFormat && expr.multiFormat !== "auto"
			? renderExplicitMultiValue({ input: ctx.input, matchStart: ctx.matchStart, values: items, format: expr.multiFormat })
			: undefined;
		return { text: explicit ?? items.join(", "), structuredValue: items };
	}
	return { text: isTypedNoteValue(value) ? value.wikilink : scalarText(value) };
}

export function renderTypedValueForContext(value: unknown, expr: ParsedVariableExpression, ctx: RenderContext): RenderedValue {
	const resolved = applyOutputPipes(resolvePropertyPath(value, expr.path, ctx.app), expr.pipes, ctx);
	if (isPathScope(ctx.scope)) return { text: renderForPath(resolved, ctx) };
	if (isInsideWikilink(ctx)) return { text: renderInsideWikilink(resolved) };
	const yaml = getYamlContextForMatch(ctx.input, ctx.matchStart, ctx.matchEnd, findYamlFrontMatterRange(ctx.input));
	return yaml.isInYaml ? renderForYaml(resolved, expr, ctx, yaml) : renderForBody(resolved, expr, ctx);
}
