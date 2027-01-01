import { describe, expect, it } from 'vitest';
import type { BacktestResponse, Portfolio, Strategy } from '../../types';
import {
  buildRebalanceSweepRequest,
  buildRebalanceSweepSpecs,
  defaultSortAscForSweepKey,
  extractRebalanceSweepRow,
  findBestSweepMetrics,
  isRebalanceStrategy,
  REBALANCE_SWEEP_RULES,
  replaceRebalanceStrategy,
  sortRebalanceSweepRows,
  stripRebalanceStrategies,
  type RebalanceSweepRow,
} from './rebalanceSensitivity';

const dcaStrategy: Strategy = {
  kind: 'dca',
  name: 'Monthly DCA',
  direction: 'contribute',
  amount: 500,
  frequency: 'monthly',
};

const taxStrategy: Strategy = {
  kind: 'tax_drag',
  name: 'Tax Drag',
  lot_method: 'fifo',
  short_term_rate_pct: 32,
  long_term_rate_pct: 15,
  dividend_rate_pct: 15,
};

const driftStrategy: Strategy = {
  kind: 'drift_band_rebalance',
  name: 'Drift ±5%',
  threshold_pct: 5,
};

const calendarStrategy: Strategy = {
  kind: 'time_based_rebalance',
  name: 'Quarterly',
  schedule: { mode: 'calendar', cadence: 'quarterly' },
};

function makeNestedPortfolio(): Portfolio {
  return {
    name: 'Core + Sleeve',
    strategies: [dcaStrategy, driftStrategy, taxStrategy],
    slices: [
      { kind: 'ticker', symbol: 'VTI', weight: 60 },
      {
        kind: 'portfolio',
        weight: 40,
        portfolio: {
          name: 'Defensive Sleeve',
          strategies: [calendarStrategy, dcaStrategy],
          slices: [
            { kind: 'ticker', symbol: 'BND', weight: 50 },
            { kind: 'ticker', symbol: 'GLD', weight: 50 },
          ],
        },
      },
    ],
  };
}

function makeResponse(overrides?: Partial<BacktestResponse['portfolio']>): BacktestResponse {
  return {
    start_date: '2020-01-02',
    end_date: '2024-12-31',
    trading_days: 1258,
    years: 5,
    initial_capital: 10000,
    risk_free_rate: { kind: 'historical' },
    risk_free_rate_pct: 3.5,
    limiting_ticker: 'VTI',
    ticker_coverage: [],
    benchmarks: [],
    series: [],
    portfolio: {
      label: 'Core + Sleeve',
      allocations: [
        { ticker: 'VTI', weight: 60 },
        { ticker: 'BND', weight: 20 },
        { ticker: 'GLD', weight: 20 },
      ],
      rebalance_count: 12,
      rebalance_events: [],
      expense_ratio_pct: 0.05,
      metrics: {
        cagr: 0.11,
        annualized_volatility: 0.13,
        max_drawdown: -0.18,
        max_drawdown_peak_date: '2022-01-03',
        max_drawdown_trough_date: '2022-10-12',
        sharpe_ratio: 0.85,
        calmar_ratio: 0.61,
        total_return: 0.68,
        final_value: 16800,
        best_day: 0.04,
        worst_day: -0.035,
      },
      ...overrides,
    },
  };
}

describe('rebalanceSensitivity helpers', () => {
  it('defines the 8 expected canonical sweep rules', () => {
    expect(REBALANCE_SWEEP_RULES.map((r) => r.label)).toEqual([
      'None (Buy & Hold)',
      'Monthly',
      'Quarterly',
      'Yearly',
      'Drift ±2%',
      'Drift ±3%',
      'Drift ±5%',
      'Drift ±10%',
    ]);
    expect(REBALANCE_SWEEP_RULES[0].strategy).toBeNull();
    expect(REBALANCE_SWEEP_RULES.slice(1).every((r) => r.strategy !== null && isRebalanceStrategy(r.strategy))).toBe(true);
  });

  it('recursively strips rebalance strategies while keeping non-rebalance strategies', () => {
    const original = makeNestedPortfolio();
    const stripped = stripRebalanceStrategies(original);

    // Non-rebalance strategies preserved at root and nested sleeve
    expect(stripped.strategies).toEqual([dcaStrategy, taxStrategy]);
    const childSlice = stripped.slices[1];
    expect(childSlice.kind).toBe('portfolio');
    if (childSlice.kind === 'portfolio') {
      expect(childSlice.portfolio.strategies).toEqual([dcaStrategy]);
    }

    // Original is not mutated
    expect(original.strategies).toHaveLength(3);
  });

  it('omits strategies key when Buy & Hold leaves no strategies', () => {
    const portfolio: Portfolio = {
      name: 'Simple 60/40',
      strategies: [driftStrategy],
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 60 },
        { kind: 'ticker', symbol: 'BND', weight: 40 },
      ],
    };
    const replaced = replaceRebalanceStrategy(portfolio, null);
    expect(replaced.strategies).toBeUndefined();
  });

  it('replaces existing rebalance strategies with the requested rule strategy at root', () => {
    const original = makeNestedPortfolio();
    const yearlyRule = REBALANCE_SWEEP_RULES.find((r) => r.id === 'yearly')!;
    const replaced = replaceRebalanceStrategy(original, yearlyRule.strategy);

    expect(replaced.strategies).toEqual([dcaStrategy, taxStrategy, yearlyRule.strategy]);
    const childSlice = replaced.slices[1];
    expect(childSlice.kind).toBe('portfolio');
    if (childSlice.kind === 'portfolio') {
      expect(childSlice.portfolio.strategies).toEqual([dcaStrategy]);
    }
  });

  it('builds sweep requests with include_benchmarks=false, date window, and optional price_feeds', () => {
    const portfolio = makeNestedPortfolio();
    const specs = buildRebalanceSweepSpecs({
      portfolio,
      initialCapital: 25000,
      riskFreeRate: { kind: 'fixed', rate_pct: 4 },
      startDate: '2020-01-01',
      endDate: '2024-12-31',
      priceFeedOverrides: { VTI: { kind: 'proxy', source_symbol: 'VTSMX' } },
    });

    expect(specs).toHaveLength(8);
    for (const spec of specs) {
      expect(spec.request.include_benchmarks).toBe(false);
      expect(spec.request.align_to_benchmarks).toBe(false);
      expect(spec.request.initial_capital).toBe(25000);
      expect(spec.request.risk_free_rate).toEqual({ kind: 'fixed', rate_pct: 4 });
      expect(spec.request.start_date).toBe('2020-01-01');
      expect(spec.request.end_date).toBe('2024-12-31');
      expect(spec.request.price_feeds).toEqual({ VTI: { kind: 'proxy', source_symbol: 'VTSMX' } });
    }

    const noFeedsReq = buildRebalanceSweepRequest(REBALANCE_SWEEP_RULES[0], {
      portfolio,
      initialCapital: 10000,
      riskFreeRate: { kind: 'historical' },
      startDate: null,
      endDate: null,
    });
    expect(noFeedsReq.price_feeds).toBeUndefined();
    expect(noFeedsReq.start_date).toBeNull();
    expect(noFeedsReq.end_date).toBeNull();
  });

  it('extracts metrics and optional tax drag summary cleanly', () => {
    const withoutTax = extractRebalanceSweepRow(REBALANCE_SWEEP_RULES[1], makeResponse());
    expect(withoutTax).toEqual({
      ruleId: 'monthly',
      label: 'Monthly',
      cagr: 0.11,
      annualizedVolatility: 0.13,
      maxDrawdown: -0.18,
      sharpeRatio: 0.85,
      calmarRatio: 0.61,
      rebalanceCount: 12,
      taxDragPaid: null,
      finalValue: 16800,
    });

    const withTax = extractRebalanceSweepRow(
      REBALANCE_SWEEP_RULES[2],
      makeResponse({
        tax_drag_summary: {
          total_tax_paid: 1420,
          short_term_tax_paid: 300,
          long_term_tax_paid: 800,
          dividend_tax_paid: 320,
          tax_payments: 5,
          remaining_st_loss_carryforward: 0,
          remaining_lt_loss_carryforward: 0,
        },
      })
    );
    expect(withTax.taxDragPaid).toBe(1420);
  });

  it('finds best-in-column metrics and sorts rows with nulls last', () => {
    const rows: RebalanceSweepRow[] = [
      {
        ruleId: 'none',
        label: 'None (Buy & Hold)',
        cagr: 0.1,
        annualizedVolatility: 0.16,
        maxDrawdown: -0.25,
        sharpeRatio: 0.6,
        calmarRatio: 0.4,
        rebalanceCount: 0,
        taxDragPaid: 0,
        finalValue: 16000,
      },
      {
        ruleId: 'quarterly',
        label: 'Quarterly',
        cagr: 0.12,
        annualizedVolatility: 0.12,
        maxDrawdown: -0.15,
        sharpeRatio: 0.9,
        calmarRatio: 0.8,
        rebalanceCount: 20,
        taxDragPaid: 950,
        finalValue: 17600,
      },
      {
        ruleId: 'drift_5',
        label: 'Drift ±5%',
        cagr: 0.11,
        annualizedVolatility: 0.13,
        maxDrawdown: -0.18,
        sharpeRatio: 0.78,
        calmarRatio: null,
        rebalanceCount: 7,
        taxDragPaid: null,
        finalValue: 16800,
      },
    ];

    expect(findBestSweepMetrics(rows)).toEqual({
      maxCagr: 0.12,
      minVol: 0.12,
      bestMaxDd: -0.15,
      maxSharpe: 0.9,
      maxCalmar: 0.8,
      minRebalances: 0,
      minTaxDrag: 0,
    });

    expect(defaultSortAscForSweepKey('annualizedVolatility')).toBe(true);
    expect(defaultSortAscForSweepKey('rebalanceCount')).toBe(true);
    expect(defaultSortAscForSweepKey('taxDragPaid')).toBe(true);
    expect(defaultSortAscForSweepKey('cagr')).toBe(false);
    expect(defaultSortAscForSweepKey('sharpeRatio')).toBe(false);

    expect(sortRebalanceSweepRows(rows, 'cagr', false).map((r) => r.ruleId)).toEqual([
      'quarterly',
      'drift_5',
      'none',
    ]);
    expect(sortRebalanceSweepRows(rows, 'calmarRatio', false).map((r) => r.ruleId)).toEqual([
      'quarterly',
      'none',
      'drift_5',
    ]);
    expect(sortRebalanceSweepRows(rows, 'taxDragPaid', true).map((r) => r.ruleId)).toEqual([
      'none',
      'quarterly',
      'drift_5',
    ]);
    expect(sortRebalanceSweepRows(rows, null, false).map((r) => r.ruleId)).toEqual([
      'none',
      'quarterly',
      'drift_5',
    ]);
  });
});
