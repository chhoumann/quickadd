import { beforeEach, describe, expect, it, vi } from "vitest";

const storeState = vi.hoisted(() => ({ disableOnlineFeatures: false }));
const requestUrlMock = vi.hoisted(() => vi.fn());

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	requestUrl: requestUrlMock,
}));

vi.mock("src/settingsStore", () => ({
	settingsStore: { getState: () => storeState },
}));

const VALID = {
	openai: {
		id: "openai",
		name: "OpenAI",
		models: { "gpt-a": { id: "gpt-a" } },
	},
};

/** Fresh module = empty memory cache (as after an Obsidian restart). */
async function loadFetch() {
	vi.resetModules();
	const mod = await import("./modelsDirectory");
	return mod.fetchModelsDevDirectory;
}

describe("fetchModelsDevDirectory validation", () => {
	beforeEach(() => {
		requestUrlMock.mockReset();
		storeState.disableOnlineFeatures = false;
	});

	it("asks whether its copy changed and downloads the directory again only then", async () => {
		const fetch = await loadFetch();
		const updated = { openai: { ...VALID.openai, models: { "gpt-b": { id: "gpt-b" } } } };
		requestUrlMock
			.mockResolvedValueOnce({ status: 200, json: VALID, headers: { ETag: '"v1"' } })
			.mockResolvedValueOnce({ status: 304, headers: {} })
			.mockResolvedValueOnce({ status: 200, json: updated, headers: { etag: '"v2"' } });

		expect(await fetch()).toEqual(VALID);
		expect(await fetch()).toEqual(VALID);
		expect(await fetch()).toEqual(updated);
		expect(requestUrlMock.mock.calls.map(([request]) => request.headers)).toEqual([
			undefined,
			{ "If-None-Match": '"v1"' },
			{ "If-None-Match": '"v1"' },
		]);
	});

	it("reports a failed refresh, while its copy still fills in model metadata", async () => {
		vi.resetModules();
		const { fetchModelsDevDirectory: fetch, enrichModelsWithDirectoryMetadata } = await import("./modelsDirectory");
		const known = { openai: { ...VALID.openai, models: { "gpt-a": { id: "gpt-a", limit: { context: 1000 } } } } };
		requestUrlMock
			.mockResolvedValueOnce({ status: 200, json: known })
			.mockRejectedValue(new Error("offline"));

		await fetch();
		await expect(fetch()).rejects.toThrow("offline");
		expect(await enrichModelsWithDirectoryMetadata("https://api.openai.com/v1", [{ name: "gpt-a" }]))
			.toEqual([{ name: "gpt-a", maxTokens: 1000 }]);
	});

	it.each([
		["an array body", []],
		["an empty object", {}],
		["a provider without models", { openai: { id: "openai", name: "OpenAI" } }],
	])("rejects %s without poisoning the memory cache", async (_label, body) => {
		const fetch = await loadFetch();
		requestUrlMock
			.mockResolvedValueOnce({ status: 200, json: body })
			.mockResolvedValueOnce({ status: 200, json: VALID });

		await expect(fetch()).rejects.toThrow(/unexpected response/);
		expect(await fetch()).toEqual(VALID);
		expect(requestUrlMock).toHaveBeenCalledTimes(2);
	});

	it("drops only the malformed providers and keeps the rest", async () => {
		const fetch = await loadFetch();
		const body = {
			...VALID,
			broken: { id: "broken", name: "Broken" },
			nullModels: { id: "nullModels", name: "Null", models: null },
		};
		requestUrlMock.mockResolvedValueOnce({ status: 200, json: body });

		expect(await fetch()).toEqual(VALID);
	});

	it("keeps the online-features gate", async () => {
		const fetch = await loadFetch();
		storeState.disableOnlineFeatures = true;

		await expect(fetch()).rejects.toThrow(/Online features are turned off/);
		expect(requestUrlMock).not.toHaveBeenCalled();
	});
});
