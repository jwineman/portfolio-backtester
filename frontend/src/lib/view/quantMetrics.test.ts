import { describe, expect, it } from 'vitest';
import {
  computeCalendarYearReturns,
  computeCorrelationBetaMatrix,
  computeDrawdownStats,
  computeMetricsFromValues,
  computeSeriesBetas,
  extractDrawdownEpisodes,
} from './quantMetrics';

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

describe('expanded summary metrics', () => {
  it('computes Sortino, Calmar, Avg DD, Longest DD, Ulcer Index, and UPI matching Rust', () => {
    const dates = ['2024-01-01', '2024-01-11', '2024-01-21', '2024-02-01', '2024-02-11'];
    const values = [100, 90, 80, 100, 120];
    const res = computeMetricsFromValues(dates, values, 0);
    expect(res).not.toBeNull();
    const m = res!.metrics;
    const expectedUlcer = Math.sqrt((0.01 + 0.04) / 5);

    expect(m.avg_drawdown).toBeCloseTo(-0.06, 12);
    expect(m.longest_drawdown_days).toBe(31);
    expect(m.ulcer_index).toBeCloseTo(expectedUlcer, 12);
    expect(m.calmar_ratio).toBeCloseTo(m.cagr / 0.2, 12);
    expect(m.ulcer_performance_index).toBeCloseTo(m.cagr / expectedUlcer, 12);
    expect(m.sortino_ratio).toBeGreaterThan(0);

    // Unrecovered drawdown counts through end_date
    const unrec = computeDrawdownStats(['2024-01-01', '2024-01-15', '2024-02-01'], [0, -0.05, -0.1]);
    expect(unrec.longestDrawdownDays).toBe(31);
  });

  it('computes daily-return Beta relative to the active benchmark', () => {
    const b = [100, 102, 99, 101];
    const dbl = [100];
    const inv = [100];
    for (let i = 1; i < b.length; i++) {
      const r = b[i] / b[i - 1] - 1;
      dbl.push(dbl[i - 1] * (1 + 2 * r));
      inv.push(inv[i - 1] * (1 - r));
    }
    const series = b.map((bv, i) => ({
      benchmarks: { B: bv, DOUBLE: dbl[i], INV: inv[i] },
    }));
    const betas = computeSeriesBetas(series, ['B', 'DOUBLE', 'INV'], 'B');
    expect(betas.get('B')).toBe(1.0);
    expect(betas.get('DOUBLE')).toBeCloseTo(2.0, 12);
    expect(betas.get('INV')).toBeCloseTo(-1.0, 12);
  });
});

describe('computeCorrelationBetaMatrix', () => {
  it('computes daily pairwise correlations, directional betas, and avg off-diagonal corr', () => {
    const b = [100, 102, 99, 101, 104];
    const dbl = [100];
    const inv = [100];
    for (let i = 1; i < b.length; i++) {
      const r = b[i] / b[i - 1] - 1;
      dbl.push(dbl[i - 1] * (1 + 2 * r));
      inv.push(inv[i - 1] * (1 - r));
    }
    const series = b.map((bv, idx) => ({
      date: `2024-01-0${idx + 1}`,
      benchmarks: { B: bv, DOUBLE: dbl[idx], INV: inv[idx] },
    }));

    const res = computeCorrelationBetaMatrix(series, ['B', 'DOUBLE', 'INV'], 'daily');
    expect(res.sampleCount).toBe(4);
    expect(res.correlations[0][0]).toBe(1.0);
    expect(res.correlations[0][1]).toBeCloseTo(1.0, 10);
    expect(res.correlations[0][2]).toBeCloseTo(-1.0, 10);
    expect(res.correlations[1][2]).toBeCloseTo(-1.0, 10);

    // Unique pairs (i < j): (+1) + (-1) + (-1) = -1 / 3
    expect(res.avgPairwiseCorrelation).toBeCloseTo(-1 / 3, 10);

    // Beta(DOUBLE vs B) = 2, Beta(B vs DOUBLE) = 0.5
    expect(res.betas[1][0]).toBeCloseTo(2.0, 10);
    expect(res.betas[0][1]).toBeCloseTo(0.5, 10);
    expect(res.betas[2][0]).toBeCloseTo(-1.0, 10);
  });

  it('samples month-end closes for monthly frequency', () => {
    const series = [
      { date: '2024-01-15', benchmarks: { A: 99, B: 99 } },
      { date: '2024-01-31', benchmarks: { A: 100, B: 100 } },
      { date: '2024-02-15', benchmarks: { A: 120, B: 80 } },
      { date: '2024-02-29', benchmarks: { A: 105, B: 102 } },
      { date: '2024-03-28', benchmarks: { A: 100, B: 104 } },
      { date: '2024-04-30', benchmarks: { A: 110, B: 108 } },
    ];

    const res = computeCorrelationBetaMatrix(series, ['A', 'B'], 'monthly');
    expect(res.sampleCount).toBe(3);
    expect(res.correlations[0][0]).toBe(1.0);
    expect(res.correlations[1][1]).toBe(1.0);
    expect(res.avgPairwiseCorrelation).not.toBeNull();
  });

  it('returns null avg correlation when fewer than 2 series or insufficient points', () => {
    const single = computeCorrelationBetaMatrix(
      [
        { date: '2024-01-01', benchmarks: { A: 100 } },
        { date: '2024-01-02', benchmarks: { A: 101 } },
        { date: '2024-01-03', benchmarks: { A: 102 } },
      ],
      ['A'],
      'daily'
    );
    expect(single.avgPairwiseCorrelation).toBeNull();

    const short = computeCorrelationBetaMatrix(
      [
        { date: '2024-01-01', benchmarks: { A: 100, B: 100 } },
        { date: '2024-01-02', benchmarks: { A: 101, B: 102 } },
      ],
      ['A', 'B'],
      'daily'
    );
    expect(short.avgPairwiseCorrelation).toBeNull();
  });
});

describe('extractDrawdownEpisodes', () => {
  it('extracts recovered and unrecovered episodes with exact durations and post-recovery CAGR', () => {
    const dates = [
      '2022-01-01',
      '2022-02-01',
      '2022-03-01',
      '2022-04-01',
      '2023-04-01',
      '2023-05-01',
      '2023-06-01',
    ];
    // Ep 1: peak 100 (Jan 1) -> 80 (-20%, Feb 1) -> 90 (-10%, Mar 1) -> 100 (Apr 1, 90d underwater)
    // Post-recovery 1Y (Apr 1 2022 -> Apr 1 2023): 100 -> 120 (+20%)
    // Ep 2 (unrecovered): peak 120 (Apr 1 2023) -> 108 (-10%, May 1) -> 114 (-5%, Jun 1)
    const values = [100, 80, 90, 100, 120, 108, 114];

    const eps = extractDrawdownEpisodes(dates, values);
    expect(eps).toHaveLength(2);

    expect(eps[0]).toMatchObject({
      peakDate: '2022-01-01',
      troughDate: '2022-02-01',
      recoveryDate: '2022-04-01',
      daysToTrough: 31,
      daysToRecovery: 59,
      totalUnderwaterDays: 90,
    });
    expect(eps[0].depth).toBeCloseTo(-0.2, 10);
    expect(eps[0].avgDrawdown).toBeCloseTo(-0.15, 10);
    expect(eps[0].postRecovery1yCagr).toBeCloseTo(0.2, 3);
    expect(eps[0].postRecovery3yCagr).toBeNull();
    expect(eps[0].path.map((p) => p.dayOffset)).toEqual([0, 31, 59, 90]);

    expect(eps[1]).toMatchObject({
      peakDate: '2023-04-01',
      troughDate: '2023-05-01',
      recoveryDate: null,
      daysToTrough: 30,
      daysToRecovery: null,
      totalUnderwaterDays: 61,
      postRecovery1yCagr: null,
    });
    expect(eps[1].depth).toBeCloseTo(-0.1, 10);
    expect(eps[1].avgDrawdown).toBeCloseTo(-0.075, 10);
  });

  it('returns empty array for monotonically rising curves', () => {
    expect(
      extractDrawdownEpisodes(['2024-01-01', '2024-01-02', '2024-01-03'], [100, 101, 105])
    ).toEqual([]);
  });
});
