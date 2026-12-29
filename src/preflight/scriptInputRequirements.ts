import type { FieldType, FieldRequirement } from "./fieldRequirements";
import type { NumericInputConfig, ParsedOptions, SliderConfig } from "src/utils/valueSyntaxTypes";
import type { InputPromptPreview, InputPromptSuggest } from "src/types/inputPrompt";
import { resolveNumericInput } from "src/utils/valueNumeric";
import { SILENT_WARN } from "src/utils/warnSink";
import { hasNonStringOptions } from "src/api/requestInputOptions";
import type { App } from "obsidian";
import type { IUserScript } from "src/types/macros/commands";
import { log } from "src/logger/logManager";
import { getUserScriptPreloadKey, isUserScriptLoadError, loadUserScript, type LoadedUserScript } from "src/utils/userScript";

/** The inputs a user script declares in `quickadd.inputs`, without those that cannot be read. */
export async function collectUserScriptInputs(
	app: App,
	command: IUserScript,
	preloaded?: Map<string, LoadedUserScript>,
): Promise<FieldRequirement[]> {
	const skip = (error: unknown): [] => {
		const problem = `could not inspect user script '${command.path ?? command.id}': ${error instanceof Error ? error.message : String(error)}`;
		if (isUserScriptLoadError(error)) log.logMessage(`QuickAdd preflight ${problem}`);
		else log.logWarning(`Preflight ${problem}`);
		return [];
	};
	try {
		const loaded = await loadOnce(app, command, preloaded);
		return getQuickAddScriptInputs(loaded?.script).flatMap((input) => {
			try {
				return toFieldRequirement(input) ?? [];
			} catch (error) {
				return skip(error);
			}
		});
	} catch (error) {
		return skip(error);
	}
}

/**
 * Reuses an already-loaded module and keeps what it loads, so the engine does
 * not run the module body again. The key is member-aware because the cached
 * `script` is the drilled export.
 */
async function loadOnce(
	app: App,
	command: IUserScript,
	preloaded?: Map<string, LoadedUserScript>,
): Promise<LoadedUserScript | undefined> {
	const key = getUserScriptPreloadKey(command);
	const known = key === undefined ? undefined : preloaded?.get(key);
	if (known !== undefined) return known;
	const loaded = await loadUserScript(command, app, { reportLoadErrors: false });
	if (key !== undefined && loaded !== undefined) preloaded?.set(key, loaded);
	return loaded;
}

const VALID_FIELD_TYPES: FieldType[] = [
	"text",
	"number",
	"textarea",
	"dropdown",
	"slider",
	"date",
	"field-suggest",
	"file-picker",
	"suggester",
];

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const flag = (value: unknown) => (typeof value === "boolean" ? value : undefined);

function toFieldRequirement(input: unknown): FieldRequirement | null {
	if (!input || typeof input !== "object") return null;
	const value = input as Record<string, unknown>;
	const id = text(value.id);
	const type = VALID_FIELD_TYPES.find((valid) => valid === value.type);
	if (id === undefined || !type) return null;

	const sliderConfig = parseSliderConfig(value.sliderConfig);
	return {
		id,
		label: text(value.label) ?? id,
		type: type === "slider" && !sliderConfig ? "number" : type,
		placeholder: text(value.placeholder),
		defaultValue: text(value.defaultValue),
		defaultValues: Array.isArray(value.defaultValue)
			? value.defaultValue.filter((entry): entry is string => typeof entry === "string")
			: undefined,
		numericConfig: sliderConfig ?? parseNumericConfig(value.numericConfig),
		sliderConfig,
		suggesterConfig: parseSuggesterConfig(value.suggesterConfig),
		...parseOptions(value),
		dateFormat: text(value.dateFormat),
		description: text(value.description),
		optional: flag(value.optional),
		suggest: typeof value.suggest === "function" ? (value.suggest as InputPromptSuggest) : undefined,
		builtinSuggestions: flag(value.builtinSuggestions),
		preview: typeof value.preview === "function" ? (value.preview as InputPromptPreview) : undefined,
		source: "script",
	};
}

/** The form shows text. An input whose options are anything else is asked by the script's own prompt. */
function parseOptions(value: Record<string, unknown>): Partial<FieldRequirement> {
	const options = Array.isArray(value.options) ? (value.options as unknown[]) : undefined;
	if (hasNonStringOptions(options)) return { runtimeOnly: true };
	const strings = options as string[] | undefined;
	const renderItem = (value.suggesterConfig as { renderItem?: unknown } | undefined)?.renderItem;
	return {
		options: strings,
		displayOptions: strings && parseDisplayOptions(value.displayOptions, strings),
		renderOption: typeof renderItem === "function"
			? (option, el) => (renderItem as (value: string, el: HTMLElement) => void)(option, el)
			: undefined,
	};
}

/**
 * A script's numeric settings as the raw options a {{VALUE}} token carries, so
 * both are validated by one rule. A value that is not a number is not a valid
 * one, except a missing slider step, which defaults to 1.
 */
function numericOptions(value: unknown): ParsedOptions {
	const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
	const asRaw = (entry: unknown) => typeof entry === "number" ? String(entry) : undefined;
	return {
		defaultValue: "",
		allowCustomInput: false,
		usesOptions: false,
		minRaw: asRaw(raw.min),
		maxRaw: asRaw(raw.max),
		stepRaw: raw.step === undefined ? undefined : asRaw(raw.step) ?? "",
	};
}

function parseDisplayOptions(value: unknown, options: string[]): string[] | undefined {
	if (typeof value === "function") {
		return options.map((option, index) => String(value(option, index, options)));
	}
	return Array.isArray(value)
		? options.map((option, index) => (typeof value[index] === "string" ? value[index] : option))
		: undefined;
}

function parseSuggesterConfig(value: unknown): FieldRequirement["suggesterConfig"] {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	return {
		allowCustomInput: flag(raw.allowCustomInput),
		caseSensitive: flag(raw.caseSensitive),
		multiSelect: flag(raw.multiSelect),
		returnArray: flag(raw.returnArray),
		separator: text(raw.separator),
	};
}

function parseNumericConfig(value: unknown): NumericInputConfig | undefined {
	return resolveNumericInput(numericOptions(value), "", "number", SILENT_WARN).numericConfig;
}

function parseSliderConfig(value: unknown): SliderConfig | undefined {
	return resolveNumericInput(numericOptions(value), "", "slider", SILENT_WARN).sliderConfig;
}

function getQuickAddScriptInputs(value: unknown): unknown[] {
	if (!value || (typeof value !== "object" && typeof value !== "function")) return [];
	const quickadd = (value as { quickadd?: unknown }).quickadd;
	if (!quickadd || typeof quickadd !== "object") return [];
	const inputs = (quickadd as { inputs?: unknown }).inputs;
	return Array.isArray(inputs) ? inputs : [];
}
