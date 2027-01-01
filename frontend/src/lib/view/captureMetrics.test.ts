import { describe, expect, it } from 'vitest';
import { computeCaptureAndExtremeMetrics, type CaptureSeriesPoint } from './captureMetrics';

function pt(date: string, benchmarks: Record<string, number>): CaptureSeriesPoint {
  return { date, benchmarks };
}

describe('computeCaptureAndExtremeMetrics', () => {
  it('computes exact compound upside and downside capture ratios relative to benchmark', () => {
    // 4 month-end transitions:
    // Feb: BENCH +10% (100 -> 110), PORT +12% (100 -> 112), DEF +6% (100 -> 106)
    // Mar: BENCH -10% (110 -> 99),  PORT -8%  (112 -> 103.04), DEF +2% (106 -> 108.12)
    // Apr: BENCH +5%  (99 -> 103.95), PORT +7% (103.04 -> 110.2528), DEF +3% (108.12 -> 111.3636)
    // May: BENCH -5%  (103.95 -> 98.7525), PORT -6% (110.2528 -> 103.637632), DEF -1% (111.3636 -> 110.249964)
    const series: CaptureSeriesPoint[] = [
      pt('2024-01-15', { BENCH: 95, PORT: 97, DEF: 99 }), // ignored intra-month
      pt('2024-01-31', { BENCH: 100, PORT: 100, DEF: 100 }),
      pt('2024-02-29', { BENCH: 110, PORT: 112, DEF: 106 }),
      pt('2024-03-29', { BENCH: 99, PORT: 103.04, DEF: 108.12 }),
      pt('2024-04-30', { BENCH: 103.95, PORT: 110.2528, DEF: 111.3636 }),
      pt('2024-05-31', { BENCH: 98.7525, PORT: 103.637632, DEF: 110.249964 }),
    ];

    const result = computeCaptureAndExtremeMetrics(series, ['BENCH', 'PORT', 'DEF'], 'BENCH');

    const bench = result.get('BENCH')!;
    expect(bench.upsideCapture).toBe(1.0);
    expect(bench.downsideCapture).toBe(1.0);
    expect(bench.upMonthCount).toBe(2);
    expect(bench.downMonthCount).toBe(2);
    expect(bench.monthCount).toBe(4);
    expect(bench.positiveMonthsPct).toBeCloseTo(0.5, 10);

    const expectedPortUp = ((1.12 * 1.07) ** 6 - 1) / ((1.1 * 1.05) ** 6 - 1);
    const expectedPortDown = ((0.92 * 0.94) ** 6 - 1) / ((0.9 * 0.95) ** 6 - 1);
    const port = result.get('PORT')!;
    expect(port.upsideCapture).toBeCloseTo(expectedPortUp, 10);
    expect(port.downsideCapture).toBeCloseTo(expectedPortDown, 10);
    expect(port.positiveMonthsPct).toBeCloseTo(0.5, 10);

    // Defensive sleeve gained in one down month and lost slightly in the other
    const expectedDefUp = ((1.06 * 1.03) ** 6 - 1) / ((1.1 * 1.05) ** 6 - 1);
    const expectedDefDown = ((1.02 * 0.99) ** 6 - 1) / ((0.9 * 0.95) ** 6 - 1);
    const def = result.get('DEF')!;
    expect(def.upsideCapture).toBeCloseTo(expectedDefUp, 10);
    expect(def.downsideCapture).toBeCloseTo(expectedDefDown, 10);
    expect(def.downsideCapture!).toBeLessThan(0); // negative downside capture when rising in down months
    expect(def.positiveMonthsPct).toBeCloseTo(0.75, 10);
  });

  it('returns null capture ratios when there are no up-months, no down-months, or no benchmark', () => {
    const allUpSeries: CaptureSeriesPoint[] = [
      pt('2024-01-31', { BENCH: 100, PORT: 100 }),
      pt('2024-02-29', { BENCH: 104, PORT: 105 }),
      pt('2024-03-29', { BENCH: 108.16, PORT: 111.3 }),
    ];

    const resUp = computeCaptureAndExtremeMetrics(allUpSeries, ['BENCH', 'PORT'], 'BENCH');
    expect(resUp.get('BENCH')!.upsideCapture).toBe(1.0);
    expect(resUp.get('BENCH')!.downsideCapture).toBeNull();
    expect(resUp.get('PORT')!.upsideCapture).toBeCloseTo(
      ((1.05 * 1.06) ** 6 - 1) / ((1.04 * 1.04) ** 6 - 1),
      10
    );
    expect(resUp.get('PORT')!.downsideCapture).toBeNull();
    expect(resUp.get('PORT')!.downMonthCount).toBe(0);

    const noBench = computeCaptureAndExtremeMetrics(allUpSeries, ['PORT'], null);
    expect(noBench.get('PORT')!.upsideCapture).toBeNull();
    expect(noBench.get('PORT')!.downsideCapture).toBeNull();
    expect(noBench.get('PORT')!.positiveMonthsPct).toBeCloseTo(1.0, 10);
  });

  it('skips flat benchmark months (r_b === 0) for capture ratios while counting them as non-positive in % Positive Months', () => {
    const series: CaptureSeriesPoint[] = [
      pt('2024-01-31', { BENCH: 100, PORT: 100 }),
      pt('2024-02-29', { BENCH: 100, PORT: 100 }), // 0% return -> neither up nor down, NOT positive
      pt('2024-03-29', { BENCH: 105, PORT: 110 }), // up month
    ];

    const result = computeCaptureAndExtremeMetrics(series, ['BENCH', 'PORT'], 'BENCH');
    expect(result.get('PORT')!.upMonthCount).toBe(1);
    expect(result.get('PORT')!.downMonthCount).toBe(0);
    expect(result.get('PORT')!.monthCount).toBe(2);
    expect(result.get('PORT')!.positiveMonthsPct).toBeCloseTo(0.5, 10);
    expect(result.get('PORT')!.upsideCapture).toBeCloseTo(
      (1.1 ** 12 - 1) / (1.05 ** 12 - 1),
      10
    );
    expect(result.get('PORT')!.downsideCapture).toBeNull();
  });

  it('computes best and worst calendar-year returns reusing computeCalendarYearReturns and excludes opening single-point stubs', () => {
    const series: CaptureSeriesPoint[] = [
      // Opening year 2021 has only one observation -> stub excluded as a bar, used as 2022 baseline
      pt('2021-12-31', { A: 100, B: 100 }),
      // 2022: A -20%, B -5%
      pt('2022-06-30', { A: 90, B: 98 }),
      pt('2022-12-30', { A: 80, B: 95 }),
      // 2023: A +50%, B +10%
      pt('2023-06-30', { A: 100, B: 100 }),
      pt('2023-12-29', { A: 120, B: 104.5 }),
      // 2024 partial YTD (ends before Dec 26): A +10%, B +20%
      pt('2024-03-29', { A: 126, B: 115 }),
      pt('2024-06-28', { A: 132, B: 125.4 }),
    ];

    const result = computeCaptureAndExtremeMetrics(series, ['A', 'B'], 'B');

    const a = result.get('A')!;
    expect(a.bestYear?.label).toBe('2023');
    expect(a.bestYear?.year).toBe('2023');
    expect(a.bestYear?.isPartial).toBe(false);
    expect(a.bestYear?.value).toBeCloseTo(0.5, 10);
    expect(a.worstYear?.label).toBe('2022');
    expect(a.worstYear?.year).toBe('2022');
    expect(a.worstYear?.isPartial).toBe(false);
    expect(a.worstYear?.value).toBeCloseTo(-0.2, 10);

    const b = result.get('B')!;
    expect(b.bestYear?.label).toBe('2024 YTD');
    expect(b.bestYear?.isPartial).toBe(true);
    expect(b.bestYear?.value).toBeCloseTo(0.2, 10);
    expect(b.worstYear?.label).toBe('2022');
    expect(b.worstYear?.value).toBeCloseTo(-0.05, 10);
  });

  it('handles shorter-window tickers and insufficient data cleanly', () => {
    const shortSeries: CaptureSeriesPoint[] = [pt('2024-01-31', { A: 100 })];
    const emptyRes = computeCaptureAndExtremeMetrics(shortSeries, ['A'], 'A');
    expect(emptyRes.get('A')).toEqual({
      upsideCapture: null,
      downsideCapture: null,
      bestYear: null,
      worstYear: null,
      positiveMonthsPct: null,
      monthCount: 0,
      upMonthCount: 0,
      downMonthCount: 0,
    });

    const staggeredSeries: CaptureSeriesPoint[] = [
      pt('2023-12-29', { BENCH: 100 }),
      pt('2024-01-31', { BENCH: 105, LATE: 100 }),
      pt('2024-02-29', { BENCH: 100, LATE: 102 }),
      pt('2024-03-29', { BENCH: 110, LATE: 107.1 }),
    ];

    const res = computeCaptureAndExtremeMetrics(staggeredSeries, ['BENCH', 'LATE'], 'BENCH');
    const late = res.get('LATE')!;
    expect(late.upMonthCount).toBe(1);
    expect(late.downMonthCount).toBe(1);
    expect(late.upsideCapture).toBeCloseTo(
      (1.05 ** 12 - 1) / (1.1 ** 12 - 1),
      10
    );
    expect(late.downsideCapture).toBeCloseTo(
      (1.02 ** 12 - 1) / ((100 / 105) ** 12 - 1),
      10
    );
    expect(late.positiveMonthsPct).toBeCloseTo(1.0, 10);
    expect(late.monthCount).toBe(2);
  });

  it('handles -100% monthly loss gracefully without NaN', () => {
    const wipeoutSeries: CaptureSeriesPoint[] = [
      pt('2024-01-31', { BENCH: 100, WIPE: 100 }),
      pt('2024-02-29', { BENCH: 90, WIPE: 0 }),
    ];

    const res = computeCaptureAndExtremeMetrics(wipeoutSeries, ['BENCH', 'WIPE'], 'BENCH');
    const expectedDown = -1 / (0.9 ** 12 - 1);
    expect(res.get('WIPE')!.downsideCapture).toBeCloseTo(expectedDown, 10);
    expect(res.get('WIPE')!.upsideCapture).toBeNull();
  });
});
