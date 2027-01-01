import { describe, expect, it } from 'vitest';
import type { ChartPoint } from '../../types';
import {
  computeStressTestResult,
  evaluateStressRegimes,
  selectDefaultStressRegimeId,
  STRESS_REGIME_PRESETS,
} from './stressTests';

function makeDailySeries(
  startDate: string,
  endDate: string,
  valueFn: (date: string, idx: number) => Record<string, number>,
  rfPct = 2.0
): ChartPoint[] {
  const out: ChartPoint[] = [];
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  let idx = 0;
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    const d = new Date(ms);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const date = d.toISOString().slice(0, 10);
    out.push({
      date,
      benchmarks: valueFn(date, idx),
      benchmark_dds: {},
      rebalanced: false,
      rf_pct: rfPct,
    });
    idx += 1;
  }
  return out;
}

describe('STRESS_REGIME_PRESETS', () => {
  it('includes all required historical market shocks and economic eras', () => {
    const byId = new Map(STRESS_REGIME_PRESETS.map((p) => [p.id, p]));
    expect(byId.get('stagflation-1970s')).toMatchObject({
      startDate: '1973-01-02',
      endDate: '1974-12-31',
    });
    expect(byId.get('black-monday-1987')).toMatchObject({
      startDate: '1987-08-25',
      endDate: '1988-06-30',
    });
    expect(byId.get('dot-com-crash')).toMatchObject({
      startDate: '2000-03-24',
      endDate: '2002-10-09',
    });
    expect(byId.get('lost-decade')).toMatchObject({
      startDate: '2000-01-03',
      endDate: '2009-12-31',
    });
    expect(byId.get('gfc-2008')).toMatchObject({
      startDate: '2007-10-09',
      endDate: '2009-03-09',
    });
    expect(byId.get('q4-2018-selloff')).toMatchObject({
      startDate: '2018-09-20',
      endDate: '2018-12-24',
    });
    expect(byId.get('covid-2020')).toMatchObject({
      startDate: '2020-02-19',
      endDate: '2020-03-23',
    });
    expect(byId.get('rate-shock-2022')).toMatchObject({
      startDate: '2022-01-03',
      endDate: '2022-10-12',
    });
    expect(byId.get('tariff-2025')).toMatchObject({
      startDate: '2025-02-18',
      endDate: '2025-04-08',
    });
  });
});

describe('evaluateStressRegimes', () => {
  it('classifies full, partial, and unavailable regimes accurately', () => {
    // History starts halfway through 2008 GFC and runs through end of 2022
    const series = makeDailySeries('2008-06-02', '2022-12-30', (_d, i) => ({
      SPY: 100 + i * 0.1,
    }));

    const results = evaluateStressRegimes(series, ['SPY']);
    const byId = new Map(results.map((r) => [r.preset.id, r]));

    expect(byId.get('stagflation-1970s')?.availability).toBe('unavailable');
    expect(byId.get('black-monday-1987')?.availability).toBe('unavailable');
    expect(byId.get('dot-com-crash')?.availability).toBe('unavailable');
    expect(byId.get('tariff-2025')?.availability).toBe('unavailable');

    expect(byId.get('gfc-2008')?.availability).toBe('partial');
    expect(byId.get('gfc-2008')?.overlapStartDate).toBe('2008-06-02');
    expect(byId.get('gfc-2008')?.coverageRatio).toBeGreaterThan(0.4);
    expect(byId.get('gfc-2008')?.coverageRatio).toBeLessThan(0.7);

    expect(byId.get('lost-decade')?.availability).toBe('partial');

    expect(byId.get('q4-2018-selloff')?.availability).toBe('full');
    expect(byId.get('covid-2020')?.availability).toBe('full');
    expect(byId.get('rate-shock-2022')?.availability).toBe('full');
    expect(byId.get('rate-shock-2022')?.coverageRatio).toBe(1);
  });

  it('marks a regime unavailable when only 0 or 1 trading day overlaps', () => {
    const series: ChartPoint[] = [
      {
        date: '2020-02-19',
        benchmarks: { SPY: 338 },
        benchmark_dds: {},
        rebalanced: false,
      },
    ];
    const results = evaluateStressRegimes(series, ['SPY']);
    const covid = results.find((r) => r.preset.id === 'covid-2020');
    expect(covid?.availability).toBe('unavailable');
    expect(covid?.pointCount).toBe(1);
  });

  it('prefers iconic full regimes in selectDefaultStressRegimeId', () => {
    const withGfc = evaluateStressRegimes(
      makeDailySeries('2007-01-01', '2023-01-01', () => ({ SPY: 100 })),
      ['SPY']
    );
    expect(selectDefaultStressRegimeId(withGfc)).toBe('gfc-2008');

    const with2022 = evaluateStressRegimes(
      makeDailySeries('2019-01-01', '2023-01-01', () => ({ SPY: 100 })),
      ['SPY']
    );
    expect(selectDefaultStressRegimeId(with2022)).toBe('rate-shock-2022');

    const partialOnly = evaluateStressRegimes(
      makeDailySeries('2020-03-02', '2020-03-20', () => ({ SPY: 100 })),
      ['SPY']
    );
    expect(selectDefaultStressRegimeId(partialOnly)).toBe('covid-2020');

    const none = evaluateStressRegimes(
      makeDailySeries('2024-01-02', '2024-06-01', () => ({ SPY: 100 })),
      ['SPY']
    );
    expect(selectDefaultStressRegimeId(none)).toBeNull();
  });
});

describe('computeStressTestResult', () => {
  it('normalizes Growth of 100 and computes accurate total return, max drawdown, vol, and Sharpe', () => {
    const covid = STRESS_REGIME_PRESETS.find((p) => p.id === 'covid-2020')!;
    const series: ChartPoint[] = [
      { date: '2020-02-18', benchmarks: { SPY: 500, TLT: 100 }, benchmark_dds: {}, rebalanced: false, rf_pct: 1.5 },
      { date: '2020-02-19', benchmarks: { SPY: 200, TLT: 150 }, benchmark_dds: {}, rebalanced: false, rf_pct: 1.5 },
      { date: '2020-03-05', benchmarks: { SPY: 150, TLT: 165 }, benchmark_dds: {}, rebalanced: false, rf_pct: 1.5 },
      { date: '2020-03-23', benchmarks: { SPY: 140, TLT: 180 }, benchmark_dds: {}, rebalanced: false, rf_pct: 1.5 },
      { date: '2020-03-24', benchmarks: { SPY: 999, TLT: 999 }, benchmark_dds: {}, rebalanced: false, rf_pct: 1.5 },
    ];

    const res = computeStressTestResult(series, ['SPY', 'TLT'], covid, 1.5);
    expect(res.availability).toBe('full');
    expect(res.chartPoints).toHaveLength(3);

    // First point in regime normalized to 100 for both series
    expect(res.chartPoints[0].growth.SPY).toBeCloseTo(100, 6);
    expect(res.chartPoints[0].growth.TLT).toBeCloseTo(100, 6);
    expect(res.chartPoints[0].drawdowns.SPY).toBeCloseTo(0, 6);

    // Last point normalized to 70 for SPY (-30%) and 120 for TLT (+20%)
    expect(res.chartPoints[2].growth.SPY).toBeCloseTo(70, 6);
    expect(res.chartPoints[2].growth.TLT).toBeCloseTo(120, 6);

    expect(res.metricsByTicker.SPY.totalReturn).toBeCloseTo(-0.3, 6);
    expect(res.metricsByTicker.SPY.maxDrawdown).toBeCloseTo(-0.3, 6);
    expect(res.metricsByTicker.SPY.annualizedVolatility).toBeGreaterThan(0);
    expect(res.metricsByTicker.SPY.sharpeRatio).toBeLessThan(0);
    expect(res.metricsByTicker.SPY.partial).toBe(false);

    expect(res.metricsByTicker.TLT.totalReturn).toBeCloseTo(0.2, 6);
    expect(res.metricsByTicker.TLT.maxDrawdown).toBeCloseTo(0, 6);
    expect(res.metricsByTicker.TLT.sharpeRatio).toBeGreaterThan(0);
  });

  it('handles a ticker that begins mid-regime as partial while keeping full ticker unflagged', () => {
    const gfc = STRESS_REGIME_PRESETS.find((p) => p.id === 'gfc-2008')!;
    const series = makeDailySeries('2007-10-09', '2009-03-09', (date, i) => {
      const row: Record<string, number> = { SPY: 150 - i * 0.1 };
      if (date >= '2008-03-26') {
        row.VT = 50 - (i - 120) * 0.05;
      }
      return row;
    });

    const res = computeStressTestResult(series, ['SPY', 'VT'], gfc, 2.0);
    expect(res.availability).toBe('full');
    expect(res.metricsByTicker.SPY.partial).toBe(false);
    expect(res.metricsByTicker.VT.partial).toBe(true);
    expect(res.metricsByTicker.VT.startDate).toBe('2008-03-26');
    const firstVtPoint = res.chartPoints.find((pt) => pt.date === '2008-03-26');
    expect(firstVtPoint?.growth.VT).toBeCloseTo(100, 6);
  });

  it('returns unavailable when no data overlaps the regime', () => {
    const stag = STRESS_REGIME_PRESETS.find((p) => p.id === 'stagflation-1970s')!;
    const series = makeDailySeries('2020-01-01', '2022-01-01', () => ({ SPY: 100 }));
    const res = computeStressTestResult(series, ['SPY'], stag, 2.0);
    expect(res.availability).toBe('unavailable');
    expect(res.chartPoints).toEqual([]);
    expect(res.metricsByTicker).toEqual({});
  });
});
