import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeAnnualIncomeSeries,
  type AnnualIncomeRow,
} from '../lib/view/annualIncome';
import type { CommonBacktestView } from '../types';
import { formatCurrency, formatPct, resolveEntryColors } from '../utils';

interface AnnualIncomeCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey: string;
  className?: string;
  defaultExpanded?: boolean;
}

const UTC_SHORT_DATE = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const UTC_SHORT_DATE_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function formatShortDateSpan(startIso: string, endIso: string): string {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return `${startIso} – ${endIso}`;
  }
  const sameYear = startIso.slice(0, 4) === endIso.slice(0, 4);
  const startText = sameYear
    ? UTC_SHORT_DATE.format(new Date(startMs))
    : UTC_SHORT_DATE_YEAR.format(new Date(startMs));
  const endText = UTC_SHORT_DATE_YEAR.format(new Date(endMs));
  return `${startText} – ${endText}`;
}

function formatAxisDollars(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '$0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return `$${value.toFixed(0)}`;
}

interface IncomeTooltipEntry {
  payload?: AnnualIncomeRow;
}

function AnnualIncomeTooltip({
  active,
  payload,
  seriesLabel,
  seriesColor,
}: {
  active?: boolean;
  payload?: readonly IncomeTooltipEntry[];
  seriesLabel: string;
  seriesColor: string;
}) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;

  return (
    <div className="min-w-[210px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 border-b border-slate-800 pb-1.5">
        <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-200">
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: seriesColor }}
            aria-hidden="true"
          />
          <span className="truncate">{row.label}</span>
          <span className="text-[10px] font-normal text-slate-400">· {seriesLabel}</span>
        </div>
        {row.isPartial && (
          <div className="mt-0.5 text-[11px] text-slate-400">
            {formatShortDateSpan(row.periodStart, row.periodEnd)}
          </div>
        )}
      </div>
      <div className="space-y-1 text-xs">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Income</span>
          <span className="tabular-nums font-mono font-semibold text-slate-100">
            {formatCurrency(row.annualIncome, 2)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">YoY Growth</span>
          {row.yoyGrowth === null ? (
            <span className="tabular-nums font-mono text-slate-500">—</span>
          ) : (
            <span
              className={`tabular-nums font-mono font-medium ${
                row.yoyGrowth >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {formatPct(row.yoyGrowth, 1, true)}
            </span>
          )}
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Yield on Cost</span>
          <span className="tabular-nums font-mono font-medium text-emerald-300">
            {formatPct(row.yieldOnCost, 2)}
          </span>
        </div>
      </div>
    </div>
  );
}

export function AnnualIncomeCard({
  data,
  hidden,
  selectedKey,
  className = '',
  defaultExpanded = false,
}: AnnualIncomeCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const activeEntry = useMemo(
    () =>
      visibleEntries.find((entry) => entry.ticker === selectedKey) ?? visibleEntries[0] ?? null,
    [visibleEntries, selectedKey]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);
  const barColor = activeEntry ? (entryColors.get(activeEntry.ticker) ?? '#10b981') : '#10b981';

  const summary = useMemo(() => {
    if (!activeEntry) return null;
    return computeAnnualIncomeSeries(data.series, activeEntry.ticker, data.initial_capital);
  }, [activeEntry, data.series, data.initial_capital]);

  const totalPayouts = useMemo(
    () => (summary ? summary.rows.reduce((acc, r) => acc + r.payoutCount, 0) : 0),
    [summary]
  );

  const minChartWidthPx = useMemo(() => {
    if (!summary || summary.rows.length === 0) return 0;
    return summary.rows.length * 52;
  }, [summary]);

  useEffect(() => {
    if (!expanded) return;
    const el = scrollContainerRef.current;
    if (el && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [expanded, summary?.rows.length]);

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="annual-income-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Annual Dividend Income
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Estimated calendar-year dividends ($/yr) and yield on cost
            {activeEntry ? ` · ${activeEntry.label}` : ''}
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
          id="annual-income-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {!activeEntry ? (
            <div className="flex h-[160px] items-center justify-center text-xs text-slate-400">
              Enable at least one series above to view annual dividend income.
            </div>
          ) : !summary || summary.rows.length === 0 || !summary.hasDividends ? (
            <div className="flex h-[140px] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-800/90 bg-slate-950/40 px-4 text-center">
              <p className="text-xs font-medium text-slate-300">
                No dividend income recorded for {activeEntry.label} in this window.
              </p>
              <p className="text-[11px] text-slate-500">
                Growth-only, synthetic, or zero-distribution series show no cash dividend payouts.
              </p>
            </div>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <div className="inline-flex items-baseline gap-2 rounded-lg border border-slate-800/90 bg-slate-900/70 px-3 py-1.5">
                  <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                    Total Income
                  </span>
                  <span className="tabular-nums font-mono text-xs font-semibold text-slate-100">
                    {formatCurrency(summary.totalIncome, 0)}
                  </span>
                </div>
                <div className="inline-flex items-baseline gap-2 rounded-lg border border-slate-800/90 bg-slate-900/70 px-3 py-1.5">
                  <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                    Avg / Yr
                  </span>
                  <span className="tabular-nums font-mono text-xs font-semibold text-slate-100">
                    {formatCurrency(summary.avgAnnualIncome, 0)}
                  </span>
                </div>
                <div className="inline-flex items-baseline gap-2 rounded-lg border border-slate-800/90 bg-slate-900/70 px-3 py-1.5">
                  <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                    Latest YoC
                    {summary.latestYieldOnCostLabel ? ` (${summary.latestYieldOnCostLabel})` : ''}
                  </span>
                  <span className="tabular-nums font-mono text-xs font-semibold text-emerald-300">
                    {formatPct(summary.latestYieldOnCost, 2)}
                  </span>
                </div>
              </div>

              <div ref={scrollContainerRef} className="w-full overflow-x-auto pb-1">
                <div
                  className="h-[240px] w-full"
                  style={{ minWidth: minChartWidthPx > 0 ? `${minChartWidthPx}px` : undefined }}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={summary.rows}
                      margin={{ top: 10, right: 12, left: 4, bottom: 4 }}
                      barCategoryGap="24%"
                    >
                      <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="label"
                        stroke="#64748b"
                        tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                        tickMargin={8}
                        interval={0}
                      />
                      <YAxis
                        stroke="#64748b"
                        tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                        width={64}
                        tickFormatter={formatAxisDollars}
                      />
                      <Tooltip
                        cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                        content={({ active, payload }) => (
                          <AnnualIncomeTooltip
                            active={active}
                            payload={payload as readonly IncomeTooltipEntry[] | undefined}
                            seriesLabel={activeEntry.label}
                            seriesColor={barColor}
                          />
                        )}
                      />
                      <Bar
                        dataKey="annualIncome"
                        name={activeEntry.label}
                        fill={barColor}
                        maxBarSize={36}
                        radius={[3, 3, 0, 0]}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="mt-4 max-h-[260px] overflow-auto rounded-lg border border-slate-800/70">
                <table
                  aria-label="Annual dividend income table"
                  className="w-full min-w-[460px] border-collapse text-left text-xs"
                >
                  <thead className="sticky top-0 bg-slate-950/95 backdrop-blur">
                    <tr className="border-b border-slate-800/80 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                      <th className="px-3 py-2">Year</th>
                      <th className="px-3 py-2 text-right">Income ($/yr)</th>
                      <th className="px-3 py-2 text-right">YoY</th>
                      <th className="px-3 py-2 text-right">Yield on Cost</th>
                      <th className="px-3 py-2 text-right">Payouts</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 font-mono">
                    {summary.rows.map((row) => (
                      <tr key={row.year} className="transition hover:bg-slate-800/25">
                        <td className="px-3 py-1.5 text-slate-200">{row.label}</td>
                        <td className="tabular-nums px-3 py-1.5 text-right font-medium text-slate-100">
                          {formatCurrency(row.annualIncome, 2)}
                        </td>
                        <td className="tabular-nums px-3 py-1.5 text-right">
                          {row.yoyGrowth === null ? (
                            <span className="text-slate-500">—</span>
                          ) : (
                            <span
                              className={
                                row.yoyGrowth >= 0 ? 'text-emerald-300' : 'text-rose-300'
                              }
                            >
                              {formatPct(row.yoyGrowth, 1, true)}
                            </span>
                          )}
                        </td>
                        <td className="tabular-nums px-3 py-1.5 text-right text-emerald-300">
                          {formatPct(row.yieldOnCost, 2)}
                        </td>
                        <td className="tabular-nums px-3 py-1.5 text-right text-slate-400">
                          {row.payoutCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t border-slate-800/80 bg-slate-900/50 font-mono text-[11px]">
                    <tr>
                      <td className="px-3 py-2 font-sans text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Total
                      </td>
                      <td className="tabular-nums px-3 py-2 text-right font-semibold text-slate-100">
                        {formatCurrency(summary.totalIncome, 2)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-500">—</td>
                      <td className="px-3 py-2 text-right text-slate-500">—</td>
                      <td className="tabular-nums px-3 py-2 text-right text-slate-300">
                        {totalPayouts}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <p className="mt-2.5 text-[10px] text-slate-500">
                Estimated from daily portfolio balance × recorded ex-dividend yield (reinvested
                total-return series). Partial years marked <span className="font-mono">*</span> or{' '}
                <span className="font-mono">YTD</span> are excluded from YoY comparisons and Avg /
                Yr when full years exist.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
