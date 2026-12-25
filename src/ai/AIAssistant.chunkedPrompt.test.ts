import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AIProvider } from "./Provider";
import type { App } from "obsidian";
import type { CommonResponse } from "./providerRequest";

const storeState = vi.hoisted(() => ({
	disableOnlineFeatures: false,
}));

const mocks = vi.hoisted(() => ({
	makeRequest: vi.fn(),
	openAIRequest: vi.fn(),
	isLikelyContextLimitError: vi.fn(),
}));

vi.mock("src/settingsStore", () => ({
	settingsStore: {
		getState: () => storeState,
	},
}));

vi.mock("./OpenAIRequest", () => ({
	OpenAIRequest: mocks.openAIRequest,
}));

vi.mock("./providerErrors", () => ({
	isLikelyContextLimitError: mocks.isLikelyContextLimitError,
}));

const { ChunkedPrompt } = await import("./chunkedPrompt");

function makeApp(): App {
	return {} as App;
}

function response(content: string): CommonResponse {
	return {
		id: content,
		model: "test-model",
		content,
		usage: {
			promptTokens: 1,
			completionTokens: 1,
			totalTokens: 2,
		},
		stopReason: "stop",
		stopSequence: null,
		created: Date.now(),
	};
}

function makeSettings(overrides: Partial<Parameters<typeof ChunkedPrompt>[1]> = {}) {
	return {
		apiKey: "key",
		model: { name: "test-model", maxTokens: 1000 },
		provider: {
			name: "TestProvider",
			endpoint: "https://example.test/v1",
			apiKey: "",
			models: [],
			modelSource: "providerApi",
		} as AIProvider,
		outputVariableName: "output",
		showAssistantMessages: false,
		systemPrompt: "system",
		modelOptions: {},
		text: "alpha beta",
		promptTemplate: "Chunk: {{VALUE:chunk}}",
		chunkSeparator: /\n/g,
		resultJoiner: "|",
		shouldMerge: true,
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	storeState.disableOnlineFeatures = false;
	mocks.openAIRequest.mockReturnValue(mocks.makeRequest);
	mocks.isLikelyContextLimitError.mockImplementation((error: unknown) =>
		error instanceof Error && /context/i.test(error.message)
	);
	mocks.makeRequest.mockImplementation(async (prompt: string) =>
		response(`response:${prompt}`)
	);
});

// Prompts are produced by the formatter (serialized), one call per chunk, so a
// simple interpolating formatter is all most of these tests need.
const chunkFormatter = vi.fn(
	async (_template: string, variables: { [k: string]: unknown }) =>
		`Chunk: ${variables.chunk}`
);

describe("ChunkedPrompt", () => {
	it("splits over-budget chunks by estimate before sending", async () => {
		await ChunkedPrompt(
			makeApp(),
			makeSettings({
				text: "alpha beta gamma delta epsilon zeta eta theta",
				maxChunkTokens: 8,
				shouldMerge: false,
			}),
			chunkFormatter
		);

		const sentPrompts = mocks.makeRequest.mock.calls.map(([prompt]) => prompt);
		expect(sentPrompts.length).toBeGreaterThan(1);
		expect(sentPrompts.join("")).toContain("alpha");
		expect(sentPrompts.join("")).toContain("delta");
	});

	it("throws before dispatch when prompt overhead exceeds the whole context window", async () => {
		// Overhead-heavy template: the rendered template alone exceeds the model's
		// entire context window (read straight off the model), so no completion
		// could ever fit.
		const overheadFormatter = vi.fn(
			async () => "static prompt overhead that consumes the whole model budget"
		);

		await expect(
			ChunkedPrompt(
				makeApp(),
				makeSettings({ model: { name: "test-model", maxTokens: 10 } }),
				overheadFormatter
			)
		).rejects.toThrow(/exceeds the model's entire context window/);
		expect(mocks.makeRequest).not.toHaveBeenCalled();
	});

	it("splits and retries a chunk when the provider rejects it for context length", async () => {
		mocks.makeRequest.mockImplementation(async (prompt: string) => {
			if (prompt === "Chunk: alpha beta") {
				throw new Error("maximum context length exceeded");
			}

			return response(`response:${prompt}`);
		});

		const result = await ChunkedPrompt(
			makeApp(),
			makeSettings(),
			chunkFormatter
		);

		expect(result.output).toBe("response:Chunk: alpha |response:Chunk: beta");
		expect(mocks.makeRequest).toHaveBeenCalledTimes(3);
		expect(mocks.makeRequest).toHaveBeenNthCalledWith(1, "Chunk: alpha beta");
		expect(mocks.makeRequest).toHaveBeenNthCalledWith(2, "Chunk: alpha ");
		expect(mocks.makeRequest).toHaveBeenNthCalledWith(3, "Chunk: beta");
	});

	it("does not split non-context provider errors", async () => {
		mocks.makeRequest.mockRejectedValue(new Error("network down"));

		await expect(
			ChunkedPrompt(makeApp(), makeSettings(), chunkFormatter)
		).rejects.toThrow("network down");
		expect(mocks.makeRequest).toHaveBeenCalledTimes(1);
	});

	// Finding #1 (regression): the formatter must not be re-entered concurrently.
	// A formatter that mutates a shared variables map (as the real quickAddApi
	// formatter does) would otherwise let concurrent chunks overwrite each other's
	// `chunk` value before it is read.
	it("renders each chunk into its own prompt even with a shared-map formatter", async () => {
		const shared = { chunk: "" };
		const sharedMapFormatter = vi.fn(
			async (_template: string, variables: { [k: string]: unknown }) => {
				shared.chunk = String(variables.chunk);
				// Async work between write and read — a sibling render would
				// overwrite shared.chunk here if the formatter were re-entered.
				await Promise.resolve();
				await Promise.resolve();
				return `Chunk: ${shared.chunk}`;
			}
		);

		await ChunkedPrompt(
			makeApp(),
			makeSettings({
				text: "alpha\nbeta",
				chunkSeparator: /\n/g,
				shouldMerge: false,
			}),
			sharedMapFormatter
		);

		const sentPrompts = mocks.makeRequest.mock.calls.map(
			([prompt]) => prompt as string
		);
		expect(new Set(sentPrompts)).toEqual(
			new Set(["Chunk: alpha", "Chunk: beta"])
		);
	});

	// Finding #9 (regression): a tiny-context model with tiny input must not be
	// rejected locally — the provider is the source of truth.
	it("attempts tiny input on a tiny-context model instead of failing locally", async () => {
		await ChunkedPrompt(
			makeApp(),
			makeSettings({
				model: { name: "test-model", maxTokens: 16 },
				systemPrompt: "",
				text: "ok",
				promptTemplate: "{{VALUE:chunk}}",
			}),
			chunkFormatter
		);

		expect(mocks.makeRequest.mock.calls.length).toBeGreaterThanOrEqual(1);
	});

	it("sends every chunk of an input that needs more than 500 requests", async () => {
		vi.useFakeTimers();
		try {
			const run = ChunkedPrompt(
				makeApp(),
				makeSettings({ text: "a".repeat(2404), maxChunkTokens: 1, shouldMerge: false }),
				chunkFormatter
			);
			await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
			await run;
		} finally {
			vi.useRealTimers();
		}

		const sent = mocks.makeRequest.mock.calls.map(([prompt]) => String(prompt).slice("Chunk: ".length));
		expect(sent.length).toBeGreaterThan(600);
		expect(sent.join("")).toBe("a".repeat(2404));
	});

	it("stops splitting when the provider rejects even the smallest chunk", async () => {
		mocks.makeRequest.mockRejectedValue(new Error("maximum context length exceeded"));
		vi.useFakeTimers();
		try {
			const run = ChunkedPrompt(makeApp(), makeSettings({ text: "a".repeat(1024) }), chunkFormatter);
			const outcome = expect(run).rejects.toThrow(/context length/);
			await vi.runAllTimersAsync();
			await outcome;
		} finally {
			vi.useRealTimers();
		}
		// One request per halving, 1024 characters down to 1.
		expect(mocks.makeRequest).toHaveBeenCalledTimes(11);
	});

	it("asks for a chunk size when the model's context window is unknown", async () => {
		const model = { name: "mystery" };
		await expect(ChunkedPrompt(makeApp(), makeSettings({ model }), chunkFormatter))
			.rejects.toThrow(/context window of mystery/);
		expect(mocks.makeRequest).not.toHaveBeenCalled();

		await ChunkedPrompt(makeApp(), makeSettings({ model, maxChunkTokens: 100 }), chunkFormatter);
		expect(mocks.makeRequest).toHaveBeenCalledTimes(1);
	});

	it("merges many short lines into a few prompts", async () => {
		const text = Array.from({ length: 501 }, () => "x").join("\n");

		const result = await ChunkedPrompt(
			makeApp(),
			makeSettings({ text, shouldMerge: true, chunkSeparator: /\n/g }),
			chunkFormatter
		);

		expect(result.output).toBeDefined();
		const calls = mocks.makeRequest.mock.calls.length;
		expect(calls).toBeGreaterThanOrEqual(1);
		expect(calls).toBeLessThan(501);
	});

	it.each([
		["re-inserts the consumed separator between merged chunks", "Line one\nLine two", /\n/g, "Chunk: Line one\nLine two"],
		["preserves paragraph boundaries (empty chunks) when merging", "A\n\nB", /\n/g, "Chunk: A\n\nB"],
		["re-inserts a custom string separator between merged chunks", "first---second", "---" as unknown as RegExp, "Chunk: first---second"],
		// Captures already survive as chunks and must not be inserted twice.
		["keeps capture-group separators unchanged (captures already survive as chunks)", "a\nb", /(\n)/g, "Chunk: a\nb"],
		["supports u-flag-only separator syntax", "one\u{1F600}two", /[\u{1F600}-\u{1F64F}]/gu, "Chunk: one\u{1F600}two"],
		// Wrapping an octal escape in a capture would turn it into a backreference.
		["keeps octal-escape separators on the historical path", "z a\x01z tail", new RegExp("a\\1", "g"), "Chunk: z z tail"],
	] as const)("%s", async (_name, text, chunkSeparator, expected) => {
		await ChunkedPrompt(makeApp(), makeSettings({ text, shouldMerge: true, chunkSeparator }), chunkFormatter);
		const sentPrompts = mocks.makeRequest.mock.calls.map(([prompt]) => prompt as string);
		expect(sentPrompts).toEqual([expected]);
	});

	it.each([
		["budgets long re-inserted separators instead of a flat +1", "\n===CHUNK-BOUNDARY===\n\n\n\n\n", 16],
		["does not leak a separator across a merge-group boundary", "\n", 8],
	] as const)("%s", async (_name, separator, maxChunkTokens) => {
		// Each line costs 5 tokens; including either separator exceeds the group budget.
		const line = "aaaaaaaaaaaaaaaaaaaa";
		await ChunkedPrompt(makeApp(), makeSettings({
			text: [line, line, line].join(separator),
			maxChunkTokens,
			shouldMerge: true,
			chunkSeparator: separator === "\n" ? /\n/g : separator as unknown as RegExp,
		}), chunkFormatter);
		const sentPrompts = mocks.makeRequest.mock.calls.map(([prompt]) => prompt as string);
		expect(sentPrompts).toEqual([`Chunk: ${line}`, `Chunk: ${line}`, `Chunk: ${line}`]);
	});

	// Iter-2 consensus regression: VALUE modifiers (e.g. case:upper) must apply to
	// the real chunk value — the previous sentinel approach sent the placeholder.
	it("applies VALUE modifiers to each chunk's real text", async () => {
		const upperCasingFormatter = vi.fn(
			async (_template: string, variables: { [k: string]: unknown }) =>
				`Slug: ${String(variables.chunk).toUpperCase()}`
		);

		await ChunkedPrompt(
			makeApp(),
			makeSettings({
				text: "alpha\nbeta",
				promptTemplate: "Slug: {{VALUE:chunk|case:upper}}",
				chunkSeparator: /\n/g,
				shouldMerge: false,
			}),
			upperCasingFormatter
		);

		const sentPrompts = mocks.makeRequest.mock.calls.map(
			([prompt]) => prompt as string
		);
		expect(new Set(sentPrompts)).toEqual(
			new Set(["Slug: ALPHA", "Slug: BETA"])
		);
	});

	it.each([
		["throws when the template does not reference the chunk", "Summarize the document.", chunkFormatter],
		["throws when the template references a different variable, not chunk", "Summarize {{VALUE:chunk-id}}", chunkFormatter],
		["throws when a dynamic token renders a prompt without the chunk", "Summarize {{MACRO:today}}", vi.fn(async () => "Summarize today's notes.")],
	] as const)("%s", async (_name, promptTemplate, formatter) => {
		await expect(ChunkedPrompt(makeApp(), makeSettings({ promptTemplate }), formatter))
			.rejects.toThrow(/does not reference the chunk/);
		expect(mocks.makeRequest).not.toHaveBeenCalled();
	});

	it("accepts a chunk token whose option pipe is escaped in a table cell (#2197)", async () => {
		await ChunkedPrompt(makeApp(), makeSettings({
			promptTemplate: "| Text |\n| --- |\n| {{VALUE:chunk\\|case:upper}} |",
			shouldMerge: false,
		}), chunkFormatter);

		expect(mocks.makeRequest).toHaveBeenCalled();
	});

	it.each([
		["allows a dynamic token when rendering injects the chunk value", false, ["Dynamic: alpha", "Dynamic: beta"]],
		["allows a dynamic token when rendering injects a transformed chunk value", true, ["Dynamic: ALPHA", "Dynamic: BETA"]],
	] as const)("%s", async (_name, uppercase, expected) => {
		const dynamicFormatter = vi.fn(async (_template: string, variables: { [k: string]: unknown }) => {
			const chunk = String(variables.chunk);
			return `Dynamic: ${uppercase ? chunk.toUpperCase() : chunk}`;
		});
		await ChunkedPrompt(makeApp(), makeSettings({
			text: "alpha\nbeta",
			promptTemplate: "{{MACRO:chunk-template}}",
			chunkSeparator: /\n/g,
			shouldMerge: false,
		}), dynamicFormatter);
		const sentPrompts = mocks.makeRequest.mock.calls.map(([prompt]) => prompt as string);
		expect(new Set(sentPrompts)).toEqual(new Set(expected));
	});

	// Iter-3 regression (high): a formatter failure on one chunk must trip the
	// terminal-failure gate so sibling chunks stop instead of dispatching.
	it("stops sibling chunks when a formatter render fails", async () => {
		const failingFormatter = vi.fn(
			async (_template: string, variables: { [k: string]: unknown }) => {
				if (variables.chunk === "beta") throw new Error("macro blew up");
				return `Chunk: ${variables.chunk}`;
			}
		);

		await expect(
			ChunkedPrompt(
				makeApp(),
				makeSettings({
					text: "alpha\nbeta\ngamma",
					chunkSeparator: /\n/g,
					shouldMerge: false,
				}),
				failingFormatter
			)
		).rejects.toThrow("macro blew up");

		// gamma must not dispatch after beta's render failed terminally.
		expect(mocks.makeRequest.mock.calls.length).toBeLessThan(3);
	});
});
