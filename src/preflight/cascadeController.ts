import type { App, TFile } from "obsidian";
import {
	analyzeInputDependencies,
	getTransitiveDependents,
	pruneInvalidSelection,
	type DependencyGraphAnalysis,
} from "src/typedInputs/dependencyGraph";
import { isEmptyValue } from "src/typedInputs/propertyMatch";
import { coerceProvidedInputValue } from "src/typedInputs/typedValue";
import type { ChoiceInputDefinition } from "src/typedInputs/types";
import { resolveExistingVariableKey } from "src/utils/valueSyntax";
import type { DynamicFieldOptionsUpdate } from "./fieldRequirements";
import { encodeWidgetValues, inputLabel, resolveInputChoices, type TypedInputChoices } from "./typedInputRequirements";

export interface CascadeFieldUpdate extends DynamicFieldOptionsUpdate {
	id: string;
}

export interface CascadeControllerOptions {
	/** The run's variables, including inputs a caller answered before the form. */
	initialVariables: ReadonlyMap<string, unknown>;
	activeFile: TFile | null;
	baseContents?: ReadonlyMap<string, string>;
}

/**
 * The typed answers of an open one-page form. Each answer re-queries the inputs
 * that read it, in dependency order, and drops picks their new options no
 * longer hold, so a form never submits a character from the wrong book.
 */
export class TypedInputCascadeController {
	private readonly byName: Map<string, ChoiceInputDefinition>;
	private readonly analysis: DependencyGraphAnalysis;
	private readonly currentValues: Map<string, unknown>;

	constructor(
		private readonly app: App,
		inputs: readonly ChoiceInputDefinition[],
		private readonly options: CascadeControllerOptions,
	) {
		this.byName = new Map(inputs.map((def) => [def.name, def]));
		this.analysis = analyzeInputDependencies(inputs);
		this.currentValues = new Map(options.initialVariables);
	}

	/** Takes a field's answer as its widget holds it and returns the dependents' new options. */
	setRawValue(name: string, rawValue: unknown): CascadeFieldUpdate[] {
		const def = this.byName.get(name);
		if (!def) return [];
		const value = isEmptyValue(rawValue)
			? undefined
			: coerceProvidedInputValue(this.app, def, rawValue, this.choicesFor(def)?.candidateFiles, this.options.activeFile?.path);
		this.write(def.name, value);
		return getTransitiveDependents(this.analysis, def.name).flatMap((dependent) => this.refresh(dependent));
	}

	getTypedVariables(): Map<string, unknown> {
		return new Map(this.currentValues);
	}

	private refresh(name: string): CascadeFieldUpdate[] {
		const def = this.byName.get(name);
		const choices = def && this.choicesFor(def);
		if (!def || !choices) return [];
		const pruned = pruneInvalidSelection(this.read(def.name), def, choices.validValues);
		if (pruned.changed) this.write(def.name, pruned.value);
		return [{
			id: def.name,
			options: choices.options,
			displayOptions: choices.displayOptions,
			...(choices.optionAliases ? { optionAliases: choices.optionAliases } : {}),
			hint: choices.hint,
			...(choices.gatedPlaceholder ? { gatedPlaceholder: choices.gatedPlaceholder } : {}),
			selectedValues: encodeWidgetValues(pruned.value),
			selectionChanged: pruned.changed,
		}];
	}

	private choicesFor(def: ChoiceInputDefinition): TypedInputChoices | null {
		return resolveInputChoices(this.app, def, this.currentValues, this.options.baseContents, (name) => {
			const dependency = this.byName.get(name);
			return dependency ? inputLabel(dependency) : name;
		});
	}

	private read(name: string): unknown {
		const key = resolveExistingVariableKey(this.currentValues, name);
		return key === null ? undefined : this.currentValues.get(key);
	}

	private write(name: string, value: unknown): void {
		const key = resolveExistingVariableKey(this.currentValues, name);
		if (key !== null) this.currentValues.delete(key);
		if (!isEmptyValue(value)) this.currentValues.set(name, value);
	}
}
