import type { TokenRateChart } from "../rates";
import { dayNumberToYmd } from "../rates";
import { formatNumber, formatNumberFull } from "../utils/format";
import { colors, typography, layout } from "./design-tokens";

const MONTH_NAMES_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface TokenRateBrand {
  productName: string;
  logoDataUrl: string;
  seriesColors: [string, string, string];
  circleTopRightOpacity?: number;
  circleBottomLeftOpacity?: number;
  logoBorderRadius?: number;
}

const Y_AXIS_WIDTH = 128;
const CONTENT_WIDTH = layout.canvas.width - layout.padding.horizontal * 2; // 1372
const PLOT_WIDTH = CONTENT_WIDTH - Y_AXIS_WIDTH; // 1244
const PLOT_HEIGHT = 500;
const PLOT_PAD_LEFT = 10;
const PLOT_PAD_RIGHT = 10;
const PLOT_PAD_TOP = 16;
const PLOT_PAD_BOTTOM = 12;

function formatDayShort(dayNumber: number): string {
  const [, month, day] = dayNumberToYmd(dayNumber);
  return `${MONTH_NAMES_SHORT[month - 1]} ${day}`;
}

function formatRateLabel(n: number): string {
  if (n >= 1_000_000) {
    return formatNumber(Math.round(n));
  }
  if (n >= 100) {
    return formatNumberFull(Math.round(n));
  }
  if (n === 0) {
    return "0";
  }
  if (n < 0.01) {
    return n.toExponential(1);
  }
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function formatBottomCardLabel(name: string): string {
  const withTokens = `${name} TOKENS`;
  if (withTokens.length <= 26) {
    return withTokens.toUpperCase();
  }
  return truncateLabel(name, 26).toUpperCase();
}

function formatFooterText(chart: TokenRateChart): string {
  if (chart.isFullCalendarDays) {
    return "Local time\u00A0\u00A0/\u00A0\u00A0Full calendar days";
  }
  const end = new Date(chart.endMs);
  const hh = String(end.getHours()).padStart(2, "0");
  const mm = String(end.getMinutes()).padStart(2, "0");
  const lastDay = chart.days[chart.days.length - 1];
  return `Local time\u00A0\u00A0/\u00A0\u00A0Through ${formatDayShort(lastDay.dayNumber)} ${hh}:${mm}`;
}

interface CurveSegment {
  points: Array<[number, number]>;
}

function buildSegments(
  days: TokenRateChart["days"],
  startIndex: number,
  getValue: (day: TokenRateChart["days"][number]) => number | null,
  xAt: (index: number) => number,
  yAt: (value: number) => number
): CurveSegment[] {
  const segments: CurveSegment[] = [];
  let current: Array<[number, number]> = [];

  for (let i = startIndex; i < days.length; i++) {
    const v = getValue(days[i]);
    if (v !== null && Number.isFinite(v)) {
      current.push([xAt(i), yAt(v)]);
    } else if (current.length > 0) {
      segments.push({ points: current });
      current = [];
    }
  }
  if (current.length > 0) {
    segments.push({ points: current });
  }
  return segments;
}

function pointsToPath(points: Array<[number, number]>): string {
  return points
    .map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(" ");
}

export function TokenRateTemplate({ chart, brand }: { chart: TokenRateChart; brand: TokenRateBrand }) {
  const { days, series, peakIndex, peakRate } = chart;
  const n = days.length;
  const showTotalLine = series.length !== 1 || chart.hasOtherModels;
  const seriesColors = brand.seriesColors;

  const rangeText =
    n === 1
      ? formatDayShort(days[0].dayNumber)
      : `${formatDayShort(days[0].dayNumber)} - ${formatDayShort(days[n - 1].dayNumber)}`;
  const spanText = n === 1 ? "1 Day" : `${n} Days`;

  const xMin = PLOT_PAD_LEFT;
  const xMax = PLOT_WIDTH - PLOT_PAD_RIGHT;
  const yTop = PLOT_PAD_TOP;
  const yBottom = PLOT_HEIGHT - PLOT_PAD_BOTTOM;

  const xAt = (i: number): number => {
    if (n <= 1) return (xMin + xMax) / 2;
    return xMin + (i * (xMax - xMin)) / (n - 1);
  };

  const target = peakRate > 0 ? peakRate : 1;
  const unit = Math.pow(10, Math.floor(Math.log10(target / 7)));
  const stride = [1, 2, 2.5, 5, 10].map((v) => v * unit).find((v) => v * 7 >= target) ?? 10 * unit;
  const steps = Math.max(1, Math.ceil(target / stride));
  const maxRate = steps * stride;

  const yAt = (value: number): number => {
    const ratio = Math.max(0, Math.min(1, value / maxRate));
    return yBottom - Math.sqrt(ratio) * (yBottom - yTop);
  };

  const yTicks: number[] = [0, 0.1, 0.3, 0.6];
  for (let s = 1; s <= steps; s++) {
    yTicks.push(s);
  }
  const yTickValues = yTicks.map((t) => stride * t);

  const intervals = Math.min(Math.max(n - 1, 0), 8);
  const xTickIndices: number[] = [];
  if (n === 1) {
    xTickIndices.push(0);
  } else {
    for (let slot = 0; slot <= intervals; slot++) {
      const idx = Math.floor((slot * (n - 1) + Math.floor(intervals / 2)) / Math.max(intervals, 1));
      if (xTickIndices[xTickIndices.length - 1] !== idx) {
        xTickIndices.push(idx);
      }
    }
  }

  const seriesSegments = series.map((s, k) =>
    buildSegments(days, s.firstUsageIndex, (day) => day.seriesSmooth[k] ?? null, xAt, yAt)
  );
  const totalSegments = showTotalLine
    ? buildSegments(days, 0, (day) => day.totalSmooth, xAt, yAt)
    : [];

  const peakX = xAt(peakIndex);
  const peakY = yAt(peakRate);
  const legendMaxChars = series.length >= 3 ? 17 : 24;

  const bottomCards =
    series.length > 0
      ? series.map((s, k) => ({
          label: formatBottomCardLabel(s.name),
          value: formatNumber(s.totalTokens),
          color: seriesColors[k % seriesColors.length],
        }))
      : [
          {
            label: "RECORDED TOKENS",
            value: formatNumber(chart.totalTokens),
            color: colors.accent.primary,
          },
        ];

  const captionRight =
    chart.missingDays > 0
      ? `Active days ${chart.activeDays}\u00A0\u00A0\u00A0Missing days ${chart.missingDays}`
      : `Active days ${chart.activeDays} / ${n}`;

  return (
    <div
      style={{
        width: layout.canvas.width,
        height: layout.canvas.height,
        display: "flex",
        flexDirection: "column",
        backgroundColor: colors.background,
        color: colors.text.primary,
        fontFamily: typography.fontFamily.mono,
        paddingLeft: layout.padding.horizontal,
        paddingRight: layout.padding.horizontal,
        paddingTop: 56,
        paddingBottom: 36,
        position: "relative",
        overflow: "hidden",
      }}
    >
      {/* Decorative ambient circles matching package card style */}
      <div
        style={{
          position: "absolute",
          top: -220,
          right: -160,
          width: 560,
          height: 560,
          backgroundColor: colors.accent.primary,
          opacity: brand.circleTopRightOpacity ?? 0.16,
          borderRadius: layout.radius.full,
        }}
      />
      <div
        style={{
          position: "absolute",
          bottom: -240,
          left: -160,
          width: 640,
          height: 640,
          backgroundColor: colors.accent.secondary,
          opacity: brand.circleBottomLeftOpacity ?? 0.13,
          borderRadius: layout.radius.full,
        }}
      />

      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: 76,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          {/* 3-bar chart glyph */}
          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              gap: 6,
              height: 68,
            }}
          >
            {[40, 68, 52].map((barH, i) => (
              <div
                key={i}
                style={{
                  width: 19,
                  height: barH,
                  borderRadius: 4,
                  backgroundColor: seriesColors[i % seriesColors.length],
                }}
              />
            ))}
          </div>
          <span
            style={{
              fontSize: 68,
              fontWeight: typography.weight.bold,
              color: colors.text.primary,
              letterSpacing: typography.letterSpacing.tight,
              lineHeight: 1,
            }}
          >
            Token Rate
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <img
            src={brand.logoDataUrl}
            height={40}
            width={40}
            style={{
              objectFit: "contain",
              borderRadius: brand.logoBorderRadius ?? 0,
            }}
          />
          <span
            style={{
              fontSize: 36,
              fontWeight: typography.weight.medium,
              color: colors.text.tertiary,
              lineHeight: 1,
            }}
          >
            {brand.productName}
          </span>
          <span
            style={{
              fontSize: 36,
              fontWeight: typography.weight.bold,
              color: colors.accent.primary,
              lineHeight: 1,
            }}
          >
            {chart.year}
          </span>
        </div>
      </div>

      {/* Hero stat row */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          gap: 20,
          marginTop: 32,
        }}
      >
        <HeroCard label="DATE RANGE" subtitle={rangeText} value={spanText} />
        <HeroCard
          label="PEAK TOKENS/S"
          subtitle={`${formatDayShort(days[peakIndex].dayNumber)}, 3-day avg`}
          value={formatRateLabel(peakRate)}
        />
        <HeroCard
          label="TOTAL TOKENS"
          subtitle="Recorded usage"
          value={formatNumber(chart.totalTokens)}
        />
      </div>

      {/* Chart header + legend */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: 34,
          height: 36,
        }}
      >
        <span
          style={{
            fontSize: 21,
            fontWeight: typography.weight.medium,
            color: colors.text.secondary,
            letterSpacing: "0.09em",
            textTransform: "uppercase",
          }}
        >
          DAILY AVG (TOKENS/S)
        </span>

        <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
          {series.map((s, k) => (
            <div key={s.name} style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div
                style={{
                  width: 34,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: seriesColors[k % seriesColors.length],
                }}
              />
              <span
                style={{
                  fontSize: 19,
                  fontWeight: typography.weight.medium,
                  color: colors.text.primary,
                }}
              >
                {truncateLabel(s.name, legendMaxChars)}
              </span>
            </div>
          ))}
          {showTotalLine && (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <svg width={38} height={6} viewBox="0 0 38 6">
                <line
                  x1={2}
                  y1={3}
                  x2={36}
                  y2={3}
                  stroke={colors.text.primary}
                  strokeWidth={3.5}
                  strokeDasharray="8 7"
                  strokeLinecap="round"
                />
              </svg>
              <span
                style={{
                  fontSize: 19,
                  fontWeight: typography.weight.medium,
                  color: colors.text.primary,
                }}
              >
                Total
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Chart plot */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          marginTop: 18,
          height: PLOT_HEIGHT + 44,
        }}
      >
        {/* Y-axis labels */}
        <div
          style={{
            width: Y_AXIS_WIDTH,
            height: PLOT_HEIGHT,
            position: "relative",
            display: "flex",
          }}
        >
          {yTickValues.map((value, idx) => {
            const y = Math.round(yAt(value));
            return (
              <div
                key={idx}
                style={{
                  position: "absolute",
                  right: 16,
                  top: y - 12,
                  display: "flex",
                  justifyContent: "flex-end",
                  fontSize: 19,
                  fontWeight: typography.weight.medium,
                  color: colors.text.tertiary,
                  lineHeight: 1,
                }}
              >
                {formatRateLabel(value)}
              </div>
            );
          })}
        </div>

        {/* Plot SVG + X-axis labels */}
        <div
          style={{
            width: PLOT_WIDTH,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <svg width={PLOT_WIDTH} height={PLOT_HEIGHT} viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}>
            {/* Horizontal grid lines */}
            {yTickValues.map((value, idx) => {
              const y = yAt(value);
              return (
                <line
                  key={`grid-${idx}`}
                  x1={xMin}
                  y1={y}
                  x2={xMax}
                  y2={y}
                  stroke={colors.surfaceBorder}
                  strokeWidth={idx === 0 ? 2 : 1}
                />
              );
            })}

            {/* X-axis tick marks */}
            {xTickIndices.map((dayIdx) => {
              const x = xAt(dayIdx);
              return (
                <line
                  key={`xtick-${dayIdx}`}
                  x1={x}
                  y1={yBottom}
                  x2={x}
                  y2={yBottom + 10}
                  stroke={colors.text.muted}
                  strokeWidth={2}
                />
              );
            })}

            {/* Series curves */}
            {seriesSegments.map((segments, k) => {
              const stroke = seriesColors[k % seriesColors.length];
              return segments.map((seg, sIdx) =>
                seg.points.length === 1 ? (
                  <circle
                    key={`s-${k}-${sIdx}`}
                    cx={seg.points[0][0]}
                    cy={seg.points[0][1]}
                    r={4.5}
                    fill={stroke}
                  />
                ) : (
                  <path
                    key={`s-${k}-${sIdx}`}
                    d={pointsToPath(seg.points)}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={4.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )
              );
            })}

            {/* Total dashed curve */}
            {totalSegments.map((seg, sIdx) =>
              seg.points.length === 1 ? (
                <circle
                  key={`tot-${sIdx}`}
                  cx={seg.points[0][0]}
                  cy={seg.points[0][1]}
                  r={4}
                  fill={colors.text.primary}
                />
              ) : (
                <path
                  key={`tot-${sIdx}`}
                  d={pointsToPath(seg.points)}
                  fill="none"
                  stroke={colors.text.primary}
                  strokeWidth={3.2}
                  strokeDasharray="10 10"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )
            )}

            {/* Peak highlight ring */}
            <circle cx={peakX} cy={peakY} r={8.5} fill={colors.text.primary} />
            <circle cx={peakX} cy={peakY} r={5.5} fill={colors.accent.primary} />
          </svg>

          {/* X-axis date labels */}
          <div
            style={{
              width: PLOT_WIDTH,
              height: 44,
              position: "relative",
              display: "flex",
            }}
          >
            {xTickIndices.map((dayIdx, slot) => {
              const x = xAt(dayIdx);
              const label = formatDayShort(days[dayIdx].dayNumber);
              const isFirst = slot === 0 && xTickIndices.length > 1;
              const isLast = slot === xTickIndices.length - 1 && xTickIndices.length > 1;
              const labelWidth = 110;
              const left = isFirst
                ? Math.max(0, x - 6)
                : isLast
                ? Math.min(PLOT_WIDTH - labelWidth, x - labelWidth + 6)
                : x - labelWidth / 2;
              const justifyContent = isFirst ? "flex-start" : isLast ? "flex-end" : "center";

              return (
                <div
                  key={`xlabel-${dayIdx}`}
                  style={{
                    position: "absolute",
                    left,
                    top: 10,
                    width: labelWidth,
                    display: "flex",
                    justifyContent,
                    fontSize: 20,
                    fontWeight: typography.weight.medium,
                    color: colors.text.secondary,
                    lineHeight: 1,
                  }}
                >
                  {label}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Chart caption row */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginTop: 18,
          height: 30,
        }}
      >
        <span
          style={{
            fontSize: 20,
            fontWeight: typography.weight.medium,
            color: colors.text.tertiary,
          }}
        >
          3-day weighted mean{"\u00A0\u00A0/\u00A0\u00A0"}Square-root scale
        </span>
        <span
          style={{
            fontSize: 20,
            fontWeight: typography.weight.medium,
            color: colors.text.tertiary,
          }}
        >
          {captionRight}
        </span>
      </div>

      {/* Bottom series stat boxes */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          gap: 20,
          marginTop: 28,
        }}
      >
        {bottomCards.map((card, idx) => (
          <div
            key={idx}
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              backgroundColor: colors.surface,
              borderRadius: 14,
              border: `1px solid ${colors.surfaceBorder}`,
              paddingLeft: 24,
              paddingRight: 24,
              paddingBottom: 28,
              paddingTop: 0,
              height: 156,
              justifyContent: "space-between",
            }}
          >
            <div
              style={{
                width: 72,
                height: 4,
                borderRadius: 2,
                backgroundColor: card.color,
              }}
            />
            <span
              style={{
                fontSize: 19,
                fontWeight: typography.weight.medium,
                color: colors.text.secondary,
                letterSpacing: "0.08em",
                textAlign: "center",
              }}
            >
              {card.label}
            </span>
            <span
              style={{
                fontSize: 48,
                fontWeight: typography.weight.bold,
                color: colors.text.primary,
                lineHeight: 1,
              }}
            >
              {card.value}
            </span>
          </div>
        ))}
      </div>

      {/* Footer */}
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          marginTop: 34,
        }}
      >
        <span
          style={{
            fontSize: 22,
            fontWeight: typography.weight.medium,
            color: colors.text.muted,
          }}
        >
          {formatFooterText(chart)}
        </span>
      </div>
    </div>
  );
}

function HeroCard({ label, subtitle, value }: { label: string; subtitle: string; value: string }) {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundColor: colors.surface,
        borderRadius: 14,
        border: `1px solid ${colors.surfaceBorder}`,
        paddingTop: 24,
        paddingBottom: 26,
        paddingLeft: 30,
        paddingRight: 30,
        height: 198,
      }}
    >
      <span
        style={{
          fontSize: 20,
          fontWeight: typography.weight.medium,
          color: colors.text.secondary,
          letterSpacing: "0.09em",
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontSize: 26,
          fontWeight: typography.weight.medium,
          color: colors.text.tertiary,
        }}
      >
        {subtitle}
      </span>
      <span
        style={{
          fontSize: 52,
          fontWeight: typography.weight.bold,
          color: colors.text.primary,
          lineHeight: 1,
        }}
      >
        {value}
      </span>
    </div>
  );
}
