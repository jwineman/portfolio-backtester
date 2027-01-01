import { ChevronDown, ChevronUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  extractDrawdownEpisodes,
  type DrawdownEpisode,
} from '../lib/view/quantMetrics';
import type { CommonBacktestView } from '../types';
import { downsampleSeries, formatPct, HOLDING_COLORS } from '../utils';

interface DrawdownEpisodesCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey: string;
  className?: string;
  defaultExpanded?: boolean;
}

type SortMode = 'deepest' | 'chronological';

const MAX_COMPARED_EPISODES = 5;
const THRESHOLD_OPTIONS = [
  { label: 'All', value: 0 },
  { label: '≥ 5%', value: 0.05 },
  { label: '≥ 10%', value: 0.1 },
  { label: '≥ 20%', value: 0.2 },
] as const;

function formatDays(days: number | null): string {
  if (days === null || !Number.isFinite(days)) return '—';
  if (days >= 365) return `${(days / 365.25).toFixed(1)}y`;
  return `${Math.round(days)}d`;
}

function episodeLabel(ep: DrawdownEpisode): string {
  return `${ep.peakDate} (${formatPct(ep.depth, 1)})`;
}

interface EpisodeTooltipEntry {
  dataKey?: string | number;
  name?: string | number;
  value?: number | string;
  color?: string;
}

function EpisodePathTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: readonly EpisodeTooltipEntry[];
  label?: string | number;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const days = typeof label === 'number' ? label : Number(label);
  const sorted = [...payload]
    .filter((p) => typeof p.value === 'number')
    .sort((a, b) => Number(a.value) - Number(b.value));

  return (
    <div className="min-w-[200px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 border-b border-slate-800 pb-1.5 font-mono text-xs font-semibold text-slate-200">
        {Number.isFinite(days) ? `${formatDays(days)} after peak` : String(label)}
      </div>
      <div className="space-y-1">
        {sorted.map((entry) => (
          <div key={String(entry.dataKey)} className="flex items-center justify-between gap-4 text-xs">
            <span className="flex items-center gap-1.5 font-mono text-slate-300">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: entry.color }}
              />
              {String(entry.name)}
            </span>
            <span className="tabular-nums font-mono font-medium text-rose-300">
              {formatPct(Number(entry.value) / 100, 2)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DrawdownEpisodesCard({
  data,
  hidden,
  selectedKey,
  className = '',
  defaultExpanded = false,
}: DrawdownEpisodesCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [sortMode, setSortMode] = useState<SortMode>('deepest');
  const [minDepth, setMinDepth] = useState<number>(0.05);
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);

  const activeEntry = useMemo(() => {
    const visible = data.entries.filter((e) => !hidden[e.ticker]);
    return (
      visible.find((e) => e.ticker === selectedKey) ??
      visible[0] ??
      data.entries.find((e) => e.ticker === selectedKey) ??
      data.entries[0] ??
      null
    );
  }, [data.entries, hidden, selectedKey]);

  const allEpisodes = useMemo(() => {
    if (!activeEntry) return [];
    const dates: string[] = [];
    const values: number[] = [];
    for (const pt of data.series) {
      const v = pt.benchmarks[activeEntry.ticker];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        dates.push(pt.date);
        values.push(v);
      }
    }
    return extractDrawdownEpisodes(dates, values);
  }, [activeEntry, data.series]);

  const filteredEpisodes = useMemo(() => {
    const matching = allEpisodes.filter((ep) => Math.abs(ep.depth) >= minDepth - 1e-9);
    return [...matching].sort((a, b) =>
      sortMode === 'deepest'
        ? a.depth - b.depth
        : a.peakDate.localeCompare(b.peakDate)
    );
  }, [allEpisodes, minDepth, sortMode]);

  const defaultSelectedIds = useMemo(
    () =>
      [...allEpisodes]
        .sort((a, b) => a.depth - b.depth)
        .slice(0, 3)
        .map((ep) => ep.id),
    [allEpisodes]
  );

  const effectiveSelectedIds = useMemo(() => {
    const validIds = new Set(allEpisodes.map((ep) => ep.id));
    if (selectedIds === null) return defaultSelectedIds;
    return selectedIds.filter((id) => validIds.has(id));
  }, [allEpisodes, defaultSelectedIds, selectedIds]);

  const comparedEpisodes = useMemo(() => {
    const idSet = new Set(effectiveSelectedIds);
    return allEpisodes
      .filter((ep) => idSet.has(ep.id))
      .sort((a, b) => a.depth - b.depth);
  }, [allEpisodes, effectiveSelectedIds]);

  const pathChartData = useMemo(() => {
    if (comparedEpisodes.length === 0) return [];
    const byDay = new Map<number, Record<string, number>>();
    for (const ep of comparedEpisodes) {
      const sampled = downsampleSeries(ep.path);
      for (const pt of sampled) {
        let row = byDay.get(pt.dayOffset);
        if (!row) {
          row = { dayOffset: pt.dayOffset };
          byDay.set(pt.dayOffset, row);
        }
        row[ep.id] = pt.dd * 100;
      }
    }
    return [...byDay.values()].sort((a, b) => a.dayOffset - b.dayOffset);
  }, [comparedEpisodes]);

  const toggleEpisode = (id: string) => {
    setSelectedIds((prev) => {
      const current = prev ?? defaultSelectedIds;
      if (current.includes(id)) return current.filter((x) => x !== id);
      if (current.length >= MAX_COMPARED_EPISODES) {
        return [...current.slice(1), id];
      }
      return [...current, id];
    });
  };

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="drawdown-episodes-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Drawdown Episodes
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Peak-to-recovery table and path comparison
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
          id="drawdown-episodes-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {!activeEntry || allEpisodes.length === 0 ? (
            <div className="flex h-[120px] items-center justify-center text-xs text-slate-400">
              No drawdown episodes found in this window.
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Episode depth threshold"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    {THRESHOLD_OPTIONS.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        aria-pressed={minDepth === opt.value}
                        onClick={() => setMinDepth(opt.value)}
                        className={`rounded-md px-2 py-1 transition ${
                          minDepth === opt.value
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div
                    role="group"
                    aria-label="Sort episodes"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    <button
                      type="button"
                      aria-pressed={sortMode === 'deepest'}
                      onClick={() => setSortMode('deepest')}
                      className={`rounded-md px-2 py-1 transition ${
                        sortMode === 'deepest'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Deepest
                    </button>
                    <button
                      type="button"
                      aria-pressed={sortMode === 'chronological'}
                      onClick={() => setSortMode('chronological')}
                      className={`rounded-md px-2 py-1 transition ${
                        sortMode === 'chronological'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Chronological
                    </button>
                  </div>
                </div>

                <span className="font-mono text-[11px] text-slate-500">
                  {filteredEpisodes.length} episode{filteredEpisodes.length === 1 ? '' : 's'} ·{' '}
                  {comparedEpisodes.length}/{MAX_COMPARED_EPISODES} plotted
                </span>
              </div>

              {comparedEpisodes.length > 0 && pathChartData.length > 1 && (
                <div className="mb-4 rounded-lg border border-slate-800/70 bg-slate-950/50 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                      Time After Peak Overlay
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      {comparedEpisodes.map((ep, idx) => (
                        <span
                          key={ep.id}
                          className="inline-flex items-center gap-1.5 font-mono text-[10px] text-slate-300"
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: HOLDING_COLORS[idx % HOLDING_COLORS.length] }}
                          />
                          {episodeLabel(ep)}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="h-[200px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={pathChartData}
                        margin={{ top: 6, right: 10, left: 2, bottom: 2 }}
                      >
                        <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                        <XAxis
                          dataKey="dayOffset"
                          type="number"
                          domain={[0, 'dataMax']}
                          stroke="#64748b"
                          tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                          tickFormatter={(v: number) => formatDays(v)}
                        />
                        <YAxis
                          stroke="#64748b"
                          tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                          width={56}
                          domain={['auto', 0]}
                          tickFormatter={(v: number) => `${v.toFixed(0)}%`}
                        />
                        <ReferenceLine y={0} stroke="#334155" />
                        <Tooltip
                          content={({ active, payload, label }) => (
                            <EpisodePathTooltip
                              active={active}
                              payload={payload as readonly EpisodeTooltipEntry[] | undefined}
                              label={label}
                            />
                          )}
                        />
                        {comparedEpisodes.map((ep, idx) => (
                          <Line
                            key={ep.id}
                            type="monotone"
                            dataKey={ep.id}
                            name={episodeLabel(ep)}
                            stroke={HOLDING_COLORS[idx % HOLDING_COLORS.length]}
                            strokeWidth={2}
                            dot={false}
                            connectNulls
                            isAnimationActive={false}
                          />
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {filteredEpisodes.length === 0 ? (
                <div className="rounded-lg border border-slate-800/60 py-6 text-center text-xs text-slate-400">
                  No episodes meet the selected depth threshold.
                </div>
              ) : (
                <div className="max-h-[320px] overflow-auto rounded-lg border border-slate-800/70">
                  <table
                    aria-label="Drawdown episodes"
                    className="w-full min-w-[820px] border-collapse text-left text-xs"
                  >
                    <thead className="sticky top-0 bg-slate-950/95 backdrop-blur">
                      <tr className="border-b border-slate-800/80 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        <th className="w-10 px-3 py-2 text-center">Plot</th>
                        <th className="px-3 py-2">Peak</th>
                        <th className="px-3 py-2">Bottom</th>
                        <th className="px-3 py-2">Recovery</th>
                        <th className="px-3 py-2 text-right">Depth</th>
                        <th className="px-3 py-2 text-right">To Bottom</th>
                        <th className="px-3 py-2 text-right">To Recover</th>
                        <th className="px-3 py-2 text-right">Underwater</th>
                        <th className="px-3 py-2 text-right">Avg DD</th>
                        <th className="px-3 py-2 text-right">1Y Post-Rec</th>
                        <th className="px-3 py-2 text-right">3Y Post-Rec</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 font-mono">
                      {filteredEpisodes.map((ep) => {
                        const checked = effectiveSelectedIds.includes(ep.id);
                        return (
                          <tr
                            key={ep.id}
                            className={`transition ${
                              checked ? 'bg-slate-800/35' : 'hover:bg-slate-800/25'
                            }`}
                          >
                            <td className="px-3 py-2 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleEpisode(ep.id)}
                                aria-label={`Plot drawdown starting ${ep.peakDate}`}
                                className="h-3.5 w-3.5 cursor-pointer accent-emerald-500"
                              />
                            </td>
                            <td className="px-3 py-2 text-slate-200">{ep.peakDate}</td>
                            <td className="px-3 py-2 text-slate-300">{ep.troughDate}</td>
                            <td className="px-3 py-2">
                              {ep.recoveryDate ? (
                                <span className="text-slate-300">{ep.recoveryDate}</span>
                              ) : (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-amber-300">
                                  Unrecovered
                                </span>
                              )}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right font-semibold text-rose-400">
                              {formatPct(ep.depth, 2)}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right text-slate-300">
                              {formatDays(ep.daysToTrough)}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right text-slate-300">
                              {formatDays(ep.daysToRecovery)}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right text-slate-200">
                              {formatDays(ep.totalUnderwaterDays)}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right text-rose-300">
                              {formatPct(ep.avgDrawdown, 2)}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right">
                              {ep.postRecovery1yCagr !== null ? (
                                <span
                                  className={
                                    ep.postRecovery1yCagr >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                  }
                                >
                                  {formatPct(ep.postRecovery1yCagr, 1, true)}
                                </span>
                              ) : (
                                <span className="text-slate-500">—</span>
                              )}
                            </td>
                            <td className="tabular-nums px-3 py-2 text-right">
                              {ep.postRecovery3yCagr !== null ? (
                                <span
                                  className={
                                    ep.postRecovery3yCagr >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                  }
                                >
                                  {formatPct(ep.postRecovery3yCagr, 1, true)}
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
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
