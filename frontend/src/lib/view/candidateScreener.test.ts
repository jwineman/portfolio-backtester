import { describe, expect, it } from 'vitest';
import type { ChartPoint } from '../../types';
import {
  buildCandidateBacktestRequest,
  candidateCacheKey,
  computeCandidateMetrics,
  defaultSortDirection,
  sortCandidateResults,
  type CandidateSeriesPoint,
} from './candidateScreener';

function makeBaseSeries(
  dates: readonly string[],
  values: readonly number[],
  key = 'BASE',
  rfPcts?: readonly number[]
): ChartPoint[] {
  return dates.map((date, i) => ({
    date,
    benchmarks: { [key]: values[i] },
    benchmark_dds: {},
    rebalanced: false,
    ...(rfPcts ? { rf_pct: rfPcts[i] } : {}),
  }));
}

function makeValuesFromReturns(returns: readonly number[], start = 100): number[] {
  const values = [start];
  for (const r of returns) {
    values.push(values[values.length - 1] * (1 + r));
  }
  return values;
}

describe('candidateScreener', () => {
  it('returns null when fewer than 3 overlapping observations exist', () => {
    const base = makeBaseSeries(
      ['2024-01-01', '2024-01-02', '2024-01-03'],
      [100, 101, 102]
    );
    const cand: CandidateSeriesPoint[] = [
      { date: '2024-01-01', value: 100 },
      { date: '2024-01-02', value: 100.5 },
    ];
    expect(computeCandidateMetrics('CAND', base, 'BASE', cand, 0)).toBeNull();
  });

  it('computes exact regression stats for a clone of the base portfolio (fails strict hurdle)', () => {
    const dates = ['2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-08', '2024-01-09'];
    const baseReturns = [0.01, -0.005, 0.012, -0.003, 0.008];
    const values = makeValuesFromReturns(baseReturns);
    const base = makeBaseSeries(dates, values, 'P');
    const cand: CandidateSeriesPoint[] = dates.map((date, i) => ({ date, value: values[i] }));

    const result = computeCandidateMetrics('CLONE', base, 'P', cand, 0, {
      kind: 'fixed',
      rate_pct: 0,
    });
    expect(result).not.toBeNull();
    expect(result!.observations).toBe(5);
    expect(result!.correlation).toBeCloseTo(1, 10);
    expect(result!.beta).toBeCloseTo(1, 10);
    expect(result!.alpha).toBeCloseTo(0, 10);
    expect(result!.residualVolatility).toBeCloseTo(0, 10);
    expect(result!.appraisalRatio).toBeNull();
    expect(result!.candidateSharpe).toBeCloseTo(result!.baseSharpe, 10);
    expect(result!.marginalSharpeHurdle).toBeCloseTo(result!.baseSharpe, 10);
    expect(result!.passesHurdle).toBe(false);
  });

  it('computes exact alpha, beta, residual vol, appraisal ratio, and hurdle pass/fail', () => {
    const dates = [
      '2024-01-02',
      '2024-01-03',
      '2024-01-04',
      '2024-01-05',
      '2024-01-08',
      '2024-01-09',
      '2024-01-10',
    ];
    const baseR = [0.01, -0.02, 0.015, -0.005, 0.02, -0.01];
    // Candidate has positive orthogonal residual alpha + beta = 0.5
    const alphaDaily = 0.001;
    const betaTrue = 0.5;
    // Construct noise orthogonal to demeaned baseR with zero mean
    const noise = [0.004, 0.001, -0.003, 0.002, -0.004, 0.0];
    const candR = baseR.map((r, i) => alphaDaily + betaTrue * r + noise[i]);

    const baseVals = makeValuesFromReturns(baseR);
    const candVals = makeValuesFromReturns(candR);
    const base = makeBaseSeries(dates, baseVals, 'P');
    const cand: CandidateSeriesPoint[] = dates.map((date, i) => ({ date, value: candVals[i] }));

    const m = computeCandidateMetrics('DIV', base, 'P', cand, 0, {
      kind: 'fixed',
      rate_pct: 0,
    });
    expect(m).not.toBeNull();

    // Verify manually in test using the exact sample formulas
    const n = baseR.length;
    const meanB = baseR.reduce((a, b) => a + b, 0) / n;
    const meanC = candR.reduce((a, b) => a + b, 0) / n;
    const ssB = baseR.reduce((a, r) => a + (r - meanB) ** 2, 0);
    const ssC = candR.reduce((a, r) => a + (r - meanC) ** 2, 0);
    const sp = baseR.reduce((a, r, i) => a + (r - meanB) * (candR[i] - meanC), 0);
    const expectedCorr = sp / Math.sqrt(ssB * ssC);
    const expectedBeta = sp / ssB;
    const expectedDailyAlpha = meanC - expectedBeta * meanB;
    const expectedAlpha = expectedDailyAlpha * 252;
    const sse = baseR.reduce(
      (a, r, i) => a + (candR[i] - (expectedDailyAlpha + expectedBeta * r)) ** 2,
      0
    );
    const expectedResidVol = Math.sqrt(sse / (n - 2)) * Math.sqrt(252);
    const expectedAr = expectedAlpha / expectedResidVol;
    const expectedBaseSr = (meanB / Math.sqrt(ssB / (n - 1))) * Math.sqrt(252);
    const expectedCandSr = (meanC / Math.sqrt(ssC / (n - 1))) * Math.sqrt(252);
    const expectedHurdle = expectedCorr * expectedBaseSr;

    expect(m!.correlation).toBeCloseTo(expectedCorr, 10);
    expect(m!.beta).toBeCloseTo(expectedBeta, 10);
    expect(m!.alpha).toBeCloseTo(expectedAlpha, 10);
    expect(m!.residualVolatility).toBeCloseTo(expectedResidVol, 10);
    expect(m!.appraisalRatio).toBeCloseTo(expectedAr, 10);
    expect(m!.baseSharpe).toBeCloseTo(expectedBaseSr, 10);
    expect(m!.candidateSharpe).toBeCloseTo(expectedCandSr, 10);
    expect(m!.marginalSharpeHurdle).toBeCloseTo(expectedHurdle, 10);
    expect(m!.passesHurdle).toBe(true);
    // Classical identity: sign(AR) === sign(SR_i - rho * SR_P)
    expect(m!.appraisalRatio! > 0).toBe(m!.candidateSharpe > m!.marginalSharpeHurdle!);
  });

  it('aligns on overlapping dates only and identifies a negative-correlation hedge that passes', () => {
    const dates = ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-08'];
    const baseR = [0.02, -0.01, 0.015, -0.005, 0.01];
    const baseVals = makeValuesFromReturns(baseR);
    const base = makeBaseSeries(dates, baseVals, 'P');

    // Candidate starts on 2024-01-02 with slight negative correlation & positive mean
    const candDates = dates.slice(1);
    const candR = [0.006, -0.001, 0.005, 0.001];
    const candVals = makeValuesFromReturns(candR);
    const cand: CandidateSeriesPoint[] = candDates.map((date, i) => ({ date, value: candVals[i] }));

    const m = computeCandidateMetrics('HEDGE', base, 'P', cand, 0, {
      kind: 'fixed',
      rate_pct: 0,
    });
    expect(m).not.toBeNull();
    expect(m!.overlapStartDate).toBe('2024-01-02');
    expect(m!.overlapEndDate).toBe('2024-01-08');
    expect(m!.observations).toBe(4);
    expect(m!.correlation!).toBeLessThan(0);
    expect(m!.marginalSharpeHurdle!).toBeLessThan(0);
    expect(m!.passesHurdle).toBe(true);
  });

  it('uses historical daily rf_pct when riskFreeRate is historical', () => {
    const dates = ['2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-08'];
    const baseR = [0.01, -0.005, 0.012, -0.002];
    const candR = [0.003, 0.002, 0.001, 0.004];
    const baseVals = makeValuesFromReturns(baseR);
    const candVals = makeValuesFromReturns(candR);
    const base = makeBaseSeries(dates, baseVals, 'P', [5, 5, 5, 5, 5]);
    const cand: CandidateSeriesPoint[] = dates.map((date, i) => ({ date, value: candVals[i] }));

    const lowRf = computeCandidateMetrics('C', base, 'P', cand, 0, {
      kind: 'fixed',
      rate_pct: 0,
    });
    const histRf = computeCandidateMetrics('C', base, 'P', cand, 0, { kind: 'historical' });

    expect(lowRf).not.toBeNull();
    expect(histRf).not.toBeNull();
    expect(histRf!.candidateSharpe).toBeLessThan(lowRf!.candidateSharpe);
    expect(histRf!.baseSharpe).toBeLessThan(lowRf!.baseSharpe);
  });

  it('handles zero-variance candidate gracefully', () => {
    const dates = ['2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05'];
    const base = makeBaseSeries(dates, [100, 102, 99, 103], 'P');
    const cand: CandidateSeriesPoint[] = dates.map((date) => ({ date, value: 100 }));

    const m = computeCandidateMetrics('CASH', base, 'P', cand, 0, {
      kind: 'fixed',
      rate_pct: 0,
    });
    expect(m).not.toBeNull();
    expect(m!.correlation).toBeNull();
    expect(m!.beta).toBeCloseTo(0, 10);
    expect(m!.alpha).toBeCloseTo(0, 10);
    expect(m!.residualVolatility).toBeCloseTo(0, 10);
    expect(m!.appraisalRatio).toBeNull();
    expect(m!.marginalSharpeHurdle).toBeNull();
    expect(m!.passesHurdle).toBe(false);
  });

  it('builds backtest requests with include_benchmarks: false and sorted cache keys', () => {
    const pfA = {
      VTV: { kind: 'direct' as const },
      AVUV: { kind: 'proxy' as const, source_symbol: 'VBR' },
    };
    const pfB = {
      AVUV: { kind: 'proxy' as const, source_symbol: 'VBR' },
      VTV: { kind: 'direct' as const },
    };
    const rf = { kind: 'fixed' as const, rate_pct: 4.0 };

    const req = buildCandidateBacktestRequest('DBMF', '2020-01-01', '2024-12-31', rf, pfA);
    expect(req.include_benchmarks).toBe(false);
    expect(req.align_to_benchmarks).toBe(false);
    expect(req.start_date).toBe('2020-01-01');
    expect(req.end_date).toBe('2024-12-31');
    expect(req.risk_free_rate).toEqual(rf);
    expect(req.price_feeds).toEqual(pfA);
    expect(req.portfolio.slices).toEqual([{ kind: 'ticker', symbol: 'DBMF', weight: 100 }]);

    expect(candidateCacheKey('DBMF', '2020-01-01', '2024-12-31', rf, pfA)).toBe(
      candidateCacheKey('DBMF', '2020-01-01', '2024-12-31', rf, pfB)
    );
  });

  it('sorts candidates with null metrics pushed to the bottom', () => {
    const makeRow = (ticker: string, appraisalRatio: number | null, correlation: number | null) => ({
      ticker,
      metrics: {
        ticker,
        overlapStartDate: '2024-01-01',
        overlapEndDate: '2024-12-31',
        observations: 250,
        correlation,
        beta: 0.5,
        alpha: 0.02,
        residualVolatility: 0.1,
        appraisalRatio,
        candidateSharpe: 0.8,
        baseSharpe: 0.7,
        marginalSharpeHurdle: 0.35,
        marginalSharpeSpread: 0.45,
        passesHurdle: true,
      },
    });

    const rows = [
      makeRow('NULL1', null, null),
      makeRow('LOW', -0.2, 0.9),
      makeRow('HIGH', 0.8, 0.1),
      makeRow('MID', 0.3, -0.3),
    ];

    expect(defaultSortDirection('correlation')).toBe('asc');
    expect(defaultSortDirection('appraisalRatio')).toBe('desc');

    expect(sortCandidateResults(rows, 'appraisalRatio', 'desc').map((r) => r.ticker)).toEqual([
      'HIGH',
      'MID',
      'LOW',
      'NULL1',
    ]);
    expect(sortCandidateResults(rows, 'appraisalRatio', 'asc').map((r) => r.ticker)).toEqual([
      'LOW',
      'MID',
      'HIGH',
      'NULL1',
    ]);
    expect(sortCandidateResults(rows, 'correlation', 'asc').map((r) => r.ticker)).toEqual([
      'MID',
      'HIGH',
      'LOW',
      'NULL1',
    ]);
  });
});
