import { describe, it, expect } from "vitest";
import type { AIProvider } from "./Provider";
import { PROVIDER_PRESETS } from "./providerPresets";
import {
	CURRENT_MODEL_SEEDS,
	DefaultProviders,
	activeModelRef,
	cloneModelSeeds,
	sortModelsForDisplay,
	ensureProviderIds,
	getChatWire,
	getProviderKind,
	slugifyProviderId,
	uniqueProviderId,
} from "./Provider";

describe("getChatWire", () => {
	it("uses the Responses API only for OpenAI's own endpoint", () => {
		expect(getChatWire({ kind: "openai", endpoint: "https://api.openai.com/v1" })).toBe("openai-responses");
		// Legacy providers without an explicit kind infer it first.
		expect(getChatWire({ name: "OpenAI", endpoint: "https://api.openai.com/v1" })).toBe("openai-responses");
	});

	it("keeps Chat Completions for OpenAI-compatible endpoints and lookalike hosts", () => {
		expect(getChatWire({ kind: "openai", endpoint: "https://openrouter.ai/api/v1" })).toBe("openai");
		expect(getChatWire({ name: "OpenAI", endpoint: "https://proxy.example/v1" })).toBe("openai");
		expect(getChatWire({ kind: "openai", endpoint: "https://api.openai.com.evil.example/v1" })).toBe("openai");
		expect(getChatWire({ kind: "openai", endpoint: "https://evil.example/?h=api.openai.com" })).toBe("openai");
	});

	it("leaves Anthropic and Gemini alone, even on an OpenAI host", () => {
		expect(getChatWire({ kind: "anthropic", endpoint: "https://api.openai.com/v1" })).toBe("anthropic");
		expect(getChatWire({ kind: "gemini", endpoint: "https://generativelanguage.googleapis.com" })).toBe("gemini");
	});
});

describe("getProviderKind", () => {
	it("prefers an explicit kind", () => {
		expect(getProviderKind({ kind: "anthropic", name: "Whatever" })).toBe("anthropic");
		expect(getProviderKind({ kind: "openai", name: "Anthropic" })).toBe("openai");
	});

	it("infers anthropic from name or endpoint", () => {
		expect(getProviderKind({ name: "Anthropic" })).toBe("anthropic");
		expect(getProviderKind({ name: "My Claude", endpoint: "https://api.anthropic.com" })).toBe("anthropic");
		expect(getProviderKind({ name: "Claude Proxy", endpoint: "https://api.anthropic.com/v1/messages" })).toBe("anthropic");
		// scheme-less endpoints still parse
		expect(getProviderKind({ name: "X", endpoint: "api.anthropic.com" })).toBe("anthropic");
		// "host:port" without a scheme parses as an opaque `host:` scheme with no
		// hostname; it must still be read as the host, or this routes as OpenAI.
		expect(getProviderKind({ name: "X", endpoint: "api.anthropic.com:443/v1" })).toBe("anthropic");
	});

	it("infers gemini from name or endpoint", () => {
		expect(getProviderKind({ name: "Gemini" })).toBe("gemini");
		expect(
			getProviderKind({ name: "Google", endpoint: "https://generativelanguage.googleapis.com" }),
		).toBe("gemini");
	});

	it("matches the hostname precisely, not a substring of the URL (CodeQL js/incomplete-url-substring-sanitization)", () => {
		// The known host appearing in the path/query or as a fake subdomain prefix must NOT match.
		expect(getProviderKind({ name: "Evil", endpoint: "https://evil.com/?x=api.anthropic.com" })).toBe("openai");
		expect(getProviderKind({ name: "Evil", endpoint: "https://api.anthropic.com.attacker.example/v1" })).toBe("openai");
		expect(getProviderKind({ name: "Evil", endpoint: "https://generativelanguage.googleapis.com.evil.test" })).toBe("openai");
	});

	it("defaults unknown/OpenAI-compatible providers to openai", () => {
		expect(getProviderKind({ name: "Groq", endpoint: "https://api.groq.com/openai/v1" })).toBe("openai");
		expect(getProviderKind({ name: "OpenRouter" })).toBe("openai");
		expect(getProviderKind({ endpoint: "not a url" })).toBe("openai");
		expect(getProviderKind({})).toBe("openai");
	});
});

function bareProvider(name: string, id?: string): AIProvider {
	return {
		id,
		name,
		endpoint: "https://example.test",
		apiKey: "",
		models: [],
		modelSource: "providerApi",
	};
}

describe("slugifyProviderId", () => {
	it("lowercases and collapses non-alphanumerics to single dashes", () => {
		expect(slugifyProviderId("OpenAI")).toBe("openai");
		expect(slugifyProviderId("Hugging Face")).toBe("hugging-face");
		expect(slugifyProviderId("My  LLM! Proxy")).toBe("my-llm-proxy");
	});

	it("never emits a slash (the qualified-form delimiter) and never an empty id", () => {
		expect(slugifyProviderId("a/b/c")).toBe("a-b-c");
		expect(slugifyProviderId("///")).toBe("provider");
		expect(slugifyProviderId("")).toBe("provider");
	});
});

describe("uniqueProviderId / ensureProviderIds", () => {
	it("suffixes when the base id is taken", () => {
		const providers = [bareProvider("OpenAI", "openai")];
		expect(uniqueProviderId("openai", providers)).toBe("openai-2");
	});

	it("enforces the slug charset on any base, not just caller discipline", () => {
		expect(uniqueProviderId("My/Weird Provider", [])).toBe(
			"my-weird-provider",
		);
	});

	it("reassigns duplicate EXISTING ids so refs stay unambiguous (first keeps it)", () => {
		const providers = [
			bareProvider("OpenAI", "openai"),
			bareProvider("OpenAI Clone", "openai"),
		];

		expect(ensureProviderIds(providers)).toBe(true);
		expect(providers.map((p) => p.id)).toEqual(["openai", "openai-2"]);
	});

	it("assigns ids only to providers lacking one, uniquely, and reports changes", () => {
		const providers = [
			bareProvider("OpenAI", "openai"),
			bareProvider("Custom"),
			bareProvider("Custom"),
		];

		expect(ensureProviderIds(providers)).toBe(true);
		expect(providers.map((p) => p.id)).toEqual([
			"openai",
			"custom",
			"custom-2",
		]);
		// Second pass: nothing to do.
		expect(ensureProviderIds(providers)).toBe(false);
	});
});

describe("activeModelRef", () => {
	it("returns the ref only while it matches the legacy string", () => {
		const ref = { providerId: "openai", name: "gpt-4o" };
		expect(activeModelRef("gpt-4o", ref)).toBe(ref);
		// Drift: an older QuickAdd rewrote the string; the stale ref is inert.
		expect(activeModelRef("o3", ref)).toBeUndefined();
		expect(activeModelRef(undefined, ref)).toBeUndefined();
		expect(activeModelRef("gpt-4o", undefined)).toBeUndefined();
	});
});

describe("shipped model seeds", () => {
	// Values verified live on 2026-09-26: listed by /v1/models, a completion
	// succeeds, and temperature: 0.5 is rejected (400 unsupported_value).
	it("offer the GPT-6 generation on a fresh install, before any sync", () => {
		const openai = DefaultProviders.find((p) => p.id === "openai");
		const byName = new Map(openai?.models.map((m) => [m.name, m]));
		for (const name of [
			"gpt-6-sol",
			"gpt-6-luna",
			"gpt-6-astra",
			"gpt-5.6-sol",
			"gpt-5.6-luna",
			"gpt-5.6-terra",
		]) {
			expect(byName.get(name), name).toEqual({
				name,
				maxTokens: 1_050_000,
				maxOutputTokens: 128_000,
				supportsTemperature: false,
			});
		}
	});

	it("let the gpt-5.4 family keep a user's temperature (accepted live)", () => {
		for (const name of ["gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano"]) {
			const seed = CURRENT_MODEL_SEEDS.openai.find((m) => m.name === name);
			expect(seed?.supportsTemperature, name).toBe(true);
		}
		const gpt55 = CURRENT_MODEL_SEEDS.openai.find((m) => m.name === "gpt-5.5");
		expect(gpt55?.supportsTemperature).toBe(false);
	});

	it("exclude the retiring GPT-4o and GPT-4.1 models on a fresh install", () => {
		const openai = DefaultProviders.find((p) => p.id === "openai")!;
		const names = openai.models.map((model) => model.name);
		for (const name of ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini"]) {
			expect(names).not.toContain(name);
		}
	});

	it("exclude the retired o3 and o4-mini and the retiring Claude Opus 4.5 on a fresh install", () => {
		const openai = DefaultProviders.find((p) => p.id === "openai")!;
		const openaiNames = openai.models.map((model) => model.name);
		expect(openaiNames).not.toContain("o3");
		expect(openaiNames).not.toContain("o4-mini");

		// Anthropic is no built-in provider: its preset starts from this list.
		const anthropicNames = cloneModelSeeds("anthropic").map((model) => model.name);
		expect(anthropicNames).not.toContain("claude-opus-4-5");
	});

	it("no longer seed gemini-3-pro-preview, which Google shut down", () => {
		const names = CURRENT_MODEL_SEEDS.google.map((m) => m.name);
		expect(names).not.toContain("gemini-3-pro-preview");
		expect(names).toContain("gemini-3.8-flash");
	});

	it("list each model once per provider", () => {
		for (const [key, seeds] of Object.entries(CURRENT_MODEL_SEEDS)) {
			const names = seeds.map((m) => m.name);
			expect(new Set(names).size, key).toBe(names.length);
		}
	});
});

describe("sortModelsForDisplay", () => {
	it("puts current models newest first, then undated ones in stored order, then retired ones", () => {
		const models = [
			{ name: "hand-added", maxTokens: 1 },
			{ name: "gpt-4o", maxTokens: 1, releaseDate: "2024-05-13" },
			{ name: "o4-mini", maxTokens: 1, releaseDate: "2025-04-16", deprecated: true },
			{ name: "gpt-6-sol", maxTokens: 1, releaseDate: "2026-09-22" },
			{ name: "local-model", maxTokens: 1 },
			{ name: "gpt-5.5", maxTokens: 1, releaseDate: "2026-04-23" },
		];

		expect(sortModelsForDisplay(models).map((m) => m.name)).toEqual([
			"gpt-6-sol",
			"gpt-5.5",
			"gpt-4o",
			"hand-added",
			"local-model",
			"o4-mini",
		]);
		// Display order only: the stored list is untouched.
		expect(models[0].name).toBe("hand-added");
	});
});

describe("DefaultProviders", () => {
	// A fresh install's built-in providers and the same providers added from the
	// picker must discover models the same way.
	it("discover models like the matching preset", () => {
		for (const provider of DefaultProviders) {
			const preset = PROVIDER_PRESETS.find((p) => p.id === provider.id);
			expect(preset, provider.name).toBeDefined();
			expect(provider.modelSource, provider.name).toBe(preset?.modelSource);
		}
	});
});
