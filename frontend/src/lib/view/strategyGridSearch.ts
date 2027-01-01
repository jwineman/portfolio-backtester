import type {
  BacktestRequest,
  BacktestResponse,
  Portfolio,
  PriceFeedRule,
  RiskFreeRate,
  Strategy,
  TrendRebalanceFreq,
  VolTargetMode,
} from '../../types';
import { strategyKey } from '../strategyStore';

export type GridStrategyKind = 'trend_following' | 'volatility_targeting' | 'risk_parity';

export type GridMetricKey = 'sharpe_calmar' | 'sharpe' | 'cagr' | 'calmar' | 'max_drawdown';

export interface GridMetricOption {
  readonly key: GridMetricKey;
  readonly label: string;
  readonly higherBetter: boolean;
}

export const GRID_METRIC_OPTIONS: readonly GridMetricOption[] = [
  { key: 'sharpe_calmar', label: 'Sharpe × Calmar', higherBetter: true },
  { key: 'sharpe', label: 'Sharpe', higherBetter: true },
  { key: 'cagr', label: 'CAGR', higherBetter: true },
  { key: 'calmar', label: 'Calmar', higherBetter: true },
  { key: 'max_drawdown', label: 'Max DD', higherBetter: false },
];

export const GRID_STRATEGY_OPTIONS: ReadonlyArray<{
  readonly kind: GridStrategyKind;
  readonly label: string;
  readonly rowAxisLabel: string;
  readonly colAxisLabel: string;
}> = [
  {
    kind: 'trend_following',
    label: 'Trend Following',
    rowAxisLabel: 'Fast (d)',
    colAxisLabel: 'Slow (d)',
  },
  {
    kind: 'volatility_targeting',
    label: 'Volatility Targeting',
    rowAxisLabel: 'Target Vol',
    colAxisLabel: 'Lookback (d)',
  },
  {
    kind: 'risk_parity',
    label: 'Risk Parity',
    rowAxisLabel: 'Lookback (d)',
    colAxisLabel: 'Check Freq',
  },
];

export const TREND_FAST_AXIS: readonly number[] = [10, 21, 42, 63, 126];
export const TREND_SLOW_AXIS: readonly number[] = [63, 126, 189, 252, 378];

export const VOL_TARGET_AXIS: readonly number[] = [8, 10, 12, 15, 20];
export const VOL_LOOKBACK_AXIS: readonly number[] = [21, 42, 63, 126, 252];

export const RP_LOOKBACK_AXIS: readonly number[] = [21, 42, 63, 126, 252];
export const RP_FREQ_AXIS: readonly TrendRebalanceFreq[] = ['daily', 'weekly', 'monthly'];

function capitalize(val: string): string {
  return val.length > 0 ? `${val[0].toUpperCase()}${val.slice(1)}` : val;
}

export function getGridAxes(kind: GridStrategyKind): {
  rowAxisLabel: string;
  colAxisLabel: string;
  rowLabels: string[];
  colLabels: string[];
} {
  switch (kind) {
    case 'trend_following':
      return {
        rowAxisLabel: 'Fast (d)',
        colAxisLabel: 'Slow (d)',
        rowLabels: TREND_FAST_AXIS.map((d) => `${d}d`),
        colLabels: TREND_SLOW_AXIS.map((d) => `${d}d`),
      };
    case 'volatility_targeting':
      return {
        rowAxisLabel: 'Target Vol',
        colAxisLabel: 'Lookback (d)',
        rowLabels: VOL_TARGET_AXIS.map((v) => `${v}%`),
        colLabels: VOL_LOOKBACK_AXIS.map((d) => `${d}d`),
      };
    case 'risk_parity':
      return {
        rowAxisLabel: 'Lookback (d)',
        colAxisLabel: 'Check Freq',
        rowLabels: RP_LOOKBACK_AXIS.map((d) => `${d}d`),
        colLabels: RP_FREQ_AXIS.map(capitalize),
      };
  }
}

export function findActiveGridStrategy(
  portfolio: Portfolio | null | undefined,
  kind: GridStrategyKind
): Strategy | null {
  if (!portfolio) return null;
  const direct = (portfolio.strategies ?? []).find((s) => s.kind === kind);
  return direct ?? null;
}

export function detectDefaultGridStrategyKind(
  portfolio: Portfolio | null | undefined
): GridStrategyKind {
  if (!portfolio) return 'trend_following';
  const strategies = portfolio.strategies ?? [];
  if (strategies.some((s) => s.kind === 'trend_following')) return 'trend_following';
  if (strategies.some((s) => s.kind === 'volatility_targeting')) return 'volatility_targeting';
  if (strategies.some((s) => s.kind === 'risk_parity')) return 'risk_parity';
  return 'trend_following';
}

export function replaceGridStrategy(
  portfolio: Portfolio,
  kind: GridStrategyKind,
  replacement: Strategy
): Portfolio {
  const remaining = (portfolio.strategies ?? []).filter((s) => s.kind !== kind);
  return {
    name: portfolio.name,
    slices: portfolio.slices.map((s) => ({ ...s })),
    strategies: [...remaining, replacement],
  };
}

export interface GridSearchSpec {
  readonly rowIdx: number;
  readonly colIdx: number;
  readonly rowLabel: string;
  readonly colLabel: string;
  readonly cellKey: string;
  readonly strategy: Strategy;
  readonly request: BacktestRequest;
  readonly isActive: boolean;
}

export interface GridSearchParams {
  readonly portfolio: Portfolio;
  readonly initialCapital: number;
  readonly riskFreeRate: RiskFreeRate;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
}

export function buildGridSearchSpecs(
  params: GridSearchParams,
  kind: GridStrategyKind
): GridSearchSpec[] {
  const active = findActiveGridStrategy(params.portfolio, kind);
  const activeKey = active ? strategyKey(active) : null;
  const hasPriceFeeds = Boolean(
    params.priceFeedOverrides && Object.keys(params.priceFeedOverrides).length > 0
  );

  const makeSpec = (
    rowIdx: number,
    colIdx: number,
    rowLabel: string,
    colLabel: string,
    strategy: Strategy
  ): GridSearchSpec => {
    const cellKey = `${rowIdx}:${colIdx}`;
    return {
      rowIdx,
      colIdx,
      rowLabel,
      colLabel,
      cellKey,
      strategy,
      isActive: activeKey !== null && strategyKey(strategy) === activeKey,
      request: {
        portfolio: replaceGridStrategy(params.portfolio, kind, strategy),
        initial_capital: params.initialCapital,
        risk_free_rate: params.riskFreeRate,
        align_to_benchmarks: false,
        include_benchmarks: false,
        start_date: params.startDate || null,
        end_date: params.endDate || null,
        ...(hasPriceFeeds ? { price_feeds: { ...params.priceFeedOverrides } } : {}),
      },
    };
  };

  const specs: GridSearchSpec[] = [];

  if (kind === 'trend_following') {
    const checkFrequency: TrendRebalanceFreq =
      active?.kind === 'trend_following' ? active.check_frequency : 'weekly';
    const cashTicker = active?.kind === 'trend_following' ? (active.cash_ticker ?? null) : null;
    TREND_FAST_AXIS.forEach((fast, rowIdx) => {
      TREND_SLOW_AXIS.forEach((slow, colIdx) => {
        if (fast >= slow) return;
        const strat: Strategy = {
          kind: 'trend_following',
          name: `Trend ${fast}/${slow}d ${capitalize(checkFrequency)}`,
          fast_lookback_days: fast,
          slow_lookback_days: slow,
          check_frequency: checkFrequency,
          cash_ticker: cashTicker,
        };
        specs.push(makeSpec(rowIdx, colIdx, `${fast}d`, `${slow}d`, strat));
      });
    });
  } else if (kind === 'volatility_targeting') {
    const targetMode: VolTargetMode =
      active?.kind === 'volatility_targeting' ? active.target_mode : 'fixed';
    const checkFrequency: TrendRebalanceFreq =
      active?.kind === 'volatility_targeting' ? active.check_frequency : 'weekly';
    const modeSuffix = targetMode === 'breadth_scaled' ? ' Breadth' : '';
    VOL_TARGET_AXIS.forEach((targetVol, rowIdx) => {
      VOL_LOOKBACK_AXIS.forEach((lookback, colIdx) => {
        const strat: Strategy = {
          kind: 'volatility_targeting',
          name: `Vol Target ${targetVol}% ${lookback}d ${capitalize(checkFrequency)}${modeSuffix}`,
          target_vol_pct: targetVol,
          vol_lookback_days: lookback,
          target_mode: targetMode,
          check_frequency: checkFrequency,
        };
        specs.push(makeSpec(rowIdx, colIdx, `${targetVol}%`, `${lookback}d`, strat));
      });
    });
  } else {
    RP_LOOKBACK_AXIS.forEach((lookback, rowIdx) => {
      RP_FREQ_AXIS.forEach((freq, colIdx) => {
        const strat: Strategy = {
          kind: 'risk_parity',
          name: `Risk Parity ${lookback}d ${capitalize(freq)}`,
          vol_lookback_days: lookback,
          check_frequency: freq,
        };
        specs.push(makeSpec(rowIdx, colIdx, `${lookback}d`, capitalize(freq), strat));
      });
    });
  }

  return specs;
}

export interface GridSearchCellResult {
  readonly rowIdx: number;
  readonly colIdx: number;
  readonly rowLabel: string;
  readonly colLabel: string;
  readonly cellKey: string;
  readonly strategy: Strategy;
  readonly isActive: boolean;
  readonly cagr: number;
  readonly volatility: number;
  readonly maxDrawdown: number;
  readonly sharpe: number;
  readonly calmar: number;
  readonly sharpeCalmar: number;
  readonly rebalanceCount: number;
  readonly finalValue: number;
}

export function extractGridSearchCell(
  spec: GridSearchSpec,
  resp: BacktestResponse
): GridSearchCellResult {
  const m = resp.portfolio.metrics;
  const maxDdAbs = Math.abs(m.max_drawdown);
  const calmar =
    typeof m.calmar_ratio === 'number' && Number.isFinite(m.calmar_ratio)
      ? m.calmar_ratio
      : maxDdAbs > 1e-9
        ? m.cagr / maxDdAbs
        : 0;
  const sharpe = Number.isFinite(m.sharpe_ratio) ? m.sharpe_ratio : 0;
  const sharpeCalmar = sharpe > 0 && calmar > 0 ? sharpe * calmar : sharpe * Math.max(calmar, 0);

  return {
    rowIdx: spec.rowIdx,
    colIdx: spec.colIdx,
    rowLabel: spec.rowLabel,
    colLabel: spec.colLabel,
    cellKey: spec.cellKey,
    strategy: spec.strategy,
    isActive: spec.isActive,
    cagr: m.cagr,
    volatility: m.annualized_volatility,
    maxDrawdown: m.max_drawdown,
    sharpe,
    calmar,
    sharpeCalmar,
    rebalanceCount: resp.portfolio.rebalance_count,
    finalValue: m.final_value,
  };
}

export function gridMetricValue(cell: GridSearchCellResult, metric: GridMetricKey): number {
  switch (metric) {
    case 'sharpe_calmar':
      return cell.sharpeCalmar;
    case 'sharpe':
      return cell.sharpe;
    case 'cagr':
      return cell.cagr;
    case 'calmar':
      return cell.calmar;
    case 'max_drawdown':
      return Math.abs(cell.maxDrawdown);
  }
}

export function computeGridMetricBounds(
  cells: readonly GridSearchCellResult[],
  metric: GridMetricKey
): { min: number; max: number } | null {
  if (cells.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const cell of cells) {
    const v = gridMetricValue(cell, metric);
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max };
}

export function heatmapCellStyle(
  value: number,
  bounds: { min: number; max: number } | null,
  higherBetter: boolean
): { backgroundColor: string; color: string } {
  if (!bounds || !Number.isFinite(value)) {
    return { backgroundColor: 'rgba(30, 41, 59, 0.45)', color: '#94a3b8' };
  }
  const span = bounds.max - bounds.min;
  const rawT = span > 1e-9 ? (value - bounds.min) / span : 0.5;
  const score = Math.max(0, Math.min(1, higherBetter ? rawT : 1 - rawT));

  if (score >= 0.5) {
    const k = (score - 0.5) * 2;
    const alpha = (0.12 + k * 0.42).toFixed(3);
    return {
      backgroundColor: `rgba(16, 185, 129, ${alpha})`,
      color: score > 0.72 ? '#ecfdf5' : '#a7f3d0',
    };
  }
  const k = (0.5 - score) * 2;
  const alpha = (0.1 + k * 0.34).toFixed(3);
  return {
    backgroundColor: `rgba(244, 63, 94, ${alpha})`,
    color: score < 0.25 ? '#ffe4e6' : '#fecdd3',
  };
}
