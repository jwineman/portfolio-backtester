import { extractPeriodReturns, quantileSorted, type SeriesPoint } from './returnsAnalysis';

/**
 * Pure client-side Monte Carlo & Sequence-of-Returns Risk (SORR) simulation engine.
 *
 * Uses a deterministic Mulberry32 PRNG so runs are reproducible for a given seed and fast
 * (<100ms for 1,000 paths x 40 years in modern browsers).
 */

export const MONTE_CARLO_RUN_OPTIONS = [250, 500, 1000] as const;
export const MONTE_CARLO_HORIZON_OPTIONS = [10, 20, 30, 40] as const;

export const DEFAULT_MONTE_CARLO_RUNS = 500;
export const DEFAULT_MONTE_CARLO_HORIZON_YEARS = 30;
export const DEFAULT_BLOCK_SIZE_MONTHS = 12;
export const MIN_MONTHLY_RETURNS = 12;
export const DEFAULT_MONTE_CARLO_SEED = 20260101;
export const SORR_WINDOW_YEARS = 5;

export type MonteCarloMethod = 'iid' | 'block';

export interface MonteCarloConfig {
  method: MonteCarloMethod;
  runs: number;
  horizonYears: number;
  initialCapital: number;
  /** Recurring annual cashflow (+ deposit, - withdrawal), applied evenly each month. */
  annualCashflow: number;
  /** Goal ending balance for success rate calculation (defaults to `initialCapital`). */
  targetBalance?: number;
  /** Block length in months for circular block bootstrap (defaults to 12). */
  blockSizeMonths?: number;
  /** Deterministic PRNG seed (defaults to `DEFAULT_MONTE_CARLO_SEED`). */
  seed?: number;
}

export interface MonteCarloYearPoint {
  year: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface MonteCarloSorrQuartile {
  id: 'worst' | 'middle' | 'best';
  label: string;
  runCount: number;
  first5yCagrMin: number;
  first5yCagrMax: number;
  first5yCagrMedian: number;
  medianEndingBalance: number;
  p10EndingBalance: number;
  /** Fraction of runs in this quartile ending >= targetBalance without depleting (`0..1`). */
  successRate: number;
  /** Fraction of runs in this quartile that hit $0 (`0..1`). */
  depletionRate: number;
}

export interface MonteCarloSummary {
  runs: number;
  horizonYears: number;
  initialCapital: number;
  annualCashflow: number;
  targetBalance: number;
  sourceMonths: number;
  method: MonteCarloMethod;
  blockSizeMonths: number;
  seed: number;
  /** Fraction of runs ending >= targetBalance and never depleting to $0 (`0..1`). */
  successRate: number;
  /** Fraction of runs hitting $0 at any point during the horizon (`0..1`). */
  depletionRate: number;
  endingBalance: {
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
    min: number;
    max: number;
  };
  /**
   * Annualized growth rate from `initialCapital` to ending balance (`-1` when depleted).
   * When `annualCashflow !== 0`, reflects combined portfolio growth including cashflows.
   */
  cagr: {
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
  };
  /**
   * Peak-to-trough maximum drawdown per run as negative decimals (e.g. `-0.42` = `-42%`).
   * `p90Worst` is the 10th percentile (only 10% of runs suffered a deeper drawdown).
   * `p95Worst` is the 5th percentile (only 5% of runs suffered a deeper drawdown).
   */
  maxDrawdown: {
    median: number;
    p90Worst: number;
    p95Worst: number;
    worst: number;
  };
  /** Number of initial years used to classify SORR quartiles (`min(5, horizonYears)`). */
  sorrHorizonYears: number;
  sorrQuartiles: MonteCarloSorrQuartile[];
}

export type MonteCarloOutcome =
  | {
      ok: true;
      yearPoints: MonteCarloYearPoint[];
      summary: MonteCarloSummary;
    }
  | {
      ok: false;
      reason: 'insufficient-history' | 'invalid-config';
      sourceMonths: number;
      minRequiredMonths: number;
      message: string;
    };

/** Deterministic 32-bit PRNG (Mulberry32) returning floats in `[0, 1)`. */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministically advances a PRNG seed for user-triggered "Re-run" actions. */
export function nextMonteCarloSeed(currentSeed: number): number {
  const mixed = (Math.imul(currentSeed >>> 0, 1664525) + 1013904223) >>> 0;
  return mixed === 0 ? DEFAULT_MONTE_CARLO_SEED : mixed;
}

/** Extracts finite monthly decimal returns for `ticker` from a `CommonBacktestView` series. */
export function extractMonthlyReturnsFromSeries(
  series: readonly SeriesPoint[],
  ticker: string
): number[] {
  return extractPeriodReturns(series, ticker, 'monthly');
}

function buildSortedCopy(values: Float64Array): number[] {
  return Array.from(values).sort((a, b) => a - b);
}

function computeCagr(initialCapital: number, endingBalance: number, years: number): number {
  if (endingBalance <= 0) return -1;
  if (initialCapital <= 0 || years <= 0) return 0;
  return Math.pow(endingBalance / initialCapital, 1 / years) - 1;
}

function buildSorrQuartile(
  id: MonteCarloSorrQuartile['id'],
  label: string,
  indices: readonly number[],
  earlyCagrs: Float64Array,
  endingBalances: Float64Array,
  succeededFlags: Uint8Array,
  depletedFlags: Uint8Array
): MonteCarloSorrQuartile {
  const n = indices.length;
  const cagrs = indices.map((idx) => earlyCagrs[idx]).sort((a, b) => a - b);
  const finals = indices.map((idx) => endingBalances[idx]).sort((a, b) => a - b);
  let succeeded = 0;
  let depleted = 0;
  for (let i = 0; i < n; i += 1) {
    succeeded += succeededFlags[indices[i]];
    depleted += depletedFlags[indices[i]];
  }
  return {
    id,
    label,
    runCount: n,
    first5yCagrMin: cagrs[0],
    first5yCagrMax: cagrs[n - 1],
    first5yCagrMedian: quantileSorted(cagrs, 0.5),
    medianEndingBalance: quantileSorted(finals, 0.5),
    p10EndingBalance: quantileSorted(finals, 0.1),
    successRate: succeeded / n,
    depletionRate: depleted / n,
  };
}

/**
 * Runs a Monte Carlo bootstrap simulation from an array of historical monthly decimal returns.
 */
export function runMonteCarloFromReturns(
  rawMonthlyReturns: readonly number[],
  config: MonteCarloConfig
): MonteCarloOutcome {
  const returns = rawMonthlyReturns.filter((r) => Number.isFinite(r) && r > -1);
  const sourceMonths = returns.length;

  if (sourceMonths < MIN_MONTHLY_RETURNS) {
    return {
      ok: false,
      reason: 'insufficient-history',
      sourceMonths,
      minRequiredMonths: MIN_MONTHLY_RETURNS,
      message: `Need at least ${MIN_MONTHLY_RETURNS} monthly return observations to run Monte Carlo simulation (found ${sourceMonths}).`,
    };
  }

  const runs = Math.max(1, Math.floor(config.runs));
  const horizonYears = Math.max(1, Math.floor(config.horizonYears));
  const initialCapital = config.initialCapital;
  const annualCashflow = Number.isFinite(config.annualCashflow) ? config.annualCashflow : 0;
  const targetBalance =
    config.targetBalance !== undefined && Number.isFinite(config.targetBalance)
      ? Math.max(0, config.targetBalance)
      : initialCapital;
  const requestedBlock =
    config.blockSizeMonths !== undefined && Number.isFinite(config.blockSizeMonths)
      ? Math.floor(config.blockSizeMonths)
      : DEFAULT_BLOCK_SIZE_MONTHS;
  const blockSizeMonths = Math.max(1, Math.min(requestedBlock, sourceMonths));
  const seed = (config.seed ?? DEFAULT_MONTE_CARLO_SEED) >>> 0;

  if (!Number.isFinite(initialCapital) || initialCapital <= 0) {
    return {
      ok: false,
      reason: 'invalid-config',
      sourceMonths,
      minRequiredMonths: MIN_MONTHLY_RETURNS,
      message: 'Initial capital must be a positive number.',
    };
  }

  const totalMonths = horizonYears * 12;
  const monthlyCashflow = annualCashflow / 12;
  const sorrHorizonYears = Math.min(SORR_WINDOW_YEARS, horizonYears);
  const sorrMonths = sorrHorizonYears * 12;
  const rng = createMulberry32(seed);

  // One Float64Array per year (index 0..horizonYears) for cache-friendly percentile sorting.
  const yearBalances: Float64Array[] = Array.from(
    { length: horizonYears + 1 },
    () => new Float64Array(runs)
  );
  const endingBalances = yearBalances[horizonYears];
  const maxDrawdowns = new Float64Array(runs);
  const earlyCagrs = new Float64Array(runs);
  const depletedFlags = new Uint8Array(runs);
  const succeededFlags = new Uint8Array(runs);

  let totalDepleted = 0;
  let totalSucceeded = 0;

  for (let run = 0; run < runs; run += 1) {
    let balance = initialCapital;
    let peak = initialCapital;
    let maxDD = 0;
    let depleted = false;
    let earlyGrowth = 1;

    yearBalances[0][run] = initialCapital;

    // Circular block bootstrap state
    let blockStart = 0;
    let blockOffset = blockSizeMonths;

    for (let month = 1; month <= totalMonths; month += 1) {
      let ret: number;
      if (config.method === 'block') {
        if (blockOffset >= blockSizeMonths) {
          blockStart = Math.floor(rng() * sourceMonths);
          blockOffset = 0;
        }
        ret = returns[(blockStart + blockOffset) % sourceMonths];
        blockOffset += 1;
      } else {
        ret = returns[Math.floor(rng() * sourceMonths)];
      }

      if (month <= sorrMonths) {
        earlyGrowth *= 1 + ret;
      }

      if (!depleted) {
        balance = balance * (1 + ret) + monthlyCashflow;
        if (balance <= 0) {
          balance = 0;
          depleted = true;
          maxDD = -1;
        } else {
          if (balance > peak) peak = balance;
          const dd = balance / peak - 1;
          if (dd < maxDD) maxDD = dd;
        }
      }

      if (month % 12 === 0) {
        yearBalances[month / 12][run] = balance;
      }
    }

    maxDrawdowns[run] = maxDD;
    earlyCagrs[run] =
      earlyGrowth > 0 ? Math.pow(earlyGrowth, 12 / sorrMonths) - 1 : -1;

    if (depleted) {
      depletedFlags[run] = 1;
      totalDepleted += 1;
    } else if (balance >= targetBalance) {
      succeededFlags[run] = 1;
      totalSucceeded += 1;
    }
  }

  const yearPoints: MonteCarloYearPoint[] = [];
  for (let year = 0; year <= horizonYears; year += 1) {
    const sorted = buildSortedCopy(yearBalances[year]);
    yearPoints.push({
      year,
      p10: quantileSorted(sorted, 0.1),
      p25: quantileSorted(sorted, 0.25),
      p50: quantileSorted(sorted, 0.5),
      p75: quantileSorted(sorted, 0.75),
      p90: quantileSorted(sorted, 0.9),
    });
  }

  const sortedFinals = buildSortedCopy(endingBalances);
  const sortedDrawdowns = buildSortedCopy(maxDrawdowns);

  const endingP10 = quantileSorted(sortedFinals, 0.1);
  const endingP25 = quantileSorted(sortedFinals, 0.25);
  const endingP50 = quantileSorted(sortedFinals, 0.5);
  const endingP75 = quantileSorted(sortedFinals, 0.75);
  const endingP90 = quantileSorted(sortedFinals, 0.9);

  // Build SORR quartile buckets sorted by first-5Y (or full-horizon if shorter) market CAGR.
  const rankedRuns = Array.from({ length: runs }, (_, i) => i).sort(
    (a, b) => earlyCagrs[a] - earlyCagrs[b]
  );

  const sorrQuartiles: MonteCarloSorrQuartile[] = [];
  if (runs >= 4) {
    const q1End = Math.floor(runs * 0.25);
    const q3Start = Math.floor(runs * 0.75);
    sorrQuartiles.push(
      buildSorrQuartile(
        'worst',
        'Worst 25%',
        rankedRuns.slice(0, q1End),
        earlyCagrs,
        endingBalances,
        succeededFlags,
        depletedFlags
      ),
      buildSorrQuartile(
        'middle',
        'Middle 50%',
        rankedRuns.slice(q1End, q3Start),
        earlyCagrs,
        endingBalances,
        succeededFlags,
        depletedFlags
      ),
      buildSorrQuartile(
        'best',
        'Best 25%',
        rankedRuns.slice(q3Start),
        earlyCagrs,
        endingBalances,
        succeededFlags,
        depletedFlags
      )
    );
  } else {
    sorrQuartiles.push(
      buildSorrQuartile(
        'middle',
        'All runs',
        rankedRuns,
        earlyCagrs,
        endingBalances,
        succeededFlags,
        depletedFlags
      )
    );
  }

  return {
    ok: true,
    yearPoints,
    summary: {
      runs,
      horizonYears,
      initialCapital,
      annualCashflow,
      targetBalance,
      sourceMonths,
      method: config.method,
      blockSizeMonths,
      seed,
      successRate: totalSucceeded / runs,
      depletionRate: totalDepleted / runs,
      endingBalance: {
        p10: endingP10,
        p25: endingP25,
        p50: endingP50,
        p75: endingP75,
        p90: endingP90,
        min: sortedFinals[0],
        max: sortedFinals[runs - 1],
      },
      cagr: {
        p10: computeCagr(initialCapital, endingP10, horizonYears),
        p25: computeCagr(initialCapital, endingP25, horizonYears),
        p50: computeCagr(initialCapital, endingP50, horizonYears),
        p75: computeCagr(initialCapital, endingP75, horizonYears),
        p90: computeCagr(initialCapital, endingP90, horizonYears),
      },
      maxDrawdown: {
        median: quantileSorted(sortedDrawdowns, 0.5),
        p90Worst: quantileSorted(sortedDrawdowns, 0.1),
        p95Worst: quantileSorted(sortedDrawdowns, 0.05),
        worst: sortedDrawdowns[0],
      },
      sorrHorizonYears,
      sorrQuartiles,
    },
  };
}

/**
 * Convenience wrapper extracting monthly returns for `ticker` from a `CommonBacktestView` series
 * and executing the Monte Carlo simulation.
 */
export function runMonteCarloSimulation(
  series: readonly SeriesPoint[],
  ticker: string,
  config: MonteCarloConfig
): MonteCarloOutcome {
  const monthlyReturns = extractMonthlyReturnsFromSeries(series, ticker);
  return runMonteCarloFromReturns(monthlyReturns, config);
}
