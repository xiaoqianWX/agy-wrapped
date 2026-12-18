import { UNKNOWN_MODEL_PREFIX } from "./antigravity-models";
import { LOCAL_MODEL_PRICING, PRICING_ALIASES, type PricePeriod, type PriceRates } from "./pricing-data";

export interface RequestUsage {
  // Uncached prompt tokens (Antigravity reports cache reads and writes separately).
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  // Billed output, thinking included.
  outputTokens: number;
}

const MODELS_DEV_URL = "https://models.dev/api.json";
const LITELLM_PRICING_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const MODELS_DEV_TIMEOUT_MS = 5000;
const LITELLM_TIMEOUT_MS = 8000;
const MILLION = 1_000_000;

const PROVIDER_PRIORITY: Record<string, number> = {
  google: 0,
  anthropic: 0,
  openai: 0,
  "google-vertex": 1,
  azure: 1,
  "amazon-bedrock": 1,
  xai: 1,
  deepseek: 1,
  mistral: 1,
  openrouter: 2,
};

const LITELLM_PREFIXES = [
  "gemini/",
  "vertex_ai/",
  "anthropic/",
  "openai/",
  "openrouter/google/",
  "openrouter/anthropic/",
  "openrouter/openai/",
];

const MODELS_DEV_PREFIXES = [
  "google/",
  "anthropic/",
  "openai/",
  "google-vertex/",
  "openrouter/google/",
  "openrouter/anthropic/",
  "openrouter/openai/",
];

interface ModelsDevIndex {
  providerCosts: Map<string, { priority: number; period: PricePeriod }>;
  canonicalCosts: Map<string, { priority: number; period: PricePeriod }>;
}

let onlinePricingCache = new Map<string, PricePeriod[]>();
let onlineMisses = new Set<string>();
let cachedModelsDev: ModelsDevIndex | null = null;
let modelsDevAttempted = false;
let modelsDevInFlight: Promise<ModelsDevIndex> | null = null;
let cachedLiteLLM: Map<string, any> | null = null;
let liteLLMAttempted = false;
let liteLLMInFlight: Promise<Map<string, any>> | null = null;

export function hasPricing(model: string): boolean {
  return resolveLocalPricingKey(model) !== undefined || onlinePricingCache.has(model);
}

/**
 * Lazily fetches online pricing (models.dev, then LiteLLM) for any model not in
 * LOCAL_MODEL_PRICING. Skips all network calls when every model is already priced locally.
 */
export async function prefetchOnlinePricing(models: Iterable<string>): Promise<void> {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    if (!model || model === "unknown" || model.startsWith(UNKNOWN_MODEL_PREFIX)) continue;
    if (seen.has(model) || hasPricing(model) || onlineMisses.has(model)) continue;
    seen.add(model);
    missing.push(model);
  }
  if (missing.length === 0) return;

  const modelsDev = await loadModelsDevPricing();
  const stillMissing: string[] = [];

  for (const model of missing) {
    const period = lookupModelsDev(modelsDev, model);
    if (period) {
      onlinePricingCache.set(model, [period]);
    } else {
      stillMissing.push(model);
    }
  }

  if (stillMissing.length === 0) return;

  const liteLLM = await loadLiteLLMPricing();
  for (const model of stillMissing) {
    const period = lookupLiteLLM(liteLLM, model);
    if (period) {
      onlinePricingCache.set(model, [period]);
    } else {
      onlineMisses.add(model);
    }
  }
}

/** Returns the price period in effect for `model` at `timestampMs`, or null if unpriced. */
export function getPricePeriod(model: string, timestampMs: number): PricePeriod | null {
  const localKey = resolveLocalPricingKey(model);
  const periods = localKey ? LOCAL_MODEL_PRICING[localKey] : onlinePricingCache.get(model);
  if (!periods || periods.length === 0) return null;

  const day = new Date(timestampMs).toISOString().slice(0, 10);
  let current = periods[0];
  for (const period of periods) {
    if (!period.effectiveFrom || period.effectiveFrom <= day) {
      current = period;
    }
  }
  return current ?? null;
}

/** Cost of one request in USD, or null when the model has no known price. */
export function calculateRequestCostUSD(model: string, timestampMs: number, usage: RequestUsage): number | null {
  const period = getPricePeriod(model, timestampMs);
  if (!period) return null;

  const promptTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const longContext = period.longContextPricing;
  const rates: PriceRates =
    longContext && promptTokens > longContext.promptTokenThreshold ? longContext : period;

  return (
    (usage.inputTokens * rates.inputCostPerMToken +
      usage.cacheReadTokens * rates.cachedInputCostPerMToken +
      usage.cacheWriteTokens * (rates.cacheWriteCostPerMToken ?? 0) +
      usage.outputTokens * rates.outputCostPerMToken) /
    MILLION
  );
}

function resolveLocalPricingKey(model: string): string | undefined {
  if (LOCAL_MODEL_PRICING[model]) return model;
  const alias = PRICING_ALIASES[model];
  if (alias && LOCAL_MODEL_PRICING[alias]) return alias;
  // Preview builds share the GA price ("gemini-3.8-flash-preview" -> "gemini-3.8-flash").
  const withoutPreview = model.replace(/-preview(-\d{2}-\d{4})?$/, "");
  if (withoutPreview !== model && LOCAL_MODEL_PRICING[withoutPreview]) return withoutPreview;
  return undefined;
}

function baseVariants(model: string): string[] {
  const variants = new Set<string>([model]);
  const alias = PRICING_ALIASES[model];
  if (alias) variants.add(alias);
  const withoutPreview = model.replace(/-preview(-\d{2}-\d{4})?$/, "");
  if (withoutPreview) variants.add(withoutPreview);
  const withoutSnapshot = withoutPreview.replace(/-\d{4}-\d{2}-\d{2}$/, "").replace(/-\d{8}$/, "");
  if (withoutSnapshot) variants.add(withoutSnapshot);
  for (const v of Array.from(variants)) {
    if (v.startsWith("claude-")) {
      // OpenRouter uses dots (claude-opus-5.5); Anthropic uses dashes (claude-opus-5-5).
      variants.add(v.replace(/-(\d+)-(\d+)$/, "-$1.$2"));
      variants.add(v.replace(/\./g, "-"));
    }
  }
  return Array.from(variants);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function toPerMToken(perToken: number): number {
  return Math.round(perToken * MILLION * 1e9) / 1e9;
}

function billsCacheWrites(model: string, provider?: string): boolean {
  const p = provider?.toLowerCase() ?? "";
  if (p === "anthropic" || model.toLowerCase().includes("claude-")) return true;
  if (p === "openai" || p === "google" || p === "google-vertex" || p === "azure") return false;
  return false;
}

function parseModelsDevPeriod(providerId: string, modelId: string, raw: any): PricePeriod | null {
  if (!raw || typeof raw !== "object") return null;
  if (!isFiniteNumber(raw.input) || !isFiniteNumber(raw.output)) return null;

  const includeCacheWrite = billsCacheWrites(modelId, providerId);
  const period: PricePeriod = {
    inputCostPerMToken: raw.input,
    cachedInputCostPerMToken: isFiniteNumber(raw.cache_read) ? raw.cache_read : raw.input,
    ...(includeCacheWrite && isFiniteNumber(raw.cache_write)
      ? { cacheWriteCostPerMToken: raw.cache_write }
      : {}),
    outputCostPerMToken: raw.output,
  };

  if (Array.isArray(raw.tiers)) {
    let bestThreshold: number | null = null;
    let bestTier: any = null;
    for (const entry of raw.tiers) {
      const size = entry?.tier?.size;
      if (
        entry?.tier?.type === "context" &&
        isFiniteNumber(size) &&
        size > 0 &&
        isFiniteNumber(entry.input) &&
        isFiniteNumber(entry.output)
      ) {
        if (bestThreshold === null || size < bestThreshold) {
          bestThreshold = size;
          bestTier = entry;
        }
      }
    }
    if (bestThreshold !== null && bestTier) {
      period.longContextPricing = {
        promptTokenThreshold: bestThreshold,
        inputCostPerMToken: bestTier.input,
        cachedInputCostPerMToken: isFiniteNumber(bestTier.cache_read)
          ? bestTier.cache_read
          : period.cachedInputCostPerMToken,
        ...(includeCacheWrite && isFiniteNumber(bestTier.cache_write)
          ? { cacheWriteCostPerMToken: bestTier.cache_write }
          : period.cacheWriteCostPerMToken !== undefined
          ? { cacheWriteCostPerMToken: period.cacheWriteCostPerMToken }
          : {}),
        outputCostPerMToken: bestTier.output,
      };
    }
  }

  if (!period.longContextPricing && raw.context_over_200k && typeof raw.context_over_200k === "object") {
    const over = raw.context_over_200k;
    if (isFiniteNumber(over.input) && isFiniteNumber(over.output)) {
      period.longContextPricing = {
        promptTokenThreshold: 200_000,
        inputCostPerMToken: over.input,
        cachedInputCostPerMToken: isFiniteNumber(over.cache_read)
          ? over.cache_read
          : period.cachedInputCostPerMToken,
        ...(includeCacheWrite && isFiniteNumber(over.cache_write)
          ? { cacheWriteCostPerMToken: over.cache_write }
          : period.cacheWriteCostPerMToken !== undefined
          ? { cacheWriteCostPerMToken: period.cacheWriteCostPerMToken }
          : {}),
        outputCostPerMToken: over.output,
      };
    }
  }

  return period;
}

function setBestPeriod(
  map: Map<string, { priority: number; period: PricePeriod }>,
  key: string,
  priority: number,
  period: PricePeriod
): void {
  const existing = map.get(key);
  if (!existing || priority < existing.priority) {
    map.set(key, { priority, period });
  }
}

async function loadModelsDevPricing(): Promise<ModelsDevIndex> {
  if (modelsDevAttempted && cachedModelsDev) return cachedModelsDev;
  if (modelsDevInFlight) return modelsDevInFlight;

  modelsDevInFlight = (async () => {
    const empty: ModelsDevIndex = { providerCosts: new Map(), canonicalCosts: new Map() };
    try {
      const response = await fetch(MODELS_DEV_URL, {
        signal: AbortSignal.timeout(MODELS_DEV_TIMEOUT_MS),
      });
      if (!response.ok) {
        cachedModelsDev = empty;
        return empty;
      }
      const data = await response.json();
      const index: ModelsDevIndex = { providerCosts: new Map(), canonicalCosts: new Map() };

      if (data && typeof data === "object") {
        for (const [providerId, providerData] of Object.entries(data)) {
          if (!providerData || typeof providerData !== "object") continue;
          const models = (providerData as { models?: Record<string, any> }).models;
          if (!models || typeof models !== "object") continue;
          const priority = PROVIDER_PRIORITY[providerId] ?? 3;
          const lowerProvider = providerId.toLowerCase();

          for (const [modelId, modelData] of Object.entries(models)) {
            if (!modelData || typeof modelData !== "object") continue;
            const period = parseModelsDevPeriod(providerId, modelId, modelData.cost);
            if (!period) continue;

            const lowerModel = modelId.toLowerCase();
            setBestPeriod(index.providerCosts, `${lowerProvider}/${lowerModel}`, priority, period);
            if (lowerModel.includes("/")) {
              setBestPeriod(index.providerCosts, lowerModel, priority, period);
              const bare = lowerModel.slice(lowerModel.lastIndexOf("/") + 1);
              if (bare) {
                setBestPeriod(index.canonicalCosts, bare, priority + 0.5, period);
              }
            } else {
              setBestPeriod(index.canonicalCosts, lowerModel, priority, period);
            }
          }
        }
      }

      cachedModelsDev = index;
      return index;
    } catch {
      cachedModelsDev = empty;
      return empty;
    } finally {
      modelsDevAttempted = true;
      modelsDevInFlight = null;
    }
  })();

  return modelsDevInFlight;
}

function lookupModelsDev(index: ModelsDevIndex, model: string): PricePeriod | null {
  if (index.providerCosts.size === 0 && index.canonicalCosts.size === 0) return null;

  const variants = baseVariants(model);
  for (const variant of variants) {
    const lower = variant.toLowerCase();
    const direct = index.providerCosts.get(lower);
    if (direct) return direct.period;
    for (const prefix of MODELS_DEV_PREFIXES) {
      const prefixed = index.providerCosts.get(`${prefix}${lower}`);
      if (prefixed) return prefixed.period;
    }
  }
  for (const variant of variants) {
    const canonical = index.canonicalCosts.get(variant.toLowerCase());
    if (canonical) return canonical.period;
  }
  return null;
}

async function loadLiteLLMPricing(): Promise<Map<string, any>> {
  if (liteLLMAttempted && cachedLiteLLM) return cachedLiteLLM;
  if (liteLLMInFlight) return liteLLMInFlight;

  liteLLMInFlight = (async () => {
    try {
      const response = await fetch(LITELLM_PRICING_URL, {
        signal: AbortSignal.timeout(LITELLM_TIMEOUT_MS),
      });
      if (!response.ok) {
        cachedLiteLLM = new Map();
        return cachedLiteLLM;
      }
      const data = (await response.json()) as Record<string, any>;
      cachedLiteLLM = new Map(Object.entries(data));
      return cachedLiteLLM;
    } catch {
      cachedLiteLLM = new Map();
      return cachedLiteLLM;
    } finally {
      liteLLMAttempted = true;
      liteLLMInFlight = null;
    }
  })();

  return liteLLMInFlight;
}

function parseLiteLLMPeriod(model: string, record: any): PricePeriod | null {
  const input = isFiniteNumber(record?.input_cost_per_token) ? record.input_cost_per_token : undefined;
  const output = isFiniteNumber(record?.output_cost_per_token) ? record.output_cost_per_token : undefined;
  if (input === undefined || output === undefined) return null;

  const includeCacheWrite = billsCacheWrites(model, record?.litellm_provider);
  const cacheRead = isFiniteNumber(record?.cache_read_input_token_cost)
    ? toPerMToken(record.cache_read_input_token_cost)
    : toPerMToken(input);
  const cacheWrite =
    includeCacheWrite && isFiniteNumber(record?.cache_creation_input_token_cost)
      ? toPerMToken(record.cache_creation_input_token_cost)
      : undefined;

  const period: PricePeriod = {
    inputCostPerMToken: toPerMToken(input),
    cachedInputCostPerMToken: cacheRead,
    ...(cacheWrite !== undefined ? { cacheWriteCostPerMToken: cacheWrite } : {}),
    outputCostPerMToken: toPerMToken(output),
  };

  const tiers: Array<[number, string]> = [
    [100_000, "100k"],
    [200_000, "200k"],
    [272_000, "272k"],
  ];
  for (const [threshold, suffix] of tiers) {
    const tierInput = record?.[`input_cost_per_token_above_${suffix}_tokens`];
    const tierOutput = record?.[`output_cost_per_token_above_${suffix}_tokens`];
    if (isFiniteNumber(tierInput) && isFiniteNumber(tierOutput)) {
      const tierCacheRead = record?.[`cache_read_input_token_cost_above_${suffix}_tokens`];
      const tierCacheWrite = record?.[`cache_creation_input_token_cost_above_${suffix}_tokens`];
      period.longContextPricing = {
        promptTokenThreshold: threshold,
        inputCostPerMToken: toPerMToken(tierInput),
        cachedInputCostPerMToken: isFiniteNumber(tierCacheRead)
          ? toPerMToken(tierCacheRead)
          : period.cachedInputCostPerMToken,
        ...(includeCacheWrite && isFiniteNumber(tierCacheWrite)
          ? { cacheWriteCostPerMToken: toPerMToken(tierCacheWrite) }
          : cacheWrite !== undefined
          ? { cacheWriteCostPerMToken: cacheWrite }
          : {}),
        outputCostPerMToken: toPerMToken(tierOutput),
      };
      break;
    }
  }

  return period;
}

function lookupLiteLLM(dataset: Map<string, any>, model: string): PricePeriod | null {
  if (dataset.size === 0) return null;

  const candidates = new Set<string>();
  for (const variant of baseVariants(model)) {
    candidates.add(variant);
    for (const prefix of LITELLM_PREFIXES) {
      candidates.add(`${prefix}${variant}`);
    }
  }

  for (const candidate of candidates) {
    const record = dataset.get(candidate) ?? dataset.get(candidate.toLowerCase());
    if (record) {
      const period = parseLiteLLMPeriod(model, record);
      if (period) return period;
    }
  }
  return null;
}

export const __testing = {
  resetPricingCache(): void {
    onlinePricingCache = new Map();
    onlineMisses = new Set();
    cachedModelsDev = null;
    modelsDevAttempted = false;
    modelsDevInFlight = null;
    cachedLiteLLM = null;
    liteLLMAttempted = false;
    liteLLMInFlight = null;
  },
};
