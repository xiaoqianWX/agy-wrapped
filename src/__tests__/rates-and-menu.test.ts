import { describe, expect, test } from "bun:test";
import {
  buildTokenRateChart,
  localMidnightMs,
  parseDateKeyToDayNumber,
  recordDailyModelTokens,
  ymdToDayNumber,
} from "../rates";
import {
  buildActionMenuOptions,
  findNextEnabledIndex,
  pickNextFocus,
  type ActionMenuConfig,
  type ActionMenuState,
} from "../cli-menu";
import { generateTokenRateImage } from "../image/generator";

describe("buildTokenRateChart", () => {
  test("computes 3-day weighted mean, respects first-use boundaries, and handles elapsed today", () => {
    const first = ymdToDayNumber(2026, 2, 1);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();

    for (let offset = 0; offset < 4; offset++) {
      recordDailyModelTokens(dailyTotals, dailyByModel, first + offset, "Gemini 4 Neon", 86_400);
    }
    recordDailyModelTokens(dailyTotals, dailyByModel, first + 2, "Gemini 4 Argon", 86_400);
    recordDailyModelTokens(dailyTotals, dailyByModel, first + 3, "Gemini 4 Argon", 3_600);

    const nowMs = localMidnightMs(first + 3) + 3_600_000;
    const chart = buildTokenRateChart({
      year: 2026,
      dailyTotals,
      dailyByModel,
      nowMs,
    });

    expect(chart).not.toBeNull();
    expect(chart!.days).toHaveLength(4);
    expect(chart!.isFullCalendarDays).toBe(false);
    expect(chart!.series.map((s) => s.name)).toEqual(["Gemini 4 Neon", "Gemini 4 Argon"]);
    expect(chart!.series[1].firstUsageIndex).toBe(2);
    expect(chart!.days[1].seriesSmooth[1]).toBe(0);
    expect(chart!.days[2].seriesSmooth[1]).toBeCloseTo(1, 6);
    expect(chart!.days[3].totalRaw).toBeCloseTo(25, 6);
    expect(chart!.peakIndex).toBe(3);
  });

  test("treats activity hints without tokens as missing days and idle days as zero", () => {
    const start = ymdToDayNumber(2026, 8, 1);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();

    recordDailyModelTokens(dailyTotals, dailyByModel, start, "Gemini 4 Neon", 86_400);
    recordDailyModelTokens(dailyTotals, dailyByModel, start + 3, "Gemini 4 Neon", 86_400 * 2);

    const chart = buildTokenRateChart({
      year: 2026,
      dailyTotals,
      dailyByModel,
      activityHintDays: new Set([start, start + 2, start + 3]),
      nowMs: localMidnightMs(start + 3) + 86_400_000 - 1000,
    });

    expect(chart).not.toBeNull();
    expect(chart!.activeDays).toBe(2);
    expect(chart!.missingDays).toBe(1);
    expect(chart!.days[1].totalTokens).toBe(0);
    expect(chart!.days[2].totalTokens).toBeNull();
    expect(chart!.days[2].missing).toBe(true);
    expect(chart!.days[3].totalSmooth).toBeCloseTo(2, 3);
  });

  test("caps the window to the trailing 360 days and ranks top 3 models within the window", () => {
    const jan1 = ymdToDayNumber(2025, 1, 1);
    const dec31 = ymdToDayNumber(2025, 12, 31);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();

    recordDailyModelTokens(dailyTotals, dailyByModel, jan1, "Ancient Giant", 99_000_000);
    for (let d = dec31 - 10; d <= dec31; d++) {
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 1", 400);
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 2", 300);
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 3", 200);
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 4", 100);
    }

    const chart = buildTokenRateChart({
      year: 2025,
      dailyTotals,
      dailyByModel,
      nowMs: localMidnightMs(dec31 + 10),
    });

    expect(chart).not.toBeNull();
    expect(chart!.days).toHaveLength(360);
    expect(chart!.series.map((s) => s.name)).toEqual(["Model 1", "Model 2", "Model 3"]);
    expect(chart!.hasOtherModels).toBe(true);
    expect(parseDateKeyToDayNumber("2026-08-18")).toBe(ymdToDayNumber(2026, 8, 18));
  });
});

describe("CLI action menu", () => {
  const baseConfig: ActionMenuConfig = {
    wrappedFilename: "agy-wrapped-2026.png",
    rateFilename: "agy-token-rate-2026.png",
    hasTokenRate: true,
    dashboardHint: "explore conversations, projects & models",
  };

  test("keeps completed actions visible as disabled and skips them during navigation", () => {
    const state: ActionMenuState = {
      wrappedSaved: false,
      hasRateImage: false,
      rateSaved: false,
      dashboardOpened: false,
      shared: false,
      clipboardCard: "wrapped",
    };

    expect(buildActionMenuOptions(state, baseConfig).map((o) => o.value)).toEqual([
      "save-wrapped",
      "show-rate",
      "dashboard",
      "share",
      "done",
    ]);

    state.hasRateImage = true;
    state.clipboardCard = "rate";
    const afterRate = buildActionMenuOptions(state, baseConfig);
    expect(afterRate.map((o) => o.value)).toEqual([
      "save-wrapped",
      "show-rate",
      "save-rate",
      "copy-wrapped",
      "dashboard",
      "share",
      "done",
    ]);
    expect(afterRate.find((o) => o.value === "show-rate")?.disabled).toBe(true);
    expect(pickNextFocus("show-rate", state, baseConfig)).toBe("save-rate");
    expect(findNextEnabledIndex(afterRate, 0, 1)).toBe(2);

    state.rateSaved = true;
    expect(pickNextFocus("save-rate", state, baseConfig)).toBe("save-wrapped");
  });
});

describe("generateTokenRateImage", () => {
  test("renders valid PNG buffers twice without re-initializing wasm", async () => {
    const start = ymdToDayNumber(2026, 10, 1);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();
    for (let i = 0; i < 8; i++) {
      recordDailyModelTokens(dailyTotals, dailyByModel, start + i, "Gemini 4 Neon", 4_000_000 * (i + 1));
    }

    const chart = buildTokenRateChart({
      year: 2026,
      dailyTotals,
      dailyByModel,
      nowMs: localMidnightMs(start + 8),
    })!;

    const first = await generateTokenRateImage(chart);
    const second = await generateTokenRateImage(chart);
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(first.fullSize.subarray(0, 8)).toEqual(pngMagic);
    expect(second.fullSize.subarray(0, 8)).toEqual(pngMagic);
  });
});
