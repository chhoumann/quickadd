import type { App, TFile } from "obsidian";
import { resolveTemplateValue } from "./noteQuery";
import { VARIABLE_TOKEN_PATTERN, parseVariableToken } from "./renderValue";
import { coerceProvidedInputValue, createTypedNoteFromFile, createTypedNoteList, readProperty, resolveNoteByRef } from "./typedValue";
import { isTypedNoteListValue, isTypedNoteValue, type ChoiceInputDefinition, type TypedNoteValue } from "./types";

export function extractReferencedVariables(text: string): string[] {
	const roots = new Set<string>();
	for (const match of text.matchAll(VARIABLE_TOKEN_PATTERN)) {
		const expr = parseVariableToken(match[1]);
		if (expr) roots.add(expr.root);
	}
	return [...roots];
}

function dependencySources(def: ChoiceInputDefinition): string[] {
	const sources: string[] = [];
	if (def.default?.kind === "static") sources.push(def.default.value);
	if ((def.type === "note" || def.type === "option") && def.filters) {
		const { folders, tags, excludeFolders, excludeTags, excludeFiles, properties, basePath } = def.filters;
		sources.push(
			...(folders ?? []),
			...(tags ?? []),
			...(excludeFolders ?? []),
			...(excludeTags ?? []),
			...(excludeFiles ?? []),
			...(properties ?? []).map((clause) => clause.value ?? ""),
			basePath ?? "",
		);
	}
	return sources;
}

export function getInputDependencies(def: ChoiceInputDefinition, declaredNames: ReadonlySet<string>): string[] {
	const names = new Set(dependencySources(def).flatMap(extractReferencedVariables));
	return [...names].filter((name) => name !== def.name && declaredNames.has(name));
}

export interface DependencyGraphAnalysis {
	order: string[];
	dependents: Map<string, string[]>;
	dependencies: Map<string, string[]>;
	cycles: string[][];
}

function stronglyConnectedComponents(names: readonly string[], dependencies: ReadonlyMap<string, string[]>): string[][] {
	const index = new Map<string, number>();
	const lowLink = new Map<string, number>();
	const stack: string[] = [];
	const onStack = new Set<string>();
	const components: string[][] = [];
	const visit = (name: string) => {
		index.set(name, index.size);
		lowLink.set(name, index.get(name) ?? 0);
		stack.push(name);
		onStack.add(name);
		for (const dependency of dependencies.get(name) ?? []) {
			if (!index.has(dependency)) {
				visit(dependency);
				lowLink.set(name, Math.min(lowLink.get(name) ?? 0, lowLink.get(dependency) ?? 0));
			} else if (onStack.has(dependency)) {
				lowLink.set(name, Math.min(lowLink.get(name) ?? 0, index.get(dependency) ?? 0));
			}
		}
		if (lowLink.get(name) !== index.get(name)) return;
		const component: string[] = [];
		let member: string | undefined;
		do {
			member = stack.pop();
			if (member === undefined) break;
			onStack.delete(member);
			component.push(member);
		} while (member !== name);
		components.push(component);
	};
	for (const name of names) if (!index.has(name)) visit(name);
	return components;
}

export function analyzeInputDependencies(inputs: readonly ChoiceInputDefinition[]): DependencyGraphAnalysis {
	const names = inputs.map((input) => input.name);
	const declared = new Set(names);
	const position = new Map(names.map((name, i) => [name, i]));
	const byDeclaration = (a: string, b: string) => (position.get(a) ?? 0) - (position.get(b) ?? 0);
	const dependencies = new Map(inputs.map((input) => [input.name, getInputDependencies(input, declared)]));
	const dependents = new Map<string, string[]>(names.map((name) => [name, []]));
	for (const name of names) {
		for (const dependency of dependencies.get(name) ?? []) dependents.get(dependency)?.push(name);
	}

	const remaining = new Map(names.map((name) => [name, dependencies.get(name)?.length ?? 0]));
	const order: string[] = [];
	let ready = names.filter((name) => remaining.get(name) === 0);
	while (ready.length > 0) {
		const [next, ...rest] = ready;
		remaining.delete(next);
		order.push(next);
		const unlocked = (dependents.get(next) ?? []).filter((dependent) => {
			const left = (remaining.get(dependent) ?? 0) - 1;
			remaining.set(dependent, left);
			return left === 0;
		});
		ready = [...rest, ...unlocked].sort(byDeclaration);
	}
	const blocked = names.filter((name) => remaining.has(name));
	order.push(...blocked);

	const cycles = stronglyConnectedComponents(blocked, dependencies)
		.filter((component) => component.length > 1)
		.map((component) => component.sort(byDeclaration));
	return { order, dependents, dependencies, cycles };
}

export function getTransitiveDependents(analysis: DependencyGraphAnalysis, changedName: string): string[] {
	const seen = new Set<string>([changedName]);
	const queue = [changedName];
	while (queue.length > 0) {
		for (const dependent of analysis.dependents.get(queue.shift() ?? "") ?? []) {
			if (seen.has(dependent)) continue;
			seen.add(dependent);
			queue.push(dependent);
		}
	}
	seen.delete(changedName);
	return analysis.order.filter((name) => seen.has(name));
}

export interface SmartDefaultOptions {
	activeFile: TFile | null;
	variables: ReadonlyMap<string, unknown>;
	candidateFiles?: readonly TFile[];
}

function isCandidate(file: TFile, candidateFiles: readonly TFile[] | undefined): boolean {
	return !candidateFiles || candidateFiles.some((candidate) => candidate.path === file.path);
}

function notesFromProperty(app: App, value: unknown, activeFile: TFile, candidateFiles: readonly TFile[] | undefined): TypedNoteValue[] {
	return (Array.isArray(value) ? value : [value])
		.filter((item): item is string => typeof item === "string" && item.trim() !== "")
		.map((ref) => resolveNoteByRef(app, ref, candidateFiles, activeFile.path))
		.filter((file): file is TFile => file !== null && isCandidate(file, candidateFiles))
		.map((file) => createTypedNoteFromFile(app, file, activeFile.path));
}

function activeNoteDefault(
	app: App,
	def: ChoiceInputDefinition,
	property: string,
	activeFile: TFile,
	candidateFiles: readonly TFile[] | undefined,
): unknown {
	if (def.type === "note") {
		const notes = isCandidate(activeFile, candidateFiles)
			? [createTypedNoteFromFile(app, activeFile, activeFile.path)]
			: notesFromProperty(app, activePropertyValue(app, activeFile, property), activeFile, candidateFiles);
		if (notes.length === 0) return undefined;
		return def.multi ? createTypedNoteList(notes) : notes[0];
	}
	return propertyDefault(app, def, activePropertyValue(app, activeFile, property), candidateFiles);
}

function activePropertyValue(app: App, activeFile: TFile, property: string): unknown {
	return readProperty(app.metadataCache.getFileCache(activeFile)?.frontmatter, property).value;
}

function isMulti(def: ChoiceInputDefinition): boolean {
	return (def.type === "note" || def.type === "option") && def.multi === true;
}

function propertyDefault(app: App, def: ChoiceInputDefinition, value: unknown, candidateFiles: readonly TFile[] | undefined): unknown {
	if (value === undefined || value === null || value === "") return undefined;
	const single = Array.isArray(value) && !isMulti(def) ? value[0] : value;
	return single === undefined ? undefined : coerceProvidedInputValue(app, def, single, candidateFiles);
}

export function resolveSmartDefault(app: App, def: ChoiceInputDefinition, options: SmartDefaultOptions): unknown {
	const config = def.default;
	if (!config || config.kind === "none") return undefined;
	if (config.kind === "static") {
		const { value, missing } = resolveTemplateValue(config.value, options.variables, app);
		return missing.length > 0 ? undefined : coerceProvidedInputValue(app, def, value, options.candidateFiles);
	}
	const { activeFile, candidateFiles } = options;
	if (!activeFile) return undefined;
	if (config.kind === "active-note") {
		return activeNoteDefault(app, def, config.fallbackProperty || def.name, activeFile, candidateFiles);
	}
	return propertyDefault(app, def, activePropertyValue(app, activeFile, config.property), candidateFiles);
}

export function pruneInvalidSelection(
	currentValue: unknown,
	def: ChoiceInputDefinition,
	validValues: ReadonlySet<string>,
): { value: unknown; changed: boolean } {
	const unchanged = { value: currentValue, changed: false };
	if (def.type === "note") {
		const keep = (note: TypedNoteValue) => validValues.has(note.path) || (note.custom === true && def.allowCustom === true);
		if (isTypedNoteValue(currentValue)) return keep(currentValue) ? unchanged : { value: undefined, changed: true };
		if (isTypedNoteListValue(currentValue)) {
			const items = currentValue.items.filter(keep);
			return items.length === currentValue.items.length ? unchanged : { value: createTypedNoteList(items), changed: true };
		}
		return unchanged;
	}
	if (def.type !== "option" || def.allowCustom) return unchanged;
	if (typeof currentValue === "string") {
		return currentValue === "" || validValues.has(currentValue) ? unchanged : { value: undefined, changed: true };
	}
	if (Array.isArray(currentValue)) {
		const items = currentValue.filter((item) => typeof item === "string" && validValues.has(item));
		return items.length === currentValue.length ? unchanged : { value: items, changed: true };
	}
	return unchanged;
}
