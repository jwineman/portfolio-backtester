import type {
  BacktestRequest,
  ChartPoint,
  PriceFeedRule,
  RiskFreeRate,
} from '../../types';

export const POPULAR_DIVERSIFIER_TICKERS = [
  'VTV',
  'AVUV',
  'BTAL',
  'DBMF',
  'GLDM',
  'XILSX',
] as const;

export type CandidateSortKey =
  | 'appraisalRatio'
  | 'correlation'
  | 'alpha'
  | 'candidateSharpe';

export type SortDirection = 'asc' | 'desc';

export interface CandidateSeriesPoint {
  date: string;
  value: number;
  rf_pct?: number;
}

export interface CandidateMetrics {
  ticker: string;
  overlapStartDate: string;
  overlapEndDate: string;
  /** Number of daily return observations in the overlapping window. */
  observations: number;
  /** Pearson correlation of daily excess returns between candidate and base portfolio. */
  correlation: number | null;
  /** OLS beta of candidate excess returns on base portfolio excess returns. */
  beta: number | null;
  /** Annualized OLS intercept (daily alpha * 252). */
  alpha: number | null;
  /** Annualized residual volatility (OLS residual std * sqrt(252)). */
  residualVolatility: number | null;
  /** Appraisal ratio (annualized alpha / annualized residual volatility). */
  appraisalRatio: number | null;
  /** Annualized Sharpe ratio of the candidate over the overlapping window. */
  candidateSharpe: number;
  /** Annualized Sharpe ratio of the base portfolio over the overlapping window. */
  baseSharpe: number;
  /** Marginal Sharpe hurdle: rho_{i,P} * SR_P. */
  marginalSharpeHurdle: number | null;
  /** Excess over the marginal Sharpe hurdle: SR_i - rho_{i,P} * SR_P. */
  marginalSharpeSpread: number | null;
  /** True when adding a small slice strictly improves portfolio Sharpe (SR_i > rho * SR_P). */
  passesHurdle: boolean;
}

export interface CandidateSortRow {
  ticker: string;
  metrics: CandidateMetrics | null;
}

const TRADING_DAYS_PER_YEAR = 252;
const SQRT_252 = Math.sqrt(TRADING_DAYS_PER_YEAR);
const MIN_STD_EPS = 1e-12;
const MIN_RESIDUAL_VOL_EPS = 1e-10;
const PASS_EPS = 1e-12;

export function serializePriceFeedsKey(
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>
): string {
  if (!priceFeedOverrides) return '';
  const keys = Object.keys(priceFeedOverrides).sort();
  if (keys.length === 0) return '';
  return JSON.stringify(keys.map((k) => [k, priceFeedOverrides[k]]));
}

export function serializeRiskFreeKey(riskFreeRate: RiskFreeRate): string {
  return riskFreeRate.kind === 'fixed' ? `fixed:${riskFreeRate.rate_pct}` : 'historical';
}

export function candidateCacheKey(
  ticker: string,
  startDate: string | null,
  endDate: string | null,
  riskFreeRate: RiskFreeRate,
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>
): string {
  const rfKey = serializeRiskFreeKey(riskFreeRate);
  const pfKey = serializePriceFeedsKey(priceFeedOverrides);
  return `${ticker}|${startDate ?? ''}|${endDate ?? ''}|${rfKey}|${pfKey}`;
}

export function buildCandidateBacktestRequest(
  ticker: string,
  startDate: string | null,
  endDate: string | null,
  riskFreeRate: RiskFreeRate,
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>
): BacktestRequest {
  const hasPriceFeeds = Boolean(priceFeedOverrides && Object.keys(priceFeedOverrides).length > 0);
  return {
    portfolio: {
      name: ticker,
      slices: [{ kind: 'ticker', symbol: ticker, weight: 100 }],
      strategies: [],
    },
    initial_capital: 10000,
    risk_free_rate: riskFreeRate,
    align_to_benchmarks: false,
    include_benchmarks: false,
    start_date: startDate,
    end_date: endDate,
    ...(hasPriceFeeds ? { price_feeds: { ...priceFeedOverrides } } : {}),
  };
}

/**
 * Computes OLS regression statistics, Appraisal Ratio, and Marginal Sharpe hurdle
 * for a candidate asset's daily excess returns against a base portfolio over their
 * exact overlapping trading dates.
 *
 * Returns `null` when fewer than 3 overlapping valid observations exist (at least 2
 * daily return pairs are required for sample variance and covariance).
 */
export function computeCandidateMetrics(
  ticker: string,
  baseSeries: readonly ChartPoint[],
  baseKey: string,
  candidateSeries: readonly CandidateSeriesPoint[],
  fallbackRiskFreeRatePct: number,
  riskFreeRate?: RiskFreeRate
): CandidateMetrics | null {
  if (!baseKey || baseSeries.length < 3 || candidateSeries.length < 3) return null;

  const candByDate = new Map<string, CandidateSeriesPoint>();
  for (const pt of candidateSeries) {
    if (typeof pt.value === 'number' && Number.isFinite(pt.value) && pt.value > 0) {
      candByDate.set(pt.date, pt);
    }
  }

  const alignedDates: string[] = [];
  const baseVals: number[] = [];
  const candVals: number[] = [];
  const rfPcts: number[] = [];

  for (const pt of baseSeries) {
    const baseVal = pt.benchmarks[baseKey];
    if (typeof baseVal !== 'number' || !Number.isFinite(baseVal) || baseVal <= 0) continue;
    const candPt = candByDate.get(pt.date);
    if (!candPt) continue;

    alignedDates.push(pt.date);
    baseVals.push(baseVal);
    candVals.push(candPt.value);

    const rfPct =
      riskFreeRate?.kind === 'fixed'
        ? riskFreeRate.rate_pct
        : typeof pt.rf_pct === 'number' && Number.isFinite(pt.rf_pct)
          ? pt.rf_pct
          : typeof candPt.rf_pct === 'number' && Number.isFinite(candPt.rf_pct)
            ? candPt.rf_pct
            : fallbackRiskFreeRatePct;
    rfPcts.push(rfPct);
  }

  const m = alignedDates.length;
  if (m < 3) return null;

  const n = m - 1;
  const baseExcess = new Float64Array(n);
  const candExcess = new Float64Array(n);
  let sumBase = 0;
  let sumCand = 0;

  for (let i = 1; i < m; i++) {
    const rBase = baseVals[i] / baseVals[i - 1] - 1;
    const rCand = candVals[i] / candVals[i - 1] - 1;
    const rfDaily = rfPcts[i - 1] / 100 / TRADING_DAYS_PER_YEAR;
    const eBase = rBase - rfDaily;
    const eCand = rCand - rfDaily;
    baseExcess[i - 1] = eBase;
    candExcess[i - 1] = eCand;
    sumBase += eBase;
    sumCand += eCand;
  }

  const meanBase = sumBase / n;
  const meanCand = sumCand / n;

  let ssBase = 0;
  let ssCand = 0;
  let sp = 0;
  for (let i = 0; i < n; i++) {
    const dBase = baseExcess[i] - meanBase;
    const dCand = candExcess[i] - meanCand;
    ssBase += dBase * dBase;
    ssCand += dCand * dCand;
    sp += dBase * dCand;
  }

  const varBase = ssBase / (n - 1);
  const varCand = ssCand / (n - 1);
  const cov = sp / (n - 1);
  const stdBase = Math.sqrt(varBase);
  const stdCand = Math.sqrt(varCand);

  const baseSharpe = stdBase > MIN_STD_EPS ? (meanBase / stdBase) * SQRT_252 : 0;
  const candidateSharpe = stdCand > MIN_STD_EPS ? (meanCand / stdCand) * SQRT_252 : 0;

  const hasBaseVar = stdBase > MIN_STD_EPS;
  const hasCandVar = stdCand > MIN_STD_EPS;

  const correlation =
    hasBaseVar && hasCandVar
      ? Math.max(-1, Math.min(1, cov / (stdBase * stdCand)))
      : null;

  const beta = hasBaseVar ? cov / varBase : null;
  const dailyAlpha = beta !== null ? meanCand - beta * meanBase : null;
  const alpha = dailyAlpha !== null ? dailyAlpha * TRADING_DAYS_PER_YEAR : null;

  let residualVolatility: number | null = null;
  let appraisalRatio: number | null = null;

  if (beta !== null && dailyAlpha !== null) {
    let sse = 0;
    for (let i = 0; i < n; i++) {
      const resid = candExcess[i] - (dailyAlpha + beta * baseExcess[i]);
      sse += resid * resid;
    }
    const dof = n > 2 ? n - 2 : n - 1;
    const residStdDaily = Math.sqrt(sse / dof);
    residualVolatility = residStdDaily * SQRT_252;
    appraisalRatio =
      alpha !== null && residualVolatility > MIN_RESIDUAL_VOL_EPS
        ? alpha / residualVolatility
        : null;
  }

  const marginalSharpeHurdle =
    correlation !== null ? correlation * baseSharpe : null;
  const marginalSharpeSpread =
    marginalSharpeHurdle !== null ? candidateSharpe - marginalSharpeHurdle : null;
  const passesHurdle =
    marginalSharpeHurdle !== null && candidateSharpe > marginalSharpeHurdle + PASS_EPS;

  return {
    ticker,
    overlapStartDate: alignedDates[0],
    overlapEndDate: alignedDates[m - 1],
    observations: n,
    correlation,
    beta,
    alpha,
    residualVolatility,
    appraisalRatio,
    candidateSharpe,
    baseSharpe,
    marginalSharpeHurdle,
    marginalSharpeSpread,
    passesHurdle,
  };
}

export function defaultSortDirection(key: CandidateSortKey): SortDirection {
  return key === 'correlation' ? 'asc' : 'desc';
}

export function sortCandidateResults<T extends CandidateSortRow>(
  rows: readonly T[],
  sortKey: CandidateSortKey,
  direction: SortDirection
): T[] {
  const dir = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const valA = a.metrics ? a.metrics[sortKey] : null;
    const valB = b.metrics ? b.metrics[sortKey] : null;

    if (valA === null && valB === null) return a.ticker.localeCompare(b.ticker);
    if (valA === null) return 1;
    if (valB === null) return -1;
    if (valA === valB) return a.ticker.localeCompare(b.ticker);
    return (valA - valB) * dir;
  });
}
