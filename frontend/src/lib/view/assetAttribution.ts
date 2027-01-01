import type { AllocationInput, ChartPoint } from '../../types';
import { normalizeTickerSymbol } from '../tickerSymbol';
import { computeMetricsFromValues, computeSeriesBetas } from './quantMetrics';

export interface AssetPricePoint {
  readonly date: string;
  readonly value: number;
}

export interface NormalizedLeafAllocation {
  ticker: string;
  rawWeight: number;
  /** Decimal weight summing to 1.0 across all valid leaf holdings. */
  weight: number;
  /** Percentage weight (0..100). */
  weightPct: number;
}

export interface AssetAttributionRow {
  ticker: string;
  /** Decimal portfolio weight summing to 1.0 across all valid leaf holdings. */
  weight: number;
  /** Display weight in percent (0..100). */
  weightPct: number;
  cagr: number;
  volatility: number;
  maxDrawdown: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  ulcer: number;
  totalReturn: number;
  beta: number | null;
  /** `weight * asset_cagr` (decimal annualized return contribution). */
  returnContribution: number;
  /** Normalized share of total weighted CAGR (`returnContribution / totalWeightedCagr`). */
  returnContributionPct: number | null;
  /** Euler variance contribution (`w_i * (Σ w)_i / (wᵀ Σ w)`), summing to 1.0. */
  riskContributionPct: number | null;
  /** Annualized marginal volatility contribution (`(Σ w)_i * 252 / portfolioVol`). */
  marginalVolContribution: number | null;
  /** Annualized volatility contribution (`w_i * marginalVolContribution`), summing to `portfolioVol`. */
  volContribution: number | null;
  sampleDays: number;
}

export interface AssetAttributionResult {
  rows: AssetAttributionRow[];
  missingTickers: string[];
  commonStartDate: string | null;
  commonEndDate: string | null;
  sampleDays: number;
  totalWeightedCagr: number | null;
  portfolioVolatility: number | null;
  /** `(Σ w_i * σ_i) / σ_portfolio` from the aligned daily sample covariance matrix; `null` if `< 2` holdings or zero portfolio vol. */
  diversificationRatio: number | null;
  /** Pairwise Pearson correlation matrix aligned with `rows` from the same daily return sample covariance matrix. */
  correlations: (number | null)[][];
  /** Mean pairwise correlation across unique off-diagonal pairs (`i < j`). */
  avgPairwiseCorrelation: number | null;
  totalReturnContributionPct: number | null;
  totalRiskContributionPct: number | null;
  hasFullCoverage: boolean;
}

export interface ComputeAssetAttributionParams {
  allocations: readonly AllocationInput[];
  assetSeries: ReadonlyMap<string, readonly AssetPricePoint[]>;
  referenceSeries: ReadonlyArray<Pick<ChartPoint, 'date' | 'rf_pct' | 'benchmarks'>>;
  startDate: string;
  endDate: string;
  fallbackRiskFreeRatePct: number;
  benchmarkTicker: string | null;
}

/**
 * Deterministic cache key for a single-ticker buy-and-hold history request.
 */
export function buildAssetSeriesCacheKey(
  ticker: string,
  startDate: string,
  endDate: string,
  priceFeedsSignature: string
): string {
  return `${normalizeTickerSymbol(ticker)}|${startDate}|${endDate}|${priceFeedsSignature}`;
}

/**
 * Deduplicates and normalizes leaf ticker allocations so weights sum to 1.0.
 */
export function normalizeLeafAllocations(
  allocations: readonly AllocationInput[]
): NormalizedLeafAllocation[] {
  const totals = new Map<string, number>();
  for (const alloc of allocations) {
    const ticker = normalizeTickerSymbol(alloc.ticker);
    if (!ticker || !Number.isFinite(alloc.weight) || alloc.weight <= 0) continue;
    totals.set(ticker, (totals.get(ticker) ?? 0) + alloc.weight);
  }
  let sum = 0;
  for (const w of totals.values()) sum += w;
  if (sum <= 0) return [];

  return Array.from(totals.entries()).map(([ticker, rawWeight]) => {
    const weight = rawWeight / sum;
    return {
      ticker,
      rawWeight,
      weight,
      weightPct: weight * 100,
    };
  });
}

/**
 * Computes exact sample covariance matrix (`T - 1` denominator) for an `M × T` return matrix.
 */
export function computeSampleCovarianceMatrix(
  returnMatrix: readonly (readonly number[])[]
): number[][] {
  const m = returnMatrix.length;
  const matrix = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  if (m === 0) return matrix;
  const t = returnMatrix[0].length;
  if (t < 2) return matrix;

  const means = new Array<number>(m).fill(0);
  for (let i = 0; i < m; i++) {
    let s = 0;
    const row = returnMatrix[i];
    for (let k = 0; k < t; k++) s += row[k];
    means[i] = s / t;
  }

  const denom = t - 1;
  for (let i = 0; i < m; i++) {
    const ri = returnMatrix[i];
    const mi = means[i];
    for (let j = i; j < m; j++) {
      const rj = returnMatrix[j];
      const mj = means[j];
      let cov = 0;
      for (let k = 0; k < t; k++) {
        cov += (ri[k] - mi) * (rj[k] - mj);
      }
      const value = cov / denom;
      matrix[i][j] = value;
      matrix[j][i] = value;
    }
  }
  return matrix;
}

/**
 * Computes Euler variance/risk contribution fractions `w_i * (Σ w)_i / (wᵀ Σ w)` (summing to 1.0)
 * along with annualized portfolio volatility and marginal/absolute volatility contributions.
 */
export function computeEulerRiskContributions(
  weights: readonly number[],
  covMatrix: readonly (readonly number[])[]
): {
  riskContributionPct: (number | null)[];
  marginalVolContribution: (number | null)[];
  volContribution: (number | null)[];
  portfolioVolatility: number;
} {
  const m = weights.length;
  if (m === 0 || covMatrix.length !== m) {
    return {
      riskContributionPct: [],
      marginalVolContribution: [],
      volContribution: [],
      portfolioVolatility: 0,
    };
  }

  const sigmaW = new Array<number>(m).fill(0);
  let portVar = 0;
  for (let i = 0; i < m; i++) {
    let acc = 0;
    const row = covMatrix[i];
    for (let j = 0; j < m; j++) {
      acc += (row[j] ?? 0) * weights[j];
    }
    sigmaW[i] = acc;
    portVar += weights[i] * acc;
  }

  if (!Number.isFinite(portVar) || portVar <= 1e-18) {
    return {
      riskContributionPct: new Array<null>(m).fill(null),
      marginalVolContribution: new Array<null>(m).fill(null),
      volContribution: new Array<null>(m).fill(null),
      portfolioVolatility: 0,
    };
  }

  const portfolioVolatility = Math.sqrt(portVar * 252);
  const riskContributionPct: number[] = [];
  const marginalVolContribution: number[] = [];
  const volContribution: number[] = [];

  for (let i = 0; i < m; i++) {
    const w = weights[i];
    const sw = sigmaW[i];
    const rc = (w * sw) / portVar;
    const mcr = (sw * 252) / portfolioVolatility;
    riskContributionPct.push(rc);
    marginalVolContribution.push(mcr);
    volContribution.push(w * mcr);
  }

  return {
    riskContributionPct,
    marginalVolContribution,
    volContribution,
    portfolioVolatility,
  };
}

/**
 * Computes Diversification Ratio `(Σ w_i * σ_i) / σ_portfolio` from a sample covariance matrix
 * and its corresponding annualized portfolio volatility. Returns `null` if `< 2` holdings or zero
 * portfolio volatility.
 */
export function computeDiversificationRatio(
  weights: readonly number[],
  covMatrix: readonly (readonly number[])[],
  portfolioVolatility: number
): number | null {
  const m = weights.length;
  if (m < 2 || covMatrix.length !== m) return null;
  if (!Number.isFinite(portfolioVolatility) || portfolioVolatility <= 0) return null;

  let weightedVolSum = 0;
  for (let i = 0; i < m; i++) {
    const variance = covMatrix[i]?.[i] ?? 0;
    if (!Number.isFinite(variance) || variance < 0) return null;
    weightedVolSum += weights[i] * Math.sqrt(variance * 252);
  }

  const ratio = weightedVolSum / portfolioVolatility;
  return Number.isFinite(ratio) ? ratio : null;
}

/**
 * Derives the pairwise Pearson correlation matrix and mean unique off-diagonal correlation
 * (`i < j`) directly from a sample covariance matrix.
 */
export function computeCorrelationMatrixFromCovariance(
  covMatrix: readonly (readonly number[])[]
): {
  correlations: (number | null)[][];
  avgPairwiseCorrelation: number | null;
} {
  const m = covMatrix.length;
  const correlations = Array.from({ length: m }, () => new Array<number | null>(m).fill(null));
  if (m === 0) {
    return { correlations, avgPairwiseCorrelation: null };
  }

  let pairSum = 0;
  let pairCount = 0;

  for (let i = 0; i < m; i++) {
    const varI = covMatrix[i]?.[i] ?? 0;
    const validI = Number.isFinite(varI) && varI > 1e-18;
    if (validI) {
      correlations[i][i] = 1.0;
    }
    for (let j = i + 1; j < m; j++) {
      const varJ = covMatrix[j]?.[j] ?? 0;
      if (!validI || !Number.isFinite(varJ) || varJ <= 1e-18) continue;
      const denom = Math.sqrt(varI * varJ);
      if (!Number.isFinite(denom) || denom <= 1e-18) continue;
      const raw = (covMatrix[i]?.[j] ?? 0) / denom;
      if (!Number.isFinite(raw)) continue;
      const corr = Math.max(-1, Math.min(1, raw));
      correlations[i][j] = corr;
      correlations[j][i] = corr;
      pairSum += corr;
      pairCount += 1;
    }
  }

  return {
    correlations,
    avgPairwiseCorrelation: pairCount > 0 ? pairSum / pairCount : null,
  };
}

function toFilteredPriceMap(
  points: readonly AssetPricePoint[] | undefined,
  startDate: string,
  endDate: string
): Map<string, number> {
  const out = new Map<string, number>();
  if (!points) return out;
  for (const pt of points) {
    if (pt.date < startDate || pt.date > endDate) continue;
    if (!Number.isFinite(pt.value) || pt.value <= 0) continue;
    out.set(pt.date, pt.value);
  }
  return out;
}

/**
 * Computes standalone holding metrics, return contribution (`w_i * cagr_i`), and exact Euler
 * variance/risk contribution (`w_i * (Σ w)_i / (wᵀ Σ w)`) across leaf portfolio allocations.
 */
export function computeAssetAttribution({
  allocations,
  assetSeries,
  referenceSeries,
  startDate,
  endDate,
  fallbackRiskFreeRatePct,
  benchmarkTicker,
}: ComputeAssetAttributionParams): AssetAttributionResult {
  const normalized = normalizeLeafAllocations(allocations);
  if (normalized.length === 0) {
    return {
      rows: [],
      missingTickers: [],
      commonStartDate: null,
      commonEndDate: null,
      sampleDays: 0,
      totalWeightedCagr: null,
      portfolioVolatility: null,
      diversificationRatio: null,
      correlations: [],
      avgPairwiseCorrelation: null,
      totalReturnContributionPct: null,
      totalRiskContributionPct: null,
      hasFullCoverage: false,
    };
  }

  const refByDate = new Map<
    string,
    { rf_pct?: number; benchmarks: Readonly<Record<string, number>> }
  >();
  for (const pt of referenceSeries) {
    if (pt.date >= startDate && pt.date <= endDate) {
      refByDate.set(pt.date, { rf_pct: pt.rf_pct, benchmarks: pt.benchmarks });
    }
  }

  const available: Array<{
    alloc: NormalizedLeafAllocation;
    priceMap: Map<string, number>;
  }> = [];
  const missingTickers: string[] = [];

  for (const alloc of normalized) {
    const priceMap = toFilteredPriceMap(assetSeries.get(alloc.ticker), startDate, endDate);
    if (priceMap.size >= 2) {
      available.push({ alloc, priceMap });
    } else {
      missingTickers.push(alloc.ticker);
    }
  }

  if (available.length === 0) {
    return {
      rows: [],
      missingTickers,
      commonStartDate: null,
      commonEndDate: null,
      sampleDays: 0,
      totalWeightedCagr: null,
      portfolioVolatility: null,
      diversificationRatio: null,
      correlations: [],
      avgPairwiseCorrelation: null,
      totalReturnContributionPct: null,
      totalRiskContributionPct: null,
      hasFullCoverage: false,
    };
  }

  // Common overlapping dates where all available leaf holdings have positive closing prices.
  const firstDates = Array.from(available[0].priceMap.keys()).sort();
  const commonDates = firstDates.filter((date) =>
    available.every((item) => item.priceMap.has(date))
  );

  const hasCommonWindow = commonDates.length >= 2;
  const hasFullCoverage = missingTickers.length === 0 && hasCommonWindow;
  const normalizedBench = benchmarkTicker ? normalizeTickerSymbol(benchmarkTicker) : null;

  // Build aligned series for Beta computation using `computeSeriesBetas` from `quantMetrics.ts`.
  const betaMap = new Map<string, number | null>();
  if (normalizedBench && hasCommonWindow) {
    const alignedForBeta: Array<{ benchmarks: Record<string, number> }> = [];
    for (const date of commonDates) {
      const benchmarks: Record<string, number> = {};
      for (const item of available) {
        const val = item.priceMap.get(date);
        if (val !== undefined) benchmarks[item.alloc.ticker] = val;
      }
      const refBenchVal = refByDate.get(date)?.benchmarks[normalizedBench];
      if (typeof refBenchVal === 'number' && Number.isFinite(refBenchVal) && refBenchVal > 0) {
        benchmarks[normalizedBench] = refBenchVal;
      }
      alignedForBeta.push({ benchmarks });
    }
    const computedBetas = computeSeriesBetas(
      alignedForBeta,
      available.map((item) => item.alloc.ticker),
      normalizedBench
    );
    for (const [k, v] of computedBetas.entries()) {
      betaMap.set(k, v);
    }
  }

  // Compute standalone metrics (on common dates when available, else individual dates).
  const metricsByTicker = new Map<
    string,
    {
      cagr: number;
      volatility: number;
      maxDrawdown: number;
      sharpe: number;
      sortino: number;
      calmar: number;
      ulcer: number;
      totalReturn: number;
      sampleDays: number;
    }
  >();

  for (const item of available) {
    const dates = hasCommonWindow ? commonDates : Array.from(item.priceMap.keys()).sort();
    const values = dates.map((d) => item.priceMap.get(d)!);
    const rfPcts = dates.slice(0, -1).map((d) => refByDate.get(d)?.rf_pct);
    const computed = computeMetricsFromValues(dates, values, fallbackRiskFreeRatePct, rfPcts);
    if (!computed) continue;
    const m = computed.metrics;
    metricsByTicker.set(item.alloc.ticker, {
      cagr: m.cagr,
      volatility: m.annualized_volatility,
      maxDrawdown: m.max_drawdown,
      sharpe: m.sharpe_ratio,
      sortino: m.sortino_ratio ?? 0,
      calmar: m.calmar_ratio ?? 0,
      ulcer: m.ulcer_index ?? 0,
      totalReturn: m.total_return,
      sampleDays: Math.max(0, dates.length - 1),
    });

    // Fallback individual Beta calculation when common window is unavailable.
    if (!hasCommonWindow && normalizedBench) {
      if (item.alloc.ticker === normalizedBench) {
        betaMap.set(item.alloc.ticker, 1.0);
      } else {
        const singleAligned = dates.map((d) => {
          const bVal = refByDate.get(d)?.benchmarks[normalizedBench];
          const benchmarks: Record<string, number> = {
            [item.alloc.ticker]: item.priceMap.get(d)!,
          };
          if (typeof bVal === 'number' && Number.isFinite(bVal) && bVal > 0) {
            benchmarks[normalizedBench] = bVal;
          }
          return { benchmarks };
        });
        const singleBeta = computeSeriesBetas(
          singleAligned,
          [item.alloc.ticker],
          normalizedBench
        );
        betaMap.set(item.alloc.ticker, singleBeta.get(item.alloc.ticker) ?? null);
      }
    }
  }

  const metricAvailable = available.filter((item) => metricsByTicker.has(item.alloc.ticker));
  if (metricAvailable.length === 0) {
    return {
      rows: [],
      missingTickers,
      commonStartDate: hasCommonWindow ? commonDates[0] : null,
      commonEndDate: hasCommonWindow ? commonDates[commonDates.length - 1] : null,
      sampleDays: hasCommonWindow ? Math.max(0, commonDates.length - 1) : 0,
      totalWeightedCagr: null,
      portfolioVolatility: null,
      diversificationRatio: null,
      correlations: [],
      avgPairwiseCorrelation: null,
      totalReturnContributionPct: null,
      totalRiskContributionPct: null,
      hasFullCoverage: false,
    };
  }

  const sampleDays = hasCommonWindow ? Math.max(0, commonDates.length - 1) : 0;
  const fullCovarianceReady =
    hasFullCoverage && metricAvailable.length === normalized.length && sampleDays >= 2;

  let riskContributionPct: (number | null)[] = new Array<null>(metricAvailable.length).fill(null);
  let marginalVolContribution: (number | null)[] = new Array<null>(metricAvailable.length).fill(
    null
  );
  let volContribution: (number | null)[] = new Array<null>(metricAvailable.length).fill(null);
  let portfolioVolatility: number | null = null;
  let diversificationRatio: number | null = null;
  let correlations: (number | null)[][] = [];
  let avgPairwiseCorrelation: number | null = null;

  if (fullCovarianceReady) {
    const returnMatrix = metricAvailable.map((item) => {
      const returns = new Array<number>(sampleDays);
      for (let i = 1; i < commonDates.length; i++) {
        const prev = item.priceMap.get(commonDates[i - 1])!;
        const curr = item.priceMap.get(commonDates[i])!;
        returns[i - 1] = curr / prev - 1;
      }
      return returns;
    });

    const covMatrix = computeSampleCovarianceMatrix(returnMatrix);
    const weights = metricAvailable.map((item) => item.alloc.weight);
    const euler = computeEulerRiskContributions(weights, covMatrix);
    riskContributionPct = euler.riskContributionPct;
    marginalVolContribution = euler.marginalVolContribution;
    volContribution = euler.volContribution;
    portfolioVolatility = euler.portfolioVolatility;
    diversificationRatio = computeDiversificationRatio(
      weights,
      covMatrix,
      euler.portfolioVolatility
    );
    if (metricAvailable.length >= 2) {
      const corrMatrix = computeCorrelationMatrixFromCovariance(covMatrix);
      correlations = corrMatrix.correlations;
      avgPairwiseCorrelation = corrMatrix.avgPairwiseCorrelation;
    }
  }

  const totalWeightedCagr =
    hasFullCoverage && metricAvailable.length === normalized.length
      ? metricAvailable.reduce((acc, item) => {
          const m = metricsByTicker.get(item.alloc.ticker)!;
          return acc + item.alloc.weight * m.cagr;
        }, 0)
      : null;

  const canNormalizeReturn =
    totalWeightedCagr !== null && Math.abs(totalWeightedCagr) > 1e-12;

  const rows: AssetAttributionRow[] = metricAvailable.map((item, idx) => {
    const m = metricsByTicker.get(item.alloc.ticker)!;
    const returnContribution = item.alloc.weight * m.cagr;
    const returnContributionPct = canNormalizeReturn
      ? returnContribution / totalWeightedCagr!
      : null;

    return {
      ticker: item.alloc.ticker,
      weight: item.alloc.weight,
      weightPct: item.alloc.weightPct,
      cagr: m.cagr,
      volatility: m.volatility,
      maxDrawdown: m.maxDrawdown,
      sharpe: m.sharpe,
      sortino: m.sortino,
      calmar: m.calmar,
      ulcer: m.ulcer,
      totalReturn: m.totalReturn,
      beta: betaMap.get(item.alloc.ticker) ?? null,
      returnContribution,
      returnContributionPct,
      riskContributionPct: riskContributionPct[idx] ?? null,
      marginalVolContribution: marginalVolContribution[idx] ?? null,
      volContribution: volContribution[idx] ?? null,
      sampleDays: m.sampleDays,
    };
  });

  const totalReturnContributionPct = rows.every((r) => r.returnContributionPct !== null)
    ? rows.reduce((acc, r) => acc + (r.returnContributionPct ?? 0), 0)
    : null;
  const totalRiskContributionPct = rows.every((r) => r.riskContributionPct !== null)
    ? rows.reduce((acc, r) => acc + (r.riskContributionPct ?? 0), 0)
    : null;

  return {
    rows,
    missingTickers,
    commonStartDate: hasCommonWindow ? commonDates[0] : null,
    commonEndDate: hasCommonWindow ? commonDates[commonDates.length - 1] : null,
    sampleDays,
    totalWeightedCagr,
    portfolioVolatility,
    diversificationRatio,
    correlations,
    avgPairwiseCorrelation,
    totalReturnContributionPct,
    totalRiskContributionPct,
    hasFullCoverage,
  };
}
