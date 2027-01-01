import {
  calendarYearsBetween,
  computeCalendarYearReturns,
  type CalendarYearReturnRow,
} from './quantMetrics';

/**
 * Pure client-side math for the Returns Analysis card:
 * - Annual Returns Table (calendar-year TWR + ending balance)
 * - Returns Quilt (per-year ranking grid + CAGR / Avg Year / Median Year rankings)
 * - Monthly Returns Calendar (Year × Jan–Dec + YTD)
 * - Return Distribution (histogram bins + percentile/summary stats across frequencies)
 *
 * Reuses `computeCalendarYearReturns` from `quantMetrics.ts` so every calendar-year figure matches
 * the Annual Returns bar chart.
 */

export type SeriesPoint = {
  readonly date: string;
  readonly benchmarks: Readonly<Record<string, number>>;
};

export interface AnnualReturnTableRow extends CalendarYearReturnRow {
  /** Closing dollar balance at `periodEnd` for each ticker, or `null` when unavailable. */
  endingValues: Record<string, number | null>;
}

export interface QuiltCell {
  ticker: string;
  value: number;
}

export interface QuiltYearColumn {
  year: string;
  label: string;
  isPartial: boolean;
  periodStart: string;
  periodEnd: string;
  /** Visible tickers with valid returns for this year, sorted best-to-worst (descending). */
  ranked: QuiltCell[];
}

export interface QuiltSeriesSummary {
  ticker: string;
  cagr: number | null;
  avgYear: number | null;
  medianYear: number | null;
  yearCount: number;
}

export interface ReturnsQuiltResult {
  years: QuiltYearColumn[];
  summaries: Record<string, QuiltSeriesSummary>;
  /** Summary ranking columns sorted best-to-worst (descending). */
  cagrRanked: QuiltCell[];
  avgYearRanked: QuiltCell[];
  medianYearRanked: QuiltCell[];
}

export interface MonthlyReturnsYearRow {
  year: string;
  /** Monthly decimal returns indexed 0 (Jan) through 11 (Dec), or `null` when missing. */
  months: Array<number | null>;
  /** Year-to-date decimal return chained from prior year-end close or opening observation. */
  ytd: number | null;
}

export type DistributionFrequency = 'annual' | 'quarterly' | 'monthly' | 'daily';

export interface ReturnHistogramBin {
  index: number;
  min: number;
  max: number;
  mid: number;
  /** Compact percentage midpoint/range label for the histogram x-axis. */
  label: string;
  /** Formatted `[min, max]` interval for tooltips. */
  rangeLabel: string;
  count: number;
  /** Fraction of total observations falling in this bin (`0..1`). */
  pct: number;
  isPositive: boolean;
  containsMedian: boolean;
}

export interface ReturnDistributionStats {
  count: number;
  min: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  max: number;
  mean: number;
  /** Sample standard deviation (`n - 1` denominator; `0` when `n <= 1`). */
  stdDev: number;
  /** Fraction of strictly positive (`r > 0`) return observations (`0..1`). */
  positivePct: number;
}

export interface ReturnDistributionResult {
  bins: ReturnHistogramBin[];
  stats: ReturnDistributionStats;
  /** Label of the histogram bin containing the median (`p50`), for chart reference lines. */
  medianBinLabel: string | null;
}

/** Computes linear-interpolated percentile `p` in `[0, 1]` from a pre-sorted ascending array. */
export function quantileSorted(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1 || p <= 0) return sorted[0];
  if (p >= 1) return sorted[n - 1];
  const pos = p * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function meanOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return quantileSorted(sorted, 0.5);
}

/**
 * Builds calendar-year return rows enriched with year-end closing balances per ticker.
 */
export function computeAnnualReturnsTable(
  series: readonly SeriesPoint[],
  tickers: readonly string[]
): AnnualReturnTableRow[] {
  const baseRows = computeCalendarYearReturns(series, tickers);
  if (baseRows.length === 0) return [];

  const byDate = new Map<string, Readonly<Record<string, number>>>();
  for (const pt of series) {
    byDate.set(pt.date, pt.benchmarks);
  }

  return baseRows.map((row) => {
    const endBenchmarks = byDate.get(row.periodEnd);
    const endingValues: Record<string, number | null> = {};
    for (const ticker of tickers) {
      const val = endBenchmarks?.[ticker];
      endingValues[ticker] = typeof val === 'number' && Number.isFinite(val) ? val : null;
    }
    return {
      ...row,
      endingValues,
    };
  });
}

function computeSeriesCagr(series: readonly SeriesPoint[], ticker: string): number | null {
  let first: { date: string; value: number } | null = null;
  let last: { date: string; value: number } | null = null;

  for (const pt of series) {
    const v = pt.benchmarks[ticker];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      if (first === null) first = { date: pt.date, value: v };
      last = { date: pt.date, value: v };
    }
  }

  if (!first || !last || first.date === last.date) return null;
  const years = calendarYearsBetween(first.date, last.date);
  if (!Number.isFinite(years) || years <= 0) return null;
  return (last.value / first.value) ** (1 / years) - 1;
}

/**
 * Computes the color-coded yearly ranking quilt across `tickers`, plus summary ranking columns
 * (`CAGR`, `Avg Year`, `Median Year`) sorted best-to-worst.
 */
export function computeReturnsQuilt(
  series: readonly SeriesPoint[],
  tickers: readonly string[]
): ReturnsQuiltResult {
  const baseRows = computeCalendarYearReturns(series, tickers);
  const years: QuiltYearColumn[] = baseRows.map((row) => {
    const ranked: QuiltCell[] = [];
    for (const ticker of tickers) {
      const val = row.returns[ticker];
      if (typeof val === 'number' && Number.isFinite(val)) {
        ranked.push({ ticker, value: val });
      }
    }
    ranked.sort((a, b) => b.value - a.value);
    return {
      year: row.year,
      label: row.label,
      isPartial: row.isPartial,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      ranked,
    };
  });

  const summaries: Record<string, QuiltSeriesSummary> = {};
  const cagrRanked: QuiltCell[] = [];
  const avgYearRanked: QuiltCell[] = [];
  const medianYearRanked: QuiltCell[] = [];

  for (const ticker of tickers) {
    const yearlyValues: number[] = [];
    for (const row of baseRows) {
      const val = row.returns[ticker];
      if (typeof val === 'number' && Number.isFinite(val)) {
        yearlyValues.push(val);
      }
    }

    const cagr = computeSeriesCagr(series, ticker);
    const avgYear = meanOf(yearlyValues);
    const medianYear = medianOf(yearlyValues);

    summaries[ticker] = {
      ticker,
      cagr,
      avgYear,
      medianYear,
      yearCount: yearlyValues.length,
    };

    if (cagr !== null && Number.isFinite(cagr)) cagrRanked.push({ ticker, value: cagr });
    if (avgYear !== null && Number.isFinite(avgYear)) avgYearRanked.push({ ticker, value: avgYear });
    if (medianYear !== null && Number.isFinite(medianYear)) {
      medianYearRanked.push({ ticker, value: medianYear });
    }
  }

  cagrRanked.sort((a, b) => b.value - a.value);
  avgYearRanked.sort((a, b) => b.value - a.value);
  medianYearRanked.sort((a, b) => b.value - a.value);

  return {
    years,
    summaries,
    cagrRanked,
    avgYearRanked,
    medianYearRanked,
  };
}

/**
 * Groups month-end closes for `ticker` into calendar-year rows (`Jan`–`Dec` + `YTD`).
 * Each month compounds from the prior available month-end close (or the opening observation
 * of the first year). A single-observation opening year serves solely as the baseline for the
 * following year rather than emitting an empty row.
 */
export function computeMonthlyReturnsCalendar(
  series: readonly SeriesPoint[],
  ticker: string
): MonthlyReturnsYearRow[] {
  interface MonthEndPoint {
    year: string;
    monthIdx: number;
    firstDate: string;
    firstValue: number;
    lastDate: string;
    lastValue: number;
  }

  const monthEnds: MonthEndPoint[] = [];
  for (const pt of series) {
    const val = pt.benchmarks[ticker];
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) continue;
    const year = pt.date.slice(0, 4);
    const monthNum = Number.parseInt(pt.date.slice(5, 7), 10);
    if (!Number.isFinite(monthNum) || monthNum < 1 || monthNum > 12) continue;
    const monthIdx = monthNum - 1;

    const prev = monthEnds[monthEnds.length - 1];
    if (prev && prev.year === year && prev.monthIdx === monthIdx) {
      prev.lastDate = pt.date;
      prev.lastValue = val;
    } else {
      monthEnds.push({
        year,
        monthIdx,
        firstDate: pt.date,
        firstValue: val,
        lastDate: pt.date,
        lastValue: val,
      });
    }
  }

  if (monthEnds.length === 0) return [];

  const rows: MonthlyReturnsYearRow[] = [];
  let prevClose: number | null = null;
  let idx = 0;

  while (idx < monthEnds.length) {
    const year = monthEnds[idx].year;
    const yearStartIdx = idx;
    while (idx < monthEnds.length && monthEnds[idx].year === year) {
      idx += 1;
    }
    const yearMonths = monthEnds.slice(yearStartIdx, idx);

    const months: Array<number | null> = Array<number | null>(12).fill(null);
    let yearBaseline: number;
    let startMonthLoop = 0;

    if (prevClose === null) {
      const firstMonth = yearMonths[0];
      yearBaseline = firstMonth.firstValue;
      prevClose = firstMonth.firstValue;

      if (firstMonth.firstDate !== firstMonth.lastDate) {
        months[firstMonth.monthIdx] = firstMonth.lastValue / firstMonth.firstValue - 1;
        prevClose = firstMonth.lastValue;
      }
      startMonthLoop = 1;
    } else {
      yearBaseline = prevClose;
    }

    let hasAnyReturn = months.some((m) => m !== null);
    for (let m = startMonthLoop; m < yearMonths.length; m++) {
      const me = yearMonths[m];
      if (prevClose !== null && prevClose > 0) {
        const ret = me.lastValue / prevClose - 1;
        if (Number.isFinite(ret)) {
          months[me.monthIdx] = ret;
          hasAnyReturn = true;
        }
      }
      prevClose = me.lastValue;
    }

    // Skip a single-observation opening year; its value carries forward as `prevClose`.
    if (!hasAnyReturn) continue;

    const yearEndClose = yearMonths[yearMonths.length - 1].lastValue;
    const ytd =
      yearBaseline > 0 && Number.isFinite(yearEndClose / yearBaseline - 1)
        ? yearEndClose / yearBaseline - 1
        : null;

    rows.push({
      year,
      months,
      ytd,
    });
  }

  return rows;
}

function periodBucketKey(date: string, frequency: 'quarterly' | 'monthly'): string {
  const year = date.slice(0, 4);
  const month = date.slice(5, 7);
  if (frequency === 'monthly') return `${year}-${month}`;
  const monthNum = Number.parseInt(month, 10);
  const quarter = Number.isFinite(monthNum) ? Math.floor((monthNum - 1) / 3) + 1 : 1;
  return `${year}-Q${quarter}`;
}

/**
 * Extracts period-over-period decimal returns for a single ticker at the requested frequency.
 * Annual frequency reuses `computeCalendarYearReturns` for consistency with other return views.
 */
export function extractPeriodReturns(
  series: readonly SeriesPoint[],
  ticker: string,
  frequency: DistributionFrequency
): number[] {
  if (series.length < 2) return [];

  if (frequency === 'annual') {
    const rows = computeCalendarYearReturns(series, [ticker]);
    const out: number[] = [];
    for (const row of rows) {
      const val = row.returns[ticker];
      if (typeof val === 'number' && Number.isFinite(val)) {
        out.push(val);
      }
    }
    return out;
  }

  const validPoints: Array<{ date: string; value: number }> = [];
  for (const pt of series) {
    const val = pt.benchmarks[ticker];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      validPoints.push({ date: pt.date, value: val });
    }
  }
  if (validPoints.length < 2) return [];

  const sampled: number[] = [];
  if (frequency === 'daily') {
    for (const pt of validPoints) sampled.push(pt.value);
  } else {
    let prevKey = '';
    for (const pt of validPoints) {
      const key = periodBucketKey(pt.date, frequency);
      if (key === prevKey && sampled.length > 0) {
        sampled[sampled.length - 1] = pt.value;
      } else {
        sampled.push(pt.value);
        prevKey = key;
      }
    }
  }

  const returns: number[] = [];
  for (let i = 1; i < sampled.length; i++) {
    const r = sampled[i] / sampled[i - 1] - 1;
    if (Number.isFinite(r)) returns.push(r);
  }
  return returns;
}

function formatBinPct(decimal: number, decimals: number): string {
  const pct = decimal * 100;
  const normalized = Math.abs(pct) < 10 ** -(decimals + 1) ? 0 : pct;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(decimals)}%`;
}

/**
 * Computes histogram bins and percentile/summary statistics for a series of decimal returns.
 */
export function computeReturnDistribution(
  returns: readonly number[],
  requestedBins?: number
): ReturnDistributionResult | null {
  const finite = returns.filter((r) => Number.isFinite(r));
  const n = finite.length;
  if (n === 0) return null;

  const sorted = [...finite].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[n - 1];
  const p5 = quantileSorted(sorted, 0.05);
  const p25 = quantileSorted(sorted, 0.25);
  const p50 = quantileSorted(sorted, 0.5);
  const p75 = quantileSorted(sorted, 0.75);
  const p95 = quantileSorted(sorted, 0.95);

  let sum = 0;
  let positiveCount = 0;
  for (const r of finite) {
    sum += r;
    if (r > 0) positiveCount += 1;
  }
  const mean = max - min <= 1e-12 ? min : sum / n;
  const variance =
    n > 1 && max - min > 1e-12
      ? finite.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (n - 1)
      : 0;
  const stdDev = Math.sqrt(variance);

  const stats: ReturnDistributionStats = {
    count: n,
    min,
    p5,
    p25,
    p50,
    p75,
    p95,
    max,
    mean,
    stdDev,
    positivePct: positiveCount / n,
  };

  const span = max - min;
  if (span <= 1e-12) {
    const labelDecimals = Math.abs(min) < 0.05 ? 2 : 1;
    const label = formatBinPct(min, labelDecimals);
    const bin: ReturnHistogramBin = {
      index: 0,
      min,
      max,
      mid: min,
      label,
      rangeLabel: label,
      count: n,
      pct: 1,
      isPositive: min >= 0,
      containsMedian: true,
    };
    return {
      bins: [bin],
      stats,
      medianBinLabel: label,
    };
  }

  const defaultBins = Math.max(4, Math.min(24, Math.round(Math.sqrt(n))));
  const binCount = Math.max(
    1,
    requestedBins !== undefined && Number.isFinite(requestedBins)
      ? Math.floor(requestedBins)
      : defaultBins
  );
  const step = span / binCount;
  const labelDecimals = step < 0.005 ? 2 : step < 0.03 ? 1 : 0;
  const rangeDecimals = step < 0.005 ? 2 : 1;

  const counts = new Array<number>(binCount).fill(0);
  for (const r of finite) {
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((r - min) / step)));
    counts[idx] += 1;
  }

  const medianIdx = Math.min(binCount - 1, Math.max(0, Math.floor((p50 - min) / step)));

  const bins: ReturnHistogramBin[] = counts.map((count, index) => {
    const binMin = min + index * step;
    const binMax = index === binCount - 1 ? max : min + (index + 1) * step;
    const mid = (binMin + binMax) / 2;
    const label = formatBinPct(mid, labelDecimals);
    const rangeLabel = `${formatBinPct(binMin, rangeDecimals)} to ${formatBinPct(binMax, rangeDecimals)}`;
    return {
      index,
      min: binMin,
      max: binMax,
      mid,
      label,
      rangeLabel,
      count,
      pct: count / n,
      isPositive: mid >= 0,
      containsMedian: index === medianIdx,
    };
  });

  return {
    bins,
    stats,
    medianBinLabel: bins[medianIdx]?.label ?? null,
  };
}
