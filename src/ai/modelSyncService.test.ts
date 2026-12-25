import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AIProvider } from "./Provider";

const storeState = vi.hoisted(() => ({
	disableOnlineFeatures: false,
	ai: {
		providers: [] as unknown[],
	},
}));

const mocks = vi.hoisted(() => ({
	discoverProviderModelsMock: vi.fn(),
	resolveProviderApiKeyMock: vi.fn(async () => "key"),
	logMessageMock: vi.fn(),
}));

vi.mock("obsidian", () => ({}));

vi.mock("src/settingsStore", () => ({
	settingsStore: {
		getState: () => storeState,
		setState: (update: unknown) => {
			const next =
				typeof update === "function"
					? (update as (s: unknown) => unknown)(storeState)
					: update;
			Object.assign(storeState, next);
			return storeState;
		},
	},
}));

vi.mock("./modelDiscoveryService", () => ({
	discoverProviderModels: mocks.discoverProviderModelsMock,
}));

vi.mock("./providerSecrets", () => ({
	resolveProviderApiKey: mocks.resolveProviderApiKeyMock,
}));

vi.mock("src/logger/logManager", () => ({
	log: { logMessage: mocks.logMessageMock, logError: vi.fn() },
}));

const { autoSyncEnabledProviders, diffModelLists, latestModelSync, syncProviderModels } = await import(
	"./modelSyncService"
);

function makeProvider(overrides: Partial<AIProvider> = {}): AIProvider {
	return {
		id: "openai",
		name: "OpenAI",
		endpoint: "https://api.openai.com/v1",
		apiKey: "",
		models: [{ name: "gpt-4o", maxTokens: 4096 }],
		autoSyncModels: true,
		modelSource: "modelsDev",
		...overrides,
	};
}

describe("syncProviderModels", () => {
	beforeEach(() => {
		mocks.discoverProviderModelsMock.mockReset();
	});

	it("reports added and metadata-updated counts", async () => {
		mocks.discoverProviderModelsMock.mockResolvedValue([
			{ name: "gpt-4o", maxTokens: 128000, maxOutputTokens: 16384 },
			{ name: "gpt-5.5", maxTokens: 1050000 },
		]);
		const provider = makeProvider();

		const result = await syncProviderModels(undefined, provider);

		expect(result).toMatchObject({ added: 1, updated: 1 });
		expect(provider.lastModelSync).toEqual({ at: expect.any(Number) });
		expect(result.discovered.map((m) => m.name)).toEqual(["gpt-4o", "gpt-5.5"]);
		expect(provider.models.map((m) => m.name)).toEqual([
			"gpt-4o",
			"gpt-5.5",
		]);
		expect(provider.models[0].maxTokens).toBe(128000);
	});
});

describe("diffModelLists", () => {
	it("counts by name, not by length, so a list that lost entries still reports additions", () => {
		// The before list has a model the after list lacks (deleted mid-sync) and
		// vice versa: a length delta would report 0 new models.
		const before = [
			{ name: "gpt-4o", maxTokens: 128000 },
			{ name: "removed-by-user", maxTokens: 1000 },
			{ name: "o3", maxTokens: 200000, supportsTemperature: false },
		];
		const after = [
			{ name: "gpt-4o", maxTokens: 128000, maxOutputTokens: 16384 },
			{ name: "o3", maxTokens: 200000, supportsTemperature: false },
			{ name: "gpt-6-sol", maxTokens: 1050000 },
		];

		expect(diffModelLists(before, after)).toEqual({ added: 1, updated: 1 });
		expect(diffModelLists(after, after)).toEqual({ added: 0, updated: 0 });
	});
});

describe("autoSyncEnabledProviders", () => {
	beforeEach(() => {
		mocks.discoverProviderModelsMock.mockReset();
		storeState.disableOnlineFeatures = false;
		storeState.ai.providers = [makeProvider()];
	});

	it("merges results into the CURRENT state, preserving edits made during the sync", async () => {
		// While discovery is in flight, the user renames a model list entry and
		// adds a second provider. Neither edit may be lost.
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [
				{
					...makeProvider(),
					models: [
						{ name: "gpt-4o", maxTokens: 4096 },
						{ name: "user-added", maxTokens: 1234 },
					],
				},
				makeProvider({
					id: "custom",
					name: "Custom",
					endpoint: "http://x",
					autoSyncModels: false,
				}),
			];
			return [{ name: "gpt-5.5", maxTokens: 1050000 }];
		});

		await autoSyncEnabledProviders(undefined);

		const providers = storeState.ai.providers as AIProvider[];
		expect(providers).toHaveLength(2);
		const openai = providers[0];
		expect(openai.models.map((m) => m.name)).toEqual([
			"gpt-4o",
			"user-added",
			"gpt-5.5",
		]);
	});

	it("records a failed background sync on the provider without touching its models", async () => {
		mocks.discoverProviderModelsMock.mockRejectedValue(new Error("status 503"));

		await autoSyncEnabledProviders(undefined);

		const [openai] = storeState.ai.providers as AIProvider[];
		expect(openai.models.map((m) => m.name)).toEqual(["gpt-4o"]);
		expect(openai.lastModelSync?.error).toBe("status 503");
		expect(openai.lastModelSync?.at).toBeGreaterThan(0);
	});

	it("stores a nonempty error when the thrown Error has an empty message", async () => {
		mocks.discoverProviderModelsMock.mockRejectedValue(new Error(""));

		await autoSyncEnabledProviders(undefined);

		const [openai] = storeState.ai.providers as AIProvider[];
		expect(openai.models.map((m) => m.name)).toEqual(["gpt-4o"]);
		expect(openai.lastModelSync?.error).toBeTruthy();
		expect(openai.lastModelSync?.error).not.toBe("");
	});

	it("keys sync results by provider id, not name+endpoint", async () => {
		const work = makeProvider({
			id: "openai-work",
			apiKey: "work-key",
			models: [{ name: "gpt-4o", maxTokens: 1 }],
		});
		const personal = makeProvider({
			id: "openai-personal",
			apiKey: "personal-key",
			models: [{ name: "gpt-4o", maxTokens: 1 }],
		});
		storeState.ai.providers = [work, personal];

		mocks.discoverProviderModelsMock.mockImplementation(
			async (provider: AIProvider) => {
				if (provider.id === "openai-work") {
					throw new Error("work key revoked");
				}
				return [{ name: "gpt-6-sol", maxTokens: 1050000 }];
			},
		);

		await autoSyncEnabledProviders(undefined);

		const [workAfter, personalAfter] = storeState.ai.providers as AIProvider[];
		expect(workAfter.id).toBe("openai-work");
		expect(workAfter.lastModelSync?.error).toBe("work key revoked");
		expect(workAfter.models.map((m) => m.name)).toEqual(["gpt-4o"]);
		expect(personalAfter.id).toBe("openai-personal");
		expect(personalAfter.lastModelSync?.error).toBeUndefined();
		expect(personalAfter.models.map((m) => m.name)).toEqual([
			"gpt-4o",
			"gpt-6-sol",
		]);
	});

	it("never adds a model the directory marks deprecated", async () => {
		mocks.discoverProviderModelsMock.mockResolvedValue([
			{ name: "gpt-4o", maxTokens: 128000, deprecated: true },
			{ name: "o1", maxTokens: 200000, deprecated: true },
			{ name: "gpt-6-sol", maxTokens: 1050000 },
		]);

		await autoSyncEnabledProviders(undefined);

		const [openai] = storeState.ai.providers as AIProvider[];
		expect(openai.models.map((m) => [m.name, !!m.deprecated])).toEqual([
			["gpt-4o", true],
			["gpt-6-sol", false],
		]);
		expect(openai.lastModelSync?.error).toBeUndefined();
	});

	it("drops results for providers the user removed mid-sync", async () => {
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [];
			return [{ name: "gpt-5.5", maxTokens: 1050000 }];
		});

		await autoSyncEnabledProviders(undefined);

		expect(storeState.ai.providers).toEqual([]);
	});

	it("syncs on every pass, but leaves the settings alone when nothing changed", async () => {
		mocks.discoverProviderModelsMock.mockResolvedValue([{ name: "gpt-5.5", maxTokens: 1050000 }]);
		await autoSyncEnabledProviders(undefined);
		const settings = storeState.ai;
		const [stored] = storeState.ai.providers as AIProvider[];
		stored.lastModelSync = { at: 1 };

		await autoSyncEnabledProviders(undefined);

		expect(mocks.discoverProviderModelsMock).toHaveBeenCalledTimes(2);
		expect(storeState.ai).toBe(settings);
		expect(stored.lastModelSync).toEqual({ at: 1 });
		// The settings page still shows the check that just happened.
		expect(latestModelSync(stored)?.at).toBeGreaterThan(1);
	});

	it("forgets an unchanged sync once a connection edit clears the stored outcome", async () => {
		storeState.ai.providers = [makeProvider({ id: "edited", lastModelSync: { at: 1 } })];
		mocks.discoverProviderModelsMock.mockResolvedValue([]);
		await autoSyncEnabledProviders(undefined);
		const [stored] = storeState.ai.providers as AIProvider[];
		expect(latestModelSync(stored)?.at).toBeGreaterThan(1);

		expect(latestModelSync({ ...stored, lastModelSync: undefined })).toBeUndefined();
	});

	it("records an unchanged sync as a recovery when another sync failed meanwhile", async () => {
		storeState.ai.providers = [makeProvider({ lastModelSync: { at: 1 } })];
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [makeProvider({ lastModelSync: { at: 2, error: "page sync failed" } })];
			return [];
		});
		await autoSyncEnabledProviders(undefined);
		const [stored] = storeState.ai.providers as AIProvider[];
		expect(stored.lastModelSync).toEqual({ at: expect.any(Number) });
	});

	it("does not bring back a model the user deleted during the sync", async () => {
		storeState.ai.providers = [makeProvider({ models: [{ name: "gpt-4o" }, { name: "mine" }], lastModelSync: { at: 1 } })];
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [makeProvider({ models: [{ name: "gpt-4o" }], lastModelSync: { at: 1 } })];
			return [{ name: "gpt-6-sol" }];
		});
		await autoSyncEnabledProviders(undefined);
		expect((storeState.ai.providers as AIProvider[])[0].models.map((m) => m.name)).toEqual(["gpt-4o", "gpt-6-sol"]);
	});

	it("shows when a repeated failure last happened without saving it", async () => {
		storeState.ai.providers = [makeProvider({ lastModelSync: { at: 1, error: "offline" } })];
		mocks.discoverProviderModelsMock.mockRejectedValue(new Error("offline"));
		const settings = storeState.ai;
		await autoSyncEnabledProviders(undefined);
		expect(storeState.ai).toBe(settings);
		const shown = latestModelSync((storeState.ai.providers as AIProvider[])[0]);
		expect(shown).toEqual({ at: expect.any(Number), error: "offline" });
		expect(shown?.at).toBeGreaterThan(1);
	});

	it("drops a result from a connection the user has since changed", async () => {
		storeState.ai.providers = [makeProvider({ lastModelSync: { at: 1 } })];
		const edited = makeProvider({ endpoint: "https://other.test/v1" });
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [edited];
			return [{ name: "old-connection-model" }];
		});
		await autoSyncEnabledProviders(undefined);
		expect(storeState.ai.providers).toEqual([edited]);
	});

	it("keeps a newer outcome the provider's page recorded meanwhile", async () => {
		storeState.ai.providers = [makeProvider({ lastModelSync: { at: 1 } })];
		const newer = { at: Date.now() + 60_000, error: "page sync failed" };
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [makeProvider({ lastModelSync: newer })];
			return [{ name: "gpt-6-sol" }];
		});
		await autoSyncEnabledProviders(undefined);
		const [stored] = storeState.ai.providers as AIProvider[];
		expect(stored.lastModelSync).toEqual(newer);
		expect(stored.models.map((m) => m.name)).toContain("gpt-6-sol");
	});

	it("leaves the models of a newer successful sync alone", async () => {
		storeState.ai.providers = [makeProvider({ lastModelSync: { at: 1 } })];
		const refreshed = makeProvider({
			models: [{ name: "gpt-4o", maxTokens: 200000 }],
			lastModelSync: { at: Date.now() + 60_000 },
		});
		mocks.discoverProviderModelsMock.mockImplementation(async () => {
			storeState.ai.providers = [refreshed];
			return [{ name: "gpt-4o", maxTokens: 100000 }];
		});
		await autoSyncEnabledProviders(undefined);
		expect(storeState.ai.providers).toEqual([refreshed]);
	});

	it("respects the online-features gate", async () => {
		storeState.disableOnlineFeatures = true;
		expect(await autoSyncEnabledProviders(undefined)).toEqual([]);
		expect(mocks.discoverProviderModelsMock).not.toHaveBeenCalled();
	});
});
