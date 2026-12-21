import type { moment } from "obsidian";
import { parsePipeKeyValue, splitPipeParts } from "./pipeSyntax";
import { parseTimeZone, type TimeZone } from "./timeZone";

type Moment = ReturnType<typeof moment.unix>;
type StartOf = NonNullable<Parameters<Moment["startOf"]>[0]>;

/**
 * Shared "snap a date to the start/end of a period" support for {{DATE}} and
 * {{VDATE}} tokens. A snap moves an instant to the boundary of the
 * period it belongs to, so e.g. `{{DATE:gggg.MM.[Wk]w|startof:week}}` renders
 * the MONTH of the week's first day instead of today's calendar month.
 *
 * The locale-vs-ISO week distinction is an explicit unit choice — `week` uses
 * the locale's first day of week (matching the `w`/`gggg` tokens), `isoweek`
 * uses Monday (matching `W`/`GGGG`) — so there is no implicit anchor guessing.
 */

export type DateSnapBoundary = "start" | "end";

export interface DateSnap {
	boundary: DateSnapBoundary;
	/** Canonical moment unit, e.g. "week", "isoWeek", "month". */
	unit: StartOf;
}

// Lower-cased user input -> canonical moment unit. Plural/short aliases are
// accepted for ergonomics; everything else throws so a typo can never silently
// no-op (moment's startOf returns the date unchanged on an unknown unit).
const UNIT_ALIASES: Record<string, StartOf> = {
	year: "year",
	years: "year",
	y: "year",
	quarter: "quarter",
	quarters: "quarter",
	q: "quarter",
	month: "month",
	months: "month",
	week: "week",
	weeks: "week",
	w: "week",
	isoweek: "isoWeek",
	isoweeks: "isoWeek",
	day: "day",
	days: "day",
	d: "day",
};

/** Human-facing list of the documented units, used in error messages. */
const VALID_DATE_SNAP_UNITS = "year, quarter, month, week, isoweek, day";

/**
 * Normalises a user-supplied unit to moment's canonical form, throwing a
 * self-correcting error on anything unrecognised.
 */
export function normalizeDateUnit(raw: string): StartOf {
	const key = raw.trim().toLowerCase();
	const unit = UNIT_ALIASES[key];
	if (!unit) {
		throw new Error(
			`Unknown date unit "${raw.trim()}". Valid units: ${VALID_DATE_SNAP_UNITS}.`,
		);
	}
	return unit;
}

export interface DateTokenOptions {
	snap?: DateSnap;
	timeZone?: TimeZone;
	caseStyle?: string;
}

/**
 * Parses the option tail of a {{DATE}} or {{TIME}} token, e.g.
 * "|startof:week|tz:UTC". The token regexes only capture known keys, so every
 * part here is `|key:value`. Options come in any order, each once: a repeated
 * option throws instead of one copy silently winning.
 */
export function parseDateTokenOptions(tail: string, token: string): DateTokenOptions {
	const options: DateTokenOptions = {};
	const seen = new Set<string>();
	for (const part of splitPipeParts(tail).slice(1)) {
		const keyed = parsePipeKeyValue(part);
		if (!keyed) continue;
		if (keyed.key === "timezone") {
			throw new Error(`Use |tz: instead of |timezone: in "${token}".`);
		}
		// A start and an end snap contradict each other, so they share a slot.
		const slot = keyed.key === "endof" ? "startof" : keyed.key;
		if (seen.has(slot)) {
			const name = slot === "startof" ? "|startof: or |endof:" : `|${keyed.key}:`;
			throw new Error(`"${token}" has more than one ${name}. Use it once.`);
		}
		seen.add(slot);

		if (keyed.key === "tz") options.timeZone = parseTimeZone(keyed.value);
		else if (keyed.key === "case") options.caseStyle = keyed.value || undefined;
		else options.snap = { boundary: keyed.key === "startof" ? "start" : "end", unit: normalizeDateUnit(keyed.value) };
	}
	return options;
}

/**
 * Applies a snap to a moment IN PLACE (moment mutates) and returns it. Callers
 * pass a fresh/cloned instance. `start` -> startOf (00:00:00.000), `end` ->
 * endOf (23:59:59.999).
 */
export function applyDateSnap(moment: Moment, snap: DateSnap | undefined): Moment {
	if (!snap) return moment;
	return snap.boundary === "start"
		? moment.startOf(snap.unit)
		: moment.endOf(snap.unit);
}
