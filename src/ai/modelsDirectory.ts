import { requestUrl } from "obsidian";
import { endpointHost, hostMatches, type Model } from "./Provider";
import { assertOnlineFeaturesEnabled } from "./onlineFeatures";
import { isObjectRecord } from "../utils/isRecord";

export type ModelsDevModel = {
  id: string;
  name?: string;
  family?: string;
  /** False when the model rejects sampling parameters (temperature/top_p). */
  temperature?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  limit?: { context?: number; output?: number };
  /** "deprecated" when the provider has retired or scheduled the model. */
  status?: string;
  release_date?: string;
};

type ModelsDevProvider = {
  id: string;
  api?: string;
  name: string;
  models: Record<string, ModelsDevModel>;
};

type ModelsDevDirectory = Record<string, ModelsDevProvider>;

/** The last good response with its validator, so a refresh can be conditional. */
let cachedDirectory: { data: ModelsDevDirectory; etag?: string } | null = null;

/**
 * The providers in a models.dev response that have a `models` map, or null
 * when there are none. Malformed entries are dropped rather than failing the
 * whole directory, so only lookups of that provider miss (with discovery's
 * "models.dev does not list a provider" error instead of a TypeError).
 */
function usableDirectory(value: unknown): ModelsDevDirectory | null {
  if (!isObjectRecord(value)) return null;
  const usable = Object.entries(value).filter(
    ([, provider]) => isObjectRecord(provider) && isObjectRecord(provider.models),
  );
  return usable.length > 0
    ? (Object.fromEntries(usable) as ModelsDevDirectory)
    : null;
}

/**
 * The current models.dev directory. After the first download, each call asks
 * the server whether its copy changed (`If-None-Match`) and downloads it again
 * only then. A copy already in memory also serves when models.dev fails.
 */
export async function fetchModelsDevDirectory(): Promise<ModelsDevDirectory> {
  assertOnlineFeaturesEnabled(
    "Fetching models directory is disabled: Online features are turned off."
  );

  const cached = cachedDirectory;
  try {
    const response = await requestUrl({
      url: "https://models.dev/api.json",
      method: "GET",
      ...(cached?.etag ? { headers: { "If-None-Match": cached.etag } } : {}),
    });
    if (cached && response.status === 304) return cached.data;

    // Validate before caching so a bad 200 cannot poison later syncs.
    const data = usableDirectory(response.json);
    if (!data) {
      throw new Error("models.dev returned an unexpected response.");
    }
    cachedDirectory = { data, etag: responseEtag(response.headers) };
    return data;
  } catch (error) {
    if (cached) return cached.data;
    throw error;
  }
}

function responseEtag(headers: Record<string, string> | undefined): string | undefined {
  return Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "etag")?.[1];
}

export function mapEndpointToModelsDevKey(endpoint: string): string | null {
  const url = endpoint.toLowerCase();
  const host = endpointHost(endpoint);

  // Provider domains match the parsed hostname (see hostMatches). Bare-keyword
  // checks below stay as loose substring matches on purpose (they identify
  // providers reached via proxy/custom URLs).
  const isHost = (domain: string): boolean => hostMatches(host, domain);

  if (isHost("openai.com")) return "openai";
  if (isHost("openrouter.ai")) return "openrouter";
  if (isHost("generativelanguage.googleapis.com")) return "google";
  if (url.includes("anthropic")) return "anthropic";
  if (isHost("groq.com")) return "groq";
  if (isHost("together.ai") || isHost("together.xyz"))
    return "togetherai";
  if (url.includes("huggingface")) return "huggingface";
  if (url.includes("github") && url.includes("models")) return "github-models";
  if (url.includes("bedrock") || url.includes("aws")) return "amazon-bedrock";
  if (url.includes("modelscope")) return "modelscope";
  if (url.includes("dashscope")) return "alibaba";
  if (isHost("fireworks.ai")) return "fireworks-ai";
  if (url.includes("vercel")) return "vercel";
  if (isHost("inference.net")) return "inference";
  if (isHost("z.ai") || url.includes("zhipu")) return "zhipuai";
  if (isHost("deepseek.com")) return "deepseek";
  if (isHost("mistral.ai")) return "mistral";
  if (url.includes("cerebras")) return "cerebras";
  if (isHost("venice.ai")) return "venice";
  if (isHost("upstage.ai")) return "upstage";
  if (isHost("llama.com")) return "llama";
  if (url.includes("morphllm")) return "morph";
  if (isHost("inceptionlabs.ai")) return "inception";
  if (url.includes("deepinfra")) return "deepinfra";
  if (isHost("opencode.ai")) return "opencode";
  if (isHost("inference.wandb.ai")) return "wandb";
  if (isHost("githubcopilot.com")) return "github-copilot";
  return null;
}

// Provider /v1/models responses carry no capability metadata, so non-chat
// families are recognized by name: speech-to-text, text-to-speech, embeddings,
// image generation, moderation, rerankers and realtime/audio. models.dev lists
// realtime models with a text output, so the directory path needs the name
// check too.
export const NON_CHAT_MODEL_ID_RE =
  /(whisper|-tts|tts-|embed|dall-e|image|moderation|transcribe|realtime|rerank)/i;

/**
 * Keep only models a chat completion can actually run on. The directory also
 * lists image generators (context 0), TTS voices (no text output), and
 * embedding models (an "output" that is a vector dimension, plus an
 * embedding family/id) — importing those into a chat model dropdown only
 * produces hard failures. Unknown shapes are kept: this filter drops entries
 * only on positive evidence.
 */
export function isChatCapableDirectoryModel(model: ModelsDevModel): boolean {
  const output = model.modalities?.output;
  if (Array.isArray(output) && !output.includes("text")) return false;

  const limit = model.limit ?? {};
  if (typeof limit.context === "number" && limit.context <= 0) return false;
  if (typeof limit.output === "number" && limit.output <= 1) return false;

  const family = (model.family ?? "").toLowerCase();
  const id = model.id.toLowerCase();
  if (family.includes("embedding") || id.includes("embedding")) return false;
  if (NON_CHAT_MODEL_ID_RE.test(id)) return false;

  return true;
}

export function mapModelsDevToQuickAdd(models: ModelsDevModel[]): Model[] {
  return models.filter(isChatCapableDirectoryModel).map((m) => {
    const model: Model = { name: m.id };
    if (typeof m.limit?.context === "number" && m.limit.context > 0) {
      model.maxTokens = Math.max(1, Math.floor(m.limit.context));
    }
    if (typeof m.limit?.output === "number" && m.limit.output > 0) {
      model.maxOutputTokens = Math.floor(m.limit.output);
    }
    if (typeof m.temperature === "boolean") {
      model.supportsTemperature = m.temperature;
    }
    Object.assign(model, lifecycleMetadata(m));
    return model;
  });
}

/** Release date and deprecation from a directory entry, when it states them. */
function lifecycleMetadata(
  entry: ModelsDevModel,
): Pick<Model, "releaseDate" | "deprecated"> {
  const metadata: Pick<Model, "releaseDate" | "deprecated"> = {};
  if (entry.status === "deprecated") metadata.deprecated = true;
  if (typeof entry.release_date === "string" && entry.release_date) {
    metadata.releaseDate = entry.release_date;
  }
  return metadata;
}

// A pinned snapshot id: the base id plus a date, e.g. gpt-4o-2024-11-20 or
// claude-haiku-4-5-20251001.
const DATED_SNAPSHOT_RE = /^(.+)-(?:\d{4}-\d{2}-\d{2}|\d{8})$/;

/**
 * Drop pinned, dated snapshots whose undated id is in the same list. The
 * undated id tracks the same model, so the snapshots only multiply the list;
 * a snapshot without an undated counterpart is kept.
 */
export function dropDatedSnapshots<T extends { name: string }>(models: T[]): T[] {
  const names = new Set(models.map((m) => m.name));
  return models.filter((m) => {
    const base = DATED_SNAPSHOT_RE.exec(m.name)?.[1];
    return !base || !names.has(base);
  });
}

/**
 * Best-effort metadata overlay for models discovered via a provider's own
 * models endpoint (which rarely reports output caps or sampling support).
 * When the endpoint maps to a models.dev provider, matching ids inherit the
 * directory's context/output/sampling metadata. Directory unavailability is
 * not an error — the models are still usable without the extra metadata.
 */
export async function enrichModelsWithDirectoryMetadata(
  endpoint: string,
  models: Model[],
): Promise<Model[]> {
  const key = mapEndpointToModelsDevKey(endpoint);
  if (!key) return models;

  let directory: ModelsDevDirectory;
  try {
    directory = await fetchModelsDevDirectory();
  } catch {
    return models;
  }
  const entries = directory[key]?.models;
  if (!entries) return models;

  return models.map((model) => {
    const entry = entries[model.name];
    if (!entry) return model;
    const enriched: Model = { ...model };
    if (typeof entry.limit?.context === "number" && entry.limit.context > 0) {
      enriched.maxTokens = Math.floor(entry.limit.context);
    }
    if (
      enriched.maxOutputTokens === undefined &&
      typeof entry.limit?.output === "number" &&
      entry.limit.output > 0
    ) {
      enriched.maxOutputTokens = Math.floor(entry.limit.output);
    }
    if (
      enriched.supportsTemperature === undefined &&
      typeof entry.temperature === "boolean"
    ) {
      enriched.supportsTemperature = entry.temperature;
    }
    Object.assign(enriched, lifecycleMetadata(entry));
    return enriched;
  });
}

/**
 * Sync merge: append models the provider doesn't have yet AND refresh the
 * metadata (context window, output cap, sampling support) of the ones it does.
 * Token estimation and chunk sizing read these fields, so a sync must carry
 * forward corrected limits — append-only dedupe would pin stale assumptions
 * forever. Never removes anything: users may rely on manually added entries.
 */
export function mergeModels(existing: Model[], incoming: Model[]): Model[] {
  const incomingByName = new Map(incoming.map((m) => [m.name, m]));

  const refreshed = existing.map((model) => {
    const update = incomingByName.get(model.name);
    if (!update) return model;
    const merged: Model = {
      ...model,
      maxTokens: update.maxTokens ?? model.maxTokens,
      maxOutputTokens: update.maxOutputTokens ?? model.maxOutputTokens,
      supportsTemperature:
        update.supportsTemperature ?? model.supportsTemperature,
    };
    const releaseDate = update.releaseDate ?? model.releaseDate;
    if (releaseDate !== undefined) merged.releaseDate = releaseDate;
    const deprecated = update.deprecated ?? model.deprecated;
    if (deprecated !== undefined) merged.deprecated = deprecated;
    return merged;
  });

  const existingNames = new Set(existing.map((m) => m.name));
  const added = incoming.filter((m) => !existingNames.has(m.name));
  return refreshed.concat(added);
}

/**
 * Merge for automatic and "Sync now" syncs: like mergeModels, but a model the
 * directory marks deprecated is never newly added (it still gets its metadata,
 * including the deprecated flag, refreshed when the user already has it). An
 * explicit import from the model browser uses mergeModels and may add anything.
 */
export function mergeSyncedModels(existing: Model[], incoming: Model[]): Model[] {
  const existingNames = new Set(existing.map((m) => m.name));
  return mergeModels(
    existing,
    incoming.filter((m) => existingNames.has(m.name) || !m.deprecated),
  );
}
