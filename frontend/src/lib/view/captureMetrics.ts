import { computeCalendarYearReturns } from './quantMetrics';

/**
 * Pure client-side monthly benchmark-relative capture ratios and extreme-period metrics:
 * - Upside Capture % (annualized compound ratio over benchmark up-months, `r_b > 0`)
 * - Downside Capture % (annualized compound ratio over benchmark down-months, `r_b < 0`)
 * - Best Year & Worst Year (reusing `computeCalendarYearReturns` from `quantMetrics.ts`)
 * - % Positive Months (fraction of month-end returns strictly greater than `0`)
 */

export interface CaptureSeriesPoint {
  readonly date: string;
  readonly benchmarks: Readonly<Record<string, number>>;
}

export interface YearExtremum {
  /** Time-weighted decimal return (e.g. `0.243` = `+24.3%`). */
  value: number;
  /** Calendar-year label (e.g. `2023`, `2022*`, `2026 YTD`). */
  label: string;
  year: string;
  isPartial: boolean;
}

export interface CaptureAndExtremeMetrics {
  /** Annualized compound upside capture ratio (`1.0` = 100%), or `null` when unavailable. */
  upsideCapture: number | null;
  /** Annualized compound downside capture ratio (`1.0` = 100%), or `null` when unavailable. */
  downsideCapture: number | null;
  /** Best calendar-year return, or `null` when unavailable. */
  bestYear: YearExtremum | null;
  /** Worst calendar-year return, or `null` when unavailable. */
  worstYear: YearExtremum | null;
  /** Fraction of month-end returns strictly `> 0` (`0..1`), or `null` when unavailable. */
  positiveMonthsPct: number | null;
  /** Number of month-end return observations used for `% Positive Months`. */
  monthCount: number;
  /** Number of aligned benchmark up-months (`r_b > 0`) used for Upside Capture. */
  upMonthCount: number;
  /** Number of aligned benchmark down-months (`r_b < 0`) used for Downside Capture. */
  downMonthCount: number;
}

function sampleMonthEnds(series: readonly CaptureSeriesPoint[]): CaptureSeriesPoint[] {
  const monthEnds: CaptureSeriesPoint[] = [];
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
 * Computes annualized geometric compound return `((∏(1 + r_i))^(12 / k)) - 1` over `k >= 1`
 * monthly decimal returns using log-space accumulation for numerical stability.
 */
function annualizedCompoundReturn(monthlyReturns: readonly number[]): number | null {
  const k = monthlyReturns.length;
  if (k < 1) return null;

  let logSum = 0;
  let zeroed = false;
  for (const r of monthlyReturns) {
    if (!Number.isFinite(r) || r < -1) return null;
    if (r === -1) {
      zeroed = true;
      continue;
    }
    logSum += Math.log1p(r);
  }
  if (zeroed) return -1;

  const annualized = Math.expm1((12 / k) * logSum);
  return Number.isFinite(annualized) ? annualized : null;
}

function computeCaptureRatio(
  portfolioReturns: readonly number[],
  benchmarkReturns: readonly number[]
): number | null {
  if (portfolioReturns.length === 0 || portfolioReturns.length !== benchmarkReturns.length) {
    return null;
  }
  const annPortfolio = annualizedCompoundReturn(portfolioReturns);
  const annBenchmark = annualizedCompoundReturn(benchmarkReturns);
  if (annPortfolio === null || annBenchmark === null || Math.abs(annBenchmark) <= 1e-12) {
    return null;
  }
  const ratio = annPortfolio / annBenchmark;
  return Number.isFinite(ratio) ? ratio : null;
}

function computePositiveMonthsStats(
  series: readonly CaptureSeriesPoint[],
  ticker: string
): { positiveMonthsPct: number | null; monthCount: number } {
  const monthEnds: number[] = [];
  let prevYm = '';
  for (const pt of series) {
    const val = pt.benchmarks[ticker];
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) continue;
    const ym = pt.date.slice(0, 7);
    if (ym === prevYm && monthEnds.length > 0) {
      monthEnds[monthEnds.length - 1] = val;
    } else {
      monthEnds.push(val);
      prevYm = ym;
    }
  }

  const monthCount = Math.max(0, monthEnds.length - 1);
  if (monthCount === 0) {
    return { positiveMonthsPct: null, monthCount: 0 };
  }

  let positiveCount = 0;
  for (let i = 1; i < monthEnds.length; i++) {
    const r = monthEnds[i] / monthEnds[i - 1] - 1;
    if (Number.isFinite(r) && r > 0) {
      positiveCount += 1;
    }
  }

  return {
    positiveMonthsPct: positiveCount / monthCount,
    monthCount,
  };
}

/**
 * Computes monthly upside/downside capture ratios (relative to `benchmarkTicker`), best/worst
 * calendar-year returns (reusing `computeCalendarYearReturns`), and `% Positive Months` for each
 * ticker in `tickers`.
 */
export function computeCaptureAndExtremeMetrics(
  series: readonly CaptureSeriesPoint[],
  tickers: readonly string[],
  benchmarkTicker: string | null
): Map<string, CaptureAndExtremeMetrics> {
  const out = new Map<string, CaptureAndExtremeMetrics>();
  if (tickers.length === 0) return out;

  const yearRows = computeCalendarYearReturns(series, tickers);
  const sharedMonthEnds = sampleMonthEnds(series);

  for (const ticker of tickers) {
    let bestYear: YearExtremum | null = null;
    let worstYear: YearExtremum | null = null;
    for (const row of yearRows) {
      if (row.periodStart === row.periodEnd) continue;
      const value = row.returns[ticker];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const candidate: YearExtremum = {
        value,
        label: row.label,
        year: row.year,
        isPartial: row.isPartial,
      };
      if (bestYear === null || value > bestYear.value) {
        bestYear = candidate;
      }
      if (worstYear === null || value < worstYear.value) {
        worstYear = candidate;
      }
    }

    const { positiveMonthsPct, monthCount } = computePositiveMonthsStats(series, ticker);

    let upsideCapture: number | null = null;
    let downsideCapture: number | null = null;
    let upMonthCount = 0;
    let downMonthCount = 0;

    if (benchmarkTicker && sharedMonthEnds.length >= 2) {
      const upPortfolio: number[] = [];
      const upBenchmark: number[] = [];
      const downPortfolio: number[] = [];
      const downBenchmark: number[] = [];

      for (let i = 1; i < sharedMonthEnds.length; i++) {
        const p0 = sharedMonthEnds[i - 1].benchmarks[ticker];
        const p1 = sharedMonthEnds[i].benchmarks[ticker];
        const b0 = sharedMonthEnds[i - 1].benchmarks[benchmarkTicker];
        const b1 = sharedMonthEnds[i].benchmarks[benchmarkTicker];
        if (
          typeof p0 !== 'number' ||
          typeof p1 !== 'number' ||
          typeof b0 !== 'number' ||
          typeof b1 !== 'number' ||
          !Number.isFinite(p0) ||
          !Number.isFinite(p1) ||
          !Number.isFinite(b0) ||
          !Number.isFinite(b1) ||
          p0 <= 0 ||
          b0 <= 0
        ) {
          continue;
        }
        const rP = p1 / p0 - 1;
        const rB = b1 / b0 - 1;
        if (!Number.isFinite(rP) || !Number.isFinite(rB)) continue;
        if (rB > 0) {
          upPortfolio.push(rP);
          upBenchmark.push(rB);
        } else if (rB < 0) {
          downPortfolio.push(rP);
          downBenchmark.push(rB);
        }
      }

      upMonthCount = upBenchmark.length;
      downMonthCount = downBenchmark.length;

      if (ticker === benchmarkTicker) {
        upsideCapture = upMonthCount >= 1 ? 1.0 : null;
        downsideCapture = downMonthCount >= 1 ? 1.0 : null;
      } else {
        upsideCapture = computeCaptureRatio(upPortfolio, upBenchmark);
        downsideCapture = computeCaptureRatio(downPortfolio, downBenchmark);
      }
    }

    out.set(ticker, {
      upsideCapture,
      downsideCapture,
      bestYear,
      worstYear,
      positiveMonthsPct,
      monthCount,
      upMonthCount,
      downMonthCount,
    });
  }

  return out;
}
