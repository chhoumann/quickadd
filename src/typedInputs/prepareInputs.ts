import type { App, TFile } from "obsidian";
import { rememberDateVariableFormat } from "../formatters/helpers/dateTokens";
import { defaultDateVariableFormat } from "../utils/dateTokenCodec";
import { resolveExistingVariableKey } from "../utils/valueSyntax";
import { analyzeInputDependencies } from "./dependencyGraph";
import { queryNotes } from "./noteQuery";
import { coerceProvidedInputValue } from "./typedValue";
import { parseChoiceInputs } from "./types";

/** The names a choice's stored inputs declare, as the run reads them. */
export function declaredInputNames(rawInputs: unknown): string[] {
	return parseChoiceInputs(rawInputs).map((input) => input.name);
}

/**
 * Gives each declared input that already has a value (from the API, a URI, the
 * CLI or an earlier macro step) its typed shape, so `{{work.folder}}` reads a
 * note's folder when the caller passed only `work=Dune`. Inputs coerce in
 * dependency order, so a filter that names another input sees its typed value.
 */
export function prepareDeclaredInputs(
	app: App,
	rawInputs: unknown,
	variables: Map<string, unknown>,
	activeFile: TFile | null,
): void {
	const inputs = parseChoiceInputs(rawInputs);
	const byName = new Map(inputs.map((input) => [input.name, input]));
	for (const name of analyzeInputDependencies(inputs).order) {
		const def = byName.get(name);
		const key = def && resolveExistingVariableKey(variables, def.name);
		if (!def || !key) continue;
		const candidates = def.type === "note" ? queryNotes(app, def.filters, { variables }).files : undefined;
		const value = coerceProvidedInputValue(app, def, variables.get(key), candidates, activeFile?.path);
		variables.delete(key);
		variables.set(def.name, value);
		if (def.type === "date") {
			rememberDateVariableFormat(variables, def.name, def.dateFormat ?? defaultDateVariableFormat(def.withTime ?? false));
		}
	}
}
