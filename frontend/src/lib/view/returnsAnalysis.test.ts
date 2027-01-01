import { describe, expect, it } from 'vitest';
import {
  computeAnnualReturnsTable,
  computeMonthlyReturnsCalendar,
  computeReturnDistribution,
  computeReturnsQuilt,
  extractPeriodReturns,
  quantileSorted,
} from './returnsAnalysis';

describe('quantileSorted', () => {
  it('handles empty, single-element, and linearly interpolated percentiles', () => {
    expect(Number.isNaN(quantileSorted([], 0.5))).toBe(true);
    expect(quantileSorted([0.12], 0.05)).toBe(0.12);
    expect(quantileSorted([0.12], 0.95)).toBe(0.12);

    const sorted = [0, 10, 20, 30, 40];
    expect(quantileSorted(sorted, 0)).toBe(0);
    expect(quantileSorted(sorted, 0.25)).toBe(10);
    expect(quantileSorted(sorted, 0.5)).toBe(20);
    expect(quantileSorted(sorted, 0.75)).toBe(30);
    expect(quantileSorted(sorted, 0.95)).toBe(38);
    expect(quantileSorted(sorted, 1)).toBe(40);
  });
});

describe('computeAnnualReturnsTable', () => {
  it('attaches year-end closing balances alongside calendar-year TWR', () => {
    const series = [
      { date: '2022-01-03', benchmarks: { A: 10000, B: 10000 } },
      { date: '2022-12-30', benchmarks: { A: 9000, B: 11000 } },
      { date: '2023-12-29', benchmarks: { A: 10800, B: 10450 } },
      { date: '2024-12-31', benchmarks: { A: 12960, B: 12540 } },
    ];

    const rows = computeAnnualReturnsTable(series, ['A', 'B']);
    expect(rows).toHaveLength(3);

    expect(rows[0].year).toBe('2022');
    expect(rows[0].returns.A).toBeCloseTo(-0.1, 6);
    expect(rows[0].returns.B).toBeCloseTo(0.1, 6);
    expect(rows[0].endingValues).toEqual({ A: 9000, B: 11000 });

    expect(rows[1].year).toBe('2023');
    expect(rows[1].returns.A).toBeCloseTo(0.2, 6);
    expect(rows[1].returns.B).toBeCloseTo(-0.05, 6);
    expect(rows[1].endingValues).toEqual({ A: 10800, B: 10450 });

    expect(rows[2].year).toBe('2024');
    expect(rows[2].returns.A).toBeCloseTo(0.2, 6);
    expect(rows[2].returns.B).toBeCloseTo(0.2, 6);
    expect(rows[2].endingValues).toEqual({ A: 12960, B: 12540 });
  });
});

describe('computeReturnsQuilt', () => {
  it('ranks each year column best-to-worst and computes CAGR, avg year, and median year rankings', () => {
    const series = [
      { date: '2022-01-03', benchmarks: { A: 10000, B: 10000 } },
      { date: '2022-12-30', benchmarks: { A: 9000, B: 11000 } }, // A: -10%, B: +10%
      { date: '2023-12-29', benchmarks: { A: 10800, B: 10450 } }, // A: +20%, B: -5%
      { date: '2024-12-31', benchmarks: { A: 14040, B: 11495 } }, // A: +30%, B: +10%
    ];

    const quilt = computeReturnsQuilt(series, ['A', 'B']);
    expect(quilt.years.map((y) => y.year)).toEqual(['2022', '2023', '2024']);
    expect(quilt.years[0].ranked.map((c) => c.ticker)).toEqual(['B', 'A']);
    expect(quilt.years[1].ranked.map((c) => c.ticker)).toEqual(['A', 'B']);
    expect(quilt.years[2].ranked.map((c) => c.ticker)).toEqual(['A', 'B']);

    // A yearly: [-10%, +20%, +30%] -> avg = 13.33%, median = 20%
    // B yearly: [+10%, -5%, +10%] -> avg = 5%, median = 10%
    expect(quilt.summaries.A.avgYear).toBeCloseTo((-0.1 + 0.2 + 0.3) / 3, 6);
    expect(quilt.summaries.A.medianYear).toBeCloseTo(0.2, 6);
    expect(quilt.summaries.B.avgYear).toBeCloseTo((0.1 - 0.05 + 0.1) / 3, 6);
    expect(quilt.summaries.B.medianYear).toBeCloseTo(0.1, 6);

    expect(quilt.cagrRanked.map((c) => c.ticker)).toEqual(['A', 'B']);
    expect(quilt.avgYearRanked.map((c) => c.ticker)).toEqual(['A', 'B']);
    expect(quilt.medianYearRanked.map((c) => c.ticker)).toEqual(['A', 'B']);
  });
});

describe('computeMonthlyReturnsCalendar', () => {
  it('returns empty array when series has insufficient data or missing ticker', () => {
    expect(computeMonthlyReturnsCalendar([], 'A')).toEqual([]);
    expect(
      computeMonthlyReturnsCalendar([{ date: '2024-01-02', benchmarks: { A: 100 } }], 'A')
    ).toEqual([]);
    expect(
      computeMonthlyReturnsCalendar(
        [
          { date: '2024-01-02', benchmarks: { A: 100 } },
          { date: '2024-01-31', benchmarks: { A: 105 } },
        ],
        'MISSING'
      )
    ).toEqual([]);
  });

  it('groups month-end closes into Jan-Dec rows and chains YTD from opening or prior year-end close', () => {
    const series = [
      // Opening year starts mid-October with multiple observations in Oct
      { date: '2023-10-10', benchmarks: { A: 100 } },
      { date: '2023-10-31', benchmarks: { A: 102 } }, // Oct: +2%
      { date: '2023-11-15', benchmarks: { A: 99 } }, // mid-month ignored
      { date: '2023-11-30', benchmarks: { A: 107.1 } }, // Nov: +5%
      { date: '2023-12-29', benchmarks: { A: 96.39 } }, // Dec: -10% (YTD: -3.61%)
      // Full next year chained from 2023-12-29 close (96.39)
      { date: '2024-01-15', benchmarks: { A: 98 } }, // mid-month ignored
      { date: '2024-01-31', benchmarks: { A: 106.029 } }, // Jan: +10%
      { date: '2024-02-29', benchmarks: { A: 100.72755 } }, // Feb: -5%
      { date: '2024-03-29', benchmarks: { A: 120.87306 } }, // Mar: +20% (YTD: +25.4%)
    ];

    const rows = computeMonthlyReturnsCalendar(series, 'A');
    expect(rows).toHaveLength(2);

    expect(rows[0].year).toBe('2023');
    expect(rows[0].months).toHaveLength(12);
    expect(rows[0].months.slice(0, 9)).toEqual(Array(9).fill(null));
    expect(rows[0].months[9]).toBeCloseTo(0.02, 6);
    expect(rows[0].months[10]).toBeCloseTo(0.05, 6);
    expect(rows[0].months[11]).toBeCloseTo(-0.1, 6);
    expect(rows[0].ytd).toBeCloseTo(96.39 / 100 - 1, 6);

    expect(rows[1].year).toBe('2024');
    expect(rows[1].months).toHaveLength(12);
    expect(rows[1].months[0]).toBeCloseTo(0.1, 6);
    expect(rows[1].months[1]).toBeCloseTo(-0.05, 6);
    expect(rows[1].months[2]).toBeCloseTo(0.2, 6);
    expect(rows[1].months.slice(3)).toEqual(Array(9).fill(null));
    expect(rows[1].ytd).toBeCloseTo(1.1 * 0.95 * 1.2 - 1, 6);
  });

  it('uses a single-observation opening year purely as baseline for the following year', () => {
    const series = [
      { date: '2023-12-29', benchmarks: { A: 100 } },
      { date: '2024-01-31', benchmarks: { A: 108 } },
      { date: '2024-02-29', benchmarks: { A: 102.6 } },
    ];

    const rows = computeMonthlyReturnsCalendar(series, 'A');
    expect(rows).toHaveLength(1);
    expect(rows[0].year).toBe('2024');
    expect(rows[0].months[0]).toBeCloseTo(0.08, 6);
    expect(rows[0].months[1]).toBeCloseTo(-0.05, 6);
    expect(rows[0].months[2]).toBeNull();
    expect(rows[0].ytd).toBeCloseTo(0.026, 6);
  });

  it('handles sparse months while preserving YTD compounding across non-null months', () => {
    const series = [
      { date: '2022-01-03', benchmarks: { A: 10000 } },
      { date: '2022-03-31', benchmarks: { A: 9800 } },
      { date: '2022-06-30', benchmarks: { A: 9200 } },
      { date: '2022-12-30', benchmarks: { A: 9400 } },
    ];

    const rows = computeMonthlyReturnsCalendar(series, 'A');
    expect(rows).toHaveLength(1);
    expect(rows[0].months[0]).toBeNull(); // single observation in Jan sets baseline
    expect(rows[0].months[1]).toBeNull();
    expect(rows[0].months[2]).toBeCloseTo(-0.02, 6);
    expect(rows[0].months[5]).toBeCloseTo(9200 / 9800 - 1, 6);
    expect(rows[0].months[11]).toBeCloseTo(9400 / 9200 - 1, 6);
    expect(rows[0].ytd).toBeCloseTo(-0.06, 6);
  });
});

describe('extractPeriodReturns', () => {
  it('samples daily, monthly, quarterly, and annual returns cleanly', () => {
    const series = [
      { date: '2024-01-02', benchmarks: { X: 100 } },
      { date: '2024-01-31', benchmarks: { X: 102 } },
      { date: '2024-02-29', benchmarks: { X: 105 } },
      { date: '2024-03-29', benchmarks: { X: 110 } },
      { date: '2024-06-28', benchmarks: { X: 121 } },
      { date: '2024-09-30', benchmarks: { X: 108.9 } },
      { date: '2024-12-31', benchmarks: { X: 130.68 } },
    ];

    const daily = extractPeriodReturns(series, 'X', 'daily');
    expect(daily).toHaveLength(6);
    expect(daily[0]).toBeCloseTo(0.02, 6);

    const monthly = extractPeriodReturns(series, 'X', 'monthly');
    // Jan->Feb, Feb->Mar, Mar->Jun, Jun->Sep, Sep->Dec
    expect(monthly).toHaveLength(5);
    expect(monthly[0]).toBeCloseTo(105 / 102 - 1, 6);

    const quarterly = extractPeriodReturns(series, 'X', 'quarterly');
    // Q1->Q2 (+10%), Q2->Q3 (-10%), Q3->Q4 (+20%)
    expect(quarterly).toHaveLength(3);
    expect(quarterly[0]).toBeCloseTo(0.1, 6);
    expect(quarterly[1]).toBeCloseTo(-0.1, 6);
    expect(quarterly[2]).toBeCloseTo(0.2, 6);

    const annual = extractPeriodReturns(series, 'X', 'annual');
    expect(annual).toHaveLength(1);
    expect(annual[0]).toBeCloseTo(0.3068, 6);
  });
});

describe('computeReturnDistribution', () => {
  it('returns null on empty input and handles constant return series', () => {
    expect(computeReturnDistribution([])).toBeNull();

    const flat = computeReturnDistribution([0.05, 0.05, 0.05]);
    expect(flat).not.toBeNull();
    expect(flat!.bins).toHaveLength(1);
    expect(flat!.bins[0].count).toBe(3);
    expect(flat!.bins[0].containsMedian).toBe(true);
    expect(flat!.stats.stdDev).toBe(0);
    expect(flat!.stats.positivePct).toBe(1);
  });

  it('computes histogram bins summing to N and accurate summary percentiles', () => {
    const sample = [-0.2, -0.1, -0.05, 0, 0.02, 0.05, 0.08, 0.1, 0.15, 0.25];
    const result = computeReturnDistribution(sample, 5);
    expect(result).not.toBeNull();
    expect(result!.bins).toHaveLength(5);
    const totalCount = result!.bins.reduce((acc, b) => acc + b.count, 0);
    expect(totalCount).toBe(sample.length);
    expect(result!.bins.filter((b) => b.containsMedian)).toHaveLength(1);
    expect(result!.medianBinLabel).not.toBeNull();

    expect(result!.stats.count).toBe(10);
    expect(result!.stats.min).toBeCloseTo(-0.2, 6);
    expect(result!.stats.max).toBeCloseTo(0.25, 6);
    expect(result!.stats.p50).toBeCloseTo(0.035, 6);
    expect(result!.stats.mean).toBeCloseTo(0.03, 6);
    expect(result!.stats.positivePct).toBeCloseTo(0.6, 6);
    expect(result!.stats.stdDev).toBeGreaterThan(0);
  });
});
