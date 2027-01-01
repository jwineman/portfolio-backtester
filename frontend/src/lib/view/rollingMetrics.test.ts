import { describe, expect, it } from 'vitest';
import type { ChartPoint, PerformanceMetrics, SeriesEntry } from '../../types';
import { computeMetricsFromValues } from './quantMetrics';
import {
  computeRollingMetricSeries,
  computeRollingReturnsSummary,
  DEFAULT_ROLLING_SUMMARY_HORIZONS,
  resolveRollingBenchmarkTicker,
  windowMonthsToTradingDays,
} from './rollingMetrics';

function makeDailyDates(count: number, startIso = '2020-01-02'): string[] {
  const dates: string[] = [];
  const ms = Date.parse(`${startIso}T00:00:00Z`);
  let dayOffset = 0;
  while (dates.length < count) {
    const d = new Date(ms + dayOffset * 86_400_000);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    dayOffset += 1;
  }
  return dates;
}

function makeSeries(
  count: number,
  buildBenchmarks: (i: number, prev: Record<string, number>) => Record<string, number>,
  buildRf?: (i: number) => number | undefined
): ChartPoint[] {
  const dates = makeDailyDates(count);
  const points: ChartPoint[] = [];
  let prev: Record<string, number> = {};
  for (let i = 0; i < dates.length; i++) {
    const benchmarks = buildBenchmarks(i, prev);
    prev = benchmarks;
    const pt: ChartPoint = {
      date: dates[i],
      benchmarks,
      benchmark_dds: {},
      rebalanced: false,
    };
    if (buildRf) {
      pt.rf_pct = buildRf(i);
    }
    points.push(pt);
  }
  return points;
}

function makeDummyMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.15,
    max_drawdown: -0.1,
    max_drawdown_peak_date: '2020-01-02',
    max_drawdown_trough_date: '2020-02-02',
    sharpe_ratio: 0.8,
    total_return: 0.3,
    final_value: 13000,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeEntries(): SeriesEntry[] {
  return [
    {
      kind: 'backtest',
      ticker: 'bt-1',
      label: 'My Portfolio',
      description: 'Custom',
      color: '#10b981',
      start_date: '2020-01-02',
      end_date: '2023-12-29',
      same_window: true,
      expense_ratio_pct: 0.2,
      metrics: makeDummyMetrics(),
      allocations: [],
      rebalance_count: 0,
      rebalance_events: [],
    },
    {
      kind: 'benchmark',
      ticker: 'SPY',
      label: 'S&P 500',
      description: 'SPY',
      start_date: '2020-01-02',
      end_date: '2023-12-29',
      same_window: true,
      expense_ratio_pct: 0.09,
      metrics: makeDummyMetrics(),
    },
    {
      kind: 'benchmark',
      ticker: 'VT',
      label: 'Global Stock Market',
      description: 'VT',
      start_date: '2020-01-02',
      end_date: '2023-12-29',
      same_window: true,
      expense_ratio_pct: 0.06,
      metrics: makeDummyMetrics(),
    },
  ];
}

describe('rollingMetrics', () => {
  it('converts window months to trading days using 21 days/month', () => {
    expect(windowMonthsToTradingDays(12)).toBe(252);
    expect(windowMonthsToTradingDays(36)).toBe(756);
    expect(windowMonthsToTradingDays(60)).toBe(1260);
  });

  it('resolves preferred benchmark ticker and falls back to first benchmark entry', () => {
    const entries = makeEntries();
    expect(resolveRollingBenchmarkTicker(entries, 'VT')).toBe('VT');
    expect(resolveRollingBenchmarkTicker(entries, 'MISSING')).toBe('SPY');
    expect(resolveRollingBenchmarkTicker(entries, null)).toBe('SPY');
    expect(resolveRollingBenchmarkTicker([entries[0]], null)).toBeNull();
  });

  it('returns insufficient history when series length is shorter than windowDays + 1', () => {
    const series = makeSeries(252, (i) => ({ SPY: 100 + i * 0.1 }));
    const res = computeRollingMetricSeries(series, ['SPY'], 'cagr', 12, 4.0);
    expect(res.hasSufficientHistory).toBe(false);
    expect(res.windowDays).toBe(252);
    expect(res.points).toEqual([]);
  });

  it('matches quantMetrics.computeMetricsFromValues for CAGR, Volatility, Sharpe, and Sortino across windows', () => {
    const count = 600; // > 2 years of trading days so 12m window slides past multiple re-anchor boundaries
    const series = makeSeries(
      count,
      (i, prev) => {
        if (i === 0) return { A: 10000 };
        const r = Math.sin(i * 0.37) * 0.015 + Math.cos(i * 0.11) * 0.008 + 0.0005;
        return { A: prev.A * (1 + r) };
      },
      (i) => 2.0 + (i % 20) * 0.1
    );

    const cagrRes = computeRollingMetricSeries(series, ['A'], 'cagr', 12, 4.0);
    const volRes = computeRollingMetricSeries(series, ['A'], 'volatility', 12, 4.0);
    const sharpeRes = computeRollingMetricSeries(series, ['A'], 'sharpe', 12, 4.0);
    const sortinoRes = computeRollingMetricSeries(series, ['A'], 'sortino', 12, 4.0);

    expect(cagrRes.hasSufficientHistory).toBe(true);
    expect(cagrRes.points.length).toBe(count - 252);

    // Sample first point, midpoint past re-anchor step (252), and final point
    const checkIndices = [0, 1, 251, 252, cagrRes.points.length - 1];
    for (const ptIdx of checkIndices) {
      const endIdx = ptIdx + 252;
      const startIdx = ptIdx;
      const slice = series.slice(startIdx, endIdx + 1);
      const ref = computeMetricsFromValues(
        slice.map((p) => p.date),
        slice.map((p) => p.benchmarks.A),
        4.0,
        slice.map((p) => p.rf_pct)
      )!;

      expect(cagrRes.points[ptIdx].date).toBe(series[endIdx].date);
      expect(cagrRes.points[ptIdx].values.A).toBeCloseTo(ref.metrics.cagr, 10);
      expect(volRes.points[ptIdx].values.A).toBeCloseTo(ref.metrics.annualized_volatility, 10);
      expect(sharpeRes.points[ptIdx].values.A).toBeCloseTo(ref.metrics.sharpe_ratio, 10);
      expect(sortinoRes.points[ptIdx].values.A).toBeCloseTo(ref.metrics.sortino_ratio ?? 0, 10);
    }
  });

  it('computes exact rolling Beta and Correlation relative to the benchmark', () => {
    const count = 270;
    const series = makeSeries(count, (i, prev) => {
      if (i === 0) return { BENCH: 100, DOUBLE: 100, INV: 100 };
      const rb = Math.sin(i * 0.43) * 0.012 + 0.0003;
      return {
        BENCH: prev.BENCH * (1 + rb),
        DOUBLE: prev.DOUBLE * (1 + 2 * rb),
        INV: prev.INV * (1 - rb),
      };
    });

    const betaRes = computeRollingMetricSeries(
      series,
      ['BENCH', 'DOUBLE', 'INV'],
      'beta',
      12,
      4.0,
      'BENCH'
    );
    const corrRes = computeRollingMetricSeries(
      series,
      ['BENCH', 'DOUBLE', 'INV'],
      'correlation',
      12,
      4.0,
      'BENCH'
    );

    expect(betaRes.points.length).toBe(count - 252);
    for (const pt of betaRes.points) {
      expect(pt.values.BENCH).toBeCloseTo(1.0, 10);
      expect(pt.values.DOUBLE).toBeCloseTo(2.0, 10);
      expect(pt.values.INV).toBeCloseTo(-1.0, 10);
    }
    for (const pt of corrRes.points) {
      expect(pt.values.BENCH).toBeCloseTo(1.0, 10);
      expect(pt.values.DOUBLE).toBeCloseTo(1.0, 10);
      expect(pt.values.INV).toBeCloseTo(-1.0, 10);
    }
  });

  it('emits null for late-starting series until a full rolling window exists', () => {
    const count = 300;
    const lateStart = 20;
    const series = makeSeries(count, (i, prev) => {
      if (i === 0) return { FULL: 100 };
      const r = Math.sin(i * 0.29) * 0.01 + 0.0004;
      const out: Record<string, number> = { FULL: prev.FULL * (1 + r) };
      if (i === lateStart) {
        out.LATE = 100;
      } else if (i > lateStart) {
        out.LATE = prev.LATE * (1 + r * 0.5);
      }
      return out;
    });

    const res = computeRollingMetricSeries(series, ['FULL', 'LATE'], 'volatility', 12, 4.0);
    expect(res.points[0].values.FULL).not.toBeNull();
    expect(res.points[0].values.LATE).toBeNull();
    // LATE becomes valid once index hits lateStart + 252 (point index 20)
    expect(res.points[lateStart - 1].values.LATE).toBeNull();
    expect(res.points[lateStart].values.LATE).not.toBeNull();
  });

  it('returns empty points when benchmark is missing for beta/correlation', () => {
    const series = makeSeries(260, (i) => ({ A: 100 + i }));
    const res = computeRollingMetricSeries(series, ['A'], 'beta', 12, 4.0, null);
    expect(res.hasSufficientHistory).toBe(true);
    expect(res.benchmarkTicker).toBeNull();
    expect(res.points).toEqual([]);
  });

  describe('computeRollingReturnsSummary', () => {
    it('computes default horizons [1,3,5,7,10,15] and nulls out horizons longer than history', () => {
      const count = 800; // covers 1Y (252) and 3Y (756), too short for 5Y+
      const series = makeSeries(count, (i, prev) => {
        if (i === 0) return { SPY: 100 };
        const r = Math.sin(i * 0.03) * 0.004 + 0.0003;
        return { SPY: prev.SPY * (1 + r) };
      });

      const rows = computeRollingReturnsSummary(series, 'SPY');
      expect(rows.map((r) => r.years)).toEqual([...DEFAULT_ROLLING_SUMMARY_HORIZONS]);

      // 1Y and 3Y populated
      expect(rows[0].windowCount).toBe(count - 252);
      expect(rows[1].windowCount).toBe(count - 756);
      for (const row of rows.slice(0, 2)) {
        expect(row.min).not.toBeNull();
        expect(row.median).not.toBeNull();
        expect(row.mean).not.toBeNull();
        expect(row.max).not.toBeNull();
        expect(row.pctNegative).not.toBeNull();
        expect(row.min!).toBeLessThanOrEqual(row.median!);
        expect(row.median!).toBeLessThanOrEqual(row.max!);
      }

      // 5Y, 7Y, 10Y, 15Y unavailable
      for (const row of rows.slice(2)) {
        expect(row).toEqual({
          years: row.years,
          windowCount: 0,
          min: null,
          median: null,
          mean: null,
          max: null,
          pctNegative: null,
        });
      }
    });

    it('matches computeRollingMetricSeries CAGR distribution exactly for even and odd window counts', () => {
      // 255 -> 3 windows (odd) for 1Y; 256 -> 4 windows (even) for 1Y
      const buildOscillating = (count: number) =>
        makeSeries(count, (i, prev) => {
          if (i === 0) return { A: 100 };
          const r = i < 2 ? -0.02 : 0.001 + (i % 5) * 0.0004;
          return { A: prev.A * (1 + r) };
        });

      for (const count of [255, 256]) {
        const series = buildOscillating(count);
        const [row] = computeRollingReturnsSummary(series, 'A', [1]);
        const ref = computeRollingMetricSeries(series, ['A'], 'cagr', 12, 0).points
          .map((p) => p.values.A as number)
          .sort((a, b) => a - b);

        expect(row.windowCount).toBe(ref.length);
        expect(row.min).toBeCloseTo(ref[0], 12);
        expect(row.max).toBeCloseTo(ref[ref.length - 1], 12);
        const expectedMean = ref.reduce((s, v) => s + v, 0) / ref.length;
        expect(row.mean).toBeCloseTo(expectedMean, 12);
        const mid = Math.floor(ref.length / 2);
        const expectedMedian = ref.length % 2 === 1 ? ref[mid] : (ref[mid - 1] + ref[mid]) / 2;
        expect(row.median).toBeCloseTo(expectedMedian, 12);
        const expectedNeg = ref.filter((v) => v < 0).length / ref.length;
        expect(row.pctNegative).toBeCloseTo(expectedNeg, 12);
      }
    });

    it('computes exact pctNegative fraction when some windows are negative and 0 when all positive', () => {
      // Positive drift: all 1Y windows positive
      const upSeries = makeSeries(262, (i) => ({ UP: 100 * 1.001 ** i }));
      const [upRow] = computeRollingReturnsSummary(upSeries, 'UP', [1]);
      expect(upRow.windowCount).toBe(10);
      expect(upRow.pctNegative).toBe(0);
      expect(upRow.min!).toBeGreaterThan(0);

      // Sharp rise then crash so later 1Y windows end below start while early ones stay positive
      const mixedSeries = makeSeries(262, (i) => {
        if (i < 5) return { MIX: 100 };
        if (i < 257) return { MIX: 120 };
        return { MIX: 80 };
      });
      const [mixedRow] = computeRollingReturnsSummary(mixedSeries, 'MIX', [1]);
      expect(mixedRow.windowCount).toBe(10);
      // Windows ending at i=252..256 (5 windows): 120/100 > 1 (positive)
      // Windows ending at i=257..261 (5 windows): 80/100 or 80/120 < 1 (negative)
      expect(mixedRow.pctNegative).toBeCloseTo(0.5, 12);
      expect(mixedRow.min!).toBeLessThan(0);
      expect(mixedRow.max!).toBeGreaterThan(0);
    });

    it('skips missing leading observations and returns empty stats for unknown tickers', () => {
      const series = makeSeries(280, (i) => {
        const pt: Record<string, number> = { FULL: 100 + i * 0.2 };
        if (i >= 15) pt.LATE = 100 + (i - 15) * 0.2;
        return pt;
      });

      const [lateRow] = computeRollingReturnsSummary(series, 'LATE', [1]);
      expect(lateRow.windowCount).toBe(280 - 15 - 252);

      const [missingRow] = computeRollingReturnsSummary(series, 'MISSING', [1]);
      expect(missingRow).toEqual({
        years: 1,
        windowCount: 0,
        min: null,
        median: null,
        mean: null,
        max: null,
        pctNegative: null,
      });
    });

    it('supports empty series and custom horizons', () => {
      const rows = computeRollingReturnsSummary([], 'SPY', [1, 2]);
      expect(rows).toEqual([
        {
          years: 1,
          windowCount: 0,
          min: null,
          median: null,
          mean: null,
          max: null,
          pctNegative: null,
        },
        {
          years: 2,
          windowCount: 0,
          min: null,
          median: null,
          mean: null,
          max: null,
          pctNegative: null,
        },
      ]);
    });
  });
});
