import type {
  BacktestRequest,
  BacktestResponse,
  Portfolio,
  PriceFeedRule,
  RiskFreeRate,
  Strategy,
} from '../../types';

export type RebalanceSweepRuleId =
  | 'none'
  | 'monthly'
  | 'quarterly'
  | 'yearly'
  | 'drift_2'
  | 'drift_3'
  | 'drift_5'
  | 'drift_10';

export interface RebalanceSweepRule {
  readonly id: RebalanceSweepRuleId;
  readonly label: string;
  readonly strategy: Strategy | null;
}

export const REBALANCE_SWEEP_RULES: readonly RebalanceSweepRule[] = [
  { id: 'none', label: 'None (Buy & Hold)', strategy: null },
  {
    id: 'monthly',
    label: 'Monthly',
    strategy: {
      kind: 'time_based_rebalance',
      name: 'Monthly Rebalance',
      schedule: { mode: 'calendar', cadence: 'monthly' },
    },
  },
  {
    id: 'quarterly',
    label: 'Quarterly',
    strategy: {
      kind: 'time_based_rebalance',
      name: 'Quarterly Rebalance',
      schedule: { mode: 'calendar', cadence: 'quarterly' },
    },
  },
  {
    id: 'yearly',
    label: 'Yearly',
    strategy: {
      kind: 'time_based_rebalance',
      name: 'Yearly Rebalance',
      schedule: { mode: 'calendar', cadence: 'yearly' },
    },
  },
  {
    id: 'drift_2',
    label: 'Drift ±2%',
    strategy: {
      kind: 'drift_band_rebalance',
      name: 'Drift Band ±2%',
      threshold_pct: 2,
    },
  },
  {
    id: 'drift_3',
    label: 'Drift ±3%',
    strategy: {
      kind: 'drift_band_rebalance',
      name: 'Drift Band ±3%',
      threshold_pct: 3,
    },
  },
  {
    id: 'drift_5',
    label: 'Drift ±5%',
    strategy: {
      kind: 'drift_band_rebalance',
      name: 'Drift Band ±5%',
      threshold_pct: 5,
    },
  },
  {
    id: 'drift_10',
    label: 'Drift ±10%',
    strategy: {
      kind: 'drift_band_rebalance',
      name: 'Drift Band ±10%',
      threshold_pct: 10,
    },
  },
];

export function isRebalanceStrategy(strategy: Strategy): boolean {
  return (
    strategy.kind === 'drift_band_rebalance' || strategy.kind === 'time_based_rebalance'
  );
}

/**
 * Recursively removes all drift-band and time-based rebalancing strategies from a portfolio
 * tree while preserving non-rebalancing strategies (DCA, trend, vol target, leverage, tax drag, etc.).
 */
export function stripRebalanceStrategies(portfolio: Portfolio): Portfolio {
  const filteredStrategies = (portfolio.strategies ?? []).filter(
    (strategy) => !isRebalanceStrategy(strategy)
  );
  const nextSlices = portfolio.slices.map((slice) =>
    slice.kind === 'portfolio'
      ? { ...slice, portfolio: stripRebalanceStrategies(slice.portfolio) }
      : { ...slice }
  );

  return {
    name: portfolio.name,
    slices: nextSlices,
    ...(filteredStrategies.length > 0 ? { strategies: filteredStrategies } : {}),
  };
}

/**
 * Strips any existing rebalance strategies from the portfolio tree and optionally attaches
 * a single replacement rebalance strategy at the root portfolio.
 */
export function replaceRebalanceStrategy(
  portfolio: Portfolio,
  replacement: Strategy | null
): Portfolio {
  const stripped = stripRebalanceStrategies(portfolio);
  if (!replacement) return stripped;
  const nextStrategies = [...(stripped.strategies ?? []), replacement];
  return {
    ...stripped,
    strategies: nextStrategies,
  };
}

export interface RebalanceSweepRequestParams {
  readonly portfolio: Portfolio;
  readonly initialCapital: number;
  readonly riskFreeRate: RiskFreeRate;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
}

export function buildRebalanceSweepRequest(
  rule: RebalanceSweepRule,
  params: RebalanceSweepRequestParams
): BacktestRequest {
  const hasPriceFeeds = Boolean(
    params.priceFeedOverrides && Object.keys(params.priceFeedOverrides).length > 0
  );
  return {
    portfolio: replaceRebalanceStrategy(params.portfolio, rule.strategy),
    initial_capital: params.initialCapital,
    risk_free_rate: params.riskFreeRate,
    align_to_benchmarks: false,
    include_benchmarks: false,
    start_date: params.startDate || null,
    end_date: params.endDate || null,
    ...(hasPriceFeeds ? { price_feeds: { ...params.priceFeedOverrides } } : {}),
  };
}

export interface RebalanceSweepSpec {
  readonly rule: RebalanceSweepRule;
  readonly request: BacktestRequest;
}

export function buildRebalanceSweepSpecs(
  params: RebalanceSweepRequestParams,
  rules: readonly RebalanceSweepRule[] = REBALANCE_SWEEP_RULES
): RebalanceSweepSpec[] {
  return rules.map((rule) => ({
    rule,
    request: buildRebalanceSweepRequest(rule, params),
  }));
}

export interface RebalanceSweepRow {
  readonly ruleId: RebalanceSweepRuleId;
  readonly label: string;
  readonly cagr: number;
  readonly annualizedVolatility: number;
  readonly maxDrawdown: number;
  readonly sharpeRatio: number;
  readonly calmarRatio: number | null;
  readonly rebalanceCount: number;
  readonly taxDragPaid: number | null;
  readonly finalValue: number;
}

export function extractRebalanceSweepRow(
  rule: RebalanceSweepRule,
  response: BacktestResponse
): RebalanceSweepRow {
  const m = response.portfolio.metrics;
  const calmar =
    typeof m.calmar_ratio === 'number' && Number.isFinite(m.calmar_ratio)
      ? m.calmar_ratio
      : null;
  const totalTax = response.portfolio.tax_drag_summary?.total_tax_paid;
  const taxDragPaid =
    typeof totalTax === 'number' && Number.isFinite(totalTax) ? totalTax : null;

  return {
    ruleId: rule.id,
    label: rule.label,
    cagr: m.cagr,
    annualizedVolatility: m.annualized_volatility,
    maxDrawdown: m.max_drawdown,
    sharpeRatio: m.sharpe_ratio,
    calmarRatio: calmar,
    rebalanceCount: response.portfolio.rebalance_count,
    taxDragPaid,
    finalValue: m.final_value,
  };
}

export interface BestSweepMetrics {
  readonly maxCagr: number;
  readonly minVol: number;
  readonly bestMaxDd: number;
  readonly maxSharpe: number;
  readonly maxCalmar: number;
  readonly minRebalances: number;
  readonly minTaxDrag: number;
}

export function findBestSweepMetrics(rows: readonly RebalanceSweepRow[]): BestSweepMetrics {
  if (rows.length === 0) {
    return {
      maxCagr: NaN,
      minVol: NaN,
      bestMaxDd: NaN,
      maxSharpe: NaN,
      maxCalmar: NaN,
      minRebalances: NaN,
      minTaxDrag: NaN,
    };
  }
  const calmars = rows
    .map((r) => r.calmarRatio)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const taxDrags = rows
    .map((r) => r.taxDragPaid)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  return {
    maxCagr: Math.max(...rows.map((r) => r.cagr)),
    minVol: Math.min(...rows.map((r) => r.annualizedVolatility)),
    bestMaxDd: Math.max(...rows.map((r) => r.maxDrawdown)),
    maxSharpe: Math.max(...rows.map((r) => r.sharpeRatio)),
    maxCalmar: calmars.length > 0 ? Math.max(...calmars) : NaN,
    minRebalances: Math.min(...rows.map((r) => r.rebalanceCount)),
    minTaxDrag: taxDrags.length > 0 ? Math.min(...taxDrags) : NaN,
  };
}

export type RebalanceSweepSortKey =
  | 'label'
  | 'cagr'
  | 'annualizedVolatility'
  | 'maxDrawdown'
  | 'sharpeRatio'
  | 'calmarRatio'
  | 'rebalanceCount'
  | 'taxDragPaid';

export function defaultSortAscForSweepKey(key: RebalanceSweepSortKey): boolean {
  return (
    key === 'label' ||
    key === 'annualizedVolatility' ||
    key === 'rebalanceCount' ||
    key === 'taxDragPaid'
  );
}

export function sortRebalanceSweepRows(
  rows: readonly RebalanceSweepRow[],
  sortKey: RebalanceSweepSortKey | null,
  sortAsc: boolean
): RebalanceSweepRow[] {
  if (!sortKey) return [...rows];

  const compareNullable = (a: number | null, b: number | null) => {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return sortAsc ? a - b : b - a;
  };

  return [...rows].sort((a, b) => {
    if (sortKey === 'label') {
      return sortAsc ? a.label.localeCompare(b.label) : b.label.localeCompare(a.label);
    }
    if (sortKey === 'calmarRatio') {
      return compareNullable(a.calmarRatio, b.calmarRatio);
    }
    if (sortKey === 'taxDragPaid') {
      return compareNullable(a.taxDragPaid, b.taxDragPaid);
    }
    const av = a[sortKey];
    const bv = b[sortKey];
    return sortAsc ? av - bv : bv - av;
  });
}
