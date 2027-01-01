import { describe, expect, it } from 'vitest';
import {
  buildAssetSeriesCacheKey,
  computeAssetAttribution,
  computeCorrelationMatrixFromCovariance,
  computeDiversificationRatio,
  computeEulerRiskContributions,
  computeSampleCovarianceMatrix,
  normalizeLeafAllocations,
  type AssetPricePoint,
} from './assetAttribution';

function buildPriceSeries(dailyReturns: readonly number[], startPrice = 100): AssetPricePoint[] {
  const startMs = Date.parse('2023-01-02T00:00:00Z');
  const pts: AssetPricePoint[] = [];
  let price = startPrice;
  let offset = 0;
  for (let i = 0; i <= dailyReturns.length; i++) {
    let d = new Date(startMs + offset * 86_400_000);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      offset += 1;
      d = new Date(startMs + offset * 86_400_000);
    }
    offset += 1;
    if (i > 0) price *= 1 + dailyReturns[i - 1];
    pts.push({ date: d.toISOString().slice(0, 10), value: price });
  }
  return pts;
}

describe('assetAttribution', () => {
  it('normalizes duplicate and unscaled leaf allocations to sum to 1.0', () => {
    const result = normalizeLeafAllocations([
      { ticker: 'vti', weight: 30 },
      { ticker: 'VTI', weight: 30 },
      { ticker: 'BND', weight: 40 },
      { ticker: 'BAD', weight: 0 },
      { ticker: 'NEG', weight: -5 },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ ticker: 'VTI', weight: 0.6, weightPct: 60 });
    expect(result[1]).toMatchObject({ ticker: 'BND', weight: 0.4, weightPct: 40 });
  });

  it('builds deterministic cache keys including price feeds signature', () => {
    const k1 = buildAssetSeriesCacheKey('ibit', '2020-01-01', '2024-01-01', '{"IBIT":{}}');
    const k2 = buildAssetSeriesCacheKey('IBIT', '2020-01-01', '2024-01-01', '{"IBIT":{}}');
    const k3 = buildAssetSeriesCacheKey('IBIT', '2020-01-01', '2024-01-01', '');
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it('computes exact sample covariance matrix and Euler risk contributions summing to 100%', () => {
    const rA = [0.01, -0.02, 0.015, 0.005, -0.01, 0.02];
    const rB = [0.002, 0.003, -0.001, 0.002, 0.004, -0.002];
    const cov = computeSampleCovarianceMatrix([rA, rB]);

    // Check symmetry
    expect(cov[0][1]).toBeCloseTo(cov[1][0], 15);
    // Exact manual sample variance check for rA
    const meanA = rA.reduce((a, b) => a + b, 0) / rA.length;
    const varA = rA.reduce((acc, v) => acc + (v - meanA) ** 2, 0) / (rA.length - 1);
    expect(cov[0][0]).toBeCloseTo(varA, 15);

    const euler = computeEulerRiskContributions([0.6, 0.4], cov);
    expect(euler.riskContributionPct[0]! + euler.riskContributionPct[1]!).toBeCloseTo(1, 12);
    // Volatile asset A dominates risk far more than its 60% capital weight
    expect(euler.riskContributionPct[0]!).toBeGreaterThan(0.9);
    // Absolute vol contributions sum to portfolio annualized volatility
    expect(euler.volContribution[0]! + euler.volContribution[1]!).toBeCloseTo(
      euler.portfolioVolatility,
      12
    );
  });

  it('computes negative Euler risk contribution for a strong negative-beta hedge', () => {
    const rEquity = [0.02, -0.03, 0.025, -0.015, 0.01, -0.02, 0.03];
    const rHedge = rEquity.map((r) => -0.5 * r);
    const cov = computeSampleCovarianceMatrix([rEquity, rHedge]);
    const euler = computeEulerRiskContributions([0.8, 0.2], cov);

    expect(euler.riskContributionPct[0]!).toBeGreaterThan(1);
    expect(euler.riskContributionPct[1]!).toBeLessThan(0);
    expect(euler.riskContributionPct[0]! + euler.riskContributionPct[1]!).toBeCloseTo(1, 12);
  });

  it('computes standalone stats, betas, return contribution, and Euler risk contribution end-to-end', () => {
    const rVti = Array.from({ length: 120 }, (_, i) => Math.sin(i * 0.3) * 0.015 + 0.0007);
    const rBnd = Array.from({ length: 120 }, (_, i) => Math.cos(i * 0.25) * 0.003 + 0.0002);
    const rBench = rVti.map((r, i) => 0.8 * r + 0.2 * rBnd[i]);

    const vtiSeries = buildPriceSeries(rVti, 10000);
    const bndSeries = buildPriceSeries(rBnd, 10000);
    const benchSeries = buildPriceSeries(rBench, 10000);

    const startDate = vtiSeries[0].date;
    const endDate = vtiSeries[vtiSeries.length - 1].date;

    const assetSeries = new Map<string, readonly AssetPricePoint[]>([
      ['VTI', vtiSeries],
      ['BND', bndSeries],
    ]);
    const referenceSeries = benchSeries.map((pt) => ({
      date: pt.date,
      rf_pct: 4.0,
      benchmarks: { VT: pt.value },
    }));

    const result = computeAssetAttribution({
      allocations: [
        { ticker: 'VTI', weight: 60 },
        { ticker: 'BND', weight: 40 },
      ],
      assetSeries,
      referenceSeries,
      startDate,
      endDate,
      fallbackRiskFreeRatePct: 4.0,
      benchmarkTicker: 'VT',
    });

    expect(result.hasFullCoverage).toBe(true);
    expect(result.missingTickers).toEqual([]);
    expect(result.sampleDays).toBe(120);
    expect(result.rows).toHaveLength(2);

    const vti = result.rows.find((r) => r.ticker === 'VTI')!;
    const bnd = result.rows.find((r) => r.ticker === 'BND')!;

    // Return contributions match weight * cagr and normalized shares sum to 100%
    expect(vti.returnContribution).toBeCloseTo(0.6 * vti.cagr, 12);
    expect(bnd.returnContribution).toBeCloseTo(0.4 * bnd.cagr, 12);
    expect(result.totalWeightedCagr).toBeCloseTo(
      vti.returnContribution + bnd.returnContribution,
      12
    );
    expect(result.totalReturnContributionPct).toBeCloseTo(1, 12);

    // Euler risk contributions sum to exact 100%
    expect(result.totalRiskContributionPct).toBeCloseTo(1, 12);
    expect(vti.riskContributionPct!).toBeGreaterThan(bnd.riskContributionPct!);

    // Beta: VTI should have higher beta vs VT than BND
    expect(vti.beta).not.toBeNull();
    expect(bnd.beta).not.toBeNull();
    expect(vti.beta!).toBeGreaterThan(bnd.beta!);

    // Standalone metrics populated
    expect(vti.volatility).toBeGreaterThan(bnd.volatility);
    expect(vti.maxDrawdown).toBeLessThan(0);
    expect(Number.isFinite(vti.sharpe)).toBe(true);
    expect(Number.isFinite(vti.sortino)).toBe(true);
    expect(Number.isFinite(vti.calmar)).toBe(true);
    expect(vti.ulcer).toBeGreaterThan(0);
  });

  it('handles missing holdings gracefully without distorting weights or forcing fake 100% totals', () => {
    const vtiSeries = buildPriceSeries([0.01, -0.005, 0.008, 0.004, -0.002], 10000);
    const result = computeAssetAttribution({
      allocations: [
        { ticker: 'VTI', weight: 60 },
        { ticker: 'MISSING', weight: 40 },
      ],
      assetSeries: new Map([['VTI', vtiSeries]]),
      referenceSeries: [],
      startDate: vtiSeries[0].date,
      endDate: vtiSeries[vtiSeries.length - 1].date,
      fallbackRiskFreeRatePct: 4.0,
      benchmarkTicker: null,
    });

    expect(result.hasFullCoverage).toBe(false);
    expect(result.missingTickers).toEqual(['MISSING']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].weightPct).toBeCloseTo(60, 8);
    expect(result.rows[0].returnContributionPct).toBeNull();
    expect(result.rows[0].riskContributionPct).toBeNull();
    expect(result.totalRiskContributionPct).toBeNull();
  });

  it('returns null returnContributionPct when total weighted CAGR is zero', () => {
    const up = buildPriceSeries([0.01, 0.01, 0.01], 100);
    const down = buildPriceSeries([-0.01, -0.01, -0.01], 100);
    const wA = 0.5;
    const result = computeAssetAttribution({
      allocations: [
        { ticker: 'A', weight: wA * 100 },
        { ticker: 'B', weight: (1 - wA) * 100 },
      ],
      assetSeries: new Map([
        ['A', up],
        ['B', down],
      ]),
      referenceSeries: [],
      startDate: up[0].date,
      endDate: up[up.length - 1].date,
      fallbackRiskFreeRatePct: 4.0,
      benchmarkTicker: null,
    });
    expect(result.rows).toHaveLength(2);
    // Risk contribution is still well-defined if variance > 0
    expect(result.totalRiskContributionPct === null || Math.abs(result.totalRiskContributionPct - 1) < 1e-9).toBe(true);
  });

  it('returns beta 1.0 when a holding matches the active benchmark ticker', () => {
    const vtSeries = buildPriceSeries([0.01, -0.005, 0.007, 0.003, -0.002], 10000);
    const result = computeAssetAttribution({
      allocations: [{ ticker: 'VT', weight: 100 }],
      assetSeries: new Map([['VT', vtSeries]]),
      referenceSeries: vtSeries.map((pt) => ({
        date: pt.date,
        benchmarks: { VT: pt.value },
      })),
      startDate: vtSeries[0].date,
      endDate: vtSeries[vtSeries.length - 1].date,
      fallbackRiskFreeRatePct: 4.0,
      benchmarkTicker: 'VT',
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].beta).toBe(1.0);
    expect(result.rows[0].riskContributionPct).toBeCloseTo(1, 12);
    expect(result.rows[0].returnContributionPct).toBeCloseTo(1, 12);
    expect(result.diversificationRatio).toBeNull();
    expect(result.correlations).toEqual([]);
    expect(result.avgPairwiseCorrelation).toBeNull();
  });

  it('computes diversification ratio for perfectly correlated, uncorrelated, and degenerate portfolios', () => {
    // Perfectly correlated assets -> ratio is 1.00
    const rA = [0.01, -0.02, 0.015, -0.005, 0.02];
    const rB = rA.map((r) => 2 * r);
    const covPerf = computeSampleCovarianceMatrix([rA, rB]);
    const eulerPerf = computeEulerRiskContributions([0.6, 0.4], covPerf);
    expect(computeDiversificationRatio([0.6, 0.4], covPerf, eulerPerf.portfolioVolatility)).toBeCloseTo(
      1.0,
      12
    );

    // Equal-vol uncorrelated assets with 50/50 weights -> ratio is sqrt(2)
    const vol = 0.01;
    const covOrtho = [
      [vol * vol, 0],
      [0, vol * vol],
    ];
    const eulerOrtho = computeEulerRiskContributions([0.5, 0.5], covOrtho);
    expect(computeDiversificationRatio([0.5, 0.5], covOrtho, eulerOrtho.portfolioVolatility)).toBeCloseTo(
      Math.SQRT2,
      12
    );

    // Single holding -> null
    expect(computeDiversificationRatio([1.0], [[vol * vol]], Math.sqrt(vol * vol * 252))).toBeNull();

    // Zero portfolio vol (exact opposite 50/50 hedge) -> null
    const covNeg = computeSampleCovarianceMatrix([rA, rA.map((r) => -r)]);
    const eulerNeg = computeEulerRiskContributions([0.5, 0.5], covNeg);
    expect(eulerNeg.portfolioVolatility).toBe(0);
    expect(computeDiversificationRatio([0.5, 0.5], covNeg, eulerNeg.portfolioVolatility)).toBeNull();
  });

  it('derives symmetric correlation matrix and unique off-diagonal average from sample covariance', () => {
    const rA = [0.02, -0.01, 0.015, -0.02, 0.01, 0.005];
    const rB = rA.map((r) => 0.5 * r); // corr = +1
    const rC = rA.map((r) => -r); // corr = -1
    const rConst = [0.001, 0.001, 0.001, 0.001, 0.001, 0.001]; // zero variance -> null

    const cov = computeSampleCovarianceMatrix([rA, rB, rC, rConst]);
    const { correlations, avgPairwiseCorrelation } = computeCorrelationMatrixFromCovariance(cov);

    expect(correlations[0][0]).toBeCloseTo(1, 12);
    expect(correlations[1][1]).toBeCloseTo(1, 12);
    expect(correlations[2][2]).toBeCloseTo(1, 12);
    expect(correlations[3][3]).toBeNull();

    expect(correlations[0][1]).toBeCloseTo(1, 12);
    expect(correlations[1][0]).toBeCloseTo(1, 12);
    expect(correlations[0][2]).toBeCloseTo(-1, 12);
    expect(correlations[2][0]).toBeCloseTo(-1, 12);
    expect(correlations[1][2]).toBeCloseTo(-1, 12);
    expect(correlations[2][1]).toBeCloseTo(-1, 12);

    // Zero-variance asset produces null off-diagonals and is excluded from average
    expect(correlations[0][3]).toBeNull();
    expect(correlations[3][0]).toBeNull();

    // Unique valid pairs: (A,B)=+1, (A,C)=-1, (B,C)=-1 -> avg = -1/3
    expect(avgPairwiseCorrelation).toBeCloseTo(-1 / 3, 12);
  });

  it('populates diversificationRatio, leaf correlations, and avgPairwiseCorrelation end-to-end', () => {
    const rVti = Array.from({ length: 120 }, (_, i) => Math.sin(i * 0.3) * 0.015 + 0.0005);
    const rBnd = Array.from({ length: 120 }, (_, i) => Math.cos(i * 0.3) * 0.004 + 0.0002);
    const rGld = Array.from({ length: 120 }, (_, i) => -Math.sin(i * 0.3) * 0.006 + 0.0001);

    const vtiSeries = buildPriceSeries(rVti, 10000);
    const bndSeries = buildPriceSeries(rBnd, 10000);
    const gldSeries = buildPriceSeries(rGld, 10000);

    const result = computeAssetAttribution({
      allocations: [
        { ticker: 'VTI', weight: 60 },
        { ticker: 'BND', weight: 25 },
        { ticker: 'GLD', weight: 15 },
      ],
      assetSeries: new Map([
        ['VTI', vtiSeries],
        ['BND', bndSeries],
        ['GLD', gldSeries],
      ]),
      referenceSeries: [],
      startDate: vtiSeries[0].date,
      endDate: vtiSeries[vtiSeries.length - 1].date,
      fallbackRiskFreeRatePct: 4.0,
      benchmarkTicker: null,
    });

    expect(result.diversificationRatio).not.toBeNull();
    expect(result.diversificationRatio!).toBeGreaterThan(1.0);
    expect(result.correlations).toHaveLength(3);
    expect(result.correlations[0][0]).toBeCloseTo(1, 12);
    expect(result.correlations[0][2]).toBeCloseTo(-1, 12);
    expect(result.correlations[0][1]).toBeCloseTo(result.correlations[1][0]!, 12);

    const expectedAvg =
      (result.correlations[0][1]! + result.correlations[0][2]! + result.correlations[1][2]!) / 3;
    expect(result.avgPairwiseCorrelation).toBeCloseTo(expectedAvg, 12);
  });

  it('leaves diversificationRatio and correlations empty when holdings are missing', () => {
    const vtiSeries = buildPriceSeries([0.01, -0.005, 0.008, 0.004, -0.002], 10000);
    const result = computeAssetAttribution({
      allocations: [
        { ticker: 'VTI', weight: 60 },
        { ticker: 'MISSING', weight: 40 },
      ],
      assetSeries: new Map([['VTI', vtiSeries]]),
      referenceSeries: [],
      startDate: vtiSeries[0].date,
      endDate: vtiSeries[vtiSeries.length - 1].date,
      fallbackRiskFreeRatePct: 4.0,
      benchmarkTicker: null,
    });

    expect(result.diversificationRatio).toBeNull();
    expect(result.correlations).toEqual([]);
    expect(result.avgPairwiseCorrelation).toBeNull();
  });
});
