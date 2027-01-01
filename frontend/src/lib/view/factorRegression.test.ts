import { describe, expect, it } from 'vitest';
import {
  computeFactorRegression,
  significanceBadge,
  twoSidedTTestPValue,
  type RegressionSeriesInput,
} from './factorRegression';

function makeDailyDates(count: number, startIso = '2023-01-02'): string[] {
  const dates: string[] = [];
  let ms = Date.parse(`${startIso}T00:00:00Z`);
  while (dates.length < count) {
    const d = new Date(ms);
    ms += 86_400_000;
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

function makeMonthlyDates(count: number, startYear = 2020): string[] {
  const dates: string[] = [];
  for (let i = 0; i < count; i++) {
    const year = startYear + Math.floor(i / 12);
    const month = (i % 12) + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    dates.push(`${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
  }
  return dates;
}

function seriesFromReturns(
  id: string,
  label: string,
  dates: readonly string[],
  returns: readonly number[],
  rfPct?: number
): RegressionSeriesInput {
  let val = 100;
  const points = [{ date: dates[0], value: val, ...(rfPct !== undefined ? { rf_pct: rfPct } : {}) }];
  for (let i = 0; i < returns.length; i++) {
    val *= 1 + returns[i];
    points.push({
      date: dates[i + 1],
      value: val,
      ...(rfPct !== undefined ? { rf_pct: rfPct } : {}),
    });
  }
  return { id, label, points };
}

describe('twoSidedTTestPValue & significanceBadge', () => {
  it('matches known Student t critical values', () => {
    // df = 10, t = 2.228 => two-sided p ≈ 0.05
    expect(twoSidedTTestPValue(2.228139, 10)).toBeCloseTo(0.05, 4);
    // df = 30, t = 2.042 => p ≈ 0.05
    expect(twoSidedTTestPValue(2.042272, 30)).toBeCloseTo(0.05, 4);
    // df = 20, t = 2.845 => p ≈ 0.01
    expect(twoSidedTTestPValue(2.84534, 20)).toBeCloseTo(0.01, 4);
    // df = 1, Cauchy: t = 1 => p = 0.5
    expect(twoSidedTTestPValue(1.0, 1)).toBeCloseTo(0.5, 6);
    // symmetry and zero
    expect(twoSidedTTestPValue(0, 15)).toBeCloseTo(1, 10);
    expect(twoSidedTTestPValue(-2.5, 12)).toBeCloseTo(twoSidedTTestPValue(2.5, 12)!, 10);
  });

  it('classifies significance thresholds', () => {
    expect(significanceBadge(0.002)).toBe('p < 0.01');
    expect(significanceBadge(0.03)).toBe('p < 0.05');
    expect(significanceBadge(0.08)).toBe('p < 0.10');
    expect(significanceBadge(0.25)).toBe('n.s.');
    expect(significanceBadge(null)).toBe('n.s.');
  });
});

describe('computeFactorRegression', () => {
  it('recovers exact alpha, betas, R², and zero residual vol for a noiseless 2-factor series', () => {
    const n = 48;
    const dates = makeMonthlyDates(n + 1, 2020);
    const f1: number[] = [];
    const f2: number[] = [];
    const y: number[] = [];
    const truePeriodAlpha = 0.005; // 6% annualized
    const trueB1 = 0.7;
    const trueB2 = -0.35;

    for (let i = 0; i < n; i++) {
      const r1 = 0.03 * Math.sin(i * 0.61) + 0.004;
      const r2 = 0.025 * Math.cos(i * 0.93) + 0.002;
      f1.push(r1);
      f2.push(r2);
      y.push(truePeriodAlpha + trueB1 * r1 + trueB2 * r2);
    }

    const res = computeFactorRegression(
      seriesFromReturns('P', 'Portfolio', dates, y),
      [
        seriesFromReturns('F1', 'Factor 1', dates, f1),
        seriesFromReturns('F2', 'Factor 2', dates, f2),
      ],
      { frequency: 'monthly', includeIntercept: true }
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.sampleCount).toBe(n);
    expect(res.data.degreesOfFreedom).toBe(n - 3);
    expect(res.data.startDate).toBe(dates[0]);
    expect(res.data.endDate).toBe(dates[dates.length - 1]);
    expect(res.data.alpha?.periodAlpha).toBeCloseTo(truePeriodAlpha, 10);
    expect(res.data.alpha?.annualizedAlpha).toBeCloseTo(truePeriodAlpha * 12, 9);
    expect(res.data.factors[0].beta).toBeCloseTo(trueB1, 10);
    expect(res.data.factors[1].beta).toBeCloseTo(trueB2, 10);
    expect(res.data.rSquared).toBeCloseTo(1, 10);
    expect(res.data.adjustedRSquared).toBeCloseTo(1, 10);
    expect(res.data.residualVolatility).toBeCloseTo(0, 10);
    expect(res.data.appraisalRatio).toBeNull();
    // Variance shares sum exactly to R².
    const sumShare =
      (res.data.factors[0].varianceShare ?? 0) + (res.data.factors[1].varianceShare ?? 0);
    expect(sumShare).toBeCloseTo(res.data.rSquared ?? 0, 10);
  });

  it('matches OLS estimates, std errors, t-stats, and appraisal ratio with noise', () => {
    const n = 120;
    const dates = makeDailyDates(n + 1);
    const x: number[] = [];
    const e: number[] = [];
    const y: number[] = [];
    const alphaDaily = 0.0004;
    const beta = 1.25;

    for (let i = 0; i < n; i++) {
      const rx = 0.012 * Math.sin(i * 0.37) + 0.0003 * Math.cos(i * 0.13);
      // Orthogonal-ish deterministic noise
      const re = 0.004 * Math.sin(i * 1.91 + 0.7);
      x.push(rx);
      e.push(re);
      y.push(alphaDaily + beta * rx + re);
    }

    const res = computeFactorRegression(
      seriesFromReturns('P', 'Port', dates, y),
      [seriesFromReturns('SPY', 'SPY', dates, x)],
      { frequency: 'daily', includeIntercept: true }
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.periodsPerYear).toBe(252);
    // Verify against exact closed-form simple linear OLS on the generated sample.
    const meanX = x.reduce((a, b) => a + b, 0) / n;
    const meanY = y.reduce((a, b) => a + b, 0) / n;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      sxx += (x[i] - meanX) ** 2;
      sxy += (x[i] - meanX) * (y[i] - meanY);
    }
    const exactBeta = sxy / sxx;
    const exactAlpha = meanY - exactBeta * meanX;
    let sse = 0;
    for (let i = 0; i < n; i++) {
      const r = y[i] - (exactAlpha + exactBeta * x[i]);
      sse += r * r;
    }
    const s2 = sse / (n - 2);
    const exactSeBeta = Math.sqrt(s2 / sxx);
    const exactSeAlpha = Math.sqrt(s2 * (1 / n + (meanX * meanX) / sxx));

    expect(res.data.factors[0].beta).toBeCloseTo(exactBeta, 10);
    expect(res.data.factors[0].stdError).toBeCloseTo(exactSeBeta, 10);
    expect(res.data.factors[0].tStat).toBeCloseTo(exactBeta / exactSeBeta, 10);
    expect(res.data.alpha?.periodAlpha).toBeCloseTo(exactAlpha, 10);
    expect(res.data.alpha?.annualizedAlpha).toBeCloseTo(exactAlpha * 252, 9);
    expect(res.data.alpha?.stdError).toBeCloseTo(exactSeAlpha, 10);
    expect(res.data.alpha?.tStat).toBeCloseTo(exactAlpha / exactSeAlpha, 10);
    expect(res.data.factors[0].beta).toBeCloseTo(beta, 2);
    expect(res.data.factors[0].significance).toBe('p < 0.01');
    expect(res.data.rSquared).toBeGreaterThan(0.8);
    expect(res.data.rSquared).toBeLessThan(1.0);
    expect(res.data.adjustedRSquared!).toBeLessThan(res.data.rSquared!);
    expect(res.data.residualVolatility).toBeCloseTo(Math.sqrt(s2 * 252), 10);
    expect(res.data.appraisalRatio).toBeCloseTo(
      res.data.alpha!.annualizedAlpha / res.data.residualVolatility,
      10
    );
    expect(res.data.points).toHaveLength(n);
    // Residuals match actual - fitted.
    for (const pt of res.data.points) {
      expect(pt.residual).toBeCloseTo(pt.actual - pt.fitted, 12);
    }
  });

  it('supports regression without intercept (alpha = null)', () => {
    const n = 24;
    const dates = makeMonthlyDates(n + 1, 2022);
    const f1 = Array.from({ length: n }, (_, i) => 0.02 * Math.sin(i * 0.7) + 0.005);
    const y = f1.map((r) => 1.5 * r);

    const res = computeFactorRegression(
      seriesFromReturns('P', 'Port', dates, y),
      [seriesFromReturns('M', 'Market', dates, f1)],
      { frequency: 'monthly', includeIntercept: false }
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.includeIntercept).toBe(false);
    expect(res.data.alpha).toBeNull();
    expect(res.data.appraisalRatio).toBeNull();
    expect(res.data.degreesOfFreedom).toBe(n - 1);
    expect(res.data.factors[0].beta).toBeCloseTo(1.5, 10);
    expect(res.data.factors[0].varianceShare).toBeNull();
  });

  it('computes excess-return Jensen alpha accurately when excessReturns is enabled', () => {
    // Portfolio = 50% SPY + 50% cash earning Rf (4% annual). True Jensen alpha = 0!
    const n = 36;
    const dates = makeMonthlyDates(n + 1, 2021);
    const rfPct = 4.0;
    const rfMonthly = rfPct / 100 / 12;
    const spy = Array.from({ length: n }, (_, i) => 0.04 * Math.sin(i * 0.53) + 0.008);
    const blended = spy.map((r) => 0.5 * r + 0.5 * rfMonthly);

    const excessRes = computeFactorRegression(
      seriesFromReturns('P', '50/50 Cash', dates, blended, rfPct),
      [seriesFromReturns('SPY', 'SPY', dates, spy, rfPct)],
      { frequency: 'monthly', includeIntercept: true, excessReturns: true }
    );
    expect(excessRes.ok).toBe(true);
    if (!excessRes.ok) return;
    expect(excessRes.data.factors[0].beta).toBeCloseTo(0.5, 10);
    expect(excessRes.data.alpha?.annualizedAlpha).toBeCloseTo(0, 10);
    expect(excessRes.data.avgRiskFreeRatePct).toBeCloseTo(4.0, 10);

    const rawRes = computeFactorRegression(
      seriesFromReturns('P', '50/50 Cash', dates, blended, rfPct),
      [seriesFromReturns('SPY', 'SPY', dates, spy, rfPct)],
      { frequency: 'monthly', includeIntercept: true, excessReturns: false }
    );
    expect(rawRes.ok).toBe(true);
    if (!rawRes.ok) return;
    // Raw intercept absorbs 0.5 * Rf = 2%/yr.
    expect(rawRes.data.alpha?.annualizedAlpha).toBeCloseTo(0.02, 10);
  });

  it('collapses overlapping daily dates to month-ends for monthly frequency', () => {
    const dates = makeDailyDates(130, '2023-01-02');
    const f = Array.from({ length: dates.length - 1 }, (_, i) => 0.01 * Math.sin(i * 0.3));
    const y = f.map((r) => 0.8 * r);

    const res = computeFactorRegression(
      seriesFromReturns('P', 'Port', dates, y),
      [seriesFromReturns('M', 'Market', dates, f)],
      { frequency: 'monthly', includeIntercept: true }
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // ~6 months of business days -> 5 monthly return periods
    // Daily beta=0.8 differs from compounded monthly beta only by tiny variance-drag convexity.
    expect(res.data.sampleCount).toBe(5);
    expect(res.data.factors[0].beta).toBeCloseTo(0.8, 3);
    expect(res.data.rSquared).toBeGreaterThan(0.999);
  });

  it('returns clean typed errors for empty factors, insufficient data, constant, and collinear factors', () => {
    const dates = makeMonthlyDates(10, 2023);
    const f1 = Array.from({ length: 9 }, (_, i) => 0.02 * Math.sin(i * 0.8));
    const f2 = Array.from({ length: 9 }, (_, i) => 0.02 * Math.cos(i * 1.1));
    const y = f1.map((r, i) => 0.5 * r + 0.3 * f2[i]);

    const noFactors = computeFactorRegression(seriesFromReturns('P', 'P', dates, y), [], {
      frequency: 'monthly',
    });
    expect(noFactors.ok).toBe(false);
    if (!noFactors.ok) expect(noFactors.error.code).toBe('no_factors');

    // Too few observations: 3 dates => 2 return periods <= 1 + 1
    const shortDates = makeMonthlyDates(3, 2023);
    const shortRes = computeFactorRegression(
      seriesFromReturns('P', 'P', shortDates, [0.01, -0.02]),
      [seriesFromReturns('F', 'F', shortDates, [0.02, -0.01])],
      { frequency: 'monthly' }
    );
    expect(shortRes.ok).toBe(false);
    if (!shortRes.ok) expect(shortRes.error.code).toBe('insufficient_data');

    // Constant factor
    const constRes = computeFactorRegression(
      seriesFromReturns('P', 'P', dates, y),
      [seriesFromReturns('C', 'Cash', dates, new Array(9).fill(0.002))],
      { frequency: 'monthly', includeIntercept: true }
    );
    expect(constRes.ok).toBe(false);
    if (!constRes.ok) expect(constRes.error.code).toBe('constant_factor');

    // Perfectly collinear factors (F3 = 2 * F1 - F2)
    const f3 = f1.map((r, i) => 2 * r - f2[i]);
    const collinearRes = computeFactorRegression(
      seriesFromReturns('P', 'P', dates, y),
      [
        seriesFromReturns('F1', 'F1', dates, f1),
        seriesFromReturns('F2', 'F2', dates, f2),
        seriesFromReturns('F3', 'F3', dates, f3),
      ],
      { frequency: 'monthly', includeIntercept: true }
    );
    expect(collinearRes.ok).toBe(false);
    if (!collinearRes.ok) expect(collinearRes.error.code).toBe('collinear');
  });
});
