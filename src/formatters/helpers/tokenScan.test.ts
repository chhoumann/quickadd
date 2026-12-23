import { describe, expect, it } from "vitest";
import { VALUE_SYNTAX } from "../../constants";
import { replaceTokens, tokensIn } from "./tokenScan";

const TOKEN = /{{X:(\d)}}/i;

describe("replaceTokens", () => {
	it("replaces every match in order, one at a time", async () => {
		const events: string[] = [];
		const output = await replaceTokens("a{{X:1}}b{{x:2}}c", TOKEN, async ([, digit]) => {
			events.push(`ask ${digit}`);
			await Promise.resolve();
			events.push(`answered ${digit}`);
			return `<${digit}>`;
		});
		expect(output).toBe("a<1>b<2>c");
		// Overlapping prompts would open two modals at once.
		expect(events).toEqual(["ask 1", "answered 1", "ask 2", "answered 2"]);
	});

	it("does not scan a replacement for more tokens", async () => {
		expect(await replaceTokens("{{X:1}}", TOKEN, () => "{{X:1}}{{X:2}}")).toBe("{{X:1}}{{X:2}}");
	});

	it("keeps `$` sequences in a replacement as text", async () => {
		expect(await replaceTokens("{{X:1}}", TOKEN, () => "$& $1")).toBe("$& $1");
	});

	it("tells each replacement what was written before it", async () => {
		const before: string[] = [];
		await replaceTokens("a{{X:1}}b{{X:2}}", TOKEN, (_match, written) => {
			before.push(written);
			return "!";
		});
		expect(before).toEqual(["a", "a!b"]);
	});

	it("lets a replacement take the quotes around its token, and nothing more", async () => {
		const unquote = ([, digit]: RegExpExecArray) => ({ withQuotes: digit });
		expect(await replaceTokens('k: "{{X:1}}"', TOKEN, unquote)).toBe("k: 1");
		expect(await replaceTokens(`'{{X:1}}'"{{X:2}}", {{X:3}}`, TOKEN, (match) =>
			match[1] === "3" ? "3" : unquote(match))).toBe("12, 3");
	});

	it("tells the next replacement about the quotes already taken", async () => {
		const before: string[] = [];
		await replaceTokens('"{{X:1}}"{{X:2}}', TOKEN, ([, digit], written) => {
			before.push(written);
			return digit === "1" ? { withQuotes: "!" } : "";
		});
		expect(before).toEqual(['"', "!"]);
	});

	it("stops at the first replacement that fails", async () => {
		const seen: string[] = [];
		await expect(replaceTokens("{{X:1}}{{X:2}}", TOKEN, ([, digit]) => {
			seen.push(digit);
			throw new Error("dismissed");
		})).rejects.toThrow("dismissed");
		expect(seen).toEqual(["1"]);
	});
});

it("finds tokens without changing the pattern's own state", () => {
	const pattern = new RegExp(VALUE_SYNTAX, "g");
	pattern.lastIndex = 3;
	expect(tokensIn("{{VALUE}} {{value}}", pattern).map(({ index }) => index)).toEqual([0, 10]);
	expect(pattern.lastIndex).toBe(3);
});
