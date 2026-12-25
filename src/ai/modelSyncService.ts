import type { App } from "obsidian";
import { log } from "src/logger/logManager";
import { settingsStore } from "src/settingsStore";
import { discoverProviderModels } from "./modelDiscoveryService";
import { mergeSyncedModels } from "./modelsDirectory";
import type { AIProvider, Model } from "./Provider";
import { resolveProviderApiKey } from "./providerSecrets";

/**
 * When a background sync last ended as the one before it (models unchanged, or
 * the same failure), by provider identity. Kept out of the settings: rewriting data.json on every launch could
 * overwrite newer settings that a sync service has yet to deliver.
 */
const repeatedSyncs = new Map<string, number>();

/** The provider's last sync, including one that ended as the stored one did. */
export function latestModelSync(provider: AIProvider): AIProvider["lastModelSync"] {
	const stored = provider.lastModelSync;
	const repeatedAt = repeatedSyncs.get(providerIdentity(provider));
	// A connection edit clears the stored outcome: the new connection has none yet.
	return repeatedAt !== undefined && stored && repeatedAt > stored.at
		? { ...stored, at: repeatedAt }
		: stored;
}

interface ProviderSyncOutcome {
	provider: string;
	added: number;
	updated: number;
	/** Message when this provider's sync failed; undefined on success. */
	error?: string;
}

/**
 * How `after` differs from `before`, matched by model name: entries that are
 * new, and entries whose metadata (context/output/sampling) changed.
 */
export function diffModelLists(
	before: Model[],
	after: Model[],
): { added: number; updated: number } {
	const beforeByName = new Map(before.map((m) => [m.name, JSON.stringify(m)]));
	let added = 0;
	let updated = 0;
	for (const model of after) {
		const prev = beforeByName.get(model.name);
		if (prev === undefined) added += 1;
		else if (prev !== JSON.stringify(model)) updated += 1;
	}
	return { added, updated };
}

/**
 * Discover the provider's current models and merge them into its list:
 * new models are appended, existing ones get their context/output/sampling
 * metadata refreshed; models marked deprecated upstream are never added.
 * Mutates `provider.models` and records `provider.lastModelSync` (also on
 * failure, before rethrowing); never removes entries.
 * Returns what this call changed plus the discovered list, so callers holding
 * another copy of the provider (e.g. an edit snapshot) can merge it too.
 */
export async function syncProviderModels(
	app: App | undefined,
	provider: AIProvider,
): Promise<{ added: number; updated: number; discovered: Model[] }> {
	let discovered: Model[];
	try {
		const apiKey = await resolveProviderApiKey(app, provider);
		discovered = await discoverProviderModels(provider, apiKey);
	} catch (err) {
		provider.lastModelSync = {
			at: Date.now(),
			error: syncFailureMessage(err),
		};
		throw err;
	}
	const before = provider.models;
	provider.models = mergeSyncedModels(provider.models, discovered);
	provider.lastModelSync = { at: Date.now() };
	return { ...diffModelLists(before, provider.models), discovered };
}

/**
 * Sync one stored provider and merge the result into the store by id. The
 * request runs against a detached copy, and the discovered models are merged
 * into the provider as it is when the request returns, so edits made in the
 * meantime survive (a model the user deleted comes back only if the source
 * still lists it). The outcome is recorded in `lastModelSync` either way.
 * Rethrows on failure; resolves to the discovered models, or null when the
 * provider was removed, or its connection edited, before the request returned.
 */
export async function syncStoredProvider(
	app: App | undefined,
	providerId: string,
): Promise<Model[] | null> {
	const stored = settingsStore
		.getState()
		.ai.providers.find((p) => p.id === providerId);
	if (!stored) return null;
	const copy: AIProvider = {
		...stored,
		models: stored.models.map((model) => ({ ...model })),
	};

	let discovered: Model[] | undefined;
	let failure: { error: unknown } | undefined;
	try {
		({ discovered } = await syncProviderModels(app, copy));
	} catch (error) {
		failure = { error };
	}

	let present = false;
	settingsStore.setState((current) => ({
		ai: {
			...current.ai,
			providers: current.ai.providers.map((provider) => {
				if (provider.id !== providerId) return provider;
				if (!sameConnection(stored, provider)) return provider;
				present = true;
				return {
					...provider,
					models: discovered
						? mergeSyncedModels(provider.models, discovered)
						: provider.models,
					lastModelSync: copy.lastModelSync,
				};
			}),
		},
	}));

	if (!present) return null;
	if (failure) throw failure.error;
	return discovered ?? [];
}

/**
 * Nonempty message for a failed sync. An empty `Error("")` message must not
 * be stored as `error: ""` — consumers treat that as success via truthiness.
 */
function syncFailureMessage(err: unknown): string {
	const message = (err as Error)?.message;
	if (typeof message === "string" && message.length > 0) return message;
	const asString = String(err);
	return asString.length > 0 ? asString : "Unknown error";
}

/** Whether both would sync from the same place; see `withoutSyncStatus`. */
function sameConnection(a: AIProvider, b: AIProvider): boolean {
	return (["endpoint", "kind", "apiKey", "apiKeyRef", "modelSource"] as const)
		.every((key) => a[key] === b[key]);
}

/**
 * Stable identity for matching a synced provider back into current state.
 * Prefer the unique provider `id`; fall back to name+endpoint only for
 * pre-migration data that still lacks one.
 */
function providerIdentity(provider: AIProvider): string {
	if (provider.id) return `id:${provider.id}`;
	return `ne:${(provider.name ?? "").trim().toLowerCase()}\u0000${(
		provider.endpoint ?? ""
	)
		.trim()
		.toLowerCase()
		.replace(/\/+$/, "")}`;
}

/**
 * Background auto-sync for every provider with the toggle on. This is what
 * keeps model lists and context metadata current WITHOUT plugin releases.
 * Quiet by design: successes and failures go to the log, never to a Notice —
 * it runs on plugin load, which should not interrupt the user. The settings are
 * written only when a model or a provider's sync outcome changed.
 */
export async function autoSyncEnabledProviders(
	app: App | undefined,
): Promise<ProviderSyncOutcome[]> {
	const state = settingsStore.getState();
	if (state.disableOnlineFeatures) return [];

	const enabled = state.ai.providers.filter((p) => p.autoSyncModels);
	if (enabled.length === 0) return [];

	// Sync against detached copies; the user may edit settings while requests
	// are in flight, so results are merged back per provider below instead of
	// writing this snapshot over whatever the state has become.
	const outcomes: ProviderSyncOutcome[] = [];
	const synced = new Map<string, { from: AIProvider; discovered: Model[]; lastModelSync: AIProvider["lastModelSync"] }>();
	for (const provider of enabled) {
		const copy: AIProvider = {
			...provider,
			models: provider.models.map((model) => ({ ...model })),
		};
		try {
			const { added, updated, discovered } = await syncProviderModels(app, copy);
			outcomes.push({ provider: copy.name, added, updated });
			synced.set(providerIdentity(copy), { from: provider, discovered, lastModelSync: copy.lastModelSync });
		} catch (err) {
			const error = syncFailureMessage(err);
			outcomes.push({ provider: copy.name, added: 0, updated: 0, error });
			// Carries the failure in lastModelSync so settings can show it.
			synced.set(providerIdentity(copy), { from: provider, discovered: [], lastModelSync: copy.lastModelSync });
		}
	}

	settingsStore.setState((current) => {
		// Merge each result into the provider as it exists NOW, keyed by provider id
		// (name+endpoint only as a pre-id fallback). Providers the user removed
		// mid-sync stay removed; providers the user edited keep those edits.
		let changed = false;
		const providers = current.ai.providers.map((provider) => {
			const result = synced.get(providerIdentity(provider));
			// A connection edited meanwhile has not been synced yet.
			if (!result || !sameConnection(result.from, provider)) return provider;
			// The provider's page may have synced it again while others were pending.
			const newer = (provider.lastModelSync?.at ?? 0) > (result.lastModelSync?.at ?? 0);
			if (newer && !provider.lastModelSync?.error) return provider;
			const error = result.lastModelSync?.error;
			const models = mergeSyncedModels(provider.models, result.discovered);
			const { added, updated } = diffModelLists(provider.models, models);
			// The outcome the settings already hold, for the models they already hold.
			if (
				provider.lastModelSync &&
				provider.lastModelSync.error === error &&
				added === 0 &&
				updated === 0
			) {
				repeatedSyncs.set(providerIdentity(provider), result.lastModelSync?.at ?? Date.now());
				return provider;
			}
			changed = true;
			return { ...provider, models, lastModelSync: newer ? provider.lastModelSync : result.lastModelSync };
		});
		return changed ? { ...current, ai: { ...current.ai, providers } } : current;
	});

	for (const outcome of outcomes) {
		if (outcome.error) {
			log.logMessage(
				`[Model auto-sync] ${outcome.provider}: failed (${outcome.error})`,
			);
		} else if (outcome.added > 0 || outcome.updated > 0) {
			log.logMessage(
				`[Model auto-sync] ${outcome.provider}: ${outcome.added} new model(s), ${outcome.updated} updated.`,
			);
		}
	}

	return outcomes;
}
