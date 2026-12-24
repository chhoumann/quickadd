import { DATE_REGEX, DATE_REGEX_FORMATTED, TIME_REGEX, TIME_REGEX_FORMATTED, NUMBER_REGEX } from "../../constants";
import { getDate } from "../../utils/dates";
import type { RunClocks } from "../../types/dateOrigin";
import type { IDateParser } from "../../parsers/IDateParser";
import type { DateToken } from "../inputTokens";
import type { PromptContext } from "../tokenPipeline";
import { settingsStore } from "../../settingsStore";
import { normalizeDateInput } from "../../utils/dateAliases";
import { applyDateSnap, type DateSnap, parseDateTokenOptions } from "../../utils/dateModifiers";
import { formatUnknownValue } from "../../utils/conditionalHelpers";
import { decodeDateToken, encodeDateToken, isDateToken } from "../../utils/dateTokenCodec";
import { uniqueKeyIgnoringCase } from "../../utils/uniqueKeyIgnoringCase";
import { everyToken } from "./tokenScan";

type ApplyCase = (value: string, style: string | undefined, token: string) => string;
interface DateTokenContext {
	clocks: () => RunClocks | undefined;
	applyCase: ApplyCase;
}
type DateVariableFormats = Map<string, { answer: unknown; dateFormat: string }>;

// The {{VDATE}} format a {{VALUE:<name>}} reuse prints the stored @date:ISO in:
// the first VDATE that rendered the answer. Run-scoped like the answer itself,
// so it is keyed by the run's variables map, which included templates and
// macro steps share. Code that clears or restores a variables map for reuse
// must carry these along (quickAddApi.ts, a script's params.variables in engine/scriptParameters.ts).
const dateVariableFormats = new WeakMap<Map<string, unknown>, DateVariableFormats>();

/** `freshAnswer`: this VDATE just produced the answer, so its format wins. */
export function rememberDateVariableFormat(
	variables: Map<string, unknown>,
	name: string,
	dateFormat: string,
	freshAnswer = false,
): void {
	let formats = dateVariableFormats.get(variables);
	if (!formats) {
		formats = new Map();
		dateVariableFormats.set(variables, formats);
	}
	const answer = variables.get(name);
	const remembered = formats.get(name);
	// A different answer (a later prompt or script) never inherits the format.
	// The previews remember an unanswered date too, so a reuse shows its format.
	if (freshAnswer || !remembered || remembered.answer !== answer) {
		formats.set(name, { answer, dateFormat });
	}
}

export function getDateVariableFormat(
	variables: Map<string, unknown>,
	name: string,
): string | undefined {
	const entry = dateVariableFormats.get(variables)?.get(name);
	return entry && entry.answer === variables.get(name) ? entry.dateFormat : undefined;
}

/**
 * Exact name first, then one case-insensitive match, as the run resolves a
 * named {{VALUE}} (two matches are ambiguous there, so they are here too).
 */
export function findDateVariableFormat(
	variables: Map<string, unknown>,
	name: string,
): string | undefined {
	const key = uniqueKeyIgnoringCase(dateVariableFormats.get(variables)?.keys() ?? [], name);
	return key === undefined ? undefined : getDateVariableFormat(variables, key);
}

export function snapshotDateVariableFormats(
	variables: Map<string, unknown>,
): DateVariableFormats {
	return new Map(dateVariableFormats.get(variables));
}

export function restoreDateVariableFormats(
	variables: Map<string, unknown>,
	snapshot: DateVariableFormats,
): void {
	dateVariableFormats.set(variables, new Map(snapshot));
}

export function renderStoredDateVariable(
	stored: unknown,
	dateFormat: string,
	snap: DateSnap | undefined,
	dateParser: IDateParser | undefined,
): { text: string; normalized?: string } | null {
	if (stored === undefined) return null;

	let value = stored;
	let normalized: string | undefined;

	// A VDATE variable pre-seeded as a plain string (via the JS API, a URI
	// parameter, or a `quickadd:run value-x=` flag) is coerced into the internal
	// @date:ISO form so formatting works. Only when it parses: an unparseable
	// string keeps the verbatim branch below, for back-compat.
	if (typeof value === "string" && value && !isDateToken(value)) {
		const parsed = dateParser?.parseDate(
			normalizeDateInput(value, settingsStore.getState().dateAliases),
		);
		if (parsed) value = normalized = encodeDateToken(parsed.moment.toISOString());
	} else if (value instanceof Date && !Number.isNaN(value.getTime())) {
		// Some callers pass actual Date objects through the JS API.
		value = normalized = encodeDateToken(value.toISOString());
	}

	const isoString = decodeDateToken(value);
	if (isoString !== null) {
		const moment = dateParser && window.moment ? window.moment(isoString) : undefined;
		// Snap is per occurrence: the stored @date:ISO stays raw, so
		// {{VDATE:d,F1|startof:week}} and {{VDATE:d,F2}} share one picked date
		// but only one snaps. A fresh moment per call prevents leaks.
		const text = moment?.isValid() ? applyDateSnap(moment, snap).format(dateFormat) : "";
		return normalized === undefined ? { text } : { text, normalized };
	}
	if (typeof value === "string" && value) {
		// Backward compatibility: use the stored value as-is.
		return { text: value };
	}
	if (value != null) {
		// Avoid throwing if a non-string value is stored.
		return { text: formatUnknownValue(value) };
	}
	// null, or "" - answered-empty.
	return { text: "" };
}

export function replaceDateInString(input: string, context: DateTokenContext): string {
	const render = (token: string, format: string | undefined, offsetText: string | undefined, optionTail: string) => {
		const digits = offsetText?.replace("+", "").trim();
		const options = parseDateTokenOptions(optionTail, token);
		const clocks = context.clocks();
		const rendered = getDate({
			...(format === undefined ? {} : { format }),
			offset: digits && NUMBER_REGEX.test(digits) ? parseInt(digits) : undefined,
			snap: options.snap,
			timeZone: options.timeZone,
			origin: clocks?.date,
			now: clocks?.now,
		});
		return context.applyCase(rendered, options.caseStyle, token);
	};
	return input
		.replace(everyToken(DATE_REGEX), (token, offset: string | undefined, options: string) =>
			render(token, undefined, offset, options))
		.replace(everyToken(DATE_REGEX_FORMATTED), (token, format: string, offset: string | undefined, options: string) =>
			render(token, format, offset, options));
}

export function replaceTimeInString(input: string, context: DateTokenContext): string {
	const render = (token: string, format: string, optionTail: string) => {
		const options = parseDateTokenOptions(optionTail, token);
		const rendered = getDate({ format, timeZone: options.timeZone, now: context.clocks()?.now });
		return context.applyCase(rendered, options.caseStyle, token);
	};
	return input
		.replace(everyToken(TIME_REGEX), (token, options: string) => render(token, "HH:mm", options))
		.replace(everyToken(TIME_REGEX_FORMATTED), (token, format: string, options: string) =>
			render(token, format, options));
}

/** Asks for a day no earlier answer gives, and returns the value to store: `@date:ISO`, or "" when it was left empty. */
export async function askForDate(
	{ key, dateFormat, defaultValue, optional, withTime, label }: DateToken,
	dateParser: IDateParser | undefined,
	prompt: (name: string, context: PromptContext) => Promise<string>,
): Promise<string> {
	const answer = await prompt(key, { type: "VDATE", dateFormat, defaultValue, optional, withTime, label });
	// Optional date left blank or skipped: answered-empty.
	if (optional && !answer?.trim()) return "";
	if (isDateToken(answer)) return answer;
	if (!dateParser) throw new Error("Date parser is not available");

	const parsed = dateParser.parseDate(
		normalizeDateInput(answer, settingsStore.getState().dateAliases),
	);
	if (!parsed) {
		throw new Error(
			`unable to parse date variable ${answer}${
				optional
					? ""
					: ". Tip: add |optional inside the {{VDATE}} token to allow leaving this date empty"
			}`,
		);
	}
	return encodeDateToken(parsed.moment.toISOString());
}

/**
 * The stored answer in this placeholder's own format. A plain-string answer is
 * stored back as the date it names, and the format is remembered for a
 * `{{VALUE:<name>}}` that reuses the answer.
 */
export function renderDateAnswer(
	{ key, dateFormat, snap }: DateToken,
	variables: Map<string, unknown>,
	dateParser: IDateParser | undefined,
	isFreshAnswer: boolean,
): string {
	const rendered = renderStoredDateVariable(variables.get(key), dateFormat, snap, dateParser);
	if (rendered?.normalized !== undefined) variables.set(key, rendered.normalized);
	rememberDateVariableFormat(variables, key, dateFormat, isFreshAnswer || rendered?.normalized !== undefined);
	return rendered?.text ?? "";
}
