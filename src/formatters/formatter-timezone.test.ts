import { StubFormatter as FormatterStub } from "../../tests/helpers/formatters/stubFormatter";
import realMoment from "moment";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DATE_REGEX_FORMATTED } from "../constants";
import type { RunClocks } from "../types/dateOrigin";
import { parseVDateOptions } from "../utils/vdateSyntax";

// Issue #2351: `|tz:` renders {{DATE}} and {{TIME}} in another time zone. The
// clock is frozen at an instant that is a different calendar day in UTC, Tokyo
// and Copenhagen, and every expectation names a zone, so the results do not
// depend on the machine's own zone (the suite also runs under other TZ values).
const NOW = "2026-07-08T22:30:00Z"; // a Wednesday
const originalMoment = (window as unknown as { moment?: unknown }).moment;
const previousLocale = realMoment.locale();

beforeAll(() => {
	realMoment.locale("en");
	(window as unknown as { moment: unknown }).moment = realMoment;
});
afterAll(() => {
	(window as unknown as { moment?: unknown }).moment = originalMoment;
	realMoment.locale(previousLocale);
});
// Only Date is faked: the default set also freezes performance.now(), which
// the linear-time check below reads, and swaps out Intl.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
	vi.useRealTimers();
});

class TestFormatter extends FormatterStub {
	public readonly warnings: string[] = [];
	public seedClocks(clocks: RunClocks) {
		this.clocks = clocks;
	}
	public render(input: string) {
		return this.replaceTimeInString(this.replaceDateInString(input));
	}
	public renderAll(input: string) {
		return this.formatTokens(input);
	}
	protected warn(message: string): void {
		this.warnings.push(message);
	}
}

const render = (input: string) => new TestFormatter().render(input);
const local = (format: string) => realMoment(NOW).format(format);

describe("|tz: on {{DATE}} and {{TIME}}", () => {
	it("renders the date in UTC instead of writing the option into the format", () => {
		// Before #2351 the pipe was literal format text: "2026-07-09|t:UTC" in Copenhagen.
		expect(render("{{DATE:YYYY-MM-DD|tz:UTC}}")).toBe("2026-07-08");
	});

	it("works on every DATE and TIME form, keeping their default formats", () => {
		expect(render("{{DATE|tz:UTC}}")).toBe("2026-07-08");
		expect(render("{{DATE|tz:Asia/Tokyo}}")).toBe("2026-07-09");
		expect(render("{{TIME|tz:UTC}}")).toBe("22:30");
		expect(render("{{TIME|tz:Asia/Kolkata}}")).toBe("04:00");
		expect(render("{{DATE:YYYY-MM-DD HH:mm Z|tz:UTC}}")).toBe("2026-07-08 22:30 +00:00");
		expect(render("{{TIME:HH:mm z|tz:America/New_York}}")).toBe("18:30 EDT");
		expect(render("{{TIME:HH:mm zz|tz:-05:00}}")).toBe("17:30 UTC-05:00");
	});

	it("keeps a time format's colon and trims spaces around the zone", () => {
		expect(render("{{DATE:HH:mm|tz:UTC}}")).toBe("22:30");
		expect(render("{{DATE:HH:mm|tz: Asia/Tokyo }}")).toBe("07:30");
		expect(render("{{DATE:HH:mm|TZ:utc}}")).toBe("22:30");
	});

	it("counts day offsets in the zone, without mixing up minus signs", () => {
		expect(render("{{DATE+-1|tz:-05:00}}")).toBe("2026-07-07");
		expect(render("{{DATE+2|tz:+05:30}}")).toBe("2026-07-11");
		expect(render("{{DATE:YYYY-MM-DD+-1|tz:-05:00}}")).toBe("2026-07-07");
		expect(render("{{DATE:YYYY-MM-DD HH:mm+1|tz:America/New_York}}")).toBe("2026-07-09 18:30");
	});

	it("snaps in the zone, with options in any order", () => {
		// Saturday 22:30 UTC is already Sunday in Tokyo, so the weeks differ.
		vi.setSystemTime(new Date("2026-07-11T22:30:00Z"));
		expect(render("{{DATE:YYYY-MM-DD|tz:UTC|startof:week}}")).toBe("2026-07-05");
		expect(render("{{DATE:YYYY-MM-DD|startof:week|tz:UTC}}")).toBe("2026-07-05");
		expect(render("{{DATE:YYYY-MM-DD|startof:week|tz:Asia/Tokyo}}")).toBe("2026-07-12");
		expect(render("{{DATE|tz:Asia/Tokyo|endof:month}}")).toBe("2026-07-31");
	});

	it("applies case after formatting, in any position", () => {
		expect(render("{{DATE:dddd|case:upper|tz:UTC}}")).toBe("WEDNESDAY");
		expect(render("{{DATE:dddd|tz:Asia/Tokyo|case:lower}}")).toBe("thursday");
		expect(render("{{DATE:MMMM YYYY|case:lower|startof:month}}")).toBe(local("MMMM YYYY").toLowerCase());
		expect(render("{{TIME:A z|case:lower|tz:UTC}}")).toBe("pm utc");
	});

	it("keeps literal and bracketed pipes in the format", () => {
		expect(render("{{DATE:YYYY-MM-DD | HH:mm}}")).toBe(local("YYYY-MM-DD | HH:mm"));
		expect(render("{{DATE:YYYY-MM-DD | HH:mm|tz:UTC}}")).toBe("2026-07-08 | 22:30");
		expect(render("{{DATE:YYYY-MM-DD [|tz:UTC]}}")).toBe(`${local("YYYY-MM-DD")} |tz:UTC`);
		expect(render("{{DATE:YYYY|MM}}")).toBe(local("YYYY|MM"));
	});

	it("reads an escaped table pipe as the option", async () => {
		const formatter = new TestFormatter();
		await expect(formatter.renderAll("| {{DATE:YYYY-MM-DD\\|tz:UTC}} |")).resolves.toBe("| 2026-07-08 |");
	});

	it("uses the run's Which day as the same instant on another clock", () => {
		const formatter = new TestFormatter();
		formatter.seedClocks({ now: new Date(NOW), date: new Date("2026-07-07T22:30:00Z") });
		// DATE moves to the chosen day, TIME stays now; both read the UTC clock.
		expect(formatter.render("{{DATE:YYYY-MM-DD HH:mm|tz:UTC}} {{TIME|tz:UTC}}")).toBe("2026-07-07 22:30 22:30");
	});
});

describe("|tz: mistakes fail loudly", () => {
	it.each([
		["{{DATE:YYYY-MM-DD|tz:Mars/Olympus}}", 'Unknown time zone "Mars/Olympus"'],
		["{{DATE|tz:EST}}", 'Unknown time zone "EST"'],
		["{{TIME|tz:+99:00}}", 'Unknown time zone "+99:00"'],
		["{{DATE|tz:}}", 'Unknown time zone ""'],
		["{{DATE|tz:Etc/GMT+5}}", "it means -05:00"],
	])("rejects the zone in %s", (token, message) => {
		expect(() => render(token)).toThrow(message);
	});

	it.each([
		["{{DATE|tz:UTC|tz:Asia/Tokyo}}", '"{{DATE|tz:UTC|tz:Asia/Tokyo}}" has more than one |tz:. Use it once.'],
		["{{DATE:dddd|case:lower|case:upper}}", "has more than one |case:"],
		["{{DATE:YYYY|startof:week|endof:month}}", "has more than one |startof: or |endof:"],
		["{{DATE:YYYY|startof:week|startof:month}}", "has more than one |startof: or |endof:"],
		["{{TIME|tz:UTC|tz:UTC}}", "has more than one |tz:"],
	])("rejects a repeated option in %s", (token, message) => {
		expect(() => render(token)).toThrow(message);
	});

	it.each(["{{DATE|timezone:UTC}}", "{{DATE:YYYY-MM-DD|timezone:+00:00}}", "{{TIME|timezone:UTC}}"])(
		"points %s at |tz:",
		(token) => {
			expect(() => render(token)).toThrow(`Use |tz: instead of |timezone: in "${token}".`);
		},
	);

	it("rejects |tz: on {{VDATE}} instead of turning it into the default answer", () => {
		expect(() => parseVDateOptions("tz:UTC")).toThrow("|tz: works on {{DATE}} and {{TIME}}, not on {{VDATE}}.");
		expect(() => parseVDateOptions("tomorrow|timezone:UTC")).toThrow("|tz: works on {{DATE}} and {{TIME}}");
	});

	it("leaves a token literal when format text follows an option", () => {
		expect(render("{{DATE:YYYY|tz:UTC|MM}}")).toBe("{{DATE:YYYY|tz:UTC|MM}}");
	});

	it("matches repeated options in linear time when the token never closes", () => {
		const evil = `{{DATE:${"|tz:".repeat(30000)}`;
		const start = performance.now();
		expect(DATE_REGEX_FORMATTED.test(evil)).toBe(false);
		expect(performance.now() - start).toBeLessThan(100);
	});
});
