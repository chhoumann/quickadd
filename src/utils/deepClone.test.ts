import moment from "moment";
import { describe, expect, it } from "vitest";
import { deepClone } from "./deepClone";

describe("deepClone", () => {
	it("shares no object or array with the original", () => {
		const value = { a: 1, b: { c: null }, d: [1, { e: "x" }], gone: undefined };
		const cloned = deepClone(value);

		expect(cloned).toStrictEqual(value);
		expect(cloned.b).not.toBe(value.b);
		expect(cloned.d).not.toBe(value.d);
		expect(cloned.d[1]).not.toBe(value.d[1]);
	});

	it("copies a Date, so changing one leaves the other", () => {
		const value = { since: new Date("2026-01-02T03:04:05Z") };
		const cloned = deepClone(value);
		value.since.setUTCFullYear(2030);

		expect(cloned.since).toEqual(new Date("2026-01-02T03:04:05Z"));
	});

	it("copies a moment as a moment, so changing one leaves the other", () => {
		const value = { due: moment.utc("2026-01-02T00:00:00.000Z").locale("fr") };
		const cloned = deepClone(value);

		expect(moment.isMoment(cloned.due)).toBe(true);
		cloned.due.add(1, "month");
		expect(cloned.due.format("D MMMM YYYY")).toBe("2 février 2026");
		expect(value.due.format("D MMMM YYYY")).toBe("2 janvier 2026");
	});

	it("shares an instance of any other class, which only the class itself could copy", () => {
		class Habit {
			count = 0;
			self = this;
			bump = () => { this.count++; };
			toJSON() { return this.count; }
		}
		const value = { habit: new Habit(), seen: new Set(["a"]) };
		const cloned = deepClone(value);

		expect(cloned).not.toBe(value);
		expect(cloned.habit).toBe(value.habit);
		expect(cloned.seen).toBe(value.seen);
	});

	it("keeps a __proto__ key from data.json as data", () => {
		const value = JSON.parse('{"__proto__": {"polluted": true}, "a": 1}');
		const cloned = deepClone(value);

		expect(Object.keys(cloned)).toEqual(["__proto__", "a"]);
		expect(Object.getPrototypeOf(cloned)).toBe(Object.prototype);
		expect(cloned.polluted).toBeUndefined();
	});
});
