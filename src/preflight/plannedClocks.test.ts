import moment from "moment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QA_INTERNAL_DATE_ORIGIN } from "src/constants";
import { createTemplateChoice } from "src/types/choices/createChoice";
import type { DateOrigin } from "src/types/dateOrigin";
import { plannedClocks } from "./plannedClocks";

const now = new Date(2026, 1, 28, 11, 45);
const PICKED = "2026-02-14";

function plan(dateOrigin: DateOrigin | undefined, answers: Record<string, unknown> = {}, clocks: { now: Date; date?: Date } = { now }) {
	const planned = plannedClocks({ ...createTemplateChoice("Daily"), dateOrigin }, { clocks }, new Map(Object.entries(answers)));
	return planned === "unknown" ? planned : planned?.date && moment(planned.date).format("YYYY-MM-DD");
}

describe("plannedClocks", () => {
	beforeEach(() => { vi.stubGlobal("moment", moment); });
	afterEach(() => { vi.unstubAllGlobals(); });

	it("knows a day that needs no answer", () => {
		expect(plan(undefined)).toBeUndefined();
		expect(plan({ kind: "relative", offset: -1, unit: "days" })).toBe("2026-02-27");
	});

	it("does not know a day that is still to be picked, or that a variable will name", () => {
		expect(plan({ kind: "ask" })).toBe("unknown");
		expect(plan({ kind: "variable", name: "due" })).toBe("unknown");
	});

	it("knows it once the answer is there", () => {
		expect(plan({ kind: "ask" }, { [QA_INTERNAL_DATE_ORIGIN]: PICKED })).toBe(PICKED);
		expect(plan({ kind: "variable", name: "due" }, { due: PICKED })).toBe(PICKED);
	});

	it("takes the day of the choice that runs it instead of asking", () => {
		const enclosing = { now, date: new Date(2026, 1, 14) };
		expect(plan({ kind: "ask" }, {}, enclosing)).toBe(PICKED);
	});
});
