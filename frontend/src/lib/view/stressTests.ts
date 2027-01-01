import type { ChartPoint } from '../../types';
import { calendarDaysBetween, computeMetricsFromValues } from './quantMetrics';

export interface StressRegimePreset {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly description: string;
}

/**
 * Curated historical market shocks and economic regimes for stress-testing portfolios
 * without manually dragging the date slider.
 */
export const STRESS_REGIME_PRESETS: readonly StressRegimePreset[] = [
  {
    id: 'stagflation-1970s',
    label: '1970s Stagflation',
    shortLabel: '1970s',
    startDate: '1973-01-02',
    endDate: '1974-12-31',
    description: 'Oil embargo, inflation spike, and severe equity bear market.',
  },
  {
    id: 'black-monday-1987',
    label: '1987 Black Monday',
    shortLabel: '1987',
    startDate: '1987-08-25',
    endDate: '1988-06-30',
    description: 'Sudden October crash and subsequent post-shock rebound.',
  },
  {
    id: 'dot-com-crash',
    label: 'Dot-Com Crash',
    shortLabel: 'Dot-Com',
    startDate: '2000-03-24',
    endDate: '2002-10-09',
    description: 'Multi-year unwind of the late-1990s technology bubble.',
  },
  {
    id: 'lost-decade',
    label: 'Lost Decade',
    shortLabel: '2000s',
    startDate: '2000-01-03',
    endDate: '2009-12-31',
    description: 'Twin bear markets resulting in a flat decade for U.S. large caps.',
  },
  {
    id: 'gfc-2008',
    label: '2008 GFC',
    shortLabel: '2008 GFC',
    startDate: '2007-10-09',
    endDate: '2009-03-09',
    description: 'Global Financial Crisis and systemic credit contraction.',
  },
  {
    id: 'q4-2018-selloff',
    label: '2018 Q4 Selloff',
    shortLabel: '2018 Q4',
    startDate: '2018-09-20',
    endDate: '2018-12-24',
    description: 'Fed tightening cycle and sharp year-end growth scare.',
  },
  {
    id: 'covid-2020',
    label: '2020 COVID Crash',
    shortLabel: '2020 COVID',
    startDate: '2020-02-19',
    endDate: '2020-03-23',
    description: 'Fastest bear market on record amid pandemic lockdowns.',
  },
  {
    id: 'rate-shock-2022',
    label: '2022 Rate & Inflation Shock',
    shortLabel: '2022 Rates',
    startDate: '2022-01-03',
    endDate: '2022-10-12',
    description: 'Rapid monetary tightening driving simultaneous stock and bond losses.',
  },
  {
    id: 'tariff-2025',
    label: '2025 Tariff / Growth Pullback',
    shortLabel: '2025 Tariff',
    startDate: '2025-02-18',
    endDate: '2025-04-08',
    description: 'Trade policy shock and sharp equity drawdown.',
  },
];

export type RegimeAvailability = 'full' | 'partial' | 'unavailable';

export interface RegimeAvailabilityInfo {
  readonly preset: StressRegimePreset;
  readonly availability: RegimeAvailability;
  readonly overlapStartDate: string | null;
  readonly overlapEndDate: string | null;
  readonly pointCount: number;
  readonly coverageRatio: number;
}

export interface StressTestSeriesMetrics {
  readonly ticker: string;
  readonly totalReturn: number;
  readonly maxDrawdown: number;
  readonly annualizedVolatility: number;
  readonly sharpeRatio: number;
  readonly cagr: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly partial: boolean;
  readonly pointCount: number;
}

export interface StressTestChartPoint {
  readonly date: string;
  readonly growth: Record<string, number>;
  readonly drawdowns: Record<string, number>;
}

export interface StressTestResult {
  readonly preset: StressRegimePreset;
  readonly availability: RegimeAvailability;
  readonly overlapStartDate: string | null;
  readonly overlapEndDate: string | null;
  readonly metricsByTicker: Record<string, StressTestSeriesMetrics>;
  readonly chartPoints: StressTestChartPoint[];
}

/** Allowed gap in calendar days at either end of a regime to absorb weekends/holidays. */
const BOUNDARY_TOLERANCE_DAYS = 10;

function isValidPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function classifyOverlap(
  preset: StressRegimePreset,
  overlapStartDate: string | null,
  overlapEndDate: string | null,
  pointCount: number
): { availability: RegimeAvailability; coverageRatio: number } {
  if (!overlapStartDate || !overlapEndDate || pointCount < 2) {
    return { availability: 'unavailable', coverageRatio: 0 };
  }
  const presetDays = Math.max(1, calendarDaysBetween(preset.startDate, preset.endDate));
  const overlapDays = Math.max(0, calendarDaysBetween(overlapStartDate, overlapEndDate));
  const coverageRatio = Math.min(1, overlapDays / presetDays);

  const startGap = Math.max(0, calendarDaysBetween(preset.startDate, overlapStartDate));
  const endGap = Math.max(0, calendarDaysBetween(overlapEndDate, preset.endDate));

  if (startGap <= BOUNDARY_TOLERANCE_DAYS && endGap <= BOUNDARY_TOLERANCE_DAYS) {
    return { availability: 'full', coverageRatio: 1 };
  }
  return { availability: 'partial', coverageRatio };
}

function hasAnyValidTicker(pt: ChartPoint, tickers: readonly string[]): boolean {
  if (tickers.length === 0) return true;
  for (const ticker of tickers) {
    if (isValidPositive(pt.benchmarks[ticker])) return true;
  }
  return false;
}

/**
 * Classifies whether each curated historical shock preset has full, partial, or no overlap
 * with the provided series across the specified tickers.
 */
export function evaluateStressRegimes(
  series: readonly ChartPoint[],
  tickers: readonly string[],
  presets: readonly StressRegimePreset[] = STRESS_REGIME_PRESETS
): RegimeAvailabilityInfo[] {
  return presets.map((preset) => {
    let overlapStartDate: string | null = null;
    let overlapEndDate: string | null = null;
    let pointCount = 0;

    for (const pt of series) {
      if (pt.date < preset.startDate) continue;
      if (pt.date > preset.endDate) break;
      if (!hasAnyValidTicker(pt, tickers)) continue;
      if (overlapStartDate === null) overlapStartDate = pt.date;
      overlapEndDate = pt.date;
      pointCount += 1;
    }

    const { availability, coverageRatio } = classifyOverlap(
      preset,
      overlapStartDate,
      overlapEndDate,
      pointCount
    );

    return {
      preset,
      availability,
      overlapStartDate,
      overlapEndDate,
      pointCount,
      coverageRatio,
    };
  });
}

const PREFERRED_DEFAULT_REGIME_IDS: readonly string[] = [
  'gfc-2008',
  'rate-shock-2022',
  'covid-2020',
  'dot-com-crash',
  'lost-decade',
];

/**
 * Chooses a sensible default regime id: prefers iconic full-coverage shocks when available,
 * then any other full-coverage regime, then the highest-coverage partial regime.
 */
export function selectDefaultStressRegimeId(
  availabilities: readonly RegimeAvailabilityInfo[]
): string | null {
  const fullById = new Map<string, RegimeAvailabilityInfo>();
  const partials: RegimeAvailabilityInfo[] = [];

  for (const info of availabilities) {
    if (info.availability === 'full') fullById.set(info.preset.id, info);
    else if (info.availability === 'partial') partials.push(info);
  }

  for (const preferredId of PREFERRED_DEFAULT_REGIME_IDS) {
    if (fullById.has(preferredId)) return preferredId;
  }

  const firstFull = availabilities.find((info) => info.availability === 'full');
  if (firstFull) return firstFull.preset.id;

  if (partials.length > 0) {
    return partials.reduce((best, cur) =>
      cur.coverageRatio > best.coverageRatio ? cur : best
    ).preset.id;
  }

  return null;
}

/**
 * Slices a backtest series to a single historical regime window, normalizes each ticker to
 * Growth of 100 at its first valid point inside the window, and computes regime-scoped
 * Total Return, Max Drawdown, Annualized Volatility, Sharpe Ratio, and drawdown paths.
 */
export function computeStressTestResult(
  series: readonly ChartPoint[],
  tickers: readonly string[],
  preset: StressRegimePreset,
  fallbackRiskFreeRatePct: number
): StressTestResult {
  const slice: ChartPoint[] = [];
  for (const pt of series) {
    if (pt.date < preset.startDate) continue;
    if (pt.date > preset.endDate) break;
    if (!hasAnyValidTicker(pt, tickers)) continue;
    slice.push(pt);
  }

  const overlapStartDate = slice.length > 0 ? slice[0].date : null;
  const overlapEndDate = slice.length > 0 ? slice[slice.length - 1].date : null;
  const { availability } = classifyOverlap(preset, overlapStartDate, overlapEndDate, slice.length);

  if (availability === 'unavailable' || tickers.length === 0) {
    return {
      preset,
      availability: 'unavailable',
      overlapStartDate,
      overlapEndDate,
      metricsByTicker: {},
      chartPoints: [],
    };
  }

  const metricsByTicker: Record<string, StressTestSeriesMetrics> = {};
  const chartPointByDate = new Map<string, StressTestChartPoint>();
  for (const pt of slice) {
    chartPointByDate.set(pt.date, {
      date: pt.date,
      growth: {},
      drawdowns: {},
    });
  }

  for (const ticker of tickers) {
    const dates: string[] = [];
    const values: number[] = [];
    const rfPcts: (number | undefined)[] = [];

    for (const pt of slice) {
      const val = pt.benchmarks[ticker];
      if (!isValidPositive(val)) continue;
      dates.push(pt.date);
      values.push(val);
      rfPcts.push(pt.rf_pct);
    }

    if (dates.length < 2) continue;

    const computed = computeMetricsFromValues(dates, values, fallbackRiskFreeRatePct, rfPcts);
    if (!computed) continue;

    const seriesStart = dates[0];
    const seriesEnd = dates[dates.length - 1];
    const startGap = Math.max(0, calendarDaysBetween(preset.startDate, seriesStart));
    const endGap = Math.max(0, calendarDaysBetween(seriesEnd, preset.endDate));
    const partial = startGap > BOUNDARY_TOLERANCE_DAYS || endGap > BOUNDARY_TOLERANCE_DAYS;

    metricsByTicker[ticker] = {
      ticker,
      totalReturn: computed.metrics.total_return,
      maxDrawdown: computed.metrics.max_drawdown,
      annualizedVolatility: computed.metrics.annualized_volatility,
      sharpeRatio: computed.metrics.sharpe_ratio,
      cagr: computed.metrics.cagr,
      startDate: seriesStart,
      endDate: seriesEnd,
      partial,
      pointCount: dates.length,
    };

    const baseVal = values[0];
    for (let i = 0; i < dates.length; i++) {
      const row = chartPointByDate.get(dates[i]);
      if (!row) continue;
      row.growth[ticker] = (values[i] / baseVal) * 100;
      row.drawdowns[ticker] = computed.drawdowns[i];
    }
  }

  const chartPoints = slice
    .map((pt) => chartPointByDate.get(pt.date)!)
    .filter(
      (row) => Object.keys(row.growth).length > 0 || Object.keys(row.drawdowns).length > 0
    );

  return {
    preset,
    availability,
    overlapStartDate,
    overlapEndDate,
    metricsByTicker,
    chartPoints,
  };
}
