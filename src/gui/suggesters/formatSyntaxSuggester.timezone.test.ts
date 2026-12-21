// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureObsidianDomPolyfills,
	suggestInserts,
	suggestRows,
} from "../../../tests/suggesters/formatSuggesterHarness";
import { FormatSyntaxSuggester } from "./formatSyntaxSuggester";

// A January instant, so the offsets shown are standard time. Only Date is
// faked: Vitest's fake timers would otherwise swap Intl out from under the spy.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function pretendLocalZone(timeZone: string) {
	const real = Intl.DateTimeFormat.prototype.resolvedOptions;
	vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
		this: Intl.DateTimeFormat,
	) {
		return { ...real.call(this), timeZone };
	});
}

describe("|tz: zone completion", () => {
	it("starts with UTC, then the user's own zone, each with its offset now", async () => {
		pretendLocalZone("Europe/Copenhagen");
		const rows = await suggestRows("{{DATE:YYYY-MM-DD|tz:");
		expect(rows.slice(0, 2).map((row) => [row.insert, row.description])).toEqual([
			["UTC", "UTC+00:00"],
			["Europe/Copenhagen", "UTC+01:00"],
		]);
		expect(rows.every((row) => row.isFragment && row.caretOffset === 0)).toBe(true);
	});

	it("offers every platform zone once, without the inverted-sign Etc zones", async () => {
		const inserts = await suggestInserts("{{DATE|tz:");
		expect(new Set(inserts).size).toBe(inserts.length);
		expect(inserts).toContain("America/New_York");
		expect(inserts.some((name) => /^etc\//i.test(name))).toBe(false);
		expect(inserts.length).toBeGreaterThanOrEqual(Intl.supportedValuesOf("timeZone").filter((name) => !/^etc\//i.test(name)).length);
	});

	it("ranks a typed city first, in DATE and TIME tokens", async () => {
		const date = await suggestRows("{{DATE:YYYY-MM-DD HH:mm|tz:new_y");
		expect([date[0]?.insert, date[0]?.description]).toEqual(["America/New_York", "UTC-05:00"]);
		const time = await suggestRows("{{TIME|tz:tokyo");
		expect([time[0]?.insert, time[0]?.description]).toEqual(["Asia/Tokyo", "UTC+09:00"]);
	});

	it("does not complete zones in VDATE or inside an open [literal]", async () => {
		expect(await suggestInserts("{{VDATE:due,YYYY-MM-DD|tz:")).not.toContain("UTC");
		expect(await suggestInserts("{{DATE:[|tz:")).toEqual([]);
	});

	it("replaces only the typed zone, spaces included", async () => {
		ensureObsidianDomPolyfills();
		const typed = "Log {{DATE:YYYY-MM-DD|tz: new_y";
		const inputEl = document.createElement("input");
		inputEl.value = typed;
		inputEl.selectionStart = typed.length;
		inputEl.selectionEnd = typed.length;
		const app = {
			dom: { appContainerEl: document.body },
			keymap: { pushScope: () => {}, popScope: () => {} },
		} as never;
		const plugin = { settings: { choices: [], globalVariables: {} }, getTemplateFiles: () => [] } as never;
		const suggester = new FormatSyntaxSuggester(app, inputEl, plugin);
		try {
			const row = suggester.getSuggestions(typed)[0];
			expect(row?.insert).toBe("America/New_York");
			if (row) suggester.selectSuggestion(row);
			expect(inputEl.value).toBe("Log {{DATE:YYYY-MM-DD|tz:America/New_York");
		} finally {
			suggester.destroy();
		}
	});
});

describe("|tz: example rows", () => {
	it("shows a time zone example under DATE and TIME", async () => {
		expect(await suggestInserts("{{date")).toContain("{{DATE:YYYY-MM-DD HH:mm|tz:UTC}}");
		expect(await suggestInserts("{{time")).toContain("{{TIME|tz:UTC}}");
	});

	it.each(["fileName", "captureTarget"] as const)("keeps the time zone examples free of ':' in a %s", async (context) => {
		const inserts = [
			...(await suggestInserts("{{date", { context })),
			...(await suggestInserts("{{time", { context })),
		].filter((insert) => insert.includes("|tz:"));
		expect(inserts).toEqual(["{{DATE:YYYY-MM-DD HH.mm|tz:UTC}}", "{{TIME:HH.mm|tz:UTC}}"]);
	});
});
