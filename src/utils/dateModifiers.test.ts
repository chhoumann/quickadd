import moment from "moment";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	applyDateSnap,
	normalizeDateUnit,
	parseDateTokenOptions,
} from "./dateModifiers";

// `week` is locale-dependent (first day of week); pin to en (Sunday-first) so
// the assertions are deterministic. `isoWeek` is always Monday-anchored.
// Restore the global locale afterwards so this never leaks into other suites.
const previousLocale = moment.locale();
beforeAll(() => {
	moment.locale("en");
});
afterAll(() => {
	moment.locale(previousLocale);
});

describe("normalizeDateUnit", () => {
	it("maps documented units (case-insensitive) to moment units", () => {
		expect(normalizeDateUnit("week")).toBe("week");
		expect(normalizeDateUnit("WEEK")).toBe("week");
		expect(normalizeDateUnit("isoweek")).toBe("isoWeek");
		expect(normalizeDateUnit("IsoWeek")).toBe("isoWeek");
		expect(normalizeDateUnit("month")).toBe("month");
		expect(normalizeDateUnit("quarter")).toBe("quarter");
		expect(normalizeDateUnit("year")).toBe("year");
		expect(normalizeDateUnit("day")).toBe("day");
	});

	it("accepts plural/short aliases", () => {
		expect(normalizeDateUnit("weeks")).toBe("week");
		expect(normalizeDateUnit("w")).toBe("week");
		expect(normalizeDateUnit("months")).toBe("month");
		expect(normalizeDateUnit("d")).toBe("day");
	});

	it("throws a self-correcting error on an unknown unit", () => {
		expect(() => normalizeDateUnit("fortnight")).toThrowError(
			/Unknown date unit "fortnight"\. Valid units: year, quarter, month, week, isoweek, day\./,
		);
		// A no-op-prone typo must fail loudly, never silently pass through.
		expect(() => normalizeDateUnit("wek")).toThrow();
	});
});

describe("parseDateTokenOptions", () => {
	it("reads snaps in canonical units, with options in any order", () => {
		expect(parseDateTokenOptions("|startof:isoweek|case:lower", "{{DATE}}")).toEqual({
			snap: { boundary: "start", unit: "isoWeek" },
			caseStyle: "lower",
		});
		expect(parseDateTokenOptions("|case:upper|endof:Month", "{{DATE}}")).toEqual({
			snap: { boundary: "end", unit: "month" },
			caseStyle: "upper",
		});
		expect(parseDateTokenOptions("", "{{DATE}}")).toEqual({});
	});

	it("throws on a snap with a bad unit", () => {
		expect(() => parseDateTokenOptions("|startof:fortnight", "{{DATE}}")).toThrow('Unknown date unit "fortnight"');
	});
});

describe("applyDateSnap", () => {
	const fmt = (iso: string, boundary: "start" | "end", unit: string) =>
		applyDateSnap(moment(iso), { boundary, unit: unit as never }).format(
			"YYYY-MM-DD HH:mm:ss.SSS",
		);

	it("snaps to the start of the week (locale: Sunday)", () => {
		// Thu 2023-06-01 -> Sun 2023-05-28
		expect(fmt("2023-06-01", "start", "week")).toBe("2023-05-28 00:00:00.000");
	});

	it("snaps to the start of the ISO week (Monday)", () => {
		expect(fmt("2023-06-01", "start", "isoWeek")).toBe(
			"2023-05-29 00:00:00.000",
		);
	});

	it("snaps to start/end of month, quarter, year, day", () => {
		expect(fmt("2023-06-16", "start", "month")).toBe("2023-06-01 00:00:00.000");
		expect(fmt("2023-06-16", "end", "month")).toBe("2023-06-30 23:59:59.999");
		expect(fmt("2023-06-16", "start", "quarter")).toBe(
			"2023-04-01 00:00:00.000",
		);
		expect(fmt("2023-06-16", "start", "year")).toBe("2023-01-01 00:00:00.000");
		expect(fmt("2023-06-16T13:45", "start", "day")).toBe(
			"2023-06-16 00:00:00.000",
		);
		expect(fmt("2023-06-16T13:45", "end", "day")).toBe(
			"2023-06-16 23:59:59.999",
		);
	});

	it("is a no-op when snap is undefined", () => {
		expect(applyDateSnap(moment("2023-06-01"), undefined).format("YYYY-MM-DD")).toBe(
			"2023-06-01",
		);
	});
});
