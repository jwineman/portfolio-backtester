import { describe, expect, it } from 'vitest';
import type { ChartPoint, PerformanceMetrics, SeriesEntry } from '../../types';
import {
  computeCohortSwrPwr,
  computeRetirementStats,
  computeStartYearSensitivity,
  extractMonthlyReturns,
  resolveRetirementSeriesEntry,
  type MonthlyReturnPoint,
} from './retirementStats';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.08,
    annualized_volatility: 0.14,
    max_drawdown: -0.2,
    max_drawdown_peak_date: '2020-01-01',
    max_drawdown_trough_date: '2020-03-23',
    sharpe_ratio: 0.6,
    total_return: 1.0,
    final_value: 20000,
    best_day: 0.04,
    worst_day: -0.04,
  };
}

function makeConstantMonths(
  count: number,
  monthlyRet: number,
  startYear = 1990
): MonthlyReturnPoint[] {
  const out: MonthlyReturnPoint[] = [];
  for (let i = 0; i < count; i++) {
    const year = startYear + Math.floor(i / 12);
    const m = (i % 12) + 1;
    const mm = String(m).padStart(2, '0');
    out.push({
      month: `${year}-${mm}`,
      year,
      date: `${year}-${mm}-28`,
      ret: monthlyRet,
    });
  }
  return out;
}

function simulateBalance(
  returns: readonly MonthlyReturnPoint[],
  initialBalance: number,
  annualWithdrawalRate: number,
  annualContribution = 0,
  annualGrowthPct = 0
): number {
  let balance = initialBalance;
  for (let i = 0; i < returns.length; i++) {
    const yearIdx = Math.floor(i / 12);
    const scale = (1 + annualGrowthPct / 100) ** yearIdx;
    const wd = ((initialBalance * annualWithdrawalRate) / 12) * scale;
    const contrib = (annualContribution / 12) * scale;
    balance = balance * (1 + returns[i].ret) + contrib - wd;
    if (balance <= 0) {
      balance = 0;
      if (contrib <= 0) break;
    }
  }
  return balance;
}

describe('resolveRetirementSeriesEntry', () => {
  const entries: SeriesEntry[] = [
    {
      kind: 'benchmark',
      ticker: 'SPY',
      label: 'S&P 500',
      description: 'SPY',
      start_date: '2000-01-01',
      end_date: '2020-01-01',
      same_window: true,
      expense_ratio_pct: 0.09,
      metrics: makeMetrics(),
    },
    {
      kind: 'backtest',
      ticker: 'bt-1',
      label: 'Portfolio 1',
      description: 'Custom',
      start_date: '2000-01-01',
      end_date: '2020-01-01',
      same_window: true,
      expense_ratio_pct: 0.2,
      metrics: makeMetrics(),
      allocations: [],
      rebalance_count: 0,
      rebalance_events: [],
      color: '#10b981',
    },
  ];

  it('prefers selectedKey when visible, else first visible backtest, else first visible entry', () => {
    expect(resolveRetirementSeriesEntry(entries, {}, 'SPY')?.ticker).toBe('SPY');
    expect(resolveRetirementSeriesEntry(entries, { SPY: true }, 'SPY')?.ticker).toBe('bt-1');
    expect(resolveRetirementSeriesEntry(entries, {}, '')?.ticker).toBe('bt-1');
    expect(resolveRetirementSeriesEntry(entries, { 'bt-1': true }, '')?.ticker).toBe('SPY');
    expect(resolveRetirementSeriesEntry(entries, { SPY: true, 'bt-1': true }, 'bt-1')).toBeNull();
  });
});

describe('extractMonthlyReturns', () => {
  it('samples daily data to end-of-month using opening anchor when starting early in month', () => {
    const series: ChartPoint[] = [
      { date: '2020-01-02', benchmarks: { P: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-01-15', benchmarks: { P: 105 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-01-31', benchmarks: { P: 110 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-02-14', benchmarks: { P: 112 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-02-28', benchmarks: { P: 121 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-03-31', benchmarks: { P: Number.NaN }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-04-30', benchmarks: { P: 0 }, benchmark_dds: {}, rebalanced: false },
    ];

    const monthly = extractMonthlyReturns(series, 'P');
    expect(monthly).toHaveLength(2);
    expect(monthly[0]).toMatchObject({ month: '2020-01', year: 2020, date: '2020-01-31' });
    expect(monthly[0].ret).toBeCloseTo(0.1, 10);
    expect(monthly[1]).toMatchObject({ month: '2020-02', year: 2020, date: '2020-02-28' });
    expect(monthly[1].ret).toBeCloseTo(0.1, 10);
  });

  it('skips partial opening month when first observation is after day 5 or already month-end', () => {
    const midMonthStart: ChartPoint[] = [
      { date: '2020-01-15', benchmarks: { P: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-01-31', benchmarks: { P: 102 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-02-28', benchmarks: { P: 112.2 }, benchmark_dds: {}, rebalanced: false },
    ];
    const monthly = extractMonthlyReturns(midMonthStart, 'P');
    expect(monthly).toHaveLength(1);
    expect(monthly[0].month).toBe('2020-02');
    expect(monthly[0].ret).toBeCloseTo(0.1, 10);

    const pureMonthly: ChartPoint[] = [
      { date: '2020-01-31', benchmarks: { P: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-02-29', benchmarks: { P: 110 }, benchmark_dds: {}, rebalanced: false },
      { date: '2020-03-31', benchmarks: { P: 121 }, benchmark_dds: {}, rebalanced: false },
    ];
    expect(extractMonthlyReturns(pureMonthly, 'P')).toHaveLength(2);
  });
});

describe('computeCohortSwrPwr', () => {
  it('computes exact zero-return SWR = 1/H and PWR = 0', () => {
    const months = makeConstantMonths(480, 0);
    for (const years of [10, 20, 30, 40]) {
      const { swr, pwr } = computeCohortSwrPwr(months, 0, years * 12);
      expect(swr).toBeCloseTo(1 / years, 10);
      expect(pwr).toBeCloseTo(0, 10);
    }
  });

  it('matches forward simulation to machine precision for positive returns', () => {
    const months = makeConstantMonths(360, 0.005); // ~6.17% annualized
    const { swr, pwr } = computeCohortSwrPwr(months, 0, 360);

    expect(simulateBalance(months, 100_000, swr)).toBeCloseTo(0, 5);
    expect(simulateBalance(months, 100_000, pwr)).toBeCloseTo(100_000, 5);
    expect(swr).toBeGreaterThan(pwr);
    expect(pwr).toBeGreaterThan(0.05);
  });

  it('clamps PWR to 0 when cumulative return is negative and handles total loss', () => {
    const down = makeConstantMonths(120, -0.005);
    const resDown = computeCohortSwrPwr(down, 0, 120);
    expect(resDown.swr).toBeGreaterThan(0);
    expect(resDown.pwr).toBe(0);

    const crash = makeConstantMonths(12, 0.01);
    crash[5] = { ...crash[5], ret: -1.0 };
    const resCrash = computeCohortSwrPwr(crash, 0, 12);
    expect(resCrash.swr).toBe(0);
    expect(resCrash.pwr).toBe(0);
  });

  it('captures sequence-of-returns risk (front-loaded losses lower SWR)', () => {
    const goodFirst = [
      ...makeConstantMonths(60, 0.02, 2000),
      ...makeConstantMonths(60, -0.01, 2005),
    ];
    const badFirst = [
      ...makeConstantMonths(60, -0.01, 2000),
      ...makeConstantMonths(60, 0.02, 2005),
    ];

    const resGood = computeCohortSwrPwr(goodFirst, 0, 120);
    const resBad = computeCohortSwrPwr(badFirst, 0, 120);
    expect(resGood.swr).toBeGreaterThan(resBad.swr);
  });
});

describe('computeRetirementStats', () => {
  it('marks all horizons unavailable when history is shorter than 10 years', () => {
    const stats = computeRetirementStats(makeConstantMonths(60, 0.005));
    expect(stats.monthCount).toBe(60);
    expect(stats.badgeHorizon).toBeNull();
    expect(stats.badgeWorstSwr).toBeNull();
    expect(stats.horizons.every((h) => h.cohortCount === 0 && h.swr === null && h.pwr === null)).toBe(
      true
    );
  });

  it('picks longest available horizon below 30Y and 30Y when available', () => {
    const h25 = computeRetirementStats(makeConstantMonths(25 * 12, 0.005));
    expect(h25.defaultHorizon).toBe(20);
    expect(h25.badgeHorizon).toBe(20);
    expect(h25.horizons[0].cohortCount).toBe(15 * 12 + 1); // 10Y
    expect(h25.horizons[1].cohortCount).toBe(5 * 12 + 1); // 20Y
    expect(h25.horizons[2].cohortCount).toBe(0); // 30Y unavailable
    expect(h25.horizons[3].cohortCount).toBe(0); // 40Y unavailable

    const h35 = computeRetirementStats(makeConstantMonths(35 * 12, 0.005));
    expect(h35.defaultHorizon).toBe(30);
    expect(h35.badgeHorizon).toBe(30);
    expect(h35.horizons[2].cohortCount).toBe(5 * 12 + 1);
    expect(h35.horizons[3].cohortCount).toBe(0);
  });

  it('computes accurate survival and preservation rates at 3%, 4%, and 5%', () => {
    // 10Y zero return => SWR = 10%, PWR = 0%. All fixed rates survive, none preserve.
    const zeroStats = computeRetirementStats(makeConstantMonths(120, 0));
    const tenYear = zeroStats.horizons[0];
    expect(tenYear.fixedRates.map((r) => r.rate)).toEqual([0.03, 0.04, 0.05]);
    expect(tenYear.fixedRates.every((r) => r.survivalRate === 1)).toBe(true);
    expect(tenYear.fixedRates.every((r) => r.preservationRate === 0)).toBe(true);

    // Constant 0.35%/mo (~4.28%/yr): over 30Y, 3% preserves, 4% preserves, 5% survives? Let's verify against direct simulation.
    const months = makeConstantMonths(360, 0.0035);
    const stats = computeRetirementStats(months);
    const row30 = stats.horizons[2];
    for (const fr of row30.fixedRates) {
      const endBal = simulateBalance(months, 10000, fr.rate);
      expect(fr.survivalRate).toBe(endBal > 0 ? 1 : 0);
      expect(fr.preservationRate).toBe(endBal >= 10000 ? 1 : 0);
    }
  });
});

describe('computeStartYearSensitivity', () => {
  it('classifies preserved, survived, depleted, and partial cohorts accurately', () => {
    // 12 years of returns: first 10Y flat 0%, last 2Y +1%/mo
    const returns = [
      ...makeConstantMonths(120, 0, 2000),
      ...makeConstantMonths(24, 0.01, 2010),
    ];

    // 10Y horizon at 12% WD => depletes in ~8.3y (100 months) for year 2000
    const depletedRows = computeStartYearSensitivity(returns, {
      initialBalance: 10000,
      horizonYears: 10,
      withdrawalRate: 0.12,
    });
    const r2000 = depletedRows.find((r) => r.startYear === 2000)!;
    expect(r2000.isPartial).toBe(false);
    expect(r2000.status).toBe('depleted');
    expect(r2000.endingBalance).toBe(0);
    expect(r2000.cagr).toBeNull();
    expect(r2000.depletedAfterMonths).toBe(100);

    // Year 2005 is partial (7 years remaining < 10Y)
    const r2005 = depletedRows.find((r) => r.startYear === 2005)!;
    expect(r2005.isPartial).toBe(true);
    expect(r2005.years).toBe(7);
    expect(r2005.status).toBe('survived');
    expect(r2005.endingBalance).toBeGreaterThan(0);
    expect(r2005.endingBalance).toBeLessThan(10000);

    // Year 2010 has 2Y of +1%/mo = +26.97%, at 4% WD => preserved!
    const preservedRows = computeStartYearSensitivity(returns, {
      initialBalance: 10000,
      horizonYears: 10,
      withdrawalRate: 0.04,
    });
    const r2010 = preservedRows.find((r) => r.startYear === 2010)!;
    expect(r2010.isPartial).toBe(true);
    expect(r2010.status).toBe('preserved');
    expect(r2010.endingBalance).toBeGreaterThan(10000);
    expect(r2010.cagr).not.toBeNull();
  });

  it('supports optional annual contribution and annual cashflow growth step-up', () => {
    const returns = makeConstantMonths(120, 0.004, 2000);
    const rows = computeStartYearSensitivity(returns, {
      initialBalance: 10000,
      horizonYears: 10,
      withdrawalRate: 0.04,
      annualContribution: 1200,
      annualCashflowGrowthPct: 3,
    });
    const expected = simulateBalance(returns, 10000, 0.04, 1200, 3);
    expect(rows[0].endingBalance).toBeCloseTo(expected, 6);
    expect(rows[0].status).toBe('preserved');
  });
});
