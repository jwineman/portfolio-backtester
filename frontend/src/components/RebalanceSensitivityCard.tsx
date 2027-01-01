import { AlertCircle, ArrowUpDown, ChevronDown, ChevronUp, Play, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { runBacktest } from '../api';
import {
  backtestKey,
  type Backtest,
} from '../lib/portfolioStore';
import {
  compileBacktestToPortfolioSpec,
  formatBacktestLabel,
} from '../lib/strategyStore';
import {
  buildRebalanceSweepSpecs,
  defaultSortAscForSweepKey,
  extractRebalanceSweepRow,
  findBestSweepMetrics,
  REBALANCE_SWEEP_RULES,
  sortRebalanceSweepRows,
  type RebalanceSweepRow,
  type RebalanceSweepSortKey,
} from '../lib/view/rebalanceSensitivity';
import type { PriceFeedRule, RiskFreeRate } from '../types';
import { formatCurrency, formatPct, formatRatio } from '../utils';

export interface RebalanceSensitivityCardProps {
  backtests: readonly Backtest[];
  selectedKey: string | null;
  startDate: string | null;
  endDate: string | null;
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  initialCapital?: number;
  riskFreeRate?: RiskFreeRate;
  className?: string;
}

const MAX_CONCURRENCY = 2;

export function RebalanceSensitivityCard({
  backtests,
  selectedKey,
  startDate,
  endDate,
  priceFeedOverrides,
  initialCapital = 10000,
  riskFreeRate = { kind: 'historical' },
  className = '',
}: RebalanceSensitivityCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [running, setRunning] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(REBALANCE_SWEEP_RULES.length);
  const [rows, setRows] = useState<RebalanceSweepRow[]>([]);
  const [errors, setErrors] = useState<Array<{ label: string; message: string }>>([]);
  const [lastRunSig, setLastRunSig] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<RebalanceSweepSortKey | null>(null);
  const [sortAsc, setSortAsc] = useState(false);

  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, []);

  const activeBacktest = useMemo(
    () =>
      selectedKey
        ? (backtests.find((bt) => backtestKey(bt) === selectedKey) ?? null)
        : null,
    [backtests, selectedKey]
  );

  const activeLabel = useMemo(
    () => (activeBacktest ? formatBacktestLabel(activeBacktest) : null),
    [activeBacktest]
  );

  const resolvedCapital = activeBacktest?.initial_capital ?? initialCapital;
  const resolvedRiskFreeRate = activeBacktest?.risk_free_rate ?? riskFreeRate;
  const resolvedStartDate = startDate || activeBacktest?.start_date || null;
  const resolvedEndDate = endDate || activeBacktest?.end_date || null;

  const currentSig = useMemo(() => {
    if (!activeBacktest) return null;
    return JSON.stringify({
      key: backtestKey(activeBacktest),
      start: resolvedStartDate,
      end: resolvedEndDate,
      cap: resolvedCapital,
      rf: resolvedRiskFreeRate,
      pf: priceFeedOverrides ?? {},
    });
  }, [
    activeBacktest,
    resolvedStartDate,
    resolvedEndDate,
    resolvedCapital,
    resolvedRiskFreeRate,
    priceFeedOverrides,
  ]);

  const isStale = lastRunSig !== null && currentSig !== null && lastRunSig !== currentSig;

  const handleCancel = () => {
    requestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setRunning(false);
  };

  const handleRunSweep = async () => {
    if (!activeBacktest || !currentSig) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const reqId = ++requestIdRef.current;

    const specs = buildRebalanceSweepSpecs({
      portfolio: compileBacktestToPortfolioSpec(activeBacktest),
      initialCapital: resolvedCapital,
      riskFreeRate: resolvedRiskFreeRate,
      startDate: resolvedStartDate,
      endDate: resolvedEndDate,
      priceFeedOverrides,
    });

    setRunning(true);
    setCompletedCount(0);
    setTotalCount(specs.length);
    setErrors([]);
    setRows([]);
    setLastRunSig(currentSig);

    const collectedRows: RebalanceSweepRow[] = [];
    const collectedErrors: Array<{ label: string; message: string }> = [];

    try {
      for (let i = 0; i < specs.length; i += MAX_CONCURRENCY) {
        if (requestIdRef.current !== reqId) return;
        const batch = specs.slice(i, i + MAX_CONCURRENCY);
        const settled = await Promise.allSettled(
          batch.map(async (item) => {
            const resp = await runBacktest(item.request, controller.signal);
            return extractRebalanceSweepRow(item.rule, resp);
          })
        );

        if (requestIdRef.current !== reqId) return;

        for (let j = 0; j < settled.length; j += 1) {
          const outcome = settled[j];
          const item = batch[j];
          if (outcome.status === 'fulfilled') {
            collectedRows.push(outcome.value);
          } else {
            const msg =
              outcome.reason instanceof Error
                ? outcome.reason.message
                : 'Backtest failed unexpectedly';
            collectedErrors.push({ label: item.rule.label, message: msg });
          }
        }

        setCompletedCount(Math.min(i + batch.length, specs.length));
        setRows([...collectedRows]);
        if (collectedErrors.length > 0) {
          setErrors([...collectedErrors]);
        }
      }
    } finally {
      if (requestIdRef.current === reqId) {
        abortControllerRef.current = null;
        setRunning(false);
      }
    }
  };

  const hasTaxDrag = useMemo(
    () => rows.some((row) => row.taxDragPaid !== null),
    [rows]
  );

  const sortedRows = useMemo(
    () => sortRebalanceSweepRows(rows, sortKey, sortAsc),
    [rows, sortKey, sortAsc]
  );

  const best = useMemo(() => findBestSweepMetrics(rows), [rows]);

  const handleSort = (key: RebalanceSweepSortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(defaultSortAscForSweepKey(key));
    }
  };

  const renderSortHeader = (
    label: string,
    key: RebalanceSweepSortKey,
    align: 'left' | 'right' = 'right'
  ) => (
    <th
      className={`px-3 py-2 text-[10px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap ${
        align === 'right' ? 'text-right' : 'text-left'
      }`}
    >
      <button
        type="button"
        onClick={() => handleSort(key)}
        className="inline-flex items-center gap-1 transition hover:text-slate-100"
      >
        {label}
        <ArrowUpDown
          className={`h-3 w-3 ${sortKey === key ? 'text-emerald-400' : 'text-slate-600'}`}
        />
      </button>
    </th>
  );

  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="rebalance-sensitivity-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Rebalancing Sensitivity
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Compare calendar cadences and drift bands side-by-side
            {activeLabel ? ` · ${activeLabel}` : ''}
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1 text-xs font-medium text-slate-300">
          {expanded ? (
            <>
              Hide
              <ChevronUp className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              Show
              <ChevronDown className="h-3.5 w-3.5" />
            </>
          )}
        </span>
      </button>

      {expanded && (
        <div
          id="rebalance-sensitivity-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {!activeBacktest ? (
            <div className="flex h-[110px] items-center justify-center text-center text-xs text-slate-400">
              Select a portfolio backtest above to run a rebalancing sensitivity sweep.
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                  <span className="font-mono font-medium text-slate-200">{activeLabel}</span>
                  {(resolvedStartDate || resolvedEndDate) && (
                    <span className="rounded border border-slate-800 bg-slate-900/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                      {resolvedStartDate ?? 'Start'} → {resolvedEndDate ?? 'Latest'}
                    </span>
                  )}
                  <span className="text-slate-500">
                    {REBALANCE_SWEEP_RULES.length} rules
                  </span>
                  {isStale && !running && (
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                      Inputs changed — re-run to refresh
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {running && (
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700/80 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => void handleRunSweep()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    {running
                      ? `Running (${completedCount}/${totalCount})…`
                      : rows.length > 0
                        ? 'Re-run Sweep'
                        : 'Run Sweep'}
                  </button>
                </div>
              </div>

              {running && (
                <div className="mb-3 space-y-1.5">
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span>Evaluating rebalancing rules…</span>
                    <span className="tabular-nums">
                      {completedCount}/{totalCount} ({progressPct}%)
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Rebalancing sweep progress"
                    aria-valuemin={0}
                    aria-valuemax={totalCount}
                    aria-valuenow={completedCount}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800"
                  >
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-[width] duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              )}

              {errors.length > 0 && (
                <div className="mb-3 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <div className="space-y-0.5">
                    {errors.map((err) => (
                      <p key={err.label}>
                        <span className="font-semibold text-rose-100">{err.label}:</span>{' '}
                        {err.message}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {rows.length === 0 && !running && errors.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800/90 py-6 text-center text-xs text-slate-400">
                  Click <span className="font-semibold text-slate-200">Run Sweep</span> to test{' '}
                  {activeLabel} across Buy &amp; Hold, Monthly, Quarterly, Yearly, and Drift ±2%–±10%.
                </div>
              ) : rows.length > 0 ? (
                <div className="overflow-x-auto rounded-lg border border-slate-800/70">
                  <table
                    aria-label="Rebalancing sensitivity comparison"
                    className="w-full min-w-[680px] border-collapse text-left text-xs"
                  >
                    <thead className="bg-slate-950/90">
                      <tr className="border-b border-slate-800/80">
                        {renderSortHeader('Rule', 'label', 'left')}
                        {renderSortHeader('CAGR', 'cagr')}
                        {renderSortHeader('Ann. Vol', 'annualizedVolatility')}
                        {renderSortHeader('Max DD', 'maxDrawdown')}
                        {renderSortHeader('Sharpe', 'sharpeRatio')}
                        {renderSortHeader('Calmar', 'calmarRatio')}
                        {renderSortHeader('Rebalances', 'rebalanceCount')}
                        {hasTaxDrag && renderSortHeader('Est. Tax Drag', 'taxDragPaid')}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 font-mono">
                      {sortedRows.map((row) => {
                        const isBestCagr = Math.abs(row.cagr - best.maxCagr) < 1e-9;
                        const isBestVol =
                          Math.abs(row.annualizedVolatility - best.minVol) < 1e-9;
                        const isBestDd = Math.abs(row.maxDrawdown - best.bestMaxDd) < 1e-9;
                        const isBestSharpe =
                          Math.abs(row.sharpeRatio - best.maxSharpe) < 1e-9;
                        const isBestCalmar =
                          row.calmarRatio !== null &&
                          !Number.isNaN(best.maxCalmar) &&
                          Math.abs(row.calmarRatio - best.maxCalmar) < 1e-9;
                        const isBestRebalances =
                          row.rebalanceCount === best.minRebalances;
                        const isBestTaxDrag =
                          row.taxDragPaid !== null &&
                          !Number.isNaN(best.minTaxDrag) &&
                          Math.abs(row.taxDragPaid - best.minTaxDrag) < 1e-6;

                        return (
                          <tr
                            key={row.ruleId}
                            className="transition hover:bg-slate-800/35"
                          >
                            <td className="px-3 py-2 font-sans font-medium text-slate-100 whitespace-nowrap">
                              {row.label}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-2 text-right ${
                                isBestCagr
                                  ? 'font-semibold text-emerald-400'
                                  : row.cagr >= 0
                                    ? 'text-slate-200'
                                    : 'text-rose-400'
                              }`}
                            >
                              {formatPct(row.cagr, 2, true)}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-2 text-right ${
                                isBestVol
                                  ? 'font-semibold text-emerald-400'
                                  : 'text-slate-300'
                              }`}
                            >
                              {formatPct(row.annualizedVolatility, 2)}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-2 text-right ${
                                isBestDd
                                  ? 'font-semibold text-emerald-400'
                                  : 'text-rose-300'
                              }`}
                            >
                              {formatPct(row.maxDrawdown, 2)}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-2 text-right ${
                                isBestSharpe
                                  ? 'font-semibold text-emerald-400'
                                  : 'text-slate-200'
                              }`}
                            >
                              {formatRatio(row.sharpeRatio)}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-2 text-right ${
                                isBestCalmar
                                  ? 'font-semibold text-emerald-400'
                                  : 'text-slate-300'
                              }`}
                            >
                              {row.calmarRatio !== null ? formatRatio(row.calmarRatio) : '—'}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-2 text-right ${
                                isBestRebalances
                                  ? 'font-semibold text-emerald-400'
                                  : 'text-slate-300'
                              }`}
                            >
                              {row.rebalanceCount.toLocaleString('en-US')}
                            </td>
                            {hasTaxDrag && (
                              <td
                                className={`tabular-nums px-3 py-2 text-right ${
                                  isBestTaxDrag
                                    ? 'font-semibold text-emerald-400'
                                    : 'text-slate-300'
                                }`}
                              >
                                {row.taxDragPaid !== null
                                  ? formatCurrency(row.taxDragPaid, 0)
                                  : '—'}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}
