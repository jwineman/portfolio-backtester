import { describe, expect, it } from 'vitest';
import {
  createMulberry32,
  DEFAULT_MONTE_CARLO_SEED,
  extractMonthlyReturnsFromSeries,
  MIN_MONTHLY_RETURNS,
  nextMonteCarloSeed,
  runMonteCarloFromReturns,
  runMonteCarloSimulation,
} from './monteCarlo';
import type { SeriesPoint } from './returnsAnalysis';

function makeAlternatingMonthlyReturns(months: number): number[] {
  // Alternating bull/bear sequence with positive drift and clear volatility clustering
  const out: number[] = [];
  for (let i = 0; i < months; i += 1) {
    const cycle = i % 24;
    if (cycle < 6) {
      out.push(-0.025 + (i % 3) * 0.005); // drawdown cluster
    } else if (cycle < 18) {
      out.push(0.018 + (i % 4) * 0.004); // expansion cluster
    } else {
      out.push(0.004 - (i % 2) * 0.008); // choppy regime
    }
  }
  return out;
}

function makeMonthlySeries(monthlyReturns: readonly number[], ticker = 'bt-1'): SeriesPoint[] {
  const points: SeriesPoint[] = [];
  let value = 10000;
  let year = 2015;
  let month = 1;

  points.push({
    date: `${year}-${String(month).padStart(2, '0')}-28`,
    benchmarks: { [ticker]: value },
  });

  for (const r of monthlyReturns) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    value *= 1 + r;
    points.push({
      date: `${year}-${String(month).padStart(2, '0')}-28`,
      benchmarks: { [ticker]: value },
    });
  }
  return points;
}

describe('createMulberry32', () => {
  it('produces reproducible sequences in [0, 1) for the same seed', () => {
    const a = createMulberry32(12345);
    const b = createMulberry32(12345);
    const c = createMulberry32(54321);

    const seqA = Array.from({ length: 10 }, () => a());
    const seqB = Array.from({ length: 10 }, () => b());
    const seqC = Array.from({ length: 10 }, () => c());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('advances seeds deterministically with nextMonteCarloSeed', () => {
    const s1 = nextMonteCarloSeed(DEFAULT_MONTE_CARLO_SEED);
    const s2 = nextMonteCarloSeed(s1);
    expect(s1).not.toBe(DEFAULT_MONTE_CARLO_SEED);
    expect(s2).not.toBe(s1);
    expect(nextMonteCarloSeed(DEFAULT_MONTE_CARLO_SEED)).toBe(s1);
  });
});

describe('runMonteCarloFromReturns', () => {
  it('returns insufficient-history error when fewer than 12 monthly returns exist', () => {
    const result = runMonteCarloFromReturns(Array(MIN_MONTHLY_RETURNS - 1).fill(0.01), {
      method: 'block',
      runs: 250,
      horizonYears: 10,
      initialCapital: 10000,
      annualCashflow: 0,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('insufficient-history');
      expect(result.sourceMonths).toBe(MIN_MONTHLY_RETURNS - 1);
      expect(result.minRequiredMonths).toBe(MIN_MONTHLY_RETURNS);
    }
  });

  it('returns invalid-config error when initial capital is non-positive', () => {
    const result = runMonteCarloFromReturns(makeAlternatingMonthlyReturns(24), {
      method: 'iid',
      runs: 100,
      horizonYears: 10,
      initialCapital: 0,
      annualCashflow: 0,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('invalid-config');
    }
  });

  it('is 100% deterministic for the same seed and changes when seed changes', () => {
    const returns = makeAlternatingMonthlyReturns(60);
    const baseConfig = {
      method: 'block' as const,
      runs: 250,
      horizonYears: 20,
      initialCapital: 10000,
      annualCashflow: 0,
      seed: 42,
    };

    const r1 = runMonteCarloFromReturns(returns, baseConfig);
    const r2 = runMonteCarloFromReturns(returns, baseConfig);
    const r3 = runMonteCarloFromReturns(returns, { ...baseConfig, seed: 99 });

    expect(r1).toEqual(r2);
    expect(r1.ok && r3.ok).toBe(true);
    if (r1.ok && r3.ok) {
      expect(r1.summary.endingBalance.p50).not.toBe(r3.summary.endingBalance.p50);
    }
  });

  it('produces ordered percentile paths starting exactly at initialCapital', () => {
    const returns = makeAlternatingMonthlyReturns(48);
    const result = runMonteCarloFromReturns(returns, {
      method: 'iid',
      runs: 500,
      horizonYears: 10,
      initialCapital: 25000,
      annualCashflow: 0,
      seed: 7,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.yearPoints).toHaveLength(11);
    expect(result.yearPoints[0]).toEqual({
      year: 0,
      p10: 25000,
      p25: 25000,
      p50: 25000,
      p75: 25000,
      p90: 25000,
    });

    for (const pt of result.yearPoints) {
      expect(pt.p10).toBeLessThanOrEqual(pt.p25);
      expect(pt.p25).toBeLessThanOrEqual(pt.p50);
      expect(pt.p50).toBeLessThanOrEqual(pt.p75);
      expect(pt.p75).toBeLessThanOrEqual(pt.p90);
    }

    expect(result.summary.maxDrawdown.worst).toBeLessThanOrEqual(result.summary.maxDrawdown.p95Worst);
    expect(result.summary.maxDrawdown.p95Worst).toBeLessThanOrEqual(result.summary.maxDrawdown.p90Worst);
    expect(result.summary.maxDrawdown.p90Worst).toBeLessThanOrEqual(result.summary.maxDrawdown.median);
    expect(result.summary.maxDrawdown.median).toBeLessThanOrEqual(0);
  });

  it('produces zero volatility and exact compounding for constant monthly returns', () => {
    const monthlyRate = 0.01;
    const returns = Array(24).fill(monthlyRate);
    const result = runMonteCarloFromReturns(returns, {
      method: 'block',
      runs: 250,
      horizonYears: 10,
      initialCapital: 10000,
      annualCashflow: 0,
      seed: 1,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const expectedFinal = 10000 * Math.pow(1 + monthlyRate, 120);
    const expectedCagr = Math.pow(1 + monthlyRate, 12) - 1;

    expect(result.summary.endingBalance.p10).toBeCloseTo(expectedFinal, 4);
    expect(result.summary.endingBalance.p50).toBeCloseTo(expectedFinal, 4);
    expect(result.summary.endingBalance.p90).toBeCloseTo(expectedFinal, 4);
    expect(result.summary.cagr.p50).toBeCloseTo(expectedCagr, 6);
    expect(result.summary.maxDrawdown.worst).toBe(0);
    expect(result.summary.successRate).toBe(1);
    expect(result.summary.depletionRate).toBe(0);
  });

  it('handles unsustainable withdrawals by reporting depletion and 0% success rate', () => {
    const returns = Array(24).fill(0.002); // ~2.4% annual return
    const result = runMonteCarloFromReturns(returns, {
      method: 'iid',
      runs: 250,
      horizonYears: 10,
      initialCapital: 10000,
      annualCashflow: -2000, // 20%/yr withdrawal guarantees depletion
      seed: 11,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.summary.depletionRate).toBe(1);
    expect(result.summary.successRate).toBe(0);
    expect(result.summary.endingBalance.p50).toBe(0);
    expect(result.summary.maxDrawdown.median).toBe(-1);
    expect(result.summary.cagr.p50).toBe(-1);
  });

  it('separates block bootstrap from i.i.d. on autocorrelated return regimes', () => {
    const returns = makeAlternatingMonthlyReturns(72);
    const block = runMonteCarloFromReturns(returns, {
      method: 'block',
      runs: 500,
      horizonYears: 20,
      initialCapital: 10000,
      annualCashflow: 0,
      blockSizeMonths: 12,
      seed: 123,
    });
    const iid = runMonteCarloFromReturns(returns, {
      method: 'iid',
      runs: 500,
      horizonYears: 20,
      initialCapital: 10000,
      annualCashflow: 0,
      seed: 123,
    });

    expect(block.ok && iid.ok).toBe(true);
    if (!block.ok || !iid.ok) return;

    // With clustered 6-month drawdowns, block bootstrap produces distinct drawdown & ending distributions
    expect(block.summary.maxDrawdown.p90Worst).not.toBe(iid.summary.maxDrawdown.p90Worst);
    expect(block.summary.sorrQuartiles).toHaveLength(3);
    expect(block.summary.sorrQuartiles.map((q) => q.id)).toEqual(['worst', 'middle', 'best']);
    expect(
      block.summary.sorrQuartiles.reduce((sum, q) => sum + q.runCount, 0)
    ).toBe(500);
    expect(block.summary.sorrQuartiles[0].first5yCagrMedian).toBeLessThan(
      block.summary.sorrQuartiles[2].first5yCagrMedian
    );
  });

  it('respects custom targetBalance when computing success rate', () => {
    const returns = Array(24).fill(0.005); // ~6.17%/yr
    const result = runMonteCarloFromReturns(returns, {
      method: 'iid',
      runs: 250,
      horizonYears: 10,
      initialCapital: 10000,
      annualCashflow: 0,
      targetBalance: 50000, // unreachable with constant 0.5%/mo (~$18,194 final)
      seed: 5,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.summary.depletionRate).toBe(0);
    expect(result.summary.successRate).toBe(0);
    expect(result.summary.targetBalance).toBe(50000);
  });
});

describe('runMonteCarloSimulation', () => {
  it('extracts monthly returns from CommonBacktestView series and simulates accurately', () => {
    const monthlyReturns = makeAlternatingMonthlyReturns(36);
    const series = makeMonthlySeries(monthlyReturns, 'bt-1');

    const extracted = extractMonthlyReturnsFromSeries(series, 'bt-1');
    expect(extracted).toHaveLength(36);
    expect(extracted[0]).toBeCloseTo(monthlyReturns[0], 10);

    const outcome = runMonteCarloSimulation(series, 'bt-1', {
      method: 'block',
      runs: 250,
      horizonYears: 10,
      initialCapital: 10000,
      annualCashflow: 0,
      seed: 42,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.summary.sourceMonths).toBe(36);
    expect(outcome.yearPoints).toHaveLength(11);
  });
});
