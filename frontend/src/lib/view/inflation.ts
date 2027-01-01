import type { ChartPoint, CommonBacktestView, DcaSummary, SeriesEntry } from '../../types';
import {
  computeMetricsFromValues,
  computeMoneyWeightedMetricsFromDcaPoints,
} from './quantMetrics';

/**
 * Pure inflation-adjustment ("Real Dollars") utilities using cached FRED US CPI (`CPIAUCSL`).
 *
 * Formulas keep excess returns inflation-neutral by Fisher-deflating both portfolio values and
 * the daily risk-free hurdle rate so real Sharpe / UPI match nominal excess-return rankings
 * while real CAGR, real XIRR, real Max Drawdown, real Annual Returns, and real Final Value
 * reflect true purchasing power in start-date dollars.
 */

export type InflationMode = 'nominal' | 'real';
export type CpiLoadStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

/** `[YYYY-MM-DD, index_value]` CPI observation. */
export type CpiPoint = readonly [string, number];

export interface CpiApiResponse {
  series_id: string;
  points: CpiPoint[];
  last_date?: string;
  source: 'cache' | 'fred' | 'stale_cache' | 'unavailable';
}

const MS_PER_DAY = 86_400_000;

interface ParsedCpiObs {
  readonly day: number;
  readonly value: number;
}

function isoToEpochDay(isoDate: string): number | null {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return ms / MS_PER_DAY;
}

/**
 * Builds a daily linear interpolator over monthly CPI observations, clamped flat outside the
 * observed range so dates past the latest monthly BLS/FRED release never extrapolate.
 */
export function buildDailyCpiInterpolator(
  points: readonly CpiPoint[]
): ((isoDate: string) => number | null) | null {
  const obs: ParsedCpiObs[] = [];
  for (const [date, value] of points) {
    if (typeof date !== 'string' || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      continue;
    }
    const day = isoToEpochDay(date);
    if (day === null) continue;
    obs.push({ day, value });
  }
  if (obs.length === 0) return null;

  obs.sort((a, b) => a.day - b.day);
  const deduped: ParsedCpiObs[] = [];
  for (const item of obs) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.day === item.day) {
      deduped[deduped.length - 1] = item;
    } else {
      deduped.push(item);
    }
  }

  return (isoDate: string): number | null => {
    const target = isoToEpochDay(isoDate);
    if (target === null) return null;

    if (target <= deduped[0].day) return deduped[0].value;
    const last = deduped[deduped.length - 1];
    if (target >= last.day) return last.value;

    let lo = 0;
    let hi = deduped.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (deduped[mid].day <= target) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const left = deduped[lo];
    const right = deduped[hi];
    const span = right.day - left.day;
    if (span <= 0) return left.value;
    const t = (target - left.day) / span;
    return left.value + t * (right.value - left.value);
  };
}

/**
 * Computes cumulative inflation fraction between `startDate` and `endDate` (e.g. `0.25` for +25%).
 */
export function computeCumulativeInflation(
  cpiAt: (isoDate: string) => number | null,
  startDate: string,
  endDate: string
): number | null {
  const startCpi = cpiAt(startDate);
  const endCpi = cpiAt(endDate);
  if (
    startCpi === null ||
    endCpi === null ||
    !Number.isFinite(startCpi) ||
    !Number.isFinite(endCpi) ||
    startCpi <= 0
  ) {
    return null;
  }
  return endCpi / startCpi - 1;
}

export interface DeflateViewOptions {
  readonly isMoneyWeighted?: boolean;
}

/**
 * Converts a `CommonBacktestView` into constant start-date purchasing power ("Real Dollars").
 *
 * - Deflates every series point and DCA wealth value by `cpi(baseDate) / cpi(date)`.
 * - Deflates incremental DCA cashflows on the exact date each contribution/withdrawal occurred.
 * - Fisher-adjusts the daily risk-free hurdle rate so real Sharpe / UPI stay inflation-consistent.
 * - Recomputes every entry's metrics (`cagr`, `final_value`, `total_return`, `max_drawdown`,
 *   `sharpe_ratio`, `sortino_ratio`, `calmar_ratio`, `ulcer_index`, `ulcer_performance_index`,
 *   `mwrr`) and daily `benchmark_dds` underwater drawdowns from the real value curves.
 */
export function deflateCommonBacktestView(
  view: CommonBacktestView,
  cpiPoints: readonly CpiPoint[],
  options: DeflateViewOptions = {}
): CommonBacktestView {
  if (view.series.length === 0 || view.entries.length === 0) return view;
  const cpiAt = buildDailyCpiInterpolator(cpiPoints);
  if (!cpiAt) return view;

  const baseDate = view.start_date || view.series[0].date;
  const baseCpi = cpiAt(baseDate);
  if (baseCpi === null || !Number.isFinite(baseCpi) || baseCpi <= 0) return view;

  const deflatorFor = (date: string): number => {
    const cpi = cpiAt(date);
    if (cpi === null || !Number.isFinite(cpi) || cpi <= 0) return 1;
    return baseCpi / cpi;
  };

  // Precompute real daily deflators and real incremental cumulative `net_invested`
  // so every cashflow is deflated by the CPI level on the day it actually occurred.
  const deflators: number[] = view.series.map((pt) => deflatorFor(pt.date));
  const realNetInvestedByIndex: Array<number | undefined> = new Array(view.series.length).fill(
    undefined
  );
  let prevRawNet: number | undefined;
  let runningRealNet: number | undefined;
  let realTotalContributions = 0;
  let realTotalWithdrawals = 0;

  for (let i = 0; i < view.series.length; i++) {
    const rawNet = view.series[i].net_invested;
    if (typeof rawNet === 'number' && Number.isFinite(rawNet)) {
      if (prevRawNet === undefined || runningRealNet === undefined) {
        runningRealNet = rawNet * deflators[i];
      } else {
        const delta = rawNet - prevRawNet;
        const realDelta = delta * deflators[i];
        runningRealNet += realDelta;
        if (realDelta > 0) realTotalContributions += realDelta;
        else if (realDelta < 0) realTotalWithdrawals += Math.abs(realDelta);
      }
      prevRawNet = rawNet;
      realNetInvestedByIndex[i] = runningRealNet;
    }
  }

  const deflatedSeries: ChartPoint[] = view.series.map((pt, i) => {
    const d = deflators[i];
    const benchmarks: Record<string, number> = {};
    for (const [k, v] of Object.entries(pt.benchmarks)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        benchmarks[k] = v * d;
      }
    }

    let benchmarks_dca: Record<string, number> | undefined;
    if (pt.benchmarks_dca) {
      benchmarks_dca = {};
      for (const [k, v] of Object.entries(pt.benchmarks_dca)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          benchmarks_dca[k] = v * d;
        }
      }
    }

    const realNet = realNetInvestedByIndex[i];
    return {
      ...pt,
      benchmarks,
      benchmark_dds: { ...pt.benchmark_dds },
      ...(benchmarks_dca ? { benchmarks_dca } : {}),
      ...(realNet !== undefined ? { net_invested: realNet } : {}),
    };
  });

  const useMoneyWeighted = Boolean(options.isMoneyWeighted);
  const nextEntries: SeriesEntry[] = view.entries.map((entry) => {
    const dates: string[] = [];
    const realValues: number[] = [];
    const realRfPcts: Array<number | undefined> = [];
    const divYields: Array<number | undefined> = [];
    const realDcaValues: number[] = [];
    const realNetValues: Array<number | undefined> = [];
    const stepCpis: number[] = [];
    let allHaveDca = true;

    for (let i = 0; i < deflatedSeries.length; i++) {
      const pt = deflatedSeries[i];
      const val = pt.benchmarks[entry.ticker];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        const cpi = cpiAt(pt.date) ?? baseCpi;
        dates.push(pt.date);
        realValues.push(val);
        stepCpis.push(cpi);
        realRfPcts.push(pt.rf_pct);
        divYields.push(pt.benchmark_divs?.[entry.ticker]);

        const dcaVal = pt.benchmarks_dca?.[entry.ticker];
        if (typeof dcaVal === 'number' && Number.isFinite(dcaVal)) {
          realDcaValues.push(dcaVal);
          realNetValues.push(pt.net_invested);
        } else {
          allHaveDca = false;
        }
      }
    }

    if (dates.length < 2) return entry;

    // Fisher-deflate the daily nominal risk-free rate so excess return (r_real - rf_real)
    // does not double-subtract inflation.
    const fisherRfPcts: Array<number | undefined> = [];
    for (let i = 1; i < dates.length; i++) {
      const rawRf = realRfPcts[i - 1];
      const rfNomPct =
        typeof rawRf === 'number' && Number.isFinite(rawRf) ? rawRf : view.risk_free_rate_pct;
      const rfNomDaily = rfNomPct / 100 / 252;
      const piStep = stepCpis[i - 1] > 0 ? stepCpis[i] / stepCpis[i - 1] - 1 : 0;
      const rfRealDaily = (1 + rfNomDaily) / (1 + piStep) - 1;
      fisherRfPcts.push(rfRealDaily * 252 * 100);
    }

    const twrComputed = computeMetricsFromValues(
      dates,
      realValues,
      view.risk_free_rate_pct,
      fisherRfPcts,
      divYields
    );
    const mwComputed =
      allHaveDca && realDcaValues.length === dates.length
        ? computeMoneyWeightedMetricsFromDcaPoints(
            dates,
            realValues,
            realDcaValues,
            realNetValues,
            view.risk_free_rate_pct,
            fisherRfPcts,
            divYields
          )
        : null;

    const chosen = useMoneyWeighted && mwComputed ? mwComputed : twrComputed;
    if (!chosen) return entry;

    const ddByDate = new Map<string, number>();
    for (let i = 0; i < dates.length; i++) {
      ddByDate.set(dates[i], chosen.drawdowns[i]);
    }
    for (const pt of deflatedSeries) {
      const dd = ddByDate.get(pt.date);
      if (dd !== undefined) {
        pt.benchmark_dds[entry.ticker] = dd;
      }
    }

    const nextMetrics = {
      ...entry.metrics,
      ...chosen.metrics,
    };

    if (entry.kind === 'backtest') {
      const nextMwrr = mwComputed ? mwComputed.metrics.cagr : entry.mwrr;
      return {
        ...entry,
        metrics: nextMetrics,
        ...(nextMwrr !== undefined ? { mwrr: nextMwrr } : {}),
      };
    }
    return {
      ...entry,
      metrics: nextMetrics,
    };
  });

  let nextDcaSummary: DcaSummary | undefined = view.dca_summary;
  if (view.dca_summary && runningRealNet !== undefined) {
    const endDeflator = deflators[deflators.length - 1];
    const finalRealDca = view.dca_summary.ending_value * endDeflator;
    const totalRealGain = finalRealDca - runningRealNet;
    const benchmarkEndingValues: Record<string, number> = {};
    for (const [k, v] of Object.entries(view.dca_summary.benchmark_ending_values ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        benchmarkEndingValues[k] = v * endDeflator;
      }
    }
    const firstBacktestEntry = nextEntries.find((e) => e.kind === 'backtest');
    nextDcaSummary = {
      ...view.dca_summary,
      total_contributed: realTotalContributions,
      total_withdrawn: realTotalWithdrawals,
      net_invested: runningRealNet,
      ending_value: finalRealDca,
      dollar_gain: totalRealGain,
      benchmark_ending_values: benchmarkEndingValues,
      ...(view.dca_summary.money_weighted_metrics && firstBacktestEntry
        ? { money_weighted_metrics: firstBacktestEntry.metrics }
        : {}),
    };
  }

  return {
    ...view,
    entries: nextEntries,
    series: deflatedSeries,
    ...(nextDcaSummary ? { dca_summary: nextDcaSummary } : {}),
  };
}

let cachedCpiPromise: Promise<CpiApiResponse> | null = null;
let cachedCpiResult: CpiApiResponse | null = null;

/**
 * Fetches cached US CPI (`CPIAUCSL`) from `GET /api/cpi` once per browser session.
 * Never throws: returns an empty `{ source: 'unavailable', points: [] }` payload on network failure.
 */
export async function fetchCpiSeries(): Promise<CpiApiResponse> {
  if (cachedCpiResult && cachedCpiResult.points.length > 0) {
    return cachedCpiResult;
  }
  if (!cachedCpiPromise) {
    cachedCpiPromise = (async (): Promise<CpiApiResponse> => {
      try {
        const res = await fetch('/api/cpi', {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          return { series_id: 'CPIAUCSL', points: [], source: 'unavailable' };
        }
        const json = (await res.json()) as Partial<CpiApiResponse>;
        const points = Array.isArray(json.points)
          ? json.points.filter(
              (pt): pt is CpiPoint =>
                Array.isArray(pt) &&
                pt.length === 2 &&
                typeof pt[0] === 'string' &&
                typeof pt[1] === 'number' &&
                Number.isFinite(pt[1]) &&
                pt[1] > 0
            )
          : [];
        const payload: CpiApiResponse = {
          series_id: typeof json.series_id === 'string' ? json.series_id : 'CPIAUCSL',
          points,
          ...(typeof json.last_date === 'string' ? { last_date: json.last_date } : {}),
          source:
            json.source === 'cache' ||
            json.source === 'fred' ||
            json.source === 'stale_cache'
              ? json.source
              : 'unavailable',
        };
        if (payload.points.length > 0) {
          cachedCpiResult = payload;
        }
        return payload;
      } catch (err) {
        console.warn('Failed to fetch CPI series from /api/cpi.', err);
        return { series_id: 'CPIAUCSL', points: [], source: 'unavailable' };
      } finally {
        cachedCpiPromise = null;
      }
    })();
  }
  return cachedCpiPromise;
}

export function clearCpiSeriesCacheForTests(): void {
  cachedCpiPromise = null;
  cachedCpiResult = null;
}
