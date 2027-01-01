import { AlertCircle, BookmarkPlus, Check, ChevronDown, ChevronUp, Grid3X3, Play, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { runBacktest } from '../api';
import { backtestKey, type Backtest } from '../lib/portfolioStore';
import { compileBacktestToPortfolioSpec, formatBacktestLabel } from '../lib/strategyStore';
import {
  buildGridSearchSpecs,
  computeGridMetricBounds,
  detectDefaultGridStrategyKind,
  extractGridSearchCell,
  getGridAxes,
  GRID_METRIC_OPTIONS,
  GRID_STRATEGY_OPTIONS,
  gridMetricValue,
  heatmapCellStyle,
  type GridMetricKey,
  type GridSearchCellResult,
  type GridStrategyKind,
} from '../lib/view/strategyGridSearch';
import type { PriceFeedRule, RiskFreeRate, Strategy } from '../types';
import { formatCurrency, formatPct, formatRatio } from '../utils';

export interface StrategyGridSearchCardProps {
  backtests: readonly Backtest[];
  selectedKey: string | null;
  startDate: string | null;
  endDate: string | null;
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  initialCapital?: number;
  riskFreeRate?: RiskFreeRate;
  onSaveStrategy?: (strategy: Strategy) => void;
  defaultExpanded?: boolean;
  className?: string;
}

const MAX_CONCURRENCY = 2;

function formatCellShortValue(cell: GridSearchCellResult, metric: GridMetricKey): string {
  switch (metric) {
    case 'sharpe_calmar':
      return formatRatio(cell.sharpeCalmar);
    case 'sharpe':
      return formatRatio(cell.sharpe);
    case 'cagr':
      return formatPct(cell.cagr, 1);
    case 'calmar':
      return formatRatio(cell.calmar);
    case 'max_drawdown':
      return formatPct(cell.maxDrawdown, 1);
  }
}

export function StrategyGridSearchCard({
  backtests,
  selectedKey,
  startDate,
  endDate,
  priceFeedOverrides,
  initialCapital = 10000,
  riskFreeRate = { kind: 'historical' },
  onSaveStrategy,
  defaultExpanded = false,
  className = '',
}: StrategyGridSearchCardProps) {
  const activeBacktest = useMemo(
    () =>
      selectedKey ? (backtests.find((bt) => backtestKey(bt) === selectedKey) ?? null) : null,
    [backtests, selectedKey]
  );

  const activePortfolio = useMemo(
    () => (activeBacktest ? compileBacktestToPortfolioSpec(activeBacktest) : null),
    [activeBacktest]
  );

  const activeLabel = useMemo(
    () => (activeBacktest ? formatBacktestLabel(activeBacktest) : null),
    [activeBacktest]
  );

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [strategyKind, setStrategyKind] = useState<GridStrategyKind>(() =>
    detectDefaultGridStrategyKind(activePortfolio)
  );
  const [metricKey, setMetricKey] = useState<GridMetricKey>('sharpe_calmar');
  const [running, setRunning] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [cells, setCells] = useState<GridSearchCellResult[]>([]);
  const [errorCount, setErrorCount] = useState(0);
  const [selectedCellKey, setSelectedCellKey] = useState<string | null>(null);
  const [savedStrategyName, setSavedStrategyName] = useState<string | null>(null);
  const [lastRunSig, setLastRunSig] = useState<string | null>(null);

  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, []);

  const resolvedCapital = activeBacktest?.initial_capital ?? initialCapital;
  const resolvedRiskFreeRate = activeBacktest?.risk_free_rate ?? riskFreeRate;
  const resolvedStartDate = startDate || activeBacktest?.start_date || null;
  const resolvedEndDate = endDate || activeBacktest?.end_date || null;

  const currentSig = useMemo(() => {
    if (!activeBacktest) return null;
    return JSON.stringify({
      key: backtestKey(activeBacktest),
      kind: strategyKind,
      start: resolvedStartDate,
      end: resolvedEndDate,
      cap: resolvedCapital,
      rf: resolvedRiskFreeRate,
      pf: priceFeedOverrides ?? {},
    });
  }, [
    activeBacktest,
    strategyKind,
    resolvedStartDate,
    resolvedEndDate,
    resolvedCapital,
    resolvedRiskFreeRate,
    priceFeedOverrides,
  ]);

  const isStale = lastRunSig !== null && currentSig !== null && lastRunSig !== currentSig;

  const axes = useMemo(() => getGridAxes(strategyKind), [strategyKind]);
  const metricOption = useMemo(
    () => GRID_METRIC_OPTIONS.find((m) => m.key === metricKey) ?? GRID_METRIC_OPTIONS[0],
    [metricKey]
  );

  const cellMap = useMemo(() => new Map(cells.map((c) => [c.cellKey, c])), [cells]);
  const bounds = useMemo(() => computeGridMetricBounds(cells, metricKey), [cells, metricKey]);

  const inspectedCell = useMemo(() => {
    if (selectedCellKey && cellMap.has(selectedCellKey)) {
      return cellMap.get(selectedCellKey) ?? null;
    }
    if (cells.length === 0) return null;
    return cells.reduce((best, cur) => {
      const bestVal = gridMetricValue(best, metricKey);
      const curVal = gridMetricValue(cur, metricKey);
      return metricOption.higherBetter ? (curVal > bestVal ? cur : best) : curVal < bestVal ? cur : best;
    }, cells[0]);
  }, [selectedCellKey, cellMap, cells, metricKey, metricOption.higherBetter]);

  const handleCancel = () => {
    requestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setRunning(false);
  };

  const handleRunSweep = async () => {
    if (!activePortfolio || !currentSig) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const reqId = ++requestIdRef.current;

    const specs = buildGridSearchSpecs(
      {
        portfolio: activePortfolio,
        initialCapital: resolvedCapital,
        riskFreeRate: resolvedRiskFreeRate,
        startDate: resolvedStartDate,
        endDate: resolvedEndDate,
        priceFeedOverrides,
      },
      strategyKind
    );

    setRunning(true);
    setCompletedCount(0);
    setTotalCount(specs.length);
    setCells([]);
    setErrorCount(0);
    setSelectedCellKey(null);
    setSavedStrategyName(null);
    setLastRunSig(currentSig);

    const nextCells: GridSearchCellResult[] = [];
    let failed = 0;
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < specs.length) {
        const spec = specs[nextIdx++];
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;
        try {
          const resp = await runBacktest(spec.request, controller.signal);
          if (controller.signal.aborted || reqId !== requestIdRef.current) return;
          nextCells.push(extractGridSearchCell(spec, resp));
          setCells([...nextCells]);
        } catch (err) {
          if (controller.signal.aborted || reqId !== requestIdRef.current) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          failed += 1;
          setErrorCount(failed);
        } finally {
          if (!controller.signal.aborted && reqId === requestIdRef.current) {
            setCompletedCount((prev) => prev + 1);
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, specs.length) }, () => worker());
    await Promise.all(workers);

    if (reqId === requestIdRef.current && !controller.signal.aborted) {
      setRunning(false);
    }
  };

  const handleSaveInspected = () => {
    if (!inspectedCell || !onSaveStrategy) return;
    onSaveStrategy(inspectedCell.strategy);
    setSavedStrategyName(inspectedCell.strategy.name);
  };

  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="strategy-grid-search-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Grid3X3 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
              Strategy Grid Search
            </h3>
            {isStale && (
              <span className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                Stale
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            2D parameter sensitivity heatmap for Trend Following, Vol Targeting &amp; Risk Parity
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1 text-xs font-medium text-slate-300">
          {expanded ? (
            <>
              Hide
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </>
          ) : (
            <>
              Show
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </>
          )}
        </span>
      </button>

      {expanded && (
        <div
          id="strategy-grid-search-panel"
          className="space-y-3 border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {!activeBacktest ? (
            <p className="text-xs text-slate-400">
              Select a portfolio backtest above to run a parameter grid search.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Grid search strategy family"
                    className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-medium"
                  >
                    {GRID_STRATEGY_OPTIONS.map((opt) => (
                      <button
                        key={opt.kind}
                        type="button"
                        aria-pressed={strategyKind === opt.kind}
                        onClick={() => {
                          setStrategyKind(opt.kind);
                          setSavedStrategyName(null);
                        }}
                        disabled={running}
                        className={`rounded-md px-2.5 py-1 transition disabled:opacity-60 ${
                          strategyKind === opt.kind
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <span className="truncate rounded-md border border-slate-800 bg-slate-900/70 px-2 py-1 font-mono text-[10px] text-slate-400">
                    {activeLabel}
                  </span>
                </div>

                {running ? (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    Cancel ({completedCount}/{totalCount})
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRunSweep()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    Run Grid Search
                  </button>
                )}
              </div>

              {running && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="group"
                  aria-label="Grid search metric"
                  className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-medium"
                >
                  {GRID_METRIC_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={metricKey === opt.key}
                      onClick={() => setMetricKey(opt.key)}
                      className={`rounded-md px-2 py-1 transition ${
                        metricKey === opt.key
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-slate-500">
                  Tip: favor broad green plateaus over an isolated peak.
                </span>
              </div>

              {errorCount > 0 && (
                <p className="inline-flex items-center gap-1.5 text-[11px] text-amber-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {errorCount} parameter {errorCount === 1 ? 'run' : 'runs'} failed and were skipped.
                </p>
              )}

              {cells.length === 0 && !running ? (
                <p className="rounded-lg border border-dashed border-slate-800 px-4 py-6 text-center text-xs text-slate-500">
                  Click <span className="font-semibold text-slate-300">Run Grid Search</span> to
                  sweep {strategyKind === 'trend_following' ? '22' : strategyKind === 'volatility_targeting' ? '25' : '15'}{' '}
                  parameter combinations and visualize robust regions.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="overflow-x-auto rounded-lg border border-slate-800/80 bg-slate-950/50 p-2">
                    <table
                      aria-label="Strategy grid search heatmap"
                      className="w-full min-w-[440px] border-separate border-spacing-1 text-center font-mono text-[11px]"
                    >
                      <thead>
                        <tr>
                          <th className="px-2 py-1 text-left text-[10px] font-semibold tracking-wide text-slate-400">
                            {axes.rowAxisLabel} \ {axes.colAxisLabel}
                          </th>
                          {axes.colLabels.map((label) => (
                            <th
                              key={label}
                              className="px-2 py-1 text-[10px] font-semibold text-slate-300"
                            >
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {axes.rowLabels.map((rowLabel, rowIdx) => (
                          <tr key={rowLabel}>
                            <th className="px-2 py-1 text-left text-[10px] font-semibold text-slate-300">
                              {rowLabel}
                            </th>
                            {axes.colLabels.map((_colLabel, colIdx) => {
                              const key = `${rowIdx}:${colIdx}`;
                              const cell = cellMap.get(key);
                              if (!cell) {
                                return (
                                  <td
                                    key={key}
                                    className="rounded-md border border-dashed border-slate-800/80 bg-slate-900/20 px-2 py-2.5 text-slate-600"
                                  >
                                    —
                                  </td>
                                );
                              }
                              const style = heatmapCellStyle(
                                gridMetricValue(cell, metricKey),
                                bounds,
                                metricOption.higherBetter
                              );
                              const isSelected = inspectedCell?.cellKey === key;
                              return (
                                <td key={key} className="p-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedCellKey(key);
                                      setSavedStrategyName(null);
                                    }}
                                    title={`${cell.strategy.name} — ${metricOption.label}: ${formatCellShortValue(cell, metricKey)}`}
                                    style={style}
                                    className={`tabular-nums w-full rounded-md px-2 py-2.5 font-semibold transition hover:brightness-110 ${
                                      cell.isActive
                                        ? 'ring-2 ring-sky-400 ring-inset'
                                        : isSelected
                                          ? 'ring-2 ring-slate-100 ring-inset'
                                          : ''
                                    }`}
                                  >
                                    {formatCellShortValue(cell, metricKey)}
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {inspectedCell && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800/90 bg-slate-900/50 px-3 py-2.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-100">
                            {inspectedCell.strategy.name}
                          </span>
                          {inspectedCell.isActive && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-sky-300 uppercase">
                              Active
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-slate-300 tabular-nums">
                          <span>CAGR {formatPct(inspectedCell.cagr, 2)}</span>
                          <span>Vol {formatPct(inspectedCell.volatility, 2)}</span>
                          <span>Max DD {formatPct(inspectedCell.maxDrawdown, 2)}</span>
                          <span>Sharpe {formatRatio(inspectedCell.sharpe)}</span>
                          <span>Calmar {formatRatio(inspectedCell.calmar)}</span>
                          <span className="text-emerald-300">
                            Sh×Ca {formatRatio(inspectedCell.sharpeCalmar)}
                          </span>
                          <span>{inspectedCell.rebalanceCount} reb</span>
                          <span>{formatCurrency(inspectedCell.finalValue)}</span>
                        </div>
                      </div>

                      {onSaveStrategy && (
                        <button
                          type="button"
                          onClick={handleSaveInspected}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                        >
                          {savedStrategyName === inspectedCell.strategy.name ? (
                            <>
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Saved
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                              Save Strategy
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
