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

	it("keeps any other object whole, so it saves as it would have", () => {
		class Money {
			constructor(private cents: number) {}
			toJSON() { return this.cents / 100; }
		}
		const value = { price: new Money(250), seen: new Set(["a"]) };
		const cloned = deepClone(value);

		expect(cloned.seen).toEqual(new Set(["a"]));
		expect(JSON.stringify(cloned)).toBe(JSON.stringify(value));
	});

	it("keeps a __proto__ key from data.json as data", () => {
		const value = JSON.parse('{"__proto__": {"polluted": true}, "a": 1}');
		const cloned = deepClone(value);

		expect(Object.keys(cloned)).toEqual(["__proto__", "a"]);
		expect(Object.getPrototypeOf(cloned)).toBe(Object.prototype);
		expect(cloned.polluted).toBeUndefined();
	});
});
