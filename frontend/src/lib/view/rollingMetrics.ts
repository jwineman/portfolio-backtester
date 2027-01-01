import type { ChartPoint, SeriesEntry } from '../../types';
import { calendarYearsBetween } from './quantMetrics';

export type RollingMetricKey =
  | 'cagr'
  | 'volatility'
  | 'sharpe'
  | 'sortino'
  | 'beta'
  | 'correlation';

export type RollingWindowMonths = 12 | 36 | 60;

export const ROLLING_WINDOW_OPTIONS: readonly RollingWindowMonths[] = [12, 36, 60];

export const TRADING_DAYS_PER_MONTH = 21;

export const TRADING_DAYS_PER_YEAR = 252;

export const DEFAULT_ROLLING_SUMMARY_HORIZONS: readonly number[] = [1, 3, 5, 7, 10, 15];

export interface RollingReturnsSummaryRow {
  years: number;
  windowCount: number;
  min: number | null;
  median: number | null;
  mean: number | null;
  max: number | null;
  /** Fraction of rolling windows with strictly negative annualized return (0..1). */
  pctNegative: number | null;
}

export interface RollingMetricPoint {
  date: string;
  values: Record<string, number | null>;
}

export interface RollingMetricSeriesResult {
  points: RollingMetricPoint[];
  windowDays: number;
  hasSufficientHistory: boolean;
  /** Number of observations available in the input series. */
  seriesLength: number;
  /** Benchmark ticker actually used for beta/correlation (if applicable). */
  benchmarkTicker: string | null;
}

export function windowMonthsToTradingDays(months: RollingWindowMonths): number {
  return months * TRADING_DAYS_PER_MONTH;
}

/**
 * Picks the reference benchmark ticker for rolling Beta and Correlation: uses the caller's
 * `preferredTicker` when it exists in `entries`, otherwise falls back to the first benchmark
 * entry. Returns `null` when no benchmark entry is available.
 */
export function resolveRollingBenchmarkTicker(
  entries: readonly SeriesEntry[],
  preferredTicker?: string | null
): string | null {
  if (preferredTicker && entries.some((entry) => entry.ticker === preferredTicker)) {
    return preferredTicker;
  }
  const firstBenchmark = entries.find((entry) => entry.kind === 'benchmark');
  return firstBenchmark ? firstBenchmark.ticker : null;
}

function computeRollingCagr(
  dates: readonly string[],
  values: readonly number[],
  windowDays: number
): (number | null)[] {
  const n = dates.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < windowDays + 1) return out;

  // Track count of invalid (missing / non-positive) prices in the current window [i-windowDays..i].
  let invalidCount = 0;
  for (let i = 0; i <= windowDays; i++) {
    const v = values[i];
    if (!Number.isFinite(v) || v <= 0) invalidCount += 1;
  }

  for (let i = windowDays; i < n; i++) {
    if (i > windowDays) {
      const leaving = values[i - windowDays - 1];
      const entering = values[i];
      if (!Number.isFinite(leaving) || leaving <= 0) invalidCount -= 1;
      if (!Number.isFinite(entering) || entering <= 0) invalidCount += 1;
    }
    if (invalidCount > 0) continue;

    const startVal = values[i - windowDays];
    const endVal = values[i];
    const years = calendarYearsBetween(dates[i - windowDays], dates[i]);
    out[i] = (endVal / startVal) ** (1 / years) - 1;
  }

  return out;
}

function extractDailyReturns(
  values: readonly number[],
  rfDaily?: readonly number[]
): { raw: Float64Array; excess: Float64Array } {
  const n = values.length;
  const raw = new Float64Array(n).fill(Number.NaN);
  const excess = new Float64Array(n).fill(Number.NaN);
  for (let i = 1; i < n; i++) {
    const prev = values[i - 1];
    const curr = values[i];
    if (Number.isFinite(prev) && prev > 0 && Number.isFinite(curr) && curr >= 0) {
      const r = curr / prev - 1;
      raw[i] = r;
      excess[i] = rfDaily ? r - rfDaily[i - 1] : r;
    }
  }
  return { raw, excess };
}

function computeRollingVolatility(
  rawReturns: Float64Array,
  windowDays: number
): (number | null)[] {
  const n = rawReturns.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < windowDays + 1 || windowDays < 2) return out;

  const sqrt252 = Math.sqrt(252);
  let invalidCount = 0;
  let sum = 0;
  let sumSq = 0;
  let stepsSinceReanchor = 0;

  const recompute = (end: number) => {
    invalidCount = 0;
    sum = 0;
    sumSq = 0;
    for (let k = end - windowDays + 1; k <= end; k++) {
      const r = rawReturns[k];
      if (!Number.isFinite(r)) {
        invalidCount += 1;
      } else {
        sum += r;
        sumSq += r * r;
      }
    }
    stepsSinceReanchor = 0;
  };

  for (let i = windowDays; i < n; i++) {
    if (i === windowDays || stepsSinceReanchor >= 252) {
      recompute(i);
    } else {
      const leaving = rawReturns[i - windowDays];
      const entering = rawReturns[i];
      if (!Number.isFinite(leaving)) {
        invalidCount -= 1;
      } else {
        sum -= leaving;
        sumSq -= leaving * leaving;
      }
      if (!Number.isFinite(entering)) {
        invalidCount += 1;
      } else {
        sum += entering;
        sumSq += entering * entering;
      }
      stepsSinceReanchor += 1;
    }

    if (invalidCount > 0) continue;
    const variance = Math.max(0, (sumSq - (sum * sum) / windowDays) / (windowDays - 1));
    out[i] = Math.sqrt(variance) * sqrt252;
  }

  return out;
}

function computeRollingSharpe(
  excessReturns: Float64Array,
  windowDays: number
): (number | null)[] {
  const n = excessReturns.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < windowDays + 1 || windowDays < 2) return out;

  const sqrt252 = Math.sqrt(252);
  let invalidCount = 0;
  let sum = 0;
  let sumSq = 0;
  let stepsSinceReanchor = 0;

  const recompute = (end: number) => {
    invalidCount = 0;
    sum = 0;
    sumSq = 0;
    for (let k = end - windowDays + 1; k <= end; k++) {
      const e = excessReturns[k];
      if (!Number.isFinite(e)) {
        invalidCount += 1;
      } else {
        sum += e;
        sumSq += e * e;
      }
    }
    stepsSinceReanchor = 0;
  };

  for (let i = windowDays; i < n; i++) {
    if (i === windowDays || stepsSinceReanchor >= 252) {
      recompute(i);
    } else {
      const leaving = excessReturns[i - windowDays];
      const entering = excessReturns[i];
      if (!Number.isFinite(leaving)) {
        invalidCount -= 1;
      } else {
        sum -= leaving;
        sumSq -= leaving * leaving;
      }
      if (!Number.isFinite(entering)) {
        invalidCount += 1;
      } else {
        sum += entering;
        sumSq += entering * entering;
      }
      stepsSinceReanchor += 1;
    }

    if (invalidCount > 0) continue;
    const mean = sum / windowDays;
    const variance = Math.max(0, (sumSq - (sum * sum) / windowDays) / (windowDays - 1));
    const std = Math.sqrt(variance);
    out[i] = std > 1e-12 ? (mean / std) * sqrt252 : 0;
  }

  return out;
}

function computeRollingSortino(
  excessReturns: Float64Array,
  windowDays: number
): (number | null)[] {
  const n = excessReturns.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < windowDays + 1) return out;

  const sqrt252 = Math.sqrt(252);
  let invalidCount = 0;
  let sum = 0;
  let downsideSqSum = 0;
  let stepsSinceReanchor = 0;

  const recompute = (end: number) => {
    invalidCount = 0;
    sum = 0;
    downsideSqSum = 0;
    for (let k = end - windowDays + 1; k <= end; k++) {
      const e = excessReturns[k];
      if (!Number.isFinite(e)) {
        invalidCount += 1;
      } else {
        sum += e;
        if (e < 0) downsideSqSum += e * e;
      }
    }
    stepsSinceReanchor = 0;
  };

  for (let i = windowDays; i < n; i++) {
    if (i === windowDays || stepsSinceReanchor >= 252) {
      recompute(i);
    } else {
      const leaving = excessReturns[i - windowDays];
      const entering = excessReturns[i];
      if (!Number.isFinite(leaving)) {
        invalidCount -= 1;
      } else {
        sum -= leaving;
        if (leaving < 0) downsideSqSum -= leaving * leaving;
      }
      if (!Number.isFinite(entering)) {
        invalidCount += 1;
      } else {
        sum += entering;
        if (entering < 0) downsideSqSum += entering * entering;
      }
      stepsSinceReanchor += 1;
    }

    if (invalidCount > 0) continue;
    const mean = sum / windowDays;
    const downsideStd = Math.sqrt(Math.max(0, downsideSqSum) / windowDays);
    out[i] = downsideStd > 1e-12 ? (mean / downsideStd) * sqrt252 : 0;
  }

  return out;
}

function computeRollingPairStat(
  returnsP: Float64Array,
  returnsB: Float64Array,
  windowDays: number,
  mode: 'beta' | 'correlation',
  isSelf: boolean
): (number | null)[] {
  const n = returnsP.length;
  const out = new Array<number | null>(n).fill(null);
  if (n < windowDays + 1 || windowDays < 2) return out;

  let invalidCount = 0;
  let sumP = 0;
  let sumB = 0;
  let sumPP = 0;
  let sumBB = 0;
  let sumPB = 0;
  let stepsSinceReanchor = 0;

  const recompute = (end: number) => {
    invalidCount = 0;
    sumP = 0;
    sumB = 0;
    sumPP = 0;
    sumBB = 0;
    sumPB = 0;
    for (let k = end - windowDays + 1; k <= end; k++) {
      const p = returnsP[k];
      const b = returnsB[k];
      if (!Number.isFinite(p) || !Number.isFinite(b)) {
        invalidCount += 1;
      } else {
        sumP += p;
        sumB += b;
        sumPP += p * p;
        sumBB += b * b;
        sumPB += p * b;
      }
    }
    stepsSinceReanchor = 0;
  };

  for (let i = windowDays; i < n; i++) {
    if (i === windowDays || stepsSinceReanchor >= 252) {
      recompute(i);
    } else {
      const pOut = returnsP[i - windowDays];
      const bOut = returnsB[i - windowDays];
      if (!Number.isFinite(pOut) || !Number.isFinite(bOut)) {
        invalidCount -= 1;
      } else {
        sumP -= pOut;
        sumB -= bOut;
        sumPP -= pOut * pOut;
        sumBB -= bOut * bOut;
        sumPB -= pOut * bOut;
      }

      const pIn = returnsP[i];
      const bIn = returnsB[i];
      if (!Number.isFinite(pIn) || !Number.isFinite(bIn)) {
        invalidCount += 1;
      } else {
        sumP += pIn;
        sumB += bIn;
        sumPP += pIn * pIn;
        sumBB += bIn * bIn;
        sumPB += pIn * bIn;
      }
      stepsSinceReanchor += 1;
    }

    if (invalidCount > 0) continue;
    const varB = Math.max(0, sumBB - (sumB * sumB) / windowDays);
    if (isSelf) {
      out[i] = varB > 1e-12 ? 1.0 : null;
      continue;
    }

    const cov = sumPB - (sumP * sumB) / windowDays;
    if (mode === 'beta') {
      out[i] = varB > 1e-12 ? cov / varB : null;
    } else {
      const varP = Math.max(0, sumPP - (sumP * sumP) / windowDays);
      const denom = Math.sqrt(varP * varB);
      out[i] = denom > 1e-12 ? Math.max(-1, Math.min(1, cov / denom)) : null;
    }
  }

  return out;
}

/**
 * Computes sliding-window rolling metrics over an aligned daily closing-value series.
 *
 * Uses `windowMonths * 21` trading-day return observations per window (requiring at least
 * `windowDays + 1` series points). Formulas mirror `core/src/backtest/metrics.rs` and
 * `frontend/src/lib/view/quantMetrics.ts`.
 */
export function computeRollingMetricSeries(
  series: readonly ChartPoint[],
  tickers: readonly string[],
  metric: RollingMetricKey,
  windowMonths: RollingWindowMonths,
  fallbackRiskFreeRatePct: number,
  benchmarkTicker?: string | null
): RollingMetricSeriesResult {
  const windowDays = windowMonthsToTradingDays(windowMonths);
  const effectiveBenchmark =
    metric === 'beta' || metric === 'correlation' ? (benchmarkTicker ?? null) : null;

  if (series.length < windowDays + 1 || tickers.length === 0) {
    return {
      points: [],
      windowDays,
      hasSufficientHistory: false,
      seriesLength: series.length,
      benchmarkTicker: effectiveBenchmark,
    };
  }

  const dates = series.map((pt) => pt.date);
  const needsRf = metric === 'sharpe' || metric === 'sortino';
  const rfDaily = needsRf
    ? series.map((pt) => {
        const rawRf = pt.rf_pct;
        const rfPct =
          typeof rawRf === 'number' && Number.isFinite(rawRf) ? rawRf : fallbackRiskFreeRatePct;
        return rfPct / 100 / 252;
      })
    : undefined;

  const extractTickerValues = (ticker: string): number[] =>
    series.map((pt) => {
      const v = pt.benchmarks[ticker];
      return typeof v === 'number' ? v : Number.NaN;
    });

  const perTickerSeries = new Map<string, (number | null)[]>();

  if (metric === 'beta' || metric === 'correlation') {
    if (!effectiveBenchmark) {
      return {
        points: [],
        windowDays,
        hasSufficientHistory: true,
        seriesLength: series.length,
        benchmarkTicker: null,
      };
    }
    const benchReturns = extractDailyReturns(extractTickerValues(effectiveBenchmark)).raw;
    for (const ticker of tickers) {
      const isSelf = ticker === effectiveBenchmark;
      const tickerReturns = isSelf
        ? benchReturns
        : extractDailyReturns(extractTickerValues(ticker)).raw;
      perTickerSeries.set(
        ticker,
        computeRollingPairStat(tickerReturns, benchReturns, windowDays, metric, isSelf)
      );
    }
  } else {
    for (const ticker of tickers) {
      const vals = extractTickerValues(ticker);
      if (metric === 'cagr') {
        perTickerSeries.set(ticker, computeRollingCagr(dates, vals, windowDays));
      } else {
        const { raw, excess } = extractDailyReturns(vals, rfDaily);
        if (metric === 'volatility') {
          perTickerSeries.set(ticker, computeRollingVolatility(raw, windowDays));
        } else if (metric === 'sharpe') {
          perTickerSeries.set(ticker, computeRollingSharpe(excess, windowDays));
        } else {
          perTickerSeries.set(ticker, computeRollingSortino(excess, windowDays));
        }
      }
    }
  }

  const points: RollingMetricPoint[] = [];
  for (let i = windowDays; i < series.length; i++) {
    const values: Record<string, number | null> = {};
    let hasAny = false;
    for (const ticker of tickers) {
      const v = perTickerSeries.get(ticker)?.[i] ?? null;
      values[ticker] = v;
      if (v !== null && Number.isFinite(v)) hasAny = true;
    }
    if (hasAny) {
      points.push({ date: dates[i], values });
    }
  }

  return {
    points,
    windowDays,
    hasSufficientHistory: true,
    seriesLength: series.length,
    benchmarkTicker: effectiveBenchmark,
  };
}

/**
 * Summarizes the distribution of annualized rolling CAGR windows across multi-year horizons
 * (defaulting to `[1, 3, 5, 7, 10, 15]` years using `years * 252` trading-day steps).
 *
 * Horizons with no valid rolling windows return `windowCount: 0` and `null` statistics.
 */
export function computeRollingReturnsSummary(
  series: readonly ChartPoint[],
  ticker: string,
  horizonsYears: readonly number[] = DEFAULT_ROLLING_SUMMARY_HORIZONS
): RollingReturnsSummaryRow[] {
  if (horizonsYears.length === 0) return [];
  if (series.length < 2) {
    return horizonsYears.map((years) => ({
      years,
      windowCount: 0,
      min: null,
      median: null,
      mean: null,
      max: null,
      pctNegative: null,
    }));
  }

  const dates = series.map((pt) => pt.date);
  const values = series.map((pt) => {
    const v = pt.benchmarks[ticker];
    return typeof v === 'number' ? v : Number.NaN;
  });

  return horizonsYears.map((years) => {
    const windowDays = Math.round(years * TRADING_DAYS_PER_YEAR);
    if (!Number.isFinite(windowDays) || windowDays <= 0 || series.length < windowDays + 1) {
      return {
        years,
        windowCount: 0,
        min: null,
        median: null,
        mean: null,
        max: null,
        pctNegative: null,
      };
    }

    const cagrs = computeRollingCagr(dates, values, windowDays).filter(
      (v): v is number => v !== null && Number.isFinite(v)
    );
    const windowCount = cagrs.length;
    if (windowCount === 0) {
      return {
        years,
        windowCount: 0,
        min: null,
        median: null,
        mean: null,
        max: null,
        pctNegative: null,
      };
    }

    cagrs.sort((a, b) => a - b);
    let sum = 0;
    let negativeCount = 0;
    for (let i = 0; i < windowCount; i++) {
      const v = cagrs[i];
      sum += v;
      if (v < 0) negativeCount += 1;
    }

    const mid = Math.floor(windowCount / 2);
    const median =
      windowCount % 2 === 1 ? cagrs[mid] : (cagrs[mid - 1] + cagrs[mid]) / 2;

    return {
      years,
      windowCount,
      min: cagrs[0],
      median,
      mean: sum / windowCount,
      max: cagrs[windowCount - 1],
      pctNegative: negativeCount / windowCount,
    };
  });
}
