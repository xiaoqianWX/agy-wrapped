// Daily token rate calculation (tokens/s, 3-day weighted mean, trailing <= 360 days).
// Shared verbatim across cc-wrapped, codex-wrapped-noyrlimit, kt-wrapped, and agy-wrapped.

export const DAY_MS = 86_400_000;
export const MAX_CHART_DAYS = 360;

export interface TokenRateSeries {
  /** Display name shown in the legend and bottom stat cards. */
  name: string;
  /** Total tokens for this series within the chart window. */
  totalTokens: number;
  /** First day index in `days` where this series recorded > 0 tokens (or `days.length`). */
  firstUsageIndex: number;
}

export interface TokenRateDay {
  /** Local calendar day number (days since 1970-01-01). */
  dayNumber: number;
  /** Actual local seconds in this day (DST-aware; elapsed seconds for today). */
  seconds: number;
  /** Per-series token counts aligned with `chart.series`, or null on missing/zero-second days. */
  seriesTokens: Array<number | null>;
  /** Total tokens across all models on this day, or null on missing/zero-second days. */
  totalTokens: number | null;
  /** Raw daily average tokens/s per series. */
  seriesRaw: Array<number | null>;
  /** Raw daily average total tokens/s. */
  totalRaw: number | null;
  /** Centered 3-day weighted mean (25% / 50% / 25%) tokens/s per series. */
  seriesSmooth: Array<number | null>;
  /** Centered 3-day weighted mean (25% / 50% / 25%) total tokens/s. */
  totalSmooth: number | null;
  /** True when activity hints exist for this day without any recorded token usage. */
  missing: boolean;
}

export interface TokenRateChart {
  year: number;
  /** Up to 3 top named models in the chart window, sorted descending by tokens. */
  series: TokenRateSeries[];
  /** Calendar days in [first..last] (at most 360). */
  days: TokenRateDay[];
  /** True when models outside `series` (or unidentified models) contributed tokens in the window. */
  hasOtherModels: boolean;
  /** Total tokens across all non-missing days in the chart window. */
  totalTokens: number;
  /** Index into `days` of the highest `totalSmooth` value. */
  peakIndex: number;
  /** Highest `totalSmooth` value (tokens/s). */
  peakRate: number;
  /** Number of days in the window with recorded tokens > 0. */
  activeDays: number;
  /** Number of days in the window with activity hints but no recorded token usage. */
  missingDays: number;
  /** UTC ms of the end of the last day (`min(localMidnight(last + 1), nowMs)`). */
  endMs: number;
  /** True when `endMs` reaches the end of the last calendar day. */
  isFullCalendarDays: boolean;
}

export interface TokenRateInput {
  year: number;
  /** Local dayNumber -> total tokens across ALL models (including unidentified/unmapped). */
  dailyTotals: Map<number, number>;
  /** Local dayNumber -> (model display name -> tokens) for named models. */
  dailyByModel: Map<number, Map<string, number>>;
  /** Optional local dayNumbers where user activity was recorded (used to flag missing-token days). */
  activityHintDays?: Set<number>;
  /** Override current timestamp in ms (defaults to Date.now()). */
  nowMs?: number;
  /** Maximum number of top named series to plot (defaults to 3). */
  maxSeries?: number;
}

export function ymdToDayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

export function dayNumberToYmd(dayNumber: number): [number, number, number] {
  const d = new Date(dayNumber * DAY_MS);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

export function localDayNumber(ms: number): number {
  const d = new Date(ms);
  return ymdToDayNumber(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export function localMidnightMs(dayNumber: number): number {
  const [year, month, day] = dayNumberToYmd(dayNumber);
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
}

export function parseDateKeyToDayNumber(dateKey: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  return ymdToDayNumber(year, month, day);
}

export function recordDailyModelTokens(
  dailyTotals: Map<number, number>,
  dailyByModel: Map<number, Map<string, number>>,
  dayNumber: number,
  modelName: string | null,
  tokens: number
): void {
  if (!Number.isFinite(tokens) || tokens <= 0) return;
  dailyTotals.set(dayNumber, (dailyTotals.get(dayNumber) ?? 0) + tokens);
  if (modelName) {
    let byModel = dailyByModel.get(dayNumber);
    if (!byModel) {
      byModel = new Map<string, number>();
      dailyByModel.set(dayNumber, byModel);
    }
    byModel.set(modelName, (byModel.get(modelName) ?? 0) + tokens);
  }
}

export function buildTokenRateChart(input: TokenRateInput): TokenRateChart | null {
  const nowMs = input.nowMs ?? Date.now();
  const maxSeries = Math.max(1, input.maxSeries ?? 3);
  const jan1 = ymdToDayNumber(input.year, 1, 1);
  const dec31 = ymdToDayNumber(input.year, 12, 31);
  const today = localDayNumber(nowMs);
  const last = Math.min(today, dec31);

  if (last < jan1) {
    return null;
  }

  const windowFloor = Math.max(jan1, last - (MAX_CHART_DAYS - 1));

  let earliest = Number.POSITIVE_INFINITY;
  for (const [day, tokens] of input.dailyTotals.entries()) {
    if (tokens > 0 && day >= jan1 && day <= last && day < earliest) {
      earliest = day;
    }
  }
  if (input.activityHintDays) {
    for (const day of input.activityHintDays) {
      if (day >= jan1 && day <= last && day < earliest) {
        earliest = day;
      }
    }
  }
  if (!Number.isFinite(earliest)) {
    return null;
  }

  const first = Math.max(earliest, windowFloor);

  // Rank named models strictly within [first..last].
  const windowModelTotals = new Map<string, number>();
  let totalTokens = 0;
  let hasPositiveRateDay = false;

  for (let day = first; day <= last; day++) {
    const startMs = localMidnightMs(day);
    const endMs = Math.min(localMidnightMs(day + 1), nowMs);
    const seconds = Math.max(0, (endMs - startMs) / 1000);
    const dayTotal = input.dailyTotals.get(day) ?? 0;

    if (seconds > 0 && dayTotal > 0) {
      hasPositiveRateDay = true;
      totalTokens += dayTotal;
      const byModel = input.dailyByModel.get(day);
      if (byModel) {
        for (const [name, tokens] of byModel.entries()) {
          if (tokens > 0) {
            windowModelTotals.set(name, (windowModelTotals.get(name) ?? 0) + tokens);
          }
        }
      }
    }
  }

  if (!hasPositiveRateDay || totalTokens <= 0) {
    return null;
  }

  const topModels = Array.from(windowModelTotals.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxSeries);

  const seriesNames = topModels.map(([name]) => name);
  const seriesTokenSum = topModels.reduce((sum, [, count]) => sum + count, 0);
  const hasOtherModels = totalTokens > seriesTokenSum;

  const days: TokenRateDay[] = [];
  let activeDays = 0;
  let missingDays = 0;
  let finalEndMs = localMidnightMs(first);
  const finalDayFullEndMs = localMidnightMs(last + 1);

  for (let day = first; day <= last; day++) {
    const startMs = localMidnightMs(day);
    const endMs = Math.min(localMidnightMs(day + 1), nowMs);
    const seconds = Math.max(0, (endMs - startMs) / 1000);
    finalEndMs = endMs;

    const dayTotal = input.dailyTotals.get(day) ?? 0;
    const hasHint = input.activityHintDays?.has(day) ?? false;
    const isMissing = dayTotal === 0 && hasHint;

    if (isMissing) {
      missingDays += 1;
    }

    if (seconds <= 0 || isMissing) {
      days.push({
        dayNumber: day,
        seconds,
        seriesTokens: seriesNames.map(() => null),
        totalTokens: null,
        seriesRaw: seriesNames.map(() => null),
        totalRaw: null,
        seriesSmooth: seriesNames.map(() => null),
        totalSmooth: null,
        missing: isMissing,
      });
      continue;
    }

    if (dayTotal > 0) {
      activeDays += 1;
    }

    const byModel = input.dailyByModel.get(day);
    const seriesTokens = seriesNames.map((name) => byModel?.get(name) ?? 0);
    const seriesRaw = seriesTokens.map((tokens) => tokens / seconds);
    const totalRaw = dayTotal / seconds;

    days.push({
      dayNumber: day,
      seconds,
      seriesTokens,
      totalTokens: dayTotal,
      seriesRaw,
      totalRaw,
      seriesSmooth: seriesNames.map(() => null),
      totalSmooth: null,
      missing: false,
    });
  }

  const series: TokenRateSeries[] = topModels.map(([name, tokens], k) => {
    const firstUsageIndex = days.findIndex((d) => (d.seriesTokens[k] ?? 0) > 0);
    return {
      name,
      totalTokens: tokens,
      firstUsageIndex: firstUsageIndex === -1 ? days.length : firstUsageIndex,
    };
  });

  // Don't smooth across the day a plotted model first appears so new models start cleanly.
  const boundaryIndices = new Set<number>();
  for (const s of series) {
    if (s.firstUsageIndex > 0 && s.firstUsageIndex < days.length) {
      boundaryIndices.add(s.firstUsageIndex);
    }
  }

  let peakIndex = 0;
  let peakRate = -1;

  for (let i = 0; i < days.length; i++) {
    const cur = days[i];
    if (cur.totalRaw === null) continue;

    const wLeft = i > 0 && days[i - 1].totalRaw !== null && !boundaryIndices.has(i) ? 1 : 0;
    const wCenter = 2;
    const wRight =
      i + 1 < days.length && days[i + 1].totalRaw !== null && !boundaryIndices.has(i + 1) ? 1 : 0;
    const denom = wLeft + wCenter + wRight;

    const smoothTotal =
      (wLeft * (days[i - 1]?.totalRaw ?? 0) +
        wCenter * cur.totalRaw +
        wRight * (days[i + 1]?.totalRaw ?? 0)) /
      denom;

    cur.totalSmooth = smoothTotal;
    cur.seriesSmooth = series.map((_, k) => {
      const centerVal = cur.seriesRaw[k];
      if (centerVal === null) return null;
      return (
        (wLeft * (days[i - 1]?.seriesRaw[k] ?? 0) +
          wCenter * centerVal +
          wRight * (days[i + 1]?.seriesRaw[k] ?? 0)) /
        denom
      );
    });

    if (smoothTotal > peakRate) {
      peakRate = smoothTotal;
      peakIndex = i;
    }
  }

  if (peakRate < 0) {
    return null;
  }

  return {
    year: input.year,
    series,
    days,
    hasOtherModels,
    totalTokens,
    peakIndex,
    peakRate,
    activeDays,
    missingDays,
    endMs: finalEndMs,
    isFullCalendarDays: finalEndMs >= finalDayFullEndMs,
  };
}
