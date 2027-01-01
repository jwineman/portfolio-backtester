import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../../types';
import {
  buildDailyCpiInterpolator,
  computeCumulativeInflation,
  deflateCommonBacktestView,
  type CpiPoint,
} from './inflation';

function emptyMetrics(finalValue: number, cagr: number, maxDd = 0, sharpe = 0): PerformanceMetrics {
  return {
    cagr,
    annualized_volatility: 0,
    dividend_yield: 0,
    max_drawdown: maxDd,
    max_drawdown_peak_date: '2022-01-01',
    max_drawdown_trough_date: '2022-01-01',
    sharpe_ratio: sharpe,
    total_return: finalValue / 10000 - 1,
    final_value: finalValue,
    best_day: 0,
    worst_day: 0,
  };
}

describe('buildDailyCpiInterpolator', () => {
  const sample: CpiPoint[] = [
    ['2022-01-01', 100],
    ['2022-01-11', 110],
    ['2022-01-21', 120],
  ];

  it('linearly interpolates daily values and clamps outside observed bounds', () => {
    const cpiAt = buildDailyCpiInterpolator(sample);
    expect(cpiAt).not.toBeNull();
    expect(cpiAt!('2021-12-01')).toBe(100);
    expect(cpiAt!('2022-01-01')).toBe(100);
    expect(cpiAt!('2022-01-06')).toBeCloseTo(105, 6);
    expect(cpiAt!('2022-01-16')).toBeCloseTo(115, 6);
    expect(cpiAt!('2022-02-15')).toBe(120);
  });

  it('returns null when no valid CPI points are supplied', () => {
    expect(buildDailyCpiInterpolator([])).toBeNull();
    expect(buildDailyCpiInterpolator([['bad', 100], ['2022-01-01', -1]])).toBeNull();
  });
});

describe('deflateCommonBacktestView', () => {
  it('catches stealth inflationary drawdowns on a nominally flat cash portfolio', () => {
    const cpi: CpiPoint[] = [
      ['2022-01-01', 100],
      ['2023-01-01', 110], // +10% inflation while nominal cash is flat
    ];
    const view: CommonBacktestView = {
      start_date: '2022-01-01',
      end_date: '2023-01-01',
      years: 1,
      initial_capital: 10000,
      risk_free_rate_pct: 0,
      entries: [
        {
          kind: 'benchmark',
          ticker: 'CASH',
          label: 'Cash',
          description: 'Flat nominal cash',
          start_date: '2022-01-01',
          end_date: '2023-01-01',
          same_window: true,
          expense_ratio_pct: 0,
          metrics: emptyMetrics(10000, 0, 0, 0),
        },
      ],
      series: [
        { date: '2022-01-01', benchmarks: { CASH: 10000 }, benchmark_dds: { CASH: 0 }, rebalanced: false },
        { date: '2022-07-02', benchmarks: { CASH: 10000 }, benchmark_dds: { CASH: 0 }, rebalanced: false },
        { date: '2023-01-01', benchmarks: { CASH: 10000 }, benchmark_dds: { CASH: 0 }, rebalanced: false },
      ],
    };

    const real = deflateCommonBacktestView(view, cpi);
    const cash = real.entries[0];
    const expectedRealEnd = 10000 * (100 / 110);

    expect(cash.metrics.final_value).toBeCloseTo(expectedRealEnd, 2);
    expect(cash.metrics.total_return).toBeCloseTo(100 / 110 - 1, 4);
    expect(cash.metrics.max_drawdown).toBeCloseTo(100 / 110 - 1, 4);
    expect(cash.metrics.cagr).toBeLessThan(-0.08);
    expect(real.series[2].benchmark_dds.CASH).toBeCloseTo(100 / 110 - 1, 4);

    const cumInfl = computeCumulativeInflation(buildDailyCpiInterpolator(cpi)!, '2022-01-01', '2023-01-01');
    expect(cumInfl).toBeCloseTo(0.1, 6);
  });

  it('deflates incremental DCA cashflows on the date each deposit occurs', () => {
    const cpi: CpiPoint[] = [
      ['2022-01-01', 100],
      ['2023-01-01', 120], // +20% cumulative inflation
    ];
    const view: CommonBacktestView = {
      start_date: '2022-01-01',
      end_date: '2023-01-01',
      years: 1,
      initial_capital: 10000,
      risk_free_rate_pct: 0,
      dca_summary: {
        total_contributed: 1200,
        total_withdrawn: 0,
        net_invested: 11200,
        ending_value: 13440,
        dollar_gain: 2240,
        benchmark_ending_values: { VT: 12000 },
      },
      entries: [
        {
          kind: 'backtest',
          ticker: 'BT1',
          label: 'DCA Mix',
          description: 'DCA',
          start_date: '2022-01-01',
          end_date: '2023-01-01',
          same_window: true,
          expense_ratio_pct: 0,
          metrics: emptyMetrics(13440, 0.2, 0, 0),
          allocations: [{ ticker: 'VT', weight: 100 }],
          rebalance_count: 0,
          rebalance_events: [],
          color: '#10b981',
        },
      ],
      series: [
        {
          date: '2022-01-01',
          benchmarks: { BT1: 10000 },
          benchmark_dds: { BT1: 0 },
          benchmarks_dca: { BT1: 10000 },
          net_invested: 10000,
          rebalanced: false,
        },
        {
          date: '2023-01-01',
          benchmarks: { BT1: 12000 }, // matched inflation exactly -> 0% real TWR
          benchmark_dds: { BT1: 0 },
          benchmarks_dca: { BT1: 13440 }, // 12000 + 1440 nominal ending value
          net_invested: 11200, // +1200 nominal deposit at CPI=120 -> +1000 real dollars!
          rebalanced: false,
        },
      ],
    };

    const real = deflateCommonBacktestView(view, cpi, { isMoneyWeighted: true });
    // Real net invested = 10000 * (100/100) + 1200 * (100/120) = 11000
    expect(real.series[1].net_invested).toBeCloseTo(11000, 4);
    // Real DCA ending value = 13440 * (100/120) = 11200
    expect(real.series[1].benchmarks_dca?.BT1).toBeCloseTo(11200, 4);
    expect(real.dca_summary?.net_invested).toBeCloseTo(11000, 4);
    expect(real.dca_summary?.total_contributed).toBeCloseTo(1000, 4);
    expect(real.dca_summary?.ending_value).toBeCloseTo(11200, 4);
    expect(real.dca_summary?.dollar_gain).toBeCloseTo(200, 4);
    expect(real.dca_summary?.benchmark_ending_values.VT).toBeCloseTo(10000, 4);
    expect(real.entries[0].metrics.final_value).toBeCloseTo(11200, 2);
  });

  it('leaves Sharpe ratio near zero when returns match nominal risk-free rate during high inflation', () => {
    const cpi: CpiPoint[] = [
      ['2022-01-01', 100],
      ['2023-01-01', 110],
    ];
    const dailyRf = 0.05 / 252; // 5% nominal T-bill rate
    const series = Array.from({ length: 253 }, (_, i) => {
      const date = new Date(Date.parse('2022-01-01T00:00:00Z') + i * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const val = 10000 * (1 + dailyRf) ** i;
      return {
        date,
        benchmarks: { TBILL: val },
        benchmark_dds: { TBILL: 0 },
        rf_pct: 5.0,
        rebalanced: false,
      };
    });

    const view: CommonBacktestView = {
      start_date: series[0].date,
      end_date: series[series.length - 1].date,
      years: 252 / 365.25,
      initial_capital: 10000,
      risk_free_rate_pct: 5.0,
      entries: [
        {
          kind: 'benchmark',
          ticker: 'TBILL',
          label: 'T-Bill',
          description: 'T-Bill',
          start_date: series[0].date,
          end_date: series[series.length - 1].date,
          same_window: true,
          expense_ratio_pct: 0,
          metrics: emptyMetrics(series[series.length - 1].benchmarks.TBILL, 0.05, 0, 0),
        },
      ],
      series,
    };

    const real = deflateCommonBacktestView(view, cpi);
    // Real CAGR is negative (5% nominal - ~7% inflation over 252 calendar days),
    // but excess return over the Fisher-adjusted risk-free rate is ~0 so Sharpe stays ~0.
    expect(real.entries[0].metrics.cagr).toBeLessThan(0);
    expect(Math.abs(real.entries[0].metrics.sharpe_ratio)).toBeLessThan(0.05);
  });

  it('returns original view unchanged when CPI data is empty', () => {
    const view: CommonBacktestView = {
      start_date: '2022-01-01',
      end_date: '2022-01-02',
      years: 1 / 365.25,
      initial_capital: 10000,
      risk_free_rate_pct: 0,
      entries: [
        {
          kind: 'benchmark',
          ticker: 'VT',
          label: 'VT',
          description: 'VT',
          start_date: '2022-01-01',
          end_date: '2022-01-02',
          same_window: true,
          expense_ratio_pct: 0.06,
          metrics: emptyMetrics(10100, 0.1),
        },
      ],
      series: [
        { date: '2022-01-01', benchmarks: { VT: 10000 }, benchmark_dds: { VT: 0 }, rebalanced: false },
        { date: '2022-01-02', benchmarks: { VT: 10100 }, benchmark_dds: { VT: 0 }, rebalanced: false },
      ],
    };

    expect(deflateCommonBacktestView(view, [])).toBe(view);
  });
});
