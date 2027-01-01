import type { PerformanceMetrics } from '../../types';

/**
 * Isolated client-side quant math for interactive date-window rebasing (YTD / 1Y / 3Y / 5Y / custom
 * slider) without round-tripping to the Worker. Formulas mirror `core/src/backtest/metrics.rs`.
 */

export function calendarDaysBetween(startDate: string, endDate: string): number {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return Number.POSITIVE_INFINITY;
  return Math.round((endMs - startMs) / 86_400_000);
}

export function calendarYearsBetween(startDate: string, endDate: string): number {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 1 / 365.25;
  const days = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
  return days / 365.25;
}

export function computeMetricsFromValues(
  dates: readonly string[],
  values: readonly number[],
  fallbackRiskFreeRatePct: number,
  dailyRfPcts?: readonly (number | undefined)[],
  dailyDivYields?: readonly (number | undefined)[]
): { metrics: PerformanceMetrics; drawdowns: number[] } | null {
  if (dates.length < 2 || values.length !== dates.length) return null;
  const startVal = values[0];
  const endVal = values[values.length - 1];
  if (!Number.isFinite(startVal) || startVal <= 0 || !Number.isFinite(endVal)) return null;

  const startDate = dates[0];
  const endDate = dates[dates.length - 1];
  const totalReturn = endVal / startVal - 1;
  const years = calendarYearsBetween(startDate, endDate);
  const cagr = endVal > 0 ? (endVal / startVal) ** (1 / years) - 1 : -1;

  const dailyReturns: number[] = [];
  const excessReturns: number[] = [];
  let bestDay = -Infinity;
  let worstDay = Infinity;
  for (let i = 1; i < values.length; i++) {
    const r = values[i] / values[i - 1] - 1;
    const rawRf = dailyRfPcts?.[i - 1];
    const rfPct =
      typeof rawRf === 'number' && Number.isFinite(rawRf) ? rawRf : fallbackRiskFreeRatePct;
    const rfDaily = rfPct / 100 / 252;
    if (r > bestDay) bestDay = r;
    if (r < worstDay) worstDay = r;
    dailyReturns.push(r);
    excessReturns.push(r - rfDaily);
  }

  const n = dailyReturns.length;
  const meanDaily = dailyReturns.reduce((acc, r) => acc + r, 0) / n;
  const variance =
    n > 1
      ? dailyReturns.reduce((acc, r) => acc + (r - meanDaily) ** 2, 0) / (n - 1)
      : 0;
  const dailyStd = Math.sqrt(variance);
  const annualizedVolatility = dailyStd * Math.sqrt(252);

  const meanExcess = excessReturns.reduce((acc, e) => acc + e, 0) / n;
  const excessVariance =
    n > 1
      ? excessReturns.reduce((acc, e) => acc + (e - meanExcess) ** 2, 0) / (n - 1)
      : 0;
  const excessStd = Math.sqrt(excessVariance);
  const sharpeRatio = excessStd > 1e-12 ? (meanExcess / excessStd) * Math.sqrt(252) : 0;

  let downsideSqSum = 0;
  for (const e of excessReturns) {
    if (e < 0) downsideSqSum += e * e;
  }
  const downsideStd = Math.sqrt(downsideSqSum / n);
  const sortinoRatio = downsideStd > 1e-12 ? (meanExcess / downsideStd) * Math.sqrt(252) : 0;

  let peakVal = startVal;
  let peakDate = startDate;
  let maxDd = 0;
  let maxDdPeakDate = startDate;
  let maxDdTroughDate = startDate;
  const drawdowns: number[] = [];

  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    if (val > peakVal) {
      peakVal = val;
      peakDate = dates[i];
    }
    const dd = val / peakVal - 1;
    drawdowns.push(dd);
    if (dd < maxDd) {
      maxDd = dd;
      maxDdPeakDate = peakDate;
      maxDdTroughDate = dates[i];
    }
  }

  const { avgDrawdown, longestDrawdownDays, ulcerIndex } = computeDrawdownStats(dates, drawdowns);
  const calmarRatio = Math.abs(maxDd) > 1e-12 ? cagr / Math.abs(maxDd) : 0;
  const meanRfDecimal =
    dailyReturns.reduce((acc, _r, idx) => {
      const rawRf = dailyRfPcts?.[idx];
      const rfPct =
        typeof rawRf === 'number' && Number.isFinite(rawRf) ? rawRf : fallbackRiskFreeRatePct;
      return acc + rfPct;
    }, 0) /
    n /
    100;
  const ulcerPerformanceIndex = ulcerIndex > 1e-12 ? (cagr - meanRfDecimal) / ulcerIndex : 0;

  let totalDivYield = 0;
  if (dailyDivYields) {
    for (let i = 1; i < values.length; i++) {
      const y = dailyDivYields[i];
      if (typeof y === 'number' && Number.isFinite(y) && y > 0) {
        totalDivYield += y;
      }
    }
  }
  const dividendYield = totalDivYield / years;

  return {
    metrics: {
      cagr,
      annualized_volatility: annualizedVolatility,
      dividend_yield: dividendYield,
      max_drawdown: maxDd,
      max_drawdown_peak_date: maxDdPeakDate,
      max_drawdown_trough_date: maxDdTroughDate,
      sharpe_ratio: sharpeRatio,
      sortino_ratio: sortinoRatio,
      calmar_ratio: calmarRatio,
      avg_drawdown: avgDrawdown,
      longest_drawdown_days: longestDrawdownDays,
      ulcer_index: ulcerIndex,
      ulcer_performance_index: ulcerPerformanceIndex,
      total_return: totalReturn,
      final_value: endVal,
      best_day: bestDay,
      worst_day: worstDay,
    },
    drawdowns,
  };
}

export function computeXirr(
  cashflows: ReadonlyArray<readonly [string, number]>,
  endDate: string,
  endingValue: number
): number | null {
  if (cashflows.length === 0 || !Number.isFinite(endingValue) || endingValue < 0) {
    return null;
  }
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(endMs)) return null;

  const terms: Array<readonly [number, number]> = [];
  for (const [dateStr, flow] of cashflows) {
    if (!Number.isFinite(flow) || Math.abs(flow) <= 1e-12) continue;
    const ms = Date.parse(`${dateStr}T00:00:00Z`);
    if (!Number.isFinite(ms)) return null;
    const tau = Math.max(0, Math.round((endMs - ms) / 86_400_000)) / 365.25;
    terms.push([tau, flow]);
  }
  if (terms.length === 0 || terms.every(([tau]) => tau <= 0)) {
    return 0;
  }

  const evalFn = (r: number): readonly [number, number] => {
    const base = 1 + r;
    let f = -endingValue;
    let df = 0;
    for (const [tau, flow] of terms) {
      const pow = base ** tau;
      f += flow * pow;
      if (tau > 0) {
        df += flow * tau * base ** (tau - 1);
      }
    }
    return [f, df];
  };

  const grid = [
    -0.999, -0.95, -0.8, -0.5, -0.25, -0.1, 0.0, 0.05, 0.1, 0.2, 0.35, 0.5, 1.0, 2.0, 5.0, 10.0,
    50.0,
  ];
  let lo = grid[0];
  let hi = grid[1];
  let [prevF] = evalFn(grid[0]);
  if (Math.abs(prevF) <= 1e-9) return grid[0];
  let fLo = prevF;
  let foundBracket = false;

  for (let i = 1; i < grid.length; i++) {
    const r = grid[i];
    const [f] = evalFn(r);
    if (Math.abs(f) <= 1e-9) return r;
    if (Number.isFinite(prevF) && Number.isFinite(f) && Math.sign(prevF) !== Math.sign(f)) {
      lo = grid[i - 1];
      hi = r;
      fLo = prevF;
      foundBracket = true;
      break;
    }
    prevF = f;
  }
  if (!foundBracket) return null;

  let r = 0.5 * (lo + hi);
  const tol = 1e-7 * Math.max(endingValue, 1);
  for (let iter = 0; iter < 80; iter++) {
    const [f, df] = evalFn(r);
    if (!Number.isFinite(f)) {
      r = 0.5 * (lo + hi);
      continue;
    }
    if (Math.abs(f) <= tol || hi - lo <= 1e-10) {
      return r;
    }
    if (Math.sign(f) === Math.sign(fLo)) {
      lo = r;
      fLo = f;
    } else {
      hi = r;
    }
    const newton =
      Number.isFinite(df) && Math.abs(df) > 1e-12
        ? (() => {
            const cand = r - f / df;
            return cand > lo && cand < hi ? cand : null;
          })()
        : null;
    r = newton ?? 0.5 * (lo + hi);
  }
  return r;
}

export function computeMoneyWeightedMetricsFromDcaPoints(
  dates: readonly string[],
  twrValues: readonly number[],
  dcaValues: readonly number[],
  netInvestedValues: readonly (number | undefined)[],
  fallbackRiskFreeRatePct: number,
  dailyRfPcts?: readonly (number | undefined)[],
  dailyDivYields?: readonly (number | undefined)[]
): { metrics: PerformanceMetrics; drawdowns: number[] } | null {
  if (
    dates.length < 2 ||
    twrValues.length !== dates.length ||
    dcaValues.length !== dates.length
  ) {
    return null;
  }
  const startDca = dcaValues[0];
  const endDca = dcaValues[dcaValues.length - 1];
  if (!Number.isFinite(startDca) || startDca <= 0 || !Number.isFinite(endDca)) {
    return null;
  }

  let peakVal = startDca;
  let peakDate = dates[0];
  let maxDd = 0;
  let maxDdPeakDate = dates[0];
  let maxDdTroughDate = dates[0];
  const drawdowns: number[] = [];

  for (let i = 0; i < dcaValues.length; i++) {
    const val = dcaValues[i];
    if (val > peakVal) {
      peakVal = val;
      peakDate = dates[i];
    }
    const dd = peakVal > 1e-12 ? val / peakVal - 1 : 0;
    drawdowns.push(dd);
    if (dd < maxDd) {
      maxDd = dd;
      maxDdPeakDate = peakDate;
      maxDdTroughDate = dates[i];
    }
  }

  const cashflows: Array<readonly [string, number]> = [[dates[0], startDca]];
  let periodNetFlows = 0;
  for (let i = 1; i < dates.length; i++) {
    const prevNet = netInvestedValues[i - 1];
    const currNet = netInvestedValues[i];
    if (
      typeof prevNet === 'number' &&
      typeof currNet === 'number' &&
      Number.isFinite(prevNet) &&
      Number.isFinite(currNet)
    ) {
      const cf = currNet - prevNet;
      if (Math.abs(cf) > 1e-9) {
        cashflows.push([dates[i], cf]);
        periodNetFlows += cf;
      }
    }
  }

  const twrComputed = computeMetricsFromValues(
    dates,
    twrValues,
    fallbackRiskFreeRatePct,
    dailyRfPcts,
    dailyDivYields
  );
  if (!twrComputed) return null;
  const twr = twrComputed.metrics;

  const endDate = dates[dates.length - 1];
  const xirr = computeXirr(cashflows, endDate, endDca) ?? twr.cagr;
  const sharpeRatio =
    twr.annualized_volatility > 1e-12 && Number.isFinite(xirr)
      ? twr.sharpe_ratio + (xirr - twr.cagr) / twr.annualized_volatility
      : twr.sharpe_ratio;

  const periodCapitalBase = startDca + periodNetFlows;
  const totalReturn =
    periodCapitalBase > 1e-6 ? (endDca - periodCapitalBase) / periodCapitalBase : 0;

  const { avgDrawdown, longestDrawdownDays, ulcerIndex } = computeDrawdownStats(dates, drawdowns);
  const calmarRatio = Math.abs(maxDd) > 1e-12 ? xirr / Math.abs(maxDd) : 0;
  const stepCount = dates.length - 1;
  const meanRfDecimal =
    stepCount > 0
      ? Array.from({ length: stepCount }, (_v, idx) => {
          const rawRf = dailyRfPcts?.[idx];
          return typeof rawRf === 'number' && Number.isFinite(rawRf)
            ? rawRf
            : fallbackRiskFreeRatePct;
        }).reduce((a, b) => a + b, 0) /
        stepCount /
        100
      : 0;
  const ulcerPerformanceIndex = ulcerIndex > 1e-12 ? (xirr - meanRfDecimal) / ulcerIndex : 0;

  return {
    metrics: {
      cagr: xirr,
      annualized_volatility: twr.annualized_volatility,
      dividend_yield: twr.dividend_yield ?? 0,
      max_drawdown: maxDd,
      max_drawdown_peak_date: maxDdPeakDate,
      max_drawdown_trough_date: maxDdTroughDate,
      sharpe_ratio: sharpeRatio,
      sortino_ratio: twr.sortino_ratio ?? 0,
      calmar_ratio: calmarRatio,
      avg_drawdown: avgDrawdown,
      longest_drawdown_days: longestDrawdownDays,
      ulcer_index: ulcerIndex,
      ulcer_performance_index: ulcerPerformanceIndex,
      total_return: totalReturn,
      final_value: endDca,
      best_day: twr.best_day,
      worst_day: twr.worst_day,
    },
    drawdowns,
  };
}

/**
 * Computes average underwater drawdown, longest underwater duration (calendar days), and
 * root-mean-square Ulcer Index from an aligned daily drawdown series.
 */
export function computeDrawdownStats(
  dates: readonly string[],
  drawdowns: readonly number[]
): { avgDrawdown: number; longestDrawdownDays: number; ulcerIndex: number } {
  if (dates.length === 0 || dates.length !== drawdowns.length) {
    return { avgDrawdown: 0, longestDrawdownDays: 0, ulcerIndex: 0 };
  }
  const n = drawdowns.length;
  let sumDd = 0;
  let sumSqDd = 0;
  let longestDays = 0;
  let peakDate: string | null = null;

  for (let i = 0; i < n; i++) {
    const dd = drawdowns[i];
    const date = dates[i];
    sumDd += dd;
    sumSqDd += dd * dd;

    if (dd >= -1e-12) {
      if (peakDate !== null) {
        const span = calendarDaysBetween(peakDate, date);
        if (Number.isFinite(span) && span > longestDays) {
          longestDays = span;
        }
      }
      peakDate = date;
    } else if (peakDate === null) {
      peakDate = date;
    }
  }
  if (peakDate !== null) {
    const span = calendarDaysBetween(peakDate, dates[n - 1]);
    if (Number.isFinite(span) && span > longestDays) {
      longestDays = span;
    }
  }

  return {
    avgDrawdown: sumDd / n,
    longestDrawdownDays: Math.max(0, longestDays),
    ulcerIndex: Math.sqrt(sumSqDd / n),
  };
}

/**
 * Computes daily-return Beta (`Cov(r_p, r_b) / Var(r_b)`) of each ticker relative to
 * `benchmarkTicker` over an aligned closing-value series.
 */
export function computeSeriesBetas(
  series: ReadonlyArray<{ readonly benchmarks: Readonly<Record<string, number>> }>,
  tickers: readonly string[],
  benchmarkTicker: string | null
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  if (!benchmarkTicker || series.length < 3) {
    for (const t of tickers) out.set(t, null);
    return out;
  }

  for (const ticker of tickers) {
    if (ticker === benchmarkTicker) {
      out.set(ticker, 1.0);
      continue;
    }
    const rP: number[] = [];
    const rB: number[] = [];
    for (let i = 1; i < series.length; i++) {
      const p0 = series[i - 1].benchmarks[ticker];
      const p1 = series[i].benchmarks[ticker];
      const b0 = series[i - 1].benchmarks[benchmarkTicker];
      const b1 = series[i].benchmarks[benchmarkTicker];
      if (
        typeof p0 === 'number' &&
        typeof p1 === 'number' &&
        typeof b0 === 'number' &&
        typeof b1 === 'number' &&
        p0 > 0 &&
        b0 > 0 &&
        Number.isFinite(p1) &&
        Number.isFinite(b1)
      ) {
        rP.push(p1 / p0 - 1);
        rB.push(b1 / b0 - 1);
      }
    }
    if (rP.length < 2) {
      out.set(ticker, null);
      continue;
    }
    const m = rP.length;
    const meanP = rP.reduce((a, b) => a + b, 0) / m;
    const meanB = rB.reduce((a, b) => a + b, 0) / m;
    let cov = 0;
    let varB = 0;
    for (let i = 0; i < m; i++) {
      const dp = rP[i] - meanP;
      const db = rB[i] - meanB;
      cov += dp * db;
      varB += db * db;
    }
    out.set(ticker, varB > 1e-12 ? cov / varB : null);
  }
  return out;
}

export type ReturnFrequency = 'daily' | 'monthly';

export interface CorrelationBetaMatrix {
  tickers: string[];
  correlations: (number | null)[][];
  /** Row `i` Beta relative to Column `j`: `Cov(r_i, r_j) / Var(r_j)`. */
  betas: (number | null)[][];
  /** Mean of unique off-diagonal correlation pairs (`i < j`). */
  avgPairwiseCorrelation: number | null;
  /** Number of return periods in the underlying sampled series. */
  sampleCount: number;
}

function sampleSeriesPoints(
  series: ReadonlyArray<{
    readonly date: string;
    readonly benchmarks: Readonly<Record<string, number>>;
  }>,
  frequency: ReturnFrequency
): ReadonlyArray<{ readonly date: string; readonly benchmarks: Readonly<Record<string, number>> }> {
  if (frequency === 'daily') return series;
  const monthEnds: Array<{
    readonly date: string;
    readonly benchmarks: Readonly<Record<string, number>>;
  }> = [];
  for (const pt of series) {
    const ym = pt.date.slice(0, 7);
    const prev = monthEnds[monthEnds.length - 1];
    if (prev && prev.date.slice(0, 7) === ym) {
      monthEnds[monthEnds.length - 1] = pt;
    } else {
      monthEnds.push(pt);
    }
  }
  return monthEnds;
}

/**
 * Computes pairwise Pearson correlations, row-vs-column Betas, and average off-diagonal
 * pairwise correlation across `tickers` on either daily or month-end return series.
 */
export function computeCorrelationBetaMatrix(
  series: ReadonlyArray<{
    readonly date: string;
    readonly benchmarks: Readonly<Record<string, number>>;
  }>,
  tickers: readonly string[],
  frequency: ReturnFrequency
): CorrelationBetaMatrix {
  const n = tickers.length;
  const emptyMatrix = () => Array.from({ length: n }, () => Array<number | null>(n).fill(null));
  const sampled = sampleSeriesPoints(series, frequency);
  const sampleCount = Math.max(0, sampled.length - 1);

  if (n === 0 || sampled.length < 3) {
    return {
      tickers: [...tickers],
      correlations: emptyMatrix(),
      betas: emptyMatrix(),
      avgPairwiseCorrelation: null,
      sampleCount,
    };
  }

  const correlations = emptyMatrix();
  const betas = emptyMatrix();
  let pairSum = 0;
  let pairCount = 0;

  for (let i = 0; i < n; i++) {
    const ti = tickers[i];
    for (let j = i; j < n; j++) {
      const tj = tickers[j];
      const ri: number[] = [];
      const rj: number[] = [];

      for (let k = 1; k < sampled.length; k++) {
        const i0 = sampled[k - 1].benchmarks[ti];
        const i1 = sampled[k].benchmarks[ti];
        const j0 = sampled[k - 1].benchmarks[tj];
        const j1 = sampled[k].benchmarks[tj];
        if (
          typeof i0 === 'number' &&
          typeof i1 === 'number' &&
          typeof j0 === 'number' &&
          typeof j1 === 'number' &&
          i0 > 0 &&
          j0 > 0 &&
          Number.isFinite(i1) &&
          Number.isFinite(j1)
        ) {
          ri.push(i1 / i0 - 1);
          rj.push(j1 / j0 - 1);
        }
      }

      if (ri.length < 2) continue;

      const m = ri.length;
      const meanI = ri.reduce((a, b) => a + b, 0) / m;
      const meanJ = rj.reduce((a, b) => a + b, 0) / m;
      let cov = 0;
      let varI = 0;
      let varJ = 0;
      for (let k = 0; k < m; k++) {
        const di = ri[k] - meanI;
        const dj = rj[k] - meanJ;
        cov += di * dj;
        varI += di * di;
        varJ += dj * dj;
      }

      if (i === j) {
        if (varI > 1e-12) {
          correlations[i][i] = 1.0;
          betas[i][i] = 1.0;
        }
        continue;
      }

      const denom = Math.sqrt(varI * varJ);
      if (denom > 1e-12) {
        const corr = Math.max(-1, Math.min(1, cov / denom));
        correlations[i][j] = corr;
        correlations[j][i] = corr;
        pairSum += corr;
        pairCount += 1;
      }
      if (varJ > 1e-12) {
        betas[i][j] = cov / varJ;
      }
      if (varI > 1e-12) {
        betas[j][i] = cov / varI;
      }
    }
  }

  return {
    tickers: [...tickers],
    correlations,
    betas,
    avgPairwiseCorrelation: pairCount > 0 ? pairSum / pairCount : null,
    sampleCount,
  };
}

export interface DrawdownPathPoint {
  dayOffset: number;
  date: string;
  dd: number;
}

export interface DrawdownEpisode {
  id: string;
  peakDate: string;
  troughDate: string;
  recoveryDate: string | null;
  /** Most negative drawdown fraction during the episode (e.g. `-0.34`). */
  depth: number;
  daysToTrough: number;
  daysToRecovery: number | null;
  totalUnderwaterDays: number;
  /** Average drawdown fraction across the underwater days of the episode. */
  avgDrawdown: number;
  /** Annualized return over the ~1Y following recovery (when recovered and sufficient data remains). */
  postRecovery1yCagr: number | null;
  /** Annualized return over the ~3Y following recovery (when recovered and sufficient data remains). */
  postRecovery3yCagr: number | null;
  path: DrawdownPathPoint[];
}

function postRecoveryCagr(
  dates: readonly string[],
  values: readonly number[],
  recoveryIdx: number,
  targetDays: number
): number | null {
  const startDate = dates[recoveryIdx];
  const startVal = values[recoveryIdx];
  if (!Number.isFinite(startVal) || startVal <= 0) return null;

  for (let j = recoveryIdx + 1; j < dates.length; j++) {
    const days = calendarDaysBetween(startDate, dates[j]);
    if (days >= targetDays) {
      if (days > targetDays + 45) return null;
      const endVal = values[j];
      if (!Number.isFinite(endVal) || endVal <= 0) return null;
      const years = calendarYearsBetween(startDate, dates[j]);
      return (endVal / startVal) ** (1 / years) - 1;
    }
  }
  return null;
}

/**
 * Extracts distinct peak-to-trough-to-recovery drawdown episodes from an aligned daily value curve.
 */
export function extractDrawdownEpisodes(
  dates: readonly string[],
  values: readonly number[]
): DrawdownEpisode[] {
  if (dates.length < 2 || dates.length !== values.length) return [];

  const drawdowns: number[] = [];
  let peakVal = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v) && v > peakVal) peakVal = v;
    drawdowns.push(peakVal > 0 && Number.isFinite(v) ? v / peakVal - 1 : 0);
  }

  const episodes: DrawdownEpisode[] = [];
  let activePeakIdx: number | null = null;
  let troughIdx = 0;
  let troughDd = 0;
  let ddSum = 0;
  let ddCount = 0;

  const finalizeEpisode = (endIdx: number, recovered: boolean) => {
    if (activePeakIdx === null || ddCount === 0 || troughDd >= -1e-6) return;
    const peakDate = dates[activePeakIdx];
    const troughDate = dates[troughIdx];
    const recoveryDate = recovered ? dates[endIdx] : null;
    const endDate = dates[endIdx];

    const path: DrawdownPathPoint[] = [];
    for (let k = activePeakIdx; k <= endIdx; k++) {
      path.push({
        dayOffset: Math.max(0, calendarDaysBetween(peakDate, dates[k])),
        date: dates[k],
        dd: drawdowns[k],
      });
    }

    episodes.push({
      id: peakDate,
      peakDate,
      troughDate,
      recoveryDate,
      depth: troughDd,
      daysToTrough: Math.max(0, calendarDaysBetween(peakDate, troughDate)),
      daysToRecovery: recovered ? Math.max(0, calendarDaysBetween(troughDate, endDate)) : null,
      totalUnderwaterDays: Math.max(0, calendarDaysBetween(peakDate, endDate)),
      avgDrawdown: ddSum / ddCount,
      postRecovery1yCagr: recovered ? postRecoveryCagr(dates, values, endIdx, 365) : null,
      postRecovery3yCagr: recovered ? postRecoveryCagr(dates, values, endIdx, 1095) : null,
      path,
    });
  };

  for (let i = 0; i < dates.length; i++) {
    const dd = drawdowns[i];
    if (activePeakIdx === null) {
      if (dd < -1e-6 && i > 0) {
        activePeakIdx = i - 1;
        troughIdx = i;
        troughDd = dd;
        ddSum = dd;
        ddCount = 1;
      }
    } else if (dd >= -1e-12) {
      finalizeEpisode(i, true);
      activePeakIdx = null;
      troughDd = 0;
      ddSum = 0;
      ddCount = 0;
    } else {
      ddSum += dd;
      ddCount += 1;
      if (dd < troughDd) {
        troughDd = dd;
        troughIdx = i;
      }
    }
  }

  if (activePeakIdx !== null) {
    finalizeEpisode(dates.length - 1, false);
  }

  return episodes;
}

export interface MirroredDcaPoint {
  dcaValue: number;
  netInvested: number;
}

export interface NetInvestedPoint {
  date: string;
  net_invested: number;
}

/**
 * Rebases a backtest's cumulative `net_invested` series onto `[startDate, endDate]` so the window
 * begins at `initialCapital` while preserving every subsequent cashflow delta verbatim.
 */
export function rebaseDcaScheduleToWindow(
  anchorPoints: ReadonlyArray<{ readonly date: string; readonly net_invested?: number }>,
  startDate: string,
  endDate: string,
  initialCapital: number
): NetInvestedPoint[] {
  const inWindow: NetInvestedPoint[] = [];
  for (const pt of anchorPoints) {
    if (
      pt.date >= startDate &&
      pt.date <= endDate &&
      typeof pt.net_invested === 'number' &&
      Number.isFinite(pt.net_invested)
    ) {
      inWindow.push({ date: pt.date, net_invested: pt.net_invested });
    }
  }
  if (inWindow.length === 0) return [];
  const offset = initialCapital - inWindow[0].net_invested;
  if (Math.abs(offset) <= 1e-9) return inWindow;
  return inWindow.map((pt) => ({ date: pt.date, net_invested: pt.net_invested + offset }));
}

/**
 * Replays a cumulative `net_invested` cashflow schedule onto a numeric value series across
 * chronologically sorted dates, folding non-trading-day cashflows (e.g. crypto weekends) into
 * the next available trading day.
 */
export function simulateMirroredDcaSeries(
  series: ReadonlyArray<{ readonly date: string; readonly value?: number }>,
  netSchedule: ReadonlyArray<NetInvestedPoint>
): Map<string, MirroredDcaPoint> {
  const out = new Map<string, MirroredDcaPoint>();
  if (netSchedule.length === 0) return out;

  const startDate = netSchedule[0].date;
  const startNet = netSchedule[0].net_invested;
  let netIdx = 0;
  let latestNet: number | undefined;
  let prevRaw: number | undefined;
  let prevDca = 0;
  let prevAppliedNet = 0;

  for (const pt of series) {
    while (netIdx < netSchedule.length && netSchedule[netIdx].date <= pt.date) {
      latestNet = netSchedule[netIdx].net_invested;
      netIdx += 1;
    }

    if (pt.date < startDate) continue;
    const rawVal = pt.value;
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal) || rawVal <= 0) continue;

    if (prevRaw === undefined) {
      const startVal = latestNet ?? startNet;
      prevRaw = rawVal;
      prevDca = startVal;
      prevAppliedNet = startVal;
      out.set(pt.date, { dcaValue: startVal, netInvested: startVal });
      continue;
    }

    const grown = prevDca * (rawVal / prevRaw);
    const periodCf = latestNet !== undefined ? latestNet - prevAppliedNet : 0;
    const dcaVal = Math.max(0, grown + periodCf);
    prevRaw = rawVal;
    prevDca = dcaVal;
    prevAppliedNet = latestNet ?? prevAppliedNet;
    out.set(pt.date, { dcaValue: dcaVal, netInvested: prevAppliedNet });
  }

  return out;
}

export interface CalendarYearReturnRow {
  year: string;
  label: string;
  isPartial: boolean;
  /** Date of the baseline close (first trading day for opening year, prior year-end otherwise). */
  periodStart: string;
  /** Last trading day in this calendar year within the provided series. */
  periodEnd: string;
  /** Time-weighted decimal return per ticker (e.g. `0.179` = +17.9%), or `null` when unavailable. */
  returns: Record<string, number | null>;
}

/**
 * Computes calendar-year time-weighted returns (TWR) from a chronological series of closing values.
 *
 * Each year compounds from the prior year-end close to the current year-end close (prior-year
 * close convention). For the opening year, the first available observation serves as the baseline.
 * Opening years starting after Jan 7 are labeled `YYYY*`; incomplete final years ending before
 * Dec 26 are labeled `YYYY YTD` (single-year windows that are partial on both ends use `YYYY*`).
 */
export function computeCalendarYearReturns(
  series: ReadonlyArray<{
    readonly date: string;
    readonly benchmarks: Readonly<Record<string, number>>;
  }>,
  tickers: readonly string[]
): CalendarYearReturnRow[] {
  if (series.length < 2 || tickers.length === 0) return [];

  interface YearBucket {
    year: string;
    firstDate: string;
    lastDate: string;
    firstValues: Readonly<Record<string, number>>;
    lastValues: Readonly<Record<string, number>>;
    count: number;
  }

  const buckets: YearBucket[] = [];
  for (const pt of series) {
    const year = pt.date.slice(0, 4);
    const prev = buckets[buckets.length - 1];
    if (prev && prev.year === year) {
      prev.lastDate = pt.date;
      prev.lastValues = pt.benchmarks;
      prev.count += 1;
    } else {
      buckets.push({
        year,
        firstDate: pt.date,
        lastDate: pt.date,
        firstValues: pt.benchmarks,
        lastValues: pt.benchmarks,
        count: 1,
      });
    }
  }

  const rows: CalendarYearReturnRow[] = [];
  let prevYearEnd: { date: string; values: Readonly<Record<string, number>> } | null = null;

  for (let i = 0; i < buckets.length; i++) {
    const bucket = buckets[i];
    const isOpeningYear = i === 0;
    const isFinalYear = i === buckets.length - 1;

    // If the opening year has only a single observation, use it as the baseline for the next year
    // rather than emitting a degenerate zero-day bar.
    if (prevYearEnd === null && bucket.count < 2) {
      prevYearEnd = { date: bucket.lastDate, values: bucket.lastValues };
      continue;
    }

    const baseDate = prevYearEnd ? prevYearEnd.date : bucket.firstDate;
    const baseValues = prevYearEnd ? prevYearEnd.values : bucket.firstValues;

    const isPartialStart = isOpeningYear && bucket.firstDate > `${bucket.year}-01-07`;
    const isPartialEnd = isFinalYear && bucket.lastDate < `${bucket.year}-12-26`;
    const isPartial = isPartialStart || isPartialEnd;

    let label = bucket.year;
    if (isPartialStart) {
      label = `${bucket.year}*`;
    } else if (isPartialEnd) {
      label = `${bucket.year} YTD`;
    }

    const returns: Record<string, number | null> = {};
    for (const ticker of tickers) {
      const startVal = baseValues[ticker];
      const endVal = bucket.lastValues[ticker];
      if (
        typeof startVal === 'number' &&
        Number.isFinite(startVal) &&
        startVal > 0 &&
        typeof endVal === 'number' &&
        Number.isFinite(endVal)
      ) {
        returns[ticker] = endVal / startVal - 1;
      } else {
        returns[ticker] = null;
      }
    }

    rows.push({
      year: bucket.year,
      label,
      isPartial,
      periodStart: baseDate,
      periodEnd: bucket.lastDate,
      returns,
    });

    prevYearEnd = { date: bucket.lastDate, values: bucket.lastValues };
  }

  return rows;
}
