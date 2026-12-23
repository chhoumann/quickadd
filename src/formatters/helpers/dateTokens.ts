import { DATE_REGEX, DATE_REGEX_FORMATTED, TIME_REGEX, TIME_REGEX_FORMATTED, DATE_VARIABLE_REGEX, NUMBER_REGEX } from "../../constants";
import { getDate } from "../../utils/dates";
import type { RunClocks } from "../../types/dateOrigin";
import type { IDateParser } from "../../parsers/IDateParser";
import type { PromptContext } from "../valueFormatter";
import { settingsStore } from "../../settingsStore";
import { normalizeDateInput } from "../../utils/dateAliases";
import { applyDateSnap, type DateSnap, parseDateTokenOptions } from "../../utils/dateModifiers";
import { parseVDateOptions } from "../../utils/vdateSyntax";
import { formatUnknownValue } from "../../utils/conditionalHelpers";
import { decodeDateToken, defaultDateVariableFormat, encodeDateToken, isDateToken } from "../../utils/dateTokenCodec";
import { uniqueKeyIgnoringCase } from "../../utils/uniqueKeyIgnoringCase";
import { everyToken, replaceTokens } from "./tokenScan";

type ApplyCase = (value: string, style: string | undefined, token: string) => string;
interface DateTokenContext {
	clocks: () => RunClocks | undefined;
	applyCase: ApplyCase;
}
interface DateVariableContext {
	variables: Map<string, unknown>;
	dateParser: IDateParser | undefined;
	prompt: (name: string, context: PromptContext) => Promise<string>;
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

export async function replaceDateVariableInString(input: string, context: DateVariableContext): Promise<string> {
	return replaceTokens(input, DATE_VARIABLE_REGEX, async (match) => {
		const variableName = match[1]?.trim();
		// Empty/incomplete token (e.g. {{VDATE:}} or {{VDATE:,YYYY}}): leave it
		// literal and keep scanning so a later valid token still resolves.
		if (!variableName) return match[0];

		const { defaultValue, optional, withTime, snap, caseStyle, label } =
			parseVDateOptions(match[3]);
		// A |time/|datetime token with no explicit format gets a datetime
		// default so the rendered value carries the picked time.
		const dateFormat =
			match[2]?.trim() || defaultDateVariableFormat(withTime);

		const existingValue = context.variables.get(variableName);

		// Only `undefined` counts as unset; null and "" are intentional values,
		// as for VALUE, so a script-set "" renders empty instead of re-prompting.
		if (existingValue === undefined) {
			const dateInput = await context.prompt(
				variableName,
				{ type: "VDATE", dateFormat, defaultValue, optional, withTime, label }
			);
			if (optional && !dateInput?.trim()) {
				// Optional date left blank or skipped: answered-empty.
				context.variables.set(variableName, "");
			} else if (isDateToken(dateInput)) {
				context.variables.set(variableName, dateInput);
			} else {
				if (!context.dateParser)
					throw new Error("Date parser is not available");

				const parsed = context.dateParser.parseDate(
					normalizeDateInput(dateInput, settingsStore.getState().dateAliases),
				);
				if (!parsed) {
					throw new Error(
						`unable to parse date variable ${dateInput}${
							optional
								? ""
								: ". Tip: add |optional inside the {{VDATE}} token to allow leaving this date empty"
						}`,
					);
				}
				context.variables.set(variableName, encodeDateToken(parsed.moment.toISOString()));
			}
		}

		// Shared with both preview formatters, so the one-page form's preview shows
		// the date the user just picked rather than today.
		const rendered = renderStoredDateVariable(
			context.variables.get(variableName),
			dateFormat,
			snap,
			context.dateParser,
		);
		if (rendered?.normalized !== undefined) {
			context.variables.set(variableName, rendered.normalized);
		}
		rememberDateVariableFormat(
			context.variables,
			variableName,
			dateFormat,
			existingValue === undefined || rendered?.normalized !== undefined,
		);

		return context.applyCase(rendered?.text ?? "", caseStyle, match[0]);
	});
}
