import realMoment from "moment";
import "moment/locale/de";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyDateSnap } from "./dateModifiers";
import { offsetAt, parseTimeZone, settleInTimeZone, toTimeZone } from "./timeZone";

// Every case uses a fixed instant, so the result must not depend on the
// machine's own zone. The suite also runs under TZ=America/Los_Angeles and
// TZ=Asia/Kolkata to check that.
const previousLocale = realMoment.locale();

beforeAll(() => realMoment.locale("en"));
afterAll(() => realMoment.locale(previousLocale));
// The config unstubs globals after every test.
beforeEach(() => vi.stubGlobal("window", { moment: realMoment }));

const FORMAT = "YYYY-MM-DD HH:mm:ss Z z";

function render(
	iso: string,
	zone: string,
	{ days, snap, format = FORMAT }: { days?: number; snap?: "startOf" | "endOf"; format?: string } = {},
) {
	const parsed = parseTimeZone(zone);
	const moment = toTimeZone(realMoment(iso), parsed);
	if (days) moment.add(days, "days");
	if (snap) applyDateSnap(moment, { boundary: snap === "startOf" ? "start" : "end", unit: "day" });
	return settleInTimeZone(moment, parsed).format(format);
}

describe("parseTimeZone", () => {
	it.each(["UTC", "utc", "GMT", "Z", "z", " UTC "])("reads %j as UTC", (raw) => {
		expect(parseTimeZone(raw)).toEqual({ kind: "fixed", offsetMinutes: 0, label: "UTC" });
	});

	it.each([
		["+02:00", 120, "UTC+02:00"],
		["+0200", 120, "UTC+02:00"],
		["+02", 120, "UTC+02:00"],
		["-05", -300, "UTC-05:00"],
		["-05:00", -300, "UTC-05:00"],
		["+05:30", 330, "UTC+05:30"],
		["-09:30", -570, "UTC-09:30"],
		["+00:00", 0, "UTC+00:00"],
		["+23:59", 1439, "UTC+23:59"],
	])("reads the offset %j", (raw, offsetMinutes, label) => {
		expect(parseTimeZone(raw)).toEqual({ kind: "fixed", offsetMinutes, label });
	});

	it("reads IANA names in any case and returns the platform's name", () => {
		expect(parseTimeZone("America/New_York")).toEqual({ kind: "iana", name: "America/New_York" });
		expect(parseTimeZone("america/new_york")).toEqual({ kind: "iana", name: "America/New_York" });
		expect(parseTimeZone(" Europe/Copenhagen ")).toEqual({ kind: "iana", name: "Europe/Copenhagen" });
		expect(parseTimeZone("ASIA/TOKYO")).toEqual({ kind: "iana", name: "Asia/Tokyo" });
	});

	it.each(["", " ", "EST", "CET", "PST", "PST8PDT", "Mars/Olympus", "+99:00", "+24:00", "+05:60", "+5", "05:00", "UTC+2", "local"])(
		"rejects %j and names the accepted forms",
		(raw) => {
			expect(() => parseTimeZone(raw)).toThrow(
				`Unknown time zone "${raw.trim()}". Use UTC, an offset like -05:00, or an IANA zone like America/New_York.`,
			);
		},
	);

	it.each([
		["Etc/GMT+5", "-05:00"],
		["etc/gmt-5", "+05:00"],
		["Etc/GMT+10", "-10:00"],
		["Etc/GMT-0", "+00:00"],
	])("rejects the inverted-sign zone %j and gives the offset it means", (raw, meant) => {
		expect(() => parseTimeZone(raw)).toThrow(
			`Time zone "${raw}" has an inverted sign: it means ${meant}. Write |tz:${meant} instead.`,
		);
	});

	it("accepts Etc names without a sign, like any IANA zone", () => {
		expect(parseTimeZone("Etc/UTC").kind).toBe("iana");
		expect(render("2026-07-08T22:30:00Z", "Etc/UTC")).toBe("2026-07-08 22:30:00 +00:00 UTC");
	});
});

describe("offsetAt", () => {
	it("follows daylight saving time in an IANA zone", () => {
		const newYork = parseTimeZone("America/New_York");
		expect(offsetAt(newYork, Date.parse("2026-01-15T12:00:00Z"))).toBe(-300);
		expect(offsetAt(newYork, Date.parse("2026-07-15T12:00:00Z"))).toBe(-240);
		// The switch itself: 2026-03-08 07:00 UTC is 03:00 EDT.
		expect(offsetAt(newYork, Date.parse("2026-03-08T06:59:59Z"))).toBe(-300);
		expect(offsetAt(newYork, Date.parse("2026-03-08T07:00:00Z"))).toBe(-240);
	});

	it("reads half-hour and fixed zones", () => {
		expect(offsetAt(parseTimeZone("Asia/Kolkata"), Date.parse("2026-07-08T00:00:00Z"))).toBe(330);
		expect(offsetAt(parseTimeZone("-05:00"), Date.parse("2026-07-08T00:00:00Z"))).toBe(-300);
	});
});

describe("rendering in a zone", () => {
	it("shows the same instant on the zone's clock", () => {
		expect(render("2026-07-08T22:30:00Z", "UTC")).toBe("2026-07-08 22:30:00 +00:00 UTC");
		expect(render("2026-07-08T22:30:00Z", "Asia/Tokyo")).toBe("2026-07-09 07:30:00 +09:00 GMT+9");
		expect(render("2026-07-08T22:30:00Z", "Asia/Kolkata")).toBe("2026-07-09 04:00:00 +05:30 GMT+5:30");
		expect(render("2026-07-08T22:30:00Z", "+05:30")).toBe("2026-07-09 04:00:00 +05:30 UTC+05:30");
		expect(render("2026-07-08T22:30:00Z", "-05:00")).toBe("2026-07-08 17:30:00 -05:00 UTC-05:00");
		// Moment reads a bare number under 16 as hours, so 15 minutes must stay minutes.
		expect(render("2026-07-08T22:30:00Z", "+00:15")).toBe("2026-07-08 22:45:00 +00:15 UTC+00:15");
		expect(render("2026-07-08T22:30:00Z", "-00:05")).toBe("2026-07-08 22:25:00 -00:05 UTC-00:05");
	});

	it.each([
		["-23:59", "2026-07-07 22:31:00 -23:59"],
		["-15:00", "2026-07-08 07:30:00 -15:00"],
		["-12:01", "2026-07-08 10:29:00 -12:01"],
		["-12:00", "2026-07-08 10:30:00 -12:00"],
		["-00:15", "2026-07-08 22:15:00 -00:15"],
		["-00:01", "2026-07-08 22:29:00 -00:01"],
		["+00:00", "2026-07-08 22:30:00 +00:00"],
		["+00:01", "2026-07-08 22:31:00 +00:01"],
		["+00:15", "2026-07-08 22:45:00 +00:15"],
		["+14:00", "2026-07-09 12:30:00 +14:00"],
		["+14:01", "2026-07-09 12:31:00 +14:01"],
		["+23:59", "2026-07-09 22:29:00 +23:59"],
	])("renders the offset %s exactly", (zone, expected) => {
		expect(render("2026-07-08T22:30:00Z", zone, { format: "YYYY-MM-DD HH:mm:ss Z" })).toBe(expected);
	});

	it("renders every offset from -23:59 to +23:59, before and after a day offset", () => {
		const instant = Date.parse("2026-07-08T22:30:00Z");
		const wrong: string[] = [];
		for (let minutes = -1439; minutes <= 1439; minutes++) {
			const sign = minutes < 0 ? "-" : "+";
			const zone = `${sign}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0")}:${String(Math.abs(minutes) % 60).padStart(2, "0")}`;
			for (const days of [0, 1]) {
				// The zone's wall clock is the instant shifted by the offset, read as UTC.
				const wall = new Date(instant + (minutes + days * 1440) * 60_000).toISOString();
				const expected = `${wall.slice(0, 10)} ${wall.slice(11, 16)} ${zone}`;
				const actual = render("2026-07-08T22:30:00Z", zone, { days, format: "YYYY-MM-DD HH:mm Z" });
				if (actual !== expected) wrong.push(`${zone}+${days}d: ${actual} (expected ${expected})`);
			}
		}
		expect(wrong.slice(0, 5)).toEqual([]);
		expect(wrong).toHaveLength(0);
	});

	it("keeps the wall clock across spring-forward and fall-back", () => {
		expect(render("2026-03-07T17:00:00Z", "America/New_York")).toBe("2026-03-07 12:00:00 -05:00 EST");
		expect(render("2026-03-07T17:00:00Z", "America/New_York", { days: 1 })).toBe("2026-03-08 12:00:00 -04:00 EDT");
		expect(render("2026-10-31T16:00:00Z", "America/New_York", { days: 1 })).toBe("2026-11-01 12:00:00 -05:00 EST");
	});

	it("snaps a daylight saving day to its own start and end", () => {
		expect(render("2026-03-08T16:00:00Z", "America/New_York", { snap: "startOf" })).toBe("2026-03-08 00:00:00 -05:00 EST");
		expect(render("2026-03-08T16:00:00Z", "America/New_York", { snap: "endOf" })).toBe("2026-03-08 23:59:59 -04:00 EDT");
	});

	it("moves a wall time in a DST gap forward past the gap", () => {
		// 02:30 does not exist on 2026-03-08 in New York.
		expect(render("2026-03-07T07:30:00Z", "America/New_York", { days: 1 })).toBe("2026-03-08 03:30:00 -04:00 EDT");
		// Chile skips midnight when its daylight saving time starts.
		expect(render("2026-09-06T12:00:00Z", "America/Santiago", { snap: "startOf" })).toBe("2026-09-06 01:00:00 -03:00 GMT-3");
	});

	it("names the zone in Moment's locale, falling back to English", () => {
		realMoment.locale("de");
		try {
			expect(render("2026-07-08T12:00:00Z", "Europe/Berlin", { format: "z|zz" })).toBe("MESZ|Mitteleuropäische Sommerzeit");
		} finally {
			realMoment.locale("en");
		}
		expect(render("2026-07-08T12:00:00Z", "America/New_York", { format: "z|zz" })).toBe("EDT|Eastern Daylight Time");
		expect(render("2026-07-08T12:00:00Z", "UTC", { format: "z|zz" })).toBe("UTC|UTC");
		expect(render("2026-07-08T12:00:00Z", "+05:30", { format: "z|zz" })).toBe("UTC+05:30|UTC+05:30");

		// A Moment locale id that is not a BCP 47 tag.
		realMoment.defineLocale("x-pseudo-qa", { parentLocale: "en" });
		try {
			realMoment.locale("x-pseudo-qa");
			expect(render("2026-07-08T12:00:00Z", "America/New_York", { format: "z" })).toBe("EDT");
		} finally {
			realMoment.locale("en");
		}
	});

	it("never changes the global Moment", () => {
		render("2026-07-08T12:00:00Z", "America/New_York");
		expect(realMoment("2026-07-08T12:00:00Z").utcOffset(-240).format("z")).toBe("UTC");
	});
});
