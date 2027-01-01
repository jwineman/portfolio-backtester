import { ChevronDown, ChevronUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeAnnualReturnsTable,
  computeMonthlyReturnsCalendar,
  computeReturnDistribution,
  computeReturnsQuilt,
  extractPeriodReturns,
  type DistributionFrequency,
  type QuiltCell,
  type ReturnHistogramBin,
} from '../lib/view/returnsAnalysis';
import type { CommonBacktestView } from '../types';
import { formatCurrency, formatPct, resolveEntryColors } from '../utils';
import { AnnualReturnsChartContent } from './AnnualReturnsChart';

interface ReturnsAnalysisCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey: string;
  className?: string;
  defaultExpanded?: boolean;
}

type AnalysisMode = 'bar' | 'table' | 'quilt' | 'monthly' | 'distribution';

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function getReturnCellTone(value: number, midThreshold = 0.04, strongThreshold = 0.08): string {
  if (Math.abs(value) < 0.0005) return 'bg-slate-800/30 text-slate-300';
  if (value > 0) {
    if (value >= strongThreshold) return 'bg-emerald-500/30 text-emerald-100';
    if (value >= midThreshold) return 'bg-emerald-500/20 text-emerald-200';
    return 'bg-emerald-500/10 text-emerald-300';
  }
  if (value <= -strongThreshold) return 'bg-rose-500/30 text-rose-100';
  if (value <= -midThreshold) return 'bg-rose-500/20 text-rose-200';
  return 'bg-rose-500/10 text-rose-300';
}

function formatGridPct(value: number, decimals = 1): string {
  const normalized = Math.abs(value) < 0.5 * 10 ** -(decimals + 2) ? 0 : value;
  return formatPct(normalized, decimals, true);
}

const FREQUENCY_OPTIONS: ReadonlyArray<{
  value: DistributionFrequency;
  label: string;
  unit: string;
}> = [
  { value: 'annual', label: 'Annual', unit: 'yrs' },
  { value: 'quarterly', label: 'Quarterly', unit: 'qtrs' },
  { value: 'monthly', label: 'Monthly', unit: 'mos' },
  { value: 'daily', label: 'Daily', unit: 'days' },
];

function hexToRgba(color: string, alpha: number): string {
  const hex = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `rgba(148, 163, 184, ${alpha})`;
}

interface HistogramTooltipEntry {
  payload?: ReturnHistogramBin;
}

function HistogramTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: readonly HistogramTooltipEntry[];
}) {
  const bin = payload?.[0]?.payload;
  if (!active || !bin) return null;

  return (
    <div className="min-w-[180px] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-1.5 border-b border-slate-800 pb-1 font-mono text-xs font-semibold text-slate-200">
        {bin.rangeLabel}
      </div>
      <div className="space-y-1 text-xs">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Periods</span>
          <span className="tabular-nums font-mono font-medium text-slate-100">{bin.count}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Share</span>
          <span className="tabular-nums font-mono font-medium text-slate-200">
            {formatPct(bin.pct, 1)}
          </span>
        </div>
        {bin.containsMedian && (
          <div className="pt-0.5 text-[10px] font-medium text-slate-300">Contains median</div>
        )}
      </div>
    </div>
  );
}

function QuiltColumnCells({
  ranked,
  columnLabel,
  rowCount,
  entryLabels,
  entryColors,
}: {
  ranked: readonly QuiltCell[];
  columnLabel: string;
  rowCount: number;
  entryLabels: ReadonlyMap<string, string>;
  entryColors: ReadonlyMap<string, string>;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {Array.from({ length: rowCount }, (_unused, rankIdx) => {
        const cell = ranked[rankIdx];
        if (!cell) {
          return (
            <div
              key={`${columnLabel}-empty-${rankIdx}`}
              className="flex h-[46px] items-center justify-center rounded-md border border-slate-800/60 bg-slate-900/30 font-mono text-[11px] text-slate-600"
            >
              —
            </div>
          );
        }
        const label = entryLabels.get(cell.ticker) ?? cell.ticker;
        const color = entryColors.get(cell.ticker) ?? '#94a3b8';
        return (
          <div
            key={`${columnLabel}-${cell.ticker}`}
            title={`${columnLabel} · ${label}: ${formatPct(cell.value, 2, true)}`}
            style={{
              backgroundColor: hexToRgba(color, 0.2),
              borderColor: hexToRgba(color, 0.55),
            }}
            className="flex h-[46px] flex-col justify-center rounded-md border px-2 py-1"
          >
            <div className="flex items-center gap-1 font-mono text-[10px] font-semibold text-slate-100">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              <span className="truncate">{label}</span>
            </div>
            <div
              className={`tabular-nums font-mono text-[11px] font-semibold ${
                cell.value >= 0 ? 'text-emerald-200' : 'text-rose-200'
              }`}
            >
              {formatPct(cell.value, 1, true)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ReturnsAnalysisCard({
  data,
  hidden,
  selectedKey,
  className = '',
  defaultExpanded = false,
}: ReturnsAnalysisCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [mode, setMode] = useState<AnalysisMode>('bar');
  const [frequency, setFrequency] = useState<DistributionFrequency>('monthly');

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const visibleTickers = useMemo(
    () => visibleEntries.map((entry) => entry.ticker),
    [visibleEntries]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const entryLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of data.entries) map.set(entry.ticker, entry.label);
    return map;
  }, [data.entries]);

  const activeEntry = useMemo(
    () =>
      visibleEntries.find((entry) => entry.ticker === selectedKey) ?? visibleEntries[0] ?? null,
    [visibleEntries, selectedKey]
  );

  const tableRows = useMemo(
    () => computeAnnualReturnsTable(data.series, visibleTickers),
    [data.series, visibleTickers]
  );

  const quilt = useMemo(
    () => computeReturnsQuilt(data.series, visibleTickers),
    [data.series, visibleTickers]
  );

  const monthlyRows = useMemo(
    () => (activeEntry ? computeMonthlyReturnsCalendar(data.series, activeEntry.ticker) : []),
    [activeEntry, data.series]
  );

  const distribution = useMemo(() => {
    if (!activeEntry) return null;
    const returns = extractPeriodReturns(data.series, activeEntry.ticker, frequency);
    return computeReturnDistribution(returns);
  }, [activeEntry, data.series, frequency]);

  const activeFreqMeta =
    FREQUENCY_OPTIONS.find((opt) => opt.value === frequency) ?? FREQUENCY_OPTIONS[2];

  const distDecimals = frequency === 'daily' ? 2 : 1;

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="returns-analysis-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Returns Analysis
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Calendar-year bar chart, annual table, ranking quilt, monthly grid, and distribution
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
          id="returns-analysis-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {visibleEntries.length === 0 ? (
            <div className="flex h-[160px] items-center justify-center text-xs text-slate-400">
              Enable at least one series above to inspect returns analysis.
            </div>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Returns analysis view"
                  className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                >
                  {(
                    [
                      { id: 'bar', label: 'Bar Chart' },
                      { id: 'table', label: 'Annual Table' },
                      { id: 'quilt', label: 'Returns Quilt' },
                      { id: 'monthly', label: 'Monthly Grid' },
                      { id: 'distribution', label: 'Distribution' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={mode === tab.id}
                      onClick={() => setMode(tab.id)}
                      className={`rounded-md px-2.5 py-1 transition ${
                        mode === tab.id
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {mode === 'monthly' && activeEntry && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/80 px-2 py-1 font-mono text-[11px] text-slate-200">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor: entryColors.get(activeEntry.ticker) ?? '#94a3b8',
                      }}
                      aria-hidden="true"
                    />
                    <span className="max-w-[180px] truncate">{activeEntry.label}</span>
                    {monthlyRows.length > 0 && (
                      <span className="text-slate-500">· {monthlyRows.length} yrs</span>
                    )}
                  </span>
                )}

                {mode === 'distribution' && activeEntry && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      role="group"
                      aria-label="Return frequency"
                      className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                    >
                      {FREQUENCY_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={frequency === opt.value}
                          onClick={() => setFrequency(opt.value)}
                          className={`rounded-md px-2 py-1 transition ${
                            frequency === opt.value
                              ? 'bg-slate-800 text-slate-100'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/80 px-2 py-1 font-mono text-[11px] text-slate-200">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor: entryColors.get(activeEntry.ticker) ?? '#94a3b8',
                        }}
                        aria-hidden="true"
                      />
                      <span className="max-w-[160px] truncate">{activeEntry.label}</span>
                      {distribution && (
                        <span className="text-slate-500">
                          · {distribution.stats.count} {activeFreqMeta.unit}
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </div>

              {mode === 'bar' && <AnnualReturnsChartContent data={data} hidden={hidden} />}

              {mode === 'table' &&
                (tableRows.length === 0 ? (
                  <div className="flex h-[140px] items-center justify-center text-xs text-slate-400">
                    Not enough data in this window to compute annual returns.
                  </div>
                ) : (
                  <div className="max-h-[380px] overflow-auto rounded-lg border border-slate-800/70">
                    <table
                      aria-label="Annual returns table"
                      className="w-full border-collapse text-left text-xs"
                    >
                      <thead className="sticky top-0 bg-slate-950/95 backdrop-blur">
                        <tr className="border-b border-slate-800/80 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                          <th className="px-3 py-2">Year</th>
                          {visibleEntries.map((entry) => (
                            <th
                              key={entry.ticker}
                              className="min-w-[120px] px-3 py-2 text-right font-mono normal-case"
                            >
                              <span className="inline-flex items-center justify-end gap-1.5 text-[11px] text-slate-200">
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor: entryColors.get(entry.ticker) ?? '#94a3b8',
                                  }}
                                  aria-hidden="true"
                                />
                                <span className="max-w-[140px] truncate">{entry.label}</span>
                              </span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/50 font-mono">
                        {tableRows.map((row) => {
                          const rowValues = visibleTickers
                            .map((t) => row.returns[t])
                            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
                          const best = rowValues.length >= 2 ? Math.max(...rowValues) : null;
                          const worst = rowValues.length >= 2 ? Math.min(...rowValues) : null;
                          const hasSpread = best !== null && worst !== null && best - worst > 1e-9;

                          return (
                            <tr key={row.year} className="hover:bg-slate-800/20">
                              <th
                                scope="row"
                                title={
                                  row.isPartial ? `${row.periodStart} – ${row.periodEnd}` : undefined
                                }
                                className="whitespace-nowrap px-3 py-2 text-left font-semibold text-slate-200"
                              >
                                {row.label}
                              </th>
                              {visibleEntries.map((entry) => {
                                const ret = row.returns[entry.ticker];
                                const endVal = row.endingValues[entry.ticker];
                                const isBest = hasSpread && ret !== null && ret === best;
                                const isWorst = hasSpread && ret !== null && ret === worst;
                                const bgClass = isBest
                                  ? 'bg-emerald-500/10'
                                  : isWorst
                                    ? 'bg-rose-500/10'
                                    : '';

                                return (
                                  <td
                                    key={entry.ticker}
                                    className={`tabular-nums px-3 py-2 text-right ${bgClass}`}
                                  >
                                    {ret === null || ret === undefined ? (
                                      <span className="text-slate-500">—</span>
                                    ) : (
                                      <div className="flex flex-col items-end">
                                        <span
                                          className={`font-semibold ${
                                            ret >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                          }`}
                                        >
                                          {formatPct(ret, 1, true)}
                                        </span>
                                        {endVal !== null && endVal !== undefined && (
                                          <span className="text-[10px] text-slate-400">
                                            {formatCurrency(endVal, 0)}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}

              {mode === 'quilt' &&
                (quilt.years.length === 0 ? (
                  <div className="flex h-[140px] items-center justify-center text-xs text-slate-400">
                    Not enough data in this window to build a returns quilt.
                  </div>
                ) : (
                  <div className="overflow-x-auto pb-1">
                    <div
                      aria-label="Returns quilt ranking grid"
                      className="inline-flex min-w-full items-start gap-2"
                    >
                      {quilt.years.map((col) => (
                        <div key={col.year} className="w-[104px] shrink-0">
                          <div
                            title={
                              col.isPartial ? `${col.periodStart} – ${col.periodEnd}` : undefined
                            }
                            className="mb-1.5 text-center font-mono text-[11px] font-semibold text-slate-300"
                          >
                            {col.label}
                          </div>
                          <QuiltColumnCells
                            ranked={col.ranked}
                            columnLabel={col.label}
                            rowCount={visibleEntries.length}
                            entryLabels={entryLabels}
                            entryColors={entryColors}
                          />
                        </div>
                      ))}

                      <div className="mx-1 self-stretch border-l border-slate-700/80" aria-hidden="true" />

                      {(
                        [
                          { key: 'CAGR', ranked: quilt.cagrRanked },
                          { key: 'Avg Year', ranked: quilt.avgYearRanked },
                          { key: 'Median Year', ranked: quilt.medianYearRanked },
                        ] as const
                      ).map((summaryCol) => (
                        <div key={summaryCol.key} className="w-[110px] shrink-0">
                          <div className="mb-1.5 text-center font-mono text-[11px] font-semibold text-slate-100">
                            {summaryCol.key}
                          </div>
                          <QuiltColumnCells
                            ranked={summaryCol.ranked}
                            columnLabel={summaryCol.key}
                            rowCount={visibleEntries.length}
                            entryLabels={entryLabels}
                            entryColors={entryColors}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}

              {mode === 'monthly' &&
                (monthlyRows.length === 0 || !activeEntry ? (
                  <div className="flex h-[140px] items-center justify-center text-xs text-slate-400">
                    Not enough data in this window to build a monthly returns grid.
                  </div>
                ) : (
                  <div className="max-h-[380px] overflow-auto rounded-lg border border-slate-800/70">
                    <table
                      aria-label="Monthly returns calendar"
                      className="w-full min-w-[780px] border-separate border-spacing-px bg-slate-900/50 text-center text-xs"
                    >
                      <thead className="sticky top-0 z-10 bg-slate-950/95 backdrop-blur">
                        <tr className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                          <th className="sticky left-0 z-20 bg-slate-950/95 px-2.5 py-2 text-left">
                            Year
                          </th>
                          {MONTH_LABELS.map((month) => (
                            <th key={month} className="min-w-[54px] px-1.5 py-2">
                              {month}
                            </th>
                          ))}
                          <th className="min-w-[66px] border-l border-slate-800/80 px-2 py-2 text-slate-200">
                            YTD
                          </th>
                        </tr>
                      </thead>
                      <tbody className="font-mono text-[11px]">
                        {monthlyRows.map((row) => (
                          <tr key={row.year}>
                            <th
                              scope="row"
                              className="sticky left-0 z-10 whitespace-nowrap bg-slate-950/95 px-2.5 py-2 text-left font-semibold text-slate-200"
                            >
                              {row.year}
                            </th>
                            {row.months.map((val, monthIdx) => (
                              <td
                                key={MONTH_LABELS[monthIdx]}
                                title={
                                  val !== null
                                    ? `${row.year} ${MONTH_LABELS[monthIdx]} · ${activeEntry.label}: ${formatPct(val, 2, true)}`
                                    : undefined
                                }
                                className={`tabular-nums px-1.5 py-2 ${
                                  val === null
                                    ? 'bg-slate-950/50 text-slate-600'
                                    : `${getReturnCellTone(val)} font-medium`
                                }`}
                              >
                                {val === null ? '—' : formatGridPct(val)}
                              </td>
                            ))}
                            <td
                              title={
                                row.ytd !== null
                                  ? `${row.year} YTD · ${activeEntry.label}: ${formatPct(row.ytd, 2, true)}`
                                  : undefined
                              }
                              className={`tabular-nums border-l border-slate-800/80 px-2 py-2 font-bold ${
                                row.ytd === null
                                  ? 'bg-slate-950/50 text-slate-600'
                                  : getReturnCellTone(row.ytd, 0.12, 0.24)
                              }`}
                            >
                              {row.ytd === null ? '—' : formatGridPct(row.ytd)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}

              {mode === 'distribution' &&
                (!distribution ? (
                  <div className="flex h-[180px] items-center justify-center text-xs text-slate-400">
                    Not enough {activeFreqMeta.label.toLowerCase()} return periods in this window.
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="h-[240px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={distribution.bins}
                          margin={{ top: 14, right: 12, left: 2, bottom: 4 }}
                        >
                          <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                          <XAxis
                            dataKey="label"
                            stroke="#64748b"
                            tick={{ fill: '#94a3b8', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                            tickMargin={6}
                            interval="preserveStartEnd"
                          />
                          <YAxis
                            stroke="#64748b"
                            tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                            width={40}
                            allowDecimals={false}
                          />
                          <Tooltip
                            cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                            content={({ active, payload }) => (
                              <HistogramTooltip
                                active={active}
                                payload={payload as readonly HistogramTooltipEntry[] | undefined}
                              />
                            )}
                          />
                          {distribution.medianBinLabel && (
                            <ReferenceLine
                              x={distribution.medianBinLabel}
                              stroke="#cbd5e1"
                              strokeDasharray="4 4"
                              strokeWidth={1.25}
                              label={{
                                value: `Med ${formatPct(distribution.stats.p50, distDecimals, true)}`,
                                position: 'top',
                                fill: '#cbd5e1',
                                fontSize: 10,
                                fontFamily: 'JetBrains Mono',
                              }}
                            />
                          )}
                          <Bar dataKey="count" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                            {distribution.bins.map((bin) => (
                              <Cell
                                key={bin.index}
                                fill={bin.isPositive ? '#10b981' : '#fb7185'}
                                fillOpacity={0.78}
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>

                    <div className="overflow-x-auto rounded-lg border border-slate-800/70">
                      <table
                        aria-label="Return distribution summary"
                        className="w-full min-w-[640px] border-collapse text-center text-xs"
                      >
                        <thead>
                          <tr className="border-b border-slate-800/80 bg-slate-950/80 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            <th className="px-2.5 py-2">Min</th>
                            <th className="px-2.5 py-2">5%</th>
                            <th className="px-2.5 py-2">25%</th>
                            <th className="px-2.5 py-2">50%</th>
                            <th className="px-2.5 py-2">75%</th>
                            <th className="px-2.5 py-2">95%</th>
                            <th className="px-2.5 py-2">Max</th>
                            <th className="px-2.5 py-2">Mean</th>
                            <th className="px-2.5 py-2">Std Dev</th>
                            <th className="px-2.5 py-2">% Positive</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr className="tabular-nums font-mono text-[11px] font-semibold">
                            {(
                              [
                                distribution.stats.min,
                                distribution.stats.p5,
                                distribution.stats.p25,
                                distribution.stats.p50,
                                distribution.stats.p75,
                                distribution.stats.p95,
                                distribution.stats.max,
                                distribution.stats.mean,
                              ] as const
                            ).map((val, idx) => (
                              <td
                                key={idx}
                                className={`px-2.5 py-2 ${
                                  val >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                }`}
                              >
                                {formatPct(val, distDecimals, true)}
                              </td>
                            ))}
                            <td className="px-2.5 py-2 text-slate-200">
                              {formatPct(distribution.stats.stdDev, distDecimals)}
                            </td>
                            <td className="px-2.5 py-2 text-slate-100">
                              {formatPct(distribution.stats.positivePct, 1)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
