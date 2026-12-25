import { describe, expect, it } from "vitest";
import { estimateInputRoom, estimateTokenCount } from "./tokenEstimator";

describe("tokenEstimator", () => {
	it("estimates empty input as zero tokens", () => {
		expect(estimateTokenCount("")).toBe(0);
	});

	it("uses a lightweight ASCII estimate", () => {
		expect(estimateTokenCount("abcdefghijklmnop")).toBe(4);
	});

	it("uses UTF-8 byte length for non-ASCII text", () => {
		expect(estimateTokenCount("日本語")).toBe(3);
		expect(estimateTokenCount("😀")).toBe(2);
	});

	it("gives input the window minus what is used and the output asked for", () => {
		expect(estimateInputRoom({ contextTokens: 1000, usedTokens: 100, requestedOutputTokens: 200 })).toBe(700);
		expect(estimateInputRoom({ contextTokens: 1000, usedTokens: 900, requestedOutputTokens: 200 })).toBe(0);
	});

	it("reserves the model's output cap when nothing specific is asked for", () => {
		expect(estimateInputRoom({ contextTokens: 1_000_000, usedTokens: 0, maxOutputTokens: 128_000 })).toBe(872_000);
	});

	it("still leaves input room when the output cap is unknown or as large as the window", () => {
		expect(estimateInputRoom({ contextTokens: 1000, usedTokens: 200 })).toBe(400);
		expect(estimateInputRoom({ contextTokens: 1000, usedTokens: 200, maxOutputTokens: 1000 })).toBe(400);
	});
});
