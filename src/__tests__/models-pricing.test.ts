import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { getAntigravityDisplayName, modelFromId, normalizeAntigravityModel } from "../antigravity-models";
import {
  __testing as pricingTesting,
  calculateRequestCostUSD,
  getPricePeriod,
  hasPricing,
  prefetchOnlinePricing,
} from "../pricing";

const MODELS_DEV_URL = "https://models.dev/api.json";
const LITELLM_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const originalFetch = globalThis.fetch;

function mockFetch(handler: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url);
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  pricingTesting.resetPricingCache();
  mockFetch(() => {
    throw new Error("unexpected network fetch in unit test");
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  pricingTesting.resetPricingCache();
});

describe("normalizeAntigravityModel", () => {
  test.each([
    ["gemini-3.7-flash", "gemini-3.7-flash"],
    ["Gemini 3.7 Flash (High)", "gemini-3.7-flash"],
    ["Gemini 4 Carbon (Medium)", "gemini-4-carbon"],
    ["Gemini 4 Neon (XHigh)", "gemini-4-neon"],
    ["gemini-4-neon-xhigh", "gemini-4-neon"],
    ["gemini-4-argon-trial", "gemini-4-argon"],
    ["gemini-4-carbon-high", "gemini-4-carbon"],
    ["gemini-3.7-flash-tiered", "gemini-3.7-flash"],
    ["gemini-3.5-flash-extra-low", "gemini-3.5-flash"],
    ["gemini-3.1-pro-low-thinking", "gemini-3.1-pro"],
    ["gemini-3-pro-high", "gemini-3-pro"],
    ["gemini-pro-agent", "gemini-3.1-pro"],
    ["gemini-3-flash-agent-a", "gemini-3.5-flash"],
    ["gemini-3-flash", "gemini-3-flash-preview"],
    ["MODEL_PLACEHOLDER_M298", "gemini-3.7-flash"],
    ["MODEL_PLACEHOLDER_M187", "gemini-3.5-flash"],
    ["claude-opus-5-5-max", "claude-opus-5-5"],
    ["Claude Sonnet 5.5 (High)", "claude-sonnet-5-5"],
    ["claude-sonnet-4-5-thinking", "claude-sonnet-4-5"],
    ["gemini-claude-opus-4-5-thinking", "claude-opus-4-5"],
    ["claude-4.5-sonnet", "claude-sonnet-4-5"],
    ["antigravity-claude-sonnet-4-6", "claude-sonnet-4-6"],
    ["gpt-oss-120b-medium", "gpt-oss-120b"],
    ["openai/gpt-oss-120b-maas", "gpt-oss-120b"],
    ["MODEL_OPENAI_GPT_OSS_120B_MEDIUM", "gpt-oss-120b"],
  ])("%s -> %s", (raw, expected) => {
    expect(normalizeAntigravityModel(raw)).toBe(expected);
  });

  test("unresolvable placeholders and blanks return undefined", () => {
    expect(normalizeAntigravityModel("MODEL_PLACEHOLDER_M999")).toBeUndefined();
    expect(normalizeAntigravityModel("  ")).toBeUndefined();
    expect(normalizeAntigravityModel(undefined)).toBeUndefined();
  });

  test("maps internal model IDs", () => {
    expect(modelFromId(1298)).toBe("gemini-3.7-flash");
    expect(modelFromId(1418)).toBe("gemini-4-argon");
    expect(modelFromId(1427)).toBe("gemini-4-carbon");
    expect(modelFromId(1535)).toBe("gemini-4-neon");
    expect(modelFromId(1050)).toBe("gemini-3.1-flash-lite");
    expect(modelFromId(9999)).toBeUndefined();
  });

  test("display names", () => {
    expect(getAntigravityDisplayName("gemini-3.7-flash")).toBe("Gemini 3.7 Flash");
    expect(getAntigravityDisplayName("gemini-4-neon")).toBe("Gemini 4 Neon");
    expect(getAntigravityDisplayName("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(getAntigravityDisplayName("claude-sonnet-4")).toBe("Claude Sonnet 4");
    expect(getAntigravityDisplayName("gpt-oss-120b")).toBe("GPT-OSS 120B");
    expect(getAntigravityDisplayName("antigravity-model-1999")).toBe("Unknown model #1999");
  });
});

describe("pricing", () => {
  const nov = Date.UTC(2026, 10, 15);
  const dec = Date.UTC(2026, 11, 1);
  const jan27 = Date.UTC(2027, 0, 1);

  test("every normalized Antigravity model in the ID table has a price", () => {
    for (const id of [246, 312, 330, 281, 290, 333, 340, 342, 1016, 1018, 1020, 1026, 1035, 1050, 1071, 1132, 1298, 1318, 1402, 1417, 1427, 1535]) {
      expect(hasPricing(modelFromId(id)!)).toBe(true);
    }
  });

  test("prices Gemini 4 Neon, Claude Fable 5.2, and Haiku 5.5 locally", () => {
    expect(getPricePeriod("gemini-4-neon", dec)).toEqual({
      inputCostPerMToken: 3,
      cachedInputCostPerMToken: 0.15,
      outputCostPerMToken: 15,
    });
    expect(getPricePeriod("claude-fable-5-2", dec)).toEqual({
      inputCostPerMToken: 8,
      cachedInputCostPerMToken: 0.2,
      cacheWriteCostPerMToken: 10,
      outputCostPerMToken: 40,
    });
    const overHaiku = calculateRequestCostUSD("claude-haiku-5-5", dec, {
      inputTokens: 10_001,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 10_000,
      outputTokens: 1_000,
    });
    expect(overHaiku).toBeCloseTo((10_001 * 0.5 + 80_000 * 0.05 + 10_000 * 0.625 + 1_000 * 2.5) / 1e6, 12);
  });

  test("applies dated price changes", () => {
    expect(getPricePeriod("gemini-4-carbon", nov)?.inputCostPerMToken).toBe(2);
    expect(getPricePeriod("gemini-4-carbon", dec)?.inputCostPerMToken).toBe(4);
    expect(getPricePeriod("gemini-3.8-flash", Date.UTC(2026, 11, 31, 23))?.outputCostPerMToken).toBe(3.75);
    expect(getPricePeriod("gemini-3.8-flash", jan27)?.outputCostPerMToken).toBe(7.5);
  });

  test("bills the whole request at long-context rates above the threshold", () => {
    const small = calculateRequestCostUSD("gemini-3.1-pro", nov, {
      inputTokens: 100_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 0,
      outputTokens: 1_000,
    });
    expect(small).toBeCloseTo((100_000 * 2 + 100_000 * 0.2 + 1_000 * 12) / 1e6, 12);

    const large = calculateRequestCostUSD("gemini-3.1-pro", nov, {
      inputTokens: 100_000,
      cacheReadTokens: 100_001,
      cacheWriteTokens: 0,
      outputTokens: 1_000,
    });
    expect(large).toBeCloseTo((100_000 * 4 + 100_001 * 0.4 + 1_000 * 18) / 1e6, 12);
  });

  test("charges Claude cache writes", () => {
    const cost = calculateRequestCostUSD("claude-opus-5-5", nov, {
      inputTokens: 1_000,
      cacheReadTokens: 10_000,
      cacheWriteTokens: 2_000,
      outputTokens: 500,
    });
    expect(cost).toBeCloseTo((1_000 * 4 + 10_000 * 0.2 + 2_000 * 5 + 500 * 20) / 1e6, 12);
  });

  test("unknown models are unpriced", () => {
    expect(calculateRequestCostUSD("gemini-3.1-ultra", nov, {
      inputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
    })).toBeNull();
  });

  test("prefetchOnlinePricing skips network calls when all models are local or unresolved IDs", async () => {
    await prefetchOnlinePricing(["gemini-4-neon", "claude-opus-5-5", "antigravity-model-9999", "unknown"]);
    expect(hasPricing("gemini-4-neon")).toBe(true);
  });

  test("prefetchOnlinePricing falls back to models.dev before LiteLLM and prefers first-party rates", async () => {
    const requested: string[] = [];
    mockFetch((url) => {
      requested.push(url);
      expect(url).toBe(MODELS_DEV_URL);
      return jsonResponse({
        aihubmix: {
          models: {
            "gemini-5-krypton": { cost: { input: 99, output: 199, cache_read: 9 } },
          },
        },
        google: {
          models: {
            "gemini-5-krypton": {
              cost: {
                input: 3.5,
                output: 17.5,
                cache_read: 0.175,
                tiers: [
                  {
                    input: 7,
                    output: 26,
                    cache_read: 0.35,
                    tier: { type: "context", size: 200_000 },
                  },
                ],
              },
            },
          },
        },
      });
    });

    await prefetchOnlinePricing(["gemini-5-krypton"]);
    expect(requested).toEqual([MODELS_DEV_URL]);
    expect(hasPricing("gemini-5-krypton")).toBe(true);

    const shortCost = calculateRequestCostUSD("gemini-5-krypton", dec, {
      inputTokens: 100_000,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 0,
      outputTokens: 1_000,
    });
    expect(shortCost).toBeCloseTo((100_000 * 3.5 + 50_000 * 0.175 + 1_000 * 17.5) / 1e6, 12);

    const longCost = calculateRequestCostUSD("gemini-5-krypton", dec, {
      inputTokens: 150_000,
      cacheReadTokens: 60_000,
      cacheWriteTokens: 0,
      outputTokens: 1_000,
    });
    expect(longCost).toBeCloseTo((150_000 * 7 + 60_000 * 0.35 + 1_000 * 26) / 1e6, 12);
  });

  test("prefetchOnlinePricing falls back to LiteLLM when models.dev misses or fails", async () => {
    mockFetch((url) => {
      if (url === MODELS_DEV_URL) return new Response("unavailable", { status: 503 });
      expect(url).toBe(LITELLM_URL);
      return jsonResponse({
        "gemini/gemini-5-xenon": {
          litellm_provider: "gemini",
          input_cost_per_token: 2e-6,
          cache_read_input_token_cost: 2e-7,
          output_cost_per_token: 1e-5,
        },
      });
    });

    await prefetchOnlinePricing(["gemini-5-xenon"]);
    expect(getPricePeriod("gemini-5-xenon", dec)).toEqual({
      inputCostPerMToken: 2,
      cachedInputCostPerMToken: 0.2,
      outputCostPerMToken: 10,
    });
  });

  test("prefetchOnlinePricing leaves models unpriced when offline", async () => {
    mockFetch(() => new Response("offline", { status: 503 }));
    await prefetchOnlinePricing(["gemini-5-offline"]);
    expect(hasPricing("gemini-5-offline")).toBe(false);
    expect(getPricePeriod("gemini-5-offline", dec)).toBeNull();
  });
});
