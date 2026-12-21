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

	it("completes a zone after a [bracketed] |tz: that is format text", () => {
		const typed = "{{DATE:YYYY [|tz:UTC]|tz:";
		expect(rowsAt(typed, typed.length)[0]?.insert).toBe("UTC");
		expect(acceptZone(`${typed}tok`, typed.length + 3, "Asia/Tokyo")).toBe("{{DATE:YYYY [|tz:UTC]|tz:Asia/Tokyo");
	});

	it.each([
		["{{DATE:YYYY-MM-DD|tz:UTC|tz:", "a second |tz: before the caret"],
		["{{DATE|tz:Am|tz:UTC}}", "a second |tz: after the caret"],
		["{{TIME+1|tz:", "TIME takes no day offset"],
		["{{DATE+x|tz:", "a malformed day offset"],
		["{{DATEX|tz:", "a token that is not DATE"],
		["{{TIME|startof:day|tz:", "TIME takes no snap"],
		["{{TIME|tz:tokyo|startof:day}}", "TIME takes no snap after the zone"],
	])("does not complete a zone in %s (%s)", async (typed) => {
		const caret = typed.endsWith("}}") ? typed.indexOf("|tz:") + "|tz:".length + 2 : typed.length;
		expect(await rowsAt(typed, caret)).toEqual([]);
	});
});

/** Builds the list with the caret at `caret`, then accepts `insert` with the caret at `acceptAt`. */
function acceptZone(value: string, caret: number, insert: string, acceptAt = caret): string {
	ensureObsidianDomPolyfills();
	const { inputEl, suggester } = suggesterFor(value, caret);
	try {
		const row = suggester.getSuggestions(value).find((candidate) => candidate.insert === insert);
		expect(row, `"${insert}" was not offered`).toBeDefined();
		inputEl.setSelectionRange(acceptAt, acceptAt);
		if (row) suggester.selectSuggestion(row);
		return inputEl.value;
	} finally {
		suggester.destroy();
	}
}

function suggesterFor(value: string, caret: number) {
	ensureObsidianDomPolyfills();
	const inputEl = document.createElement("input");
	inputEl.value = value;
	inputEl.setSelectionRange(caret, caret);
	const app = {
		dom: { appContainerEl: document.body },
		keymap: { pushScope: () => {}, popScope: () => {} },
	} as never;
	const plugin = { settings: { choices: [], globalVariables: {} }, getTemplateFiles: () => [] } as never;
	return { inputEl, suggester: new FormatSyntaxSuggester(app, inputEl, plugin) };
}

function rowsAt(value: string, caret: number) {
	const { suggester } = suggesterFor(value, caret);
	try {
		return suggester.getSuggestions(value);
	} finally {
		suggester.destroy();
	}
}

describe("accepting a |tz: zone", () => {
	it("replaces only the typed zone, spaces included", () => {
		const typed = "Log {{DATE:YYYY-MM-DD|tz: new_y";
		expect(acceptZone(typed, typed.length, "America/New_York")).toBe("Log {{DATE:YYYY-MM-DD|tz:America/New_York");
	});

	it("keeps the text after the zone when the caret moved to the end first", () => {
		const value = "Log {{DATE:YYYY-MM-DD|tz:new_y}} after";
		const caret = value.indexOf("new_y") + "new_y".length;
		expect(acceptZone(value, caret, "America/New_York", value.length)).toBe(
			"Log {{DATE:YYYY-MM-DD|tz:America/New_York}} after",
		);
	});

	it("keeps options after the zone, and replaces the whole zone from mid-word", () => {
		const value = "{{DATE:YYYY-MM-DD|tz:Amer|case:lower}}";
		const afterZone = value.indexOf("|case");
		expect(acceptZone(value, afterZone, "America/New_York")).toBe("{{DATE:YYYY-MM-DD|tz:America/New_York|case:lower}}");
		expect(acceptZone(value, value.indexOf("Amer") + 2, "America/New_York")).toBe(
			"{{DATE:YYYY-MM-DD|tz:America/New_York|case:lower}}",
		);
	});

	it("stops at a space after the zone", () => {
		const value = "{{DATE|tz:tok some text";
		expect(acceptZone(value, value.indexOf(" some"), "Asia/Tokyo", value.length)).toBe("{{DATE|tz:Asia/Tokyo some text");
	});

	it("keeps text after an unclosed token when nothing is typed yet", () => {
		const value = "Log {{DATE|tz: after meeting";
		const caret = value.indexOf("|tz:") + "|tz:".length;
		expect(acceptZone(value, caret, "UTC")).toBe("Log {{DATE|tz:UTC after meeting");
	});

	it("keeps that text when the caret moved to the end first, or sits before the next word", () => {
		const value = "Log {{DATE|tz: after meeting";
		const zone = value.indexOf("|tz:") + "|tz:".length;
		expect(acceptZone(value, zone, "UTC", value.length)).toBe("Log {{DATE|tz:UTC after meeting");
		expect(acceptZone(value, zone, "UTC", zone + 1)).toBe("Log {{DATE|tz:UTC after meeting");
	});

	it("keeps text after an empty zone when only the caret moved to the end", () => {
		const value = "Log {{DATE|tz: after";
		const zone = value.indexOf("|tz:") + "|tz:".length;
		expect(acceptZone(value, zone, "UTC", value.length)).toBe("Log {{DATE|tz:UTC after");
	});

	it("replaces the whole typed zone when only the caret moved to the end", () => {
		const value = "Log {{DATE|tz: UT}} after";
		expect(acceptZone(value, value.indexOf("UT") + 2, "UTC", value.length)).toBe("Log {{DATE|tz:UTC}} after");
	});

	it("replaces a closed token's whole zone, spaces around it included", () => {
		const value = "{{DATE|tz: UT }}";
		expect(acceptZone(value, value.indexOf("}}"), "UTC")).toBe("{{DATE|tz:UTC}}");
	});

	it("replaces a zone that gained a leading space while the list was open", () => {
		const typed = "{{DATE|tz:UT";
		const { inputEl, suggester } = suggesterFor(typed, typed.length);
		try {
			const row = suggester.getSuggestions(typed).find((candidate) => candidate.insert === "UTC");
			inputEl.value = "{{DATE|tz: UT";
			inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
			if (row) suggester.selectSuggestion(row);
			expect(inputEl.value).toBe("{{DATE|tz:UTC");
		} finally {
			suggester.destroy();
		}
	});

	it("completes after a Markdown table's escaped \\| before tz:", () => {
		const value = "| {{DATE\\|tz:tokyo}} |";
		const caret = value.indexOf("tokyo") + "tokyo".length;
		expect(rowsAt(value, caret)[0]?.insert).toBe("Asia/Tokyo");
		expect(acceptZone(value, caret, "Asia/Tokyo")).toBe("| {{DATE\\|tz:Asia/Tokyo}} |");
	});

	it("keeps an escaped \\| option after the zone", () => {
		const value = "| {{DATE\\|tz:tok\\|case:upper}} |";
		const caret = value.indexOf("tok") + "tok".length;
		expect(acceptZone(value, caret, "Asia/Tokyo")).toBe("| {{DATE\\|tz:Asia/Tokyo\\|case:upper}} |");
	});

	it("does nothing when the zone it was offered for is gone", () => {
		const value = "{{DATE|tz:tok";
		const { inputEl, suggester } = suggesterFor(value, value.length);
		try {
			const row = suggester.getSuggestions(value).find((candidate) => candidate.insert === "Asia/Tokyo");
			inputEl.value = "plain text now";
			inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
			if (row) suggester.selectSuggestion(row);
			expect(inputEl.value).toBe("plain text now");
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
