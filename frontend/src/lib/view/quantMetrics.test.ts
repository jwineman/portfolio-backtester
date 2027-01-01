import { describe, expect, it } from 'vitest';
import { computeCalendarYearReturns } from './quantMetrics';

describe('computeCalendarYearReturns', () => {
  it('returns empty array when series has fewer than 2 points or no tickers', () => {
    expect(computeCalendarYearReturns([], ['VT'])).toEqual([]);
    expect(
      computeCalendarYearReturns([{ date: '2024-01-02', benchmarks: { VT: 100 } }], ['VT'])
    ).toEqual([]);
    expect(
      computeCalendarYearReturns(
        [
          { date: '2024-01-02', benchmarks: { VT: 100 } },
          { date: '2024-12-31', benchmarks: { VT: 110 } },
        ],
        []
      )
    ).toEqual([]);
  });

  it('chains prior year-end closes so annual returns compound exactly to cumulative return', () => {
    const series = [
      { date: '2022-01-03', benchmarks: { A: 100, B: 100 } },
      { date: '2022-12-30', benchmarks: { A: 85, B: 90 } },
      // Notice overnight gap from 2022-12-30 (85) -> 2023-01-03 (87) must be captured in 2023
      { date: '2023-01-03', benchmarks: { A: 87, B: 91 } },
      { date: '2023-12-29', benchmarks: { A: 102, B: 117 } },
      { date: '2024-01-02', benchmarks: { A: 101, B: 116 } },
      { date: '2024-12-31', benchmarks: { A: 127.5, B: 105.3 } },
    ];

    const rows = computeCalendarYearReturns(series, ['A', 'B']);
    expect(rows.map((r) => r.label)).toEqual(['2022', '2023', '2024']);
    expect(rows.every((r) => !r.isPartial)).toBe(true);

    expect(rows[0].returns.A).toBeCloseTo(85 / 100 - 1, 10);
    expect(rows[1].returns.A).toBeCloseTo(102 / 85 - 1, 10);
    expect(rows[2].returns.A).toBeCloseTo(127.5 / 102 - 1, 10);
    expect(rows[1].periodStart).toBe('2022-12-30');
    expect(rows[1].periodEnd).toBe('2023-12-29');

    const compoundedA = rows.reduce((acc, r) => acc * (1 + (r.returns.A ?? 0)), 1);
    const compoundedB = rows.reduce((acc, r) => acc * (1 + (r.returns.B ?? 0)), 1);
    expect(compoundedA).toBeCloseTo(127.5 / 100, 10);
    expect(compoundedB).toBeCloseTo(105.3 / 100, 10);
  });

  it('labels partial opening years as YYYY* and incomplete final years as YYYY YTD', () => {
    const series = [
      { date: '2023-12-05', benchmarks: { VT: 100 } },
      { date: '2023-12-29', benchmarks: { VT: 104 } },
      { date: '2024-12-31', benchmarks: { VT: 120 } },
      { date: '2025-06-15', benchmarks: { VT: 126 } },
    ];

    const rows = computeCalendarYearReturns(series, ['VT']);
    expect(rows.map((r) => r.label)).toEqual(['2023*', '2024', '2025 YTD']);
    expect(rows[0]).toMatchObject({
      isPartial: true,
      periodStart: '2023-12-05',
      periodEnd: '2023-12-29',
    });
    expect(rows[1]).toMatchObject({
      isPartial: false,
      periodStart: '2023-12-29',
      periodEnd: '2024-12-31',
    });
    expect(rows[2]).toMatchObject({
      isPartial: true,
      periodStart: '2024-12-31',
      periodEnd: '2025-06-15',
    });
  });

  it('uses YYYY* when a single-year window is partial on both ends', () => {
    const rows = computeCalendarYearReturns(
      [
        { date: '2026-03-01', benchmarks: { VT: 100 } },
        { date: '2026-09-01', benchmarks: { VT: 108 } },
      ],
      ['VT']
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe('2026*');
    expect(rows[0].isPartial).toBe(true);
    expect(rows[0].returns.VT).toBeCloseTo(0.08, 10);
  });

  it('skips a single-point opening year while retaining it as baseline for the next year', () => {
    const rows = computeCalendarYearReturns(
      [
        { date: '2023-12-29', benchmarks: { VT: 100 } },
        { date: '2024-01-02', benchmarks: { VT: 101 } },
        { date: '2024-12-30', benchmarks: { VT: 115 } },
      ],
      ['VT']
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe('2024');
    expect(rows[0].isPartial).toBe(false);
    expect(rows[0].periodStart).toBe('2023-12-29');
    expect(rows[0].returns.VT).toBeCloseTo(0.15, 10);
  });

  it('returns null safely when a series baseline is zero or missing', () => {
    const rows = computeCalendarYearReturns(
      [
        { date: '2023-01-03', benchmarks: { A: 0, B: 100 } },
        { date: '2023-12-29', benchmarks: { A: 10, B: 110 } },
        { date: '2024-12-31', benchmarks: { B: 121 } },
      ],
      ['A', 'B']
    );

    expect(rows[0].returns.A).toBeNull();
    expect(rows[0].returns.B).toBeCloseTo(0.1, 10);
    expect(rows[1].returns.A).toBeNull();
    expect(rows[1].returns.B).toBeCloseTo(0.1, 10);
  });
});
