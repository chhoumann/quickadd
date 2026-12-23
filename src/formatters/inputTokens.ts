import {
	DATE_VARIABLE_REGEX,
	FIELD_VAR_REGEX_WITH_FILTERS,
	FIELD_VARIABLE_PREFIX,
	FILE_REGEX,
	MATH_VALUE_REGEX,
	NAME_VALUE_REGEX,
	VARIABLE_REGEX,
} from "../constants";
import { defaultDateVariableFormat } from "../utils/dateTokenCodec";
import { FieldSuggestionParser } from "../utils/FieldSuggestionParser";
import { type ParsedFileToken, parseFileToken } from "../utils/fileSyntax";
import {
	type IsOpen,
	type ParsedValueToken,
	parseValueToken,
	resolveExistingVariableKey,
} from "../utils/valueSyntax";
import { type ParsedVDateOptions, parseVDateOptions } from "../utils/vdateSyntax";
import { SILENT_WARN, type WarnSink } from "../utils/warnSink";
import { tokensIn } from "./helpers/tokenScan";

interface Placeholder {
	/** The placeholder as written. */
	raw: string;
	/** The variable its answer is stored under. */
	key: string;
}

/** `{{VALUE}}` and `{{NAME}}`, with or without options. */
interface AnonymousValueToken extends Placeholder {
	kind: "value";
}

/** `{{VDATE:<name>,<format>|...}}` */
export interface DateToken extends Placeholder, ParsedVDateOptions {
	kind: "date";
	dateFormat: string;
	/** The format is the default one, because the placeholder names none. */
	usesDefaultFormat: boolean;
}

/** `{{VALUE:<name>|...}}` and `{{VALUE:<a>,<b>|...}}` */
export interface VariableToken extends Placeholder {
	kind: "variable";
	parsed: ParsedValueToken;
}

/** `{{FIELD:<property>|...}}` */
export interface FieldToken extends Placeholder {
	kind: "field";
	/** Everything after `FIELD:`, which the pickers parse for themselves. */
	specifier: string;
	parsed: ReturnType<typeof FieldSuggestionParser.parse>;
}

/** `{{FILE:<folder>|...}}` */
export interface FileToken extends Placeholder {
	kind: "file";
	parsed: ParsedFileToken;
}

/** `{{MVALUE}}` */
interface MathToken extends Placeholder {
	kind: "math";
}

/** A placeholder whose answer is stored in the run's variables, so a later one can reuse it. */
export type StoredInputToken = DateToken | VariableToken | FieldToken | FileToken;

/**
 * A placeholder that asks for something. The run, its previews and the one-page
 * form all find and read placeholders here, so they cannot disagree about which
 * ones there are or what they ask.
 */
export type InputToken = AnonymousValueToken | StoredInputToken | MathToken;
export type InputTokenOf<Kind extends InputToken["kind"]> = Extract<InputToken, { kind: Kind }>;

const PATTERNS: Record<InputToken["kind"], RegExp> = {
	value: NAME_VALUE_REGEX,
	date: DATE_VARIABLE_REGEX,
	variable: VARIABLE_REGEX,
	field: FIELD_VAR_REGEX_WITH_FILTERS,
	file: FILE_REGEX,
	math: MATH_VALUE_REGEX,
};

type Readers = {
	[Kind in InputToken["kind"]]: (match: RegExpExecArray, warn: WarnSink, isOpen?: IsOpen) => InputTokenOf<Kind> | null;
};

const READERS: Readers = {
	value: ([raw]) => ({ kind: "value", raw, key: "value" }),
	math: ([raw]) => ({ kind: "math", raw, key: "mvalue" }),
	date: ([raw, name, format, options]) => {
		const key = name?.trim();
		// Incomplete, as in {{VDATE:}} or {{VDATE:,YYYY}}.
		if (!key) return null;
		const parsed = parseVDateOptions(options);
		const ownFormat = format?.trim();
		return {
			kind: "date",
			raw,
			key,
			...parsed,
			dateFormat: ownFormat || defaultDateVariableFormat(parsed.withTime),
			usesDefaultFormat: !ownFormat,
		};
	},
	variable: ([raw, inner], warn, isOpen) => {
		const parsed = inner ? parseValueToken(inner, { warn, isOpen }) : null;
		return parsed && { kind: "variable", raw, key: parsed.variableKey, parsed };
	},
	field: ([raw, property, filters], warn) => {
		const specifier = property + (filters ?? "");
		if (!specifier) return null;
		const parsed = FieldSuggestionParser.parse(specifier, { warn });
		return {
			kind: "field",
			raw,
			// `|name:` shares a run variable. Without it the prefix keeps the answer apart from a {{VALUE}} of that name.
			key: parsed.name ?? `${FIELD_VARIABLE_PREFIX}${specifier}`,
			specifier,
			parsed,
		};
	},
	file: ([raw, inner], warn) => {
		const parsed = parseFileToken(inner ?? "", { warn });
		return parsed && { kind: "file", raw, key: parsed.variableKey, parsed };
	},
};

export function inputTokenPattern(kind: InputToken["kind"]): RegExp {
	return PATTERNS[kind];
}

/** The placeholder a match of its pattern holds, or null when it is incomplete and stays as written. */
export function readInputToken<Kind extends InputToken["kind"]>(
	kind: Kind,
	match: RegExpExecArray,
	warn: WarnSink,
	isOpen?: IsOpen,
): InputTokenOf<Kind> | null {
	return READERS[kind](match, warn, isOpen);
}

/** Every complete placeholder of one kind, left to right. Silent, since filling them reports their mistakes. */
export function inputTokensIn<Kind extends InputToken["kind"]>(input: string, kind: Kind, isOpen?: IsOpen): InputTokenOf<Kind>[] {
	return tokensIn(input, PATTERNS[kind])
		.map((match) => readInputToken(kind, match, SILENT_WARN, isOpen))
		.filter((token) => token !== null);
}

/** Whether the run uses `answer` for `{{MVALUE}}`. It asks for an expression when this one is blank. */
export function isMathAnswer(answer: unknown): answer is string {
	return typeof answer === "string" && answer.trim() !== "";
}

/** Whether `answers` holds one under `key` that the run uses instead of asking. An empty text is one, except for a math expression. */
export function hasAnswer(answers: ReadonlyMap<string, unknown>, key: string): boolean {
	const answer = answers.get(key);
	return key === "mvalue" ? isMathAnswer(answer) : answer != null;
}

/**
 * The key of the answer a placeholder reuses, or undefined when it has to ask.
 * A `{{VALUE:<name>}}` and a FIELD's `|name:` find a name in any case. A VDATE
 * and an unnamed picker find only their own key.
 */
export function reusedAnswerKey(
	token: InputToken,
	answers: Map<string, unknown>,
): string | undefined {
	const sharesName = token.kind === "variable" || (token.kind === "field" && token.parsed.name !== undefined);
	if (sharesName) return resolveExistingVariableKey(answers, token.key) ?? undefined;
	return answers.get(token.key) === undefined ? undefined : token.key;
}
