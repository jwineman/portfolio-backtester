import { ArrowUpDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  computeCaptureAndExtremeMetrics,
  type YearExtremum,
} from '../lib/view/captureMetrics';
import { computeSeriesBetas } from '../lib/view/quantMetrics';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { formatCurrency, formatPct, formatRatio, resolveEntryColors } from '../utils';

interface MetricsTableProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey: string;
  onSelect: (key: string) => void;
  benchmarkTicker?: string | null;
  isMoneyWeighted?: boolean;
  defaultView?: 'compact' | 'all';
  onOpenAllMetrics?: () => void;
  className?: string;
}

interface RowItem {
  key: string;
  label: string;
  subtitle: string;
  color: string;
  isPortfolio: boolean;
  sameWindow: boolean;
  windowLabel?: string;
  expense_ratio_pct: number | null;
  metrics: PerformanceMetrics;
  beta: number | null;
  upsideCapture: number | null;
  downsideCapture: number | null;
  bestYear: YearExtremum | null;
  worstYear: YearExtremum | null;
  positiveMonthsPct: number | null;
  mwrr: number | null;
}

type SortKey =
  | 'cagr'
  | 'mwrr'
  | 'dividend_yield'
  | 'annualized_volatility'
  | 'max_drawdown'
  | 'avg_drawdown'
  | 'longest_drawdown_days'
  | 'ulcer_index'
  | 'ulcer_performance_index'
  | 'sharpe_ratio'
  | 'sortino_ratio'
  | 'calmar_ratio'
  | 'beta'
  | 'upside_capture'
  | 'downside_capture'
  | 'best_year'
  | 'worst_year'
  | 'positive_months_pct'
  | 'total_return'
  | 'final_value'
  | 'expense_ratio_pct';

function formatDurationDays(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return '0d';
  if (days >= 365) return `${(days / 365.25).toFixed(1)}y`;
  return `${Math.round(days)}d`;
}

export function MetricsTable({
  data,
  hidden,
  selectedKey,
  onSelect,
  benchmarkTicker = null,
  isMoneyWeighted = false,
  defaultView = 'compact',
  onOpenAllMetrics,
  className = 'overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/75 shadow-xl shadow-black/30',
}: MetricsTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('sharpe_ratio');
  const [sortAsc, setSortAsc] = useState(false);
  const [showAll, setShowAll] = useState(defaultView === 'all');

  const effectiveBenchmarkTicker = useMemo(() => {
    if (benchmarkTicker && data.entries.some((e) => e.ticker === benchmarkTicker)) {
      return benchmarkTicker;
    }
    return data.entries.find((e) => e.kind === 'benchmark')?.ticker ?? null;
  }, [benchmarkTicker, data.entries]);

  const betaMap = useMemo(
    () =>
      computeSeriesBetas(
        data.series,
        data.entries.map((e) => e.ticker),
        effectiveBenchmarkTicker
      ),
    [data.series, data.entries, effectiveBenchmarkTicker]
  );

  const captureMap = useMemo(
    () =>
      computeCaptureAndExtremeMetrics(
        data.series,
        data.entries.map((e) => e.ticker),
        effectiveBenchmarkTicker
      ),
    [data.series, data.entries, effectiveBenchmarkTicker]
  );

  const baseRows: RowItem[] = useMemo(() => {
    const entryColors = resolveEntryColors(data.entries);
    return data.entries
      .map((entry) => {
        const capture = captureMap.get(entry.ticker);
        return {
          key: entry.ticker,
          label: entry.label,
          subtitle: entry.description,
          color: entryColors.get(entry.ticker) ?? '#94a3b8',
          isPortfolio: entry.kind === 'backtest',
          sameWindow: entry.same_window,
          windowLabel: !entry.same_window ? `${entry.start_date} → ${entry.end_date}` : undefined,
          expense_ratio_pct: entry.expense_ratio_pct,
          metrics: entry.metrics,
          beta: betaMap.get(entry.ticker) ?? null,
          upsideCapture: capture?.upsideCapture ?? null,
          downsideCapture: capture?.downsideCapture ?? null,
          bestYear: capture?.bestYear ?? null,
          worstYear: capture?.worstYear ?? null,
          positiveMonthsPct: capture?.positiveMonthsPct ?? null,
          mwrr:
            entry.kind === 'backtest' && typeof entry.mwrr === 'number' && Number.isFinite(entry.mwrr)
              ? entry.mwrr
              : null,
        };
      })
      .filter((r) => !hidden[r.key]);
  }, [data, hidden, betaMap, captureMap]);

  const hasMwrr = useMemo(() => baseRows.some((r) => r.mwrr !== null), [baseRows]);
  const hasBeta = useMemo(
    () => effectiveBenchmarkTicker !== null && baseRows.some((r) => r.beta !== null),
    [effectiveBenchmarkTicker, baseRows]
  );
  const hasCapture = useMemo(
    () =>
      effectiveBenchmarkTicker !== null &&
      baseRows.some((r) => r.upsideCapture !== null || r.downsideCapture !== null),
    [effectiveBenchmarkTicker, baseRows]
  );

  const rows = useMemo(() => {
    const sortNullable = (a: number | null, b: number | null) => {
      if (a == null && b == null) return 0;
      if (a == null) return 1;
      if (b == null) return -1;
      return sortAsc ? a - b : b - a;
    };
    return [...baseRows].sort((a, b) => {
      if (sortKey === 'expense_ratio_pct') {
        return sortNullable(a.expense_ratio_pct, b.expense_ratio_pct);
      }
      if (sortKey === 'beta') {
        return sortNullable(a.beta, b.beta);
      }
      if (sortKey === 'upside_capture') {
        return sortNullable(a.upsideCapture, b.upsideCapture);
      }
      if (sortKey === 'downside_capture') {
        return sortNullable(a.downsideCapture, b.downsideCapture);
      }
      if (sortKey === 'best_year') {
        return sortNullable(a.bestYear?.value ?? null, b.bestYear?.value ?? null);
      }
      if (sortKey === 'worst_year') {
        return sortNullable(a.worstYear?.value ?? null, b.worstYear?.value ?? null);
      }
      if (sortKey === 'positive_months_pct') {
        return sortNullable(a.positiveMonthsPct, b.positiveMonthsPct);
      }
      if (sortKey === 'mwrr') {
        return sortNullable(a.mwrr, b.mwrr);
      }
      const av = a.metrics[sortKey] ?? 0;
      const bv = b.metrics[sortKey] ?? 0;
      return sortAsc ? av - bv : bv - av;
    });
  }, [baseRows, sortKey, sortAsc]);

  // Identify best value in each metric column among visible rows
  const best = useMemo(() => {
    if (baseRows.length === 0) {
      return {
        maxCagr: NaN,
        maxMwrr: NaN,
        maxDividend: NaN,
        minVol: NaN,
        bestDd: NaN,
        bestAvgDd: NaN,
        minLongestDd: NaN,
        minUlcer: NaN,
        maxUpi: NaN,
        maxSharpe: NaN,
        maxSortino: NaN,
        maxCalmar: NaN,
        maxUpsideCapture: NaN,
        minDownsideCapture: NaN,
        maxBestYear: NaN,
        maxWorstYear: NaN,
        maxPositiveMonthsPct: NaN,
        maxTotal: NaN,
        minEr: NaN,
      };
    }
    const validNums = (vals: Array<number | null>) =>
      vals.filter((v): v is number => v !== null && Number.isFinite(v));
    const maxCagr = Math.max(...baseRows.map((r) => r.metrics.cagr));
    const validMwrrs = validNums(baseRows.map((r) => r.mwrr));
    const maxMwrr = validMwrrs.length > 0 ? Math.max(...validMwrrs) : NaN;
    const maxDividend = Math.max(...baseRows.map((r) => r.metrics.dividend_yield ?? 0));
    const minVol = Math.min(...baseRows.map((r) => r.metrics.annualized_volatility));
    const bestDd = Math.max(...baseRows.map((r) => r.metrics.max_drawdown)); // closest to 0
    const bestAvgDd = Math.max(...baseRows.map((r) => r.metrics.avg_drawdown ?? 0));
    const minLongestDd = Math.min(...baseRows.map((r) => r.metrics.longest_drawdown_days ?? 0));
    const minUlcer = Math.min(...baseRows.map((r) => r.metrics.ulcer_index ?? 0));
    const maxUpi = Math.max(...baseRows.map((r) => r.metrics.ulcer_performance_index ?? 0));
    const maxSharpe = Math.max(...baseRows.map((r) => r.metrics.sharpe_ratio));
    const maxSortino = Math.max(...baseRows.map((r) => r.metrics.sortino_ratio ?? 0));
    const maxCalmar = Math.max(...baseRows.map((r) => r.metrics.calmar_ratio ?? 0));
    const validUpside = validNums(baseRows.map((r) => r.upsideCapture));
    const maxUpsideCapture = validUpside.length > 0 ? Math.max(...validUpside) : NaN;
    const validDownside = validNums(baseRows.map((r) => r.downsideCapture));
    const minDownsideCapture = validDownside.length > 0 ? Math.min(...validDownside) : NaN;
    const validBestYear = validNums(baseRows.map((r) => r.bestYear?.value ?? null));
    const maxBestYear = validBestYear.length > 0 ? Math.max(...validBestYear) : NaN;
    const validWorstYear = validNums(baseRows.map((r) => r.worstYear?.value ?? null));
    const maxWorstYear = validWorstYear.length > 0 ? Math.max(...validWorstYear) : NaN;
    const validPosMonths = validNums(baseRows.map((r) => r.positiveMonthsPct));
    const maxPositiveMonthsPct = validPosMonths.length > 0 ? Math.max(...validPosMonths) : NaN;
    const maxTotal = Math.max(...baseRows.map((r) => r.metrics.total_return));
    const validErs = validNums(baseRows.map((r) => r.expense_ratio_pct));
    const minEr = validErs.length > 0 ? Math.min(...validErs) : NaN;
    return {
      maxCagr,
      maxMwrr,
      maxDividend,
      minVol,
      bestDd,
      bestAvgDd,
      minLongestDd,
      minUlcer,
      maxUpi,
      maxSharpe,
      maxSortino,
      maxCalmar,
      maxUpsideCapture,
      minDownsideCapture,
      maxBestYear,
      maxWorstYear,
      maxPositiveMonthsPct,
      maxTotal,
      minEr,
    };
  }, [baseRows]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      // Lower volatility, expense ratio, ulcer index, longest drawdown, and downside capture are better by default
      setSortAsc(
        key === 'annualized_volatility' ||
          key === 'expense_ratio_pct' ||
          key === 'ulcer_index' ||
          key === 'longest_drawdown_days' ||
          key === 'downside_capture'
      );
    }
  };

  const renderHeader = (label: string, key: SortKey) => (
    <th className="px-4 py-3 text-right text-[11px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap">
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

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold tracking-wide text-slate-100 uppercase">
            Performance vs. Benchmarks
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Click any row to inspect in KPI cards above · {data.start_date} to {data.end_date} (
            {data.years.toFixed(2)} yrs)
            {isMoneyWeighted ? ' · Money-Weighted (XIRR & dollar drawdown for DCA portfolios)' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenAllMetrics && !showAll && (
            <button
              type="button"
              onClick={onOpenAllMetrics}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
            >
              See all metrics →
            </button>
          )}
          <div
            role="group"
            aria-label="Metrics columns"
            className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
          >
            <button
              type="button"
              aria-pressed={!showAll}
              onClick={() => setShowAll(false)}
              className={`rounded-md px-2.5 py-1 transition ${
                !showAll ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Compact
            </button>
            <button
              type="button"
              aria-pressed={showAll}
              onClick={() => setShowAll(true)}
              className={`rounded-md px-2.5 py-1 transition ${
                showAll ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All metrics
            </button>
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        {rows.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-slate-500">
            Enable at least one strategy on the Chart tab to compare Growth of{' '}
            {formatCurrency(data.initial_capital, 0)}.
          </div>
        ) : (
        <table
          aria-label="Performance vs. Benchmarks"
          className={`w-full border-collapse text-left ${showAll ? 'min-w-[1820px]' : 'min-w-[1060px]'}`}
        >
          <thead>
            <tr className="border-b border-slate-800/80 bg-slate-950/60">
              <th className="px-5 py-3 text-[11px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap">
                Portfolio / Benchmark
              </th>
              {renderHeader(isMoneyWeighted ? 'CAGR / XIRR' : 'CAGR', 'cagr')}
              {showAll && hasMwrr && renderHeader('MWRR', 'mwrr')}
              {renderHeader('Dividend Yield', 'dividend_yield')}
              {renderHeader('Ann. Volatility', 'annualized_volatility')}
              {renderHeader('Max Drawdown', 'max_drawdown')}
              {showAll && renderHeader('Avg DD', 'avg_drawdown')}
              {showAll && renderHeader('Longest DD', 'longest_drawdown_days')}
              {showAll && renderHeader('Ulcer Index', 'ulcer_index')}
              {renderHeader('Sharpe', 'sharpe_ratio')}
              {renderHeader('Sortino', 'sortino_ratio')}
              {renderHeader('Calmar', 'calmar_ratio')}
              {showAll && renderHeader('UPI', 'ulcer_performance_index')}
              {hasBeta && renderHeader('Beta', 'beta')}
              {showAll && hasCapture && renderHeader('Upside Capture', 'upside_capture')}
              {showAll && hasCapture && renderHeader('Downside Capture', 'downside_capture')}
              {showAll && renderHeader('Best Year', 'best_year')}
              {showAll && renderHeader('Worst Year', 'worst_year')}
              {showAll && renderHeader('% Pos. Months', 'positive_months_pct')}
              {renderHeader('Total Return', 'total_return')}
              {renderHeader('Final Value', 'final_value')}
              {renderHeader('Expense Ratio', 'expense_ratio_pct')}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {rows.map((row) => {
              const m = row.metrics;
              const dividendYield = m.dividend_yield ?? 0;
              const avgDd = m.avg_drawdown ?? 0;
              const longestDd = m.longest_drawdown_days ?? 0;
              const ulcerIndex = m.ulcer_index ?? 0;
              const upi = m.ulcer_performance_index ?? 0;
              const sortino = m.sortino_ratio ?? 0;
              const calmar = m.calmar_ratio ?? 0;

              const isBestCagr = Math.abs(m.cagr - best.maxCagr) < 1e-9;
              const isBestMwrr =
                row.mwrr !== null &&
                !Number.isNaN(best.maxMwrr) &&
                Math.abs(row.mwrr - best.maxMwrr) < 1e-9;
              const isBestDividend =
                best.maxDividend > 0 && Math.abs(dividendYield - best.maxDividend) < 1e-9;
              const isBestVol = Math.abs(m.annualized_volatility - best.minVol) < 1e-9;
              const isBestDd = Math.abs(m.max_drawdown - best.bestDd) < 1e-9;
              const isBestAvgDd = Math.abs(avgDd - best.bestAvgDd) < 1e-9;
              const isBestLongestDd = longestDd === best.minLongestDd;
              const isBestUlcer = Math.abs(ulcerIndex - best.minUlcer) < 1e-9;
              const isBestUpi = Math.abs(upi - best.maxUpi) < 1e-9;
              const isBestSharpe = Math.abs(m.sharpe_ratio - best.maxSharpe) < 1e-9;
              const isBestSortino = Math.abs(sortino - best.maxSortino) < 1e-9;
              const isBestCalmar = Math.abs(calmar - best.maxCalmar) < 1e-9;
              const isBestUpside =
                row.upsideCapture !== null &&
                !Number.isNaN(best.maxUpsideCapture) &&
                Math.abs(row.upsideCapture - best.maxUpsideCapture) < 1e-9;
              const isBestDownside =
                row.downsideCapture !== null &&
                !Number.isNaN(best.minDownsideCapture) &&
                Math.abs(row.downsideCapture - best.minDownsideCapture) < 1e-9;
              const isBestYear =
                row.bestYear !== null &&
                !Number.isNaN(best.maxBestYear) &&
                Math.abs(row.bestYear.value - best.maxBestYear) < 1e-9;
              const isBestWorstYear =
                row.worstYear !== null &&
                !Number.isNaN(best.maxWorstYear) &&
                Math.abs(row.worstYear.value - best.maxWorstYear) < 1e-9;
              const isBestPosMonths =
                row.positiveMonthsPct !== null &&
                !Number.isNaN(best.maxPositiveMonthsPct) &&
                Math.abs(row.positiveMonthsPct - best.maxPositiveMonthsPct) < 1e-9;
              const isBestTotal = Math.abs(m.total_return - best.maxTotal) < 1e-9;
              const isBestEr =
                row.expense_ratio_pct !== null &&
                !Number.isNaN(best.minEr) &&
                Math.abs(row.expense_ratio_pct - best.minEr) < 1e-9;

              const isSelected = row.key === selectedKey;

              return (
                <tr
                  key={row.key}
                  onClick={() => onSelect(row.key)}
                  className={`cursor-pointer transition ${
                    isSelected
                      ? 'bg-emerald-500/[0.12] hover:bg-emerald-500/[0.16]'
                      : row.isPortfolio
                        ? 'bg-slate-800/30 hover:bg-slate-800/55'
                        : 'hover:bg-slate-800/40'
                  }`}
                >
                  <td className="px-5 py-3.5">
                    <div className="flex items-start gap-2.5">
                      <span
                        className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: row.color }}
                      />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-slate-100">
                            {row.label}
                          </span>
                          {isSelected && (
                            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-sky-300 uppercase">
                              Selected
                            </span>
                          )}
                          {row.isPortfolio && (
                            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-300 uppercase">
                              Your Mix
                            </span>
                          )}
                          {!row.sameWindow && row.windowLabel && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                              {row.windowLabel}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-400">{row.subtitle}</p>
                      </div>
                    </div>
                  </td>

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={`font-semibold ${
                        isBestCagr
                          ? 'text-emerald-400'
                          : m.cagr >= 0
                            ? 'text-slate-100'
                            : 'text-rose-400'
                      }`}
                    >
                      {formatPct(m.cagr, 2, true)}
                    </span>
                  </td>

                  {showAll && hasMwrr && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.mwrr !== null ? (
                        <span
                          className={
                            isBestMwrr
                              ? 'font-semibold text-emerald-400'
                              : row.mwrr >= 0
                                ? 'text-slate-200'
                                : 'text-rose-400'
                          }
                        >
                          {formatPct(row.mwrr, 2, true)}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={
                        isBestDividend
                          ? 'font-semibold text-emerald-400'
                          : 'text-slate-300'
                      }
                    >
                      {formatPct(dividendYield, 2)}
                    </span>
                  </td>

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={
                        isBestVol
                          ? 'font-semibold text-emerald-400'
                          : 'text-slate-300'
                      }
                    >
                      {formatPct(m.annualized_volatility, 2)}
                    </span>
                  </td>

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <div
                      className={
                        isBestDd
                          ? 'font-semibold text-emerald-400'
                          : 'text-rose-400'
                      }
                    >
                      {formatPct(m.max_drawdown, 2)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {m.max_drawdown_peak_date} → {m.max_drawdown_trough_date}
                    </div>
                  </td>

                  {showAll && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      <span
                        className={
                          isBestAvgDd
                            ? 'font-semibold text-emerald-400'
                            : 'text-rose-300'
                        }
                      >
                        {formatPct(avgDd, 2)}
                      </span>
                    </td>
                  )}

                  {showAll && (
                    <td
                      className="tabular-nums px-4 py-3.5 text-right font-mono text-sm"
                      title={`${longestDd} calendar days`}
                    >
                      <span
                        className={
                          isBestLongestDd
                            ? 'font-semibold text-emerald-400'
                            : 'text-slate-300'
                        }
                      >
                        {formatDurationDays(longestDd)}
                      </span>
                    </td>
                  )}

                  {showAll && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      <span
                        className={
                          isBestUlcer
                            ? 'font-semibold text-emerald-400'
                            : 'text-slate-300'
                        }
                      >
                        {formatPct(ulcerIndex, 2)}
                      </span>
                    </td>
                  )}

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={`inline-block rounded-md px-2 py-0.5 font-semibold ${
                        isBestSharpe
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'text-slate-100'
                      }`}
                    >
                      {formatRatio(m.sharpe_ratio)}
                    </span>
                  </td>

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={
                        isBestSortino
                          ? 'font-semibold text-emerald-400'
                          : 'text-slate-200'
                      }
                    >
                      {formatRatio(sortino)}
                    </span>
                  </td>

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={
                        isBestCalmar
                          ? 'font-semibold text-emerald-400'
                          : 'text-slate-200'
                      }
                    >
                      {formatRatio(calmar)}
                    </span>
                  </td>

                  {showAll && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      <span
                        className={
                          isBestUpi
                            ? 'font-semibold text-emerald-400'
                            : 'text-slate-200'
                        }
                      >
                        {formatRatio(upi)}
                      </span>
                    </td>
                  )}

                  {hasBeta && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.beta !== null ? (
                        <span className="text-slate-300">{formatRatio(row.beta)}</span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  {showAll && hasCapture && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.upsideCapture !== null ? (
                        <span
                          className={
                            isBestUpside ? 'font-semibold text-emerald-400' : 'text-slate-300'
                          }
                        >
                          {formatPct(row.upsideCapture, 1)}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  {showAll && hasCapture && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.downsideCapture !== null ? (
                        <span
                          className={
                            isBestDownside ? 'font-semibold text-emerald-400' : 'text-slate-300'
                          }
                        >
                          {formatPct(row.downsideCapture, 1)}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  {showAll && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.bestYear !== null ? (
                        <>
                          <div
                            className={
                              isBestYear
                                ? 'font-semibold text-emerald-400'
                                : row.bestYear.value >= 0
                                  ? 'text-slate-200'
                                  : 'text-rose-400'
                            }
                          >
                            {formatPct(row.bestYear.value, 1, true)}
                          </div>
                          <div className="text-[10px] text-slate-500">{row.bestYear.label}</div>
                        </>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  {showAll && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.worstYear !== null ? (
                        <>
                          <div
                            className={
                              isBestWorstYear
                                ? 'font-semibold text-emerald-400'
                                : row.worstYear.value >= 0
                                  ? 'text-slate-200'
                                  : 'text-rose-400'
                            }
                          >
                            {formatPct(row.worstYear.value, 1, true)}
                          </div>
                          <div className="text-[10px] text-slate-500">{row.worstYear.label}</div>
                        </>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  {showAll && (
                    <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                      {row.positiveMonthsPct !== null ? (
                        <span
                          className={
                            isBestPosMonths ? 'font-semibold text-emerald-400' : 'text-slate-300'
                          }
                        >
                          {formatPct(row.positiveMonthsPct, 1)}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  )}

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm">
                    <span
                      className={
                        isBestTotal
                          ? 'font-semibold text-emerald-400'
                          : m.total_return >= 0
                            ? 'text-slate-200'
                            : 'text-rose-400'
                      }
                    >
                      {formatPct(m.total_return, 2, true)}
                    </span>
                  </td>

                  <td className="tabular-nums px-4 py-3.5 text-right font-mono text-sm font-medium text-slate-100">
                    {formatCurrency(m.final_value, 0)}
                  </td>

                  <td className="tabular-nums px-5 py-3.5 text-right font-mono text-sm">
                    {row.expense_ratio_pct !== null ? (
                      <span
                        className={
                          isBestEr
                            ? 'font-semibold text-emerald-400'
                            : 'text-slate-300'
                        }
                      >
                        {row.expense_ratio_pct.toFixed(2)}%
                      </span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        )}
      </div>
    </div>
  );
}
