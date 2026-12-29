import { describe, expect, it } from "vitest";
import { Picks } from "./Picks";

const offered = (value: string) => ({ value, label: value });
const own = (value: string) => ({ value, label: value, isCustom: true });

function picksOf(isMulti: boolean) {
	const picks = new Picks(isMulti);
	return { picks, now: () => picks.current.map(({ value }) => value) };
}

describe("Picks of a field that takes one", () => {
	it("shows the latest one that is offered", () => {
		const { picks, now } = picksOf(false);
		picks.offer(["a"], true);
		picks.choose(offered("a"));
		picks.offer(["b"], true);
		picks.choose(offered("b"));

		picks.offer(["a", "b"], true);
		expect(now()).toEqual(["b"]);
		picks.offer(["a"], true);
		expect(now()).toEqual(["a"]);
	});

	it("does not fall back to a pick that another one replaced, or that was there when it was removed", () => {
		const { picks, now } = picksOf(false);
		picks.offer(["a", "b"], true);
		picks.choose(offered("a"));
		picks.choose(offered("b"));
		picks.offer(["a"], true);
		expect(now()).toEqual([]);

		picks.offer(["a", "b"], true);
		picks.remove(offered("b"));
		expect(now()).toEqual([]);
	});

	it("has the user's own value only while the field takes one, and what is offered instead", () => {
		const { picks, now } = picksOf(false);
		picks.offer(["a"], false);
		picks.choose(offered("a"));
		picks.offer([], true);
		picks.choose(own("mine"));
		expect(now()).toEqual(["mine"]);

		picks.offer(["a"], false);
		expect(now()).toEqual(["a"]);
	});
});

describe("Picks of a field that takes several", () => {
	it("shows those that are offered, and removes one at a time", () => {
		const { picks, now } = picksOf(true);
		picks.offer(["a", "b", "c"], true);
		for (const value of ["a", "b", "c"]) picks.choose(offered(value));
		picks.remove(offered("b"));

		picks.offer(["b", "c"], true);
		expect(now()).toEqual(["c"]);
		picks.offer(["a", "b", "c"], true);
		expect(now()).toEqual(["a", "c"]);
	});
});
