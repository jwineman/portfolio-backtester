import { describe, expect, it } from 'vitest';
import { computeAnnualIncomeSeries, type IncomeSeriesPoint } from './annualIncome';

describe('computeAnnualIncomeSeries', () => {
  it('returns an empty summary for empty series or missing ticker', () => {
    expect(computeAnnualIncomeSeries([], 'SPY', 10000)).toEqual({
      rows: [],
      totalIncome: 0,
      avgAnnualIncome: 0,
      latestYieldOnCost: 0,
      latestYieldOnCostLabel: null,
      hasDividends: false,
    });

    const pts: IncomeSeriesPoint[] = [
      { date: '2023-01-03', benchmarks: { SPY: 10000 } },
    ];
    expect(computeAnnualIncomeSeries(pts, '', 10000).rows).toEqual([]);
    expect(computeAnnualIncomeSeries(pts, 'QQQ', 10000).rows).toEqual([]);
  });

  it('sums value * div_yield per calendar year and computes YoC, YoY, total, and avg', () => {
    const series: IncomeSeriesPoint[] = [
      // 2022 full year: 10000*0.01 + 10000*0.01 = 200
      { date: '2022-01-03', benchmarks: { SPY: 10000 } },
      { date: '2022-06-15', benchmarks: { SPY: 10000 }, benchmark_divs: { SPY: 0.01 } },
      { date: '2022-12-30', benchmarks: { SPY: 10000 }, benchmark_divs: { SPY: 0.01 } },
      // 2023 full year: 11000*0.01 + 12000*0.01 = 230 (+15% YoY)
      { date: '2023-01-03', benchmarks: { SPY: 10200 } },
      { date: '2023-06-15', benchmarks: { SPY: 11000 }, benchmark_divs: { SPY: 0.01 } },
      { date: '2023-12-29', benchmarks: { SPY: 12000 }, benchmark_divs: { SPY: 0.01 } },
      // 2024 full year: 12500*0.008 + 13000*0.01 = 230 (0% YoY)
      { date: '2024-01-02', benchmarks: { SPY: 12100 } },
      { date: '2024-06-14', benchmarks: { SPY: 12500 }, benchmark_divs: { SPY: 0.008 } },
      { date: '2024-12-31', benchmarks: { SPY: 13000 }, benchmark_divs: { SPY: 0.01 } },
    ];

    const summary = computeAnnualIncomeSeries(series, 'SPY', 10000);
    expect(summary.hasDividends).toBe(true);
    expect(summary.rows).toHaveLength(3);

    expect(summary.rows[0]).toMatchObject({
      year: '2022',
      label: '2022',
      isPartial: false,
      payoutCount: 2,
      yoyGrowth: null,
    });
    expect(summary.rows[0].annualIncome).toBeCloseTo(200, 6);
    expect(summary.rows[0].yieldOnCost).toBeCloseTo(0.02, 6);

    expect(summary.rows[1]).toMatchObject({
      year: '2023',
      label: '2023',
      isPartial: false,
      payoutCount: 2,
    });
    expect(summary.rows[1].annualIncome).toBeCloseTo(230, 6);
    expect(summary.rows[1].yieldOnCost).toBeCloseTo(0.023, 6);
    expect(summary.rows[1].yoyGrowth).toBeCloseTo(0.15, 6);

    expect(summary.rows[2].annualIncome).toBeCloseTo(230, 6);
    expect(summary.rows[2].yoyGrowth).toBeCloseTo(0, 6);

    expect(summary.totalIncome).toBeCloseTo(660, 6);
    expect(summary.avgAnnualIncome).toBeCloseTo(220, 6);
    expect(summary.latestYieldOnCost).toBeCloseTo(0.023, 6);
    expect(summary.latestYieldOnCostLabel).toBe('2024');
  });

  it('marks partial start/end years and excludes them from YoY and full-year averages', () => {
    const series: IncomeSeriesPoint[] = [
      // Partial start (starts June 2022)
      { date: '2022-06-01', benchmarks: { VT: 10000 } },
      { date: '2022-12-30', benchmarks: { VT: 10000 }, benchmark_divs: { VT: 0.005 } }, // 50
      // Full year 2023
      { date: '2023-01-03', benchmarks: { VT: 10000 } },
      { date: '2023-06-15', benchmarks: { VT: 10000 }, benchmark_divs: { VT: 0.01 } }, // 100
      { date: '2023-12-29', benchmarks: { VT: 10000 }, benchmark_divs: { VT: 0.01 } }, // 100 => 200
      // Full year 2024
      { date: '2024-01-02', benchmarks: { VT: 10000 } },
      { date: '2024-12-31', benchmarks: { VT: 10000 }, benchmark_divs: { VT: 0.025 } }, // 250 (+25%)
      // Partial end (2025 YTD)
      { date: '2025-01-02', benchmarks: { VT: 10000 } },
      { date: '2025-03-31', benchmarks: { VT: 10000 }, benchmark_divs: { VT: 0.006 } }, // 60
    ];

    const summary = computeAnnualIncomeSeries(series, 'VT', 10000);
    expect(summary.rows.map((r) => r.label)).toEqual(['2022*', '2023', '2024', '2025 YTD']);
    expect(summary.rows.map((r) => r.isPartial)).toEqual([true, false, false, true]);

    // 2023 has no prior full year (2022 was partial)
    expect(summary.rows[1].yoyGrowth).toBeNull();
    // 2024 compares against full year 2023
    expect(summary.rows[2].yoyGrowth).toBeCloseTo(0.25, 6);
    // 2025 YTD is partial so YoY is null
    expect(summary.rows[3].yoyGrowth).toBeNull();

    // total includes all rows; avg and latest YoC use full years when available
    expect(summary.totalIncome).toBeCloseTo(560, 6);
    expect(summary.avgAnnualIncome).toBeCloseTo(225, 6);
    expect(summary.latestYieldOnCost).toBeCloseTo(0.025, 6);
    expect(summary.latestYieldOnCostLabel).toBe('2024');
  });

  it('handles zero-dividend series and invalid values safely', () => {
    const series: IncomeSeriesPoint[] = [
      { date: '2023-01-03', benchmarks: { GLD: 10000 } },
      { date: '2023-06-15', benchmarks: { GLD: 10500 }, benchmark_divs: { GLD: 0 } },
      { date: '2023-09-15', benchmarks: { GLD: 10200 }, benchmark_divs: { GLD: -0.01 } },
      { date: '2023-12-29', benchmarks: { GLD: 11000 }, benchmark_divs: { OTHER: 0.05 } },
    ];

    const summary = computeAnnualIncomeSeries(series, 'GLD', 10000);
    expect(summary.hasDividends).toBe(false);
    expect(summary.totalIncome).toBe(0);
    expect(summary.avgAnnualIncome).toBe(0);
    expect(summary.latestYieldOnCost).toBe(0);
    expect(summary.rows[0].payoutCount).toBe(0);
  });

  it('returns 0 yieldOnCost when initialCapital is zero or negative', () => {
    const series: IncomeSeriesPoint[] = [
      { date: '2023-01-03', benchmarks: { SPY: 10000 } },
      { date: '2023-12-29', benchmarks: { SPY: 10000 }, benchmark_divs: { SPY: 0.02 } },
    ];

    const summary = computeAnnualIncomeSeries(series, 'SPY', 0);
    expect(summary.rows[0].annualIncome).toBeCloseTo(200, 6);
    expect(summary.rows[0].yieldOnCost).toBe(0);
    expect(summary.latestYieldOnCost).toBe(0);
  });
});
