import { describe, expect, it } from 'vitest';
import type { BacktestResponse, Portfolio } from '../../types';
import {
  buildGridSearchSpecs,
  computeGridMetricBounds,
  detectDefaultGridStrategyKind,
  extractGridSearchCell,
  gridMetricValue,
  heatmapCellStyle,
  replaceGridStrategy,
} from './strategyGridSearch';

const BASE_PORTFOLIO: Portfolio = {
  name: 'Classic 60/40',
  slices: [
    { kind: 'ticker', symbol: 'SPY', weight: 60 },
    { kind: 'ticker', symbol: 'BND', weight: 40 },
  ],
  strategies: [
    {
      kind: 'trend_following',
      name: 'Trend 21/126d Weekly',
      fast_lookback_days: 21,
      slow_lookback_days: 126,
      check_frequency: 'weekly',
      cash_ticker: 'SGOV',
    },
    {
      kind: 'drift_band_rebalance',
      name: 'Drift Band ±3%',
      threshold_pct: 3,
    },
  ],
};

function makeResp(overrides?: Partial<BacktestResponse['portfolio']['metrics']>): BacktestResponse {
  return {
    start_date: '2010-01-04',
    end_date: '2025-12-31',
    trading_days: 4025,
    years: 16,
    initial_capital: 10000,
    risk_free_rate: { kind: 'historical' },
    risk_free_rate_pct: 2,
    limiting_ticker: 'SPY',
    portfolio: {
      label: 'Classic 60/40',
      expense_ratio_pct: 0.05,
      metrics: {
        cagr: 0.1,
        annualized_volatility: 0.12,
        max_drawdown: -0.2,
        max_drawdown_peak_date: '2020-02-19',
        max_drawdown_trough_date: '2020-03-23',
        sharpe_ratio: 0.75,
        sortino_ratio: 1.0,
        calmar_ratio: 0.5,
        avg_drawdown: -0.04,
        longest_drawdown_days: 200,
        ulcer_index: 0.05,
        ulcer_performance_index: 1.2,
        total_return: 3.5,
        final_value: 45000,
        dividend_yield: 0.02,
        best_day: 0.03,
        worst_day: -0.03,
        ...overrides,
      },
      allocations: [],
      rebalance_count: 14,
      rebalance_events: [],
      strategy_telemetry: [],
    },
    benchmarks: [],
    series: [],
    ticker_coverage: [],
  };
}

describe('strategyGridSearch', () => {
  it('detects default strategy family from attached portfolio strategies', () => {
    expect(detectDefaultGridStrategyKind(BASE_PORTFOLIO)).toBe('trend_following');
    expect(
      detectDefaultGridStrategyKind({
        ...BASE_PORTFOLIO,
        strategies: [
          {
            kind: 'risk_parity',
            name: 'Risk Parity 63d Weekly',
            vol_lookback_days: 63,
            check_frequency: 'weekly',
          },
        ],
      })
    ).toBe('risk_parity');
    expect(detectDefaultGridStrategyKind({ ...BASE_PORTFOLIO, strategies: [] })).toBe(
      'trend_following'
    );
  });

  it('builds Trend Following grid specs skipping fast >= slow, preserving cash_ticker and marking active cell', () => {
    const specs = buildGridSearchSpecs(
      {
        portfolio: BASE_PORTFOLIO,
        initialCapital: 10000,
        riskFreeRate: { kind: 'historical' },
        startDate: '2010-01-01',
        endDate: '2025-12-31',
      },
      'trend_following'
    );

    // 5x5 = 25 minus invalid (63>=63, 126>=63, 126>=126) = 22
    expect(specs).toHaveLength(22);
    expect(specs.filter((s) => s.isActive)).toHaveLength(1);
    const active = specs.find((s) => s.isActive)!;
    expect(active.strategy.kind).toBe('trend_following');
    if (active.strategy.kind === 'trend_following') {
      expect(active.strategy.fast_lookback_days).toBe(21);
      expect(active.strategy.slow_lookback_days).toBe(126);
      expect(active.strategy.cash_ticker).toBe('SGOV');
    }

    // Preserves non-target strategies like drift band rebalance
    expect(
      active.request.portfolio.strategies?.some((s) => s.kind === 'drift_band_rebalance')
    ).toBe(true);
    expect(active.request.include_benchmarks).toBe(false);
  });

  it('builds Volatility Targeting (5x5) and Risk Parity (5x3) specs and replaces target cleanly', () => {
    const vtSpecs = buildGridSearchSpecs(
      {
        portfolio: BASE_PORTFOLIO,
        initialCapital: 10000,
        riskFreeRate: { kind: 'historical' },
        startDate: null,
        endDate: null,
      },
      'volatility_targeting'
    );
    expect(vtSpecs).toHaveLength(25);

    const rpSpecs = buildGridSearchSpecs(
      {
        portfolio: BASE_PORTFOLIO,
        initialCapital: 10000,
        riskFreeRate: { kind: 'historical' },
        startDate: null,
        endDate: null,
      },
      'risk_parity'
    );
    expect(rpSpecs).toHaveLength(15);

    const replaced = replaceGridStrategy(BASE_PORTFOLIO, 'trend_following', rpSpecs[0].strategy);
    expect(replaced.strategies?.some((s) => s.kind === 'trend_following')).toBe(false);
    expect(replaced.strategies?.some((s) => s.kind === 'risk_parity')).toBe(true);
    expect(replaced.strategies?.some((s) => s.kind === 'drift_band_rebalance')).toBe(true);
  });

  it('extracts metrics, computes Sharpe × Calmar, bounds, and heatmap colors', () => {
    const [spec] = buildGridSearchSpecs(
      {
        portfolio: BASE_PORTFOLIO,
        initialCapital: 10000,
        riskFreeRate: { kind: 'historical' },
        startDate: null,
        endDate: null,
      },
      'risk_parity'
    );

    const cellLow = extractGridSearchCell(
      spec,
      makeResp({ sharpe_ratio: 0.4, calmar_ratio: 0.25, max_drawdown: -0.3 })
    );
    const cellHigh = extractGridSearchCell(
      spec,
      makeResp({ sharpe_ratio: 1.2, calmar_ratio: 1.0, max_drawdown: -0.1 })
    );

    expect(cellLow.sharpeCalmar).toBeCloseTo(0.1, 6);
    expect(cellHigh.sharpeCalmar).toBeCloseTo(1.2, 6);

    const bounds = computeGridMetricBounds([cellLow, cellHigh], 'sharpe_calmar');
    expect(bounds).toEqual({ min: 0.1, max: 1.2 });

    const goodColor = heatmapCellStyle(
      gridMetricValue(cellHigh, 'sharpe_calmar'),
      bounds,
      true
    );
    const badColor = heatmapCellStyle(
      gridMetricValue(cellLow, 'sharpe_calmar'),
      bounds,
      true
    );
    expect(goodColor.backgroundColor).toContain('rgba(16, 185, 129');
    expect(badColor.backgroundColor).toContain('rgba(244, 63, 94');

    // Max DD is lower-better (comparing absolute magnitudes)
    const ddBounds = computeGridMetricBounds([cellLow, cellHigh], 'max_drawdown');
    expect(
      heatmapCellStyle(gridMetricValue(cellHigh, 'max_drawdown'), ddBounds, false).backgroundColor
    ).toContain('rgba(16, 185, 129');
  });
});
