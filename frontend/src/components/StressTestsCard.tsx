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
  computeStressTestResult,
  evaluateStressRegimes,
  selectDefaultStressRegimeId,
} from '../lib/view/stressTests';
import type { CommonBacktestView } from '../types';
import { downsampleSeries, formatPct, formatRatio, resolveEntryColors } from '../utils';

interface StressTestsCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  className?: string;
  defaultExpanded?: boolean;
}

interface TooltipEntry {
  dataKey?: string | number;
  name?: string | number;
  value?: number | string | null;
  color?: string;
}

function StressTooltip({
  active,
  payload,
  label,
  kind,
}: {
  active?: boolean;
  payload?: readonly TooltipEntry[];
  label?: string | number;
  kind: 'growth' | 'drawdown';
}) {
  if (!active || !payload || payload.length === 0) return null;
  const sorted = [...payload]
    .filter((p) => typeof p.value === 'number' && Number.isFinite(p.value))
    .sort((a, b) =>
      kind === 'growth' ? Number(b.value) - Number(a.value) : Number(a.value) - Number(b.value)
    );
  if (sorted.length === 0) return null;

  return (
    <div className="min-w-[200px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 border-b border-slate-800 pb-1.5 font-mono text-xs font-semibold text-slate-200">
        {String(label)}
      </div>
      <div className="space-y-1">
        {sorted.map((entry) => {
          const val = Number(entry.value);
          return (
            <div
              key={String(entry.dataKey)}
              className="flex items-center justify-between gap-4 text-xs"
            >
              <span className="flex items-center gap-1.5 font-mono text-slate-300">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: entry.color }}
                />
                {String(entry.name)}
              </span>
              <span
                className={`tabular-nums font-mono font-medium ${
                  kind === 'drawdown'
                    ? 'text-rose-300'
                    : val >= 100
                      ? 'text-emerald-300'
                      : 'text-rose-300'
                }`}
              >
                {kind === 'growth' ? val.toFixed(1) : formatPct(val / 100, 2)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function formatAxisDate(dateStr: string, spanYears: boolean): string {
  return spanYears ? dateStr.slice(0, 7) : dateStr.slice(5);
}

export function StressTestsCard({
  data,
  hidden,
  className = '',
  defaultExpanded = false,
}: StressTestsCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [selectedRegimeId, setSelectedRegimeId] = useState<string | null>(null);

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const visibleTickers = useMemo(
    () => visibleEntries.map((entry) => entry.ticker),
    [visibleEntries]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const regimeAvailabilities = useMemo(
    () => evaluateStressRegimes(data.series, visibleTickers),
    [data.series, visibleTickers]
  );

  const unavailableCount = useMemo(
    () => regimeAvailabilities.filter((info) => info.availability === 'unavailable').length,
    [regimeAvailabilities]
  );

  const visibleRegimes = useMemo(
    () =>
      showUnavailable
        ? regimeAvailabilities
        : regimeAvailabilities.filter((info) => info.availability !== 'unavailable'),
    [regimeAvailabilities, showUnavailable]
  );

  const defaultRegimeId = useMemo(
    () => selectDefaultStressRegimeId(regimeAvailabilities),
    [regimeAvailabilities]
  );

  const activeRegimeInfo = useMemo(() => {
    if (selectedRegimeId) {
      const explicit = regimeAvailabilities.find(
        (info) => info.preset.id === selectedRegimeId && info.availability !== 'unavailable'
      );
      if (explicit) return explicit;
    }
    if (!defaultRegimeId) return null;
    return regimeAvailabilities.find((info) => info.preset.id === defaultRegimeId) ?? null;
  }, [regimeAvailabilities, selectedRegimeId, defaultRegimeId]);

  const result = useMemo(() => {
    if (!activeRegimeInfo) return null;
    return computeStressTestResult(
      data.series,
      visibleTickers,
      activeRegimeInfo.preset,
      data.risk_free_rate_pct
    );
  }, [activeRegimeInfo, data.series, data.risk_free_rate_pct, visibleTickers]);

  const sampledChartRows = useMemo(() => {
    if (!result || result.chartPoints.length === 0) return [];
    const sampled = downsampleSeries(result.chartPoints);
    return sampled.map((pt) => {
      const growthRow: Record<string, number | string> = { date: pt.date };
      const ddRow: Record<string, number | string> = { date: pt.date };
      for (const ticker of visibleTickers) {
        if (typeof pt.growth[ticker] === 'number') {
          growthRow[ticker] = pt.growth[ticker];
        }
        if (typeof pt.drawdowns[ticker] === 'number') {
          ddRow[ticker] = pt.drawdowns[ticker] * 100;
        }
      }
      return { growthRow, ddRow };
    });
  }, [result, visibleTickers]);

  const growthData = useMemo(() => sampledChartRows.map((r) => r.growthRow), [sampledChartRows]);
  const drawdownData = useMemo(() => sampledChartRows.map((r) => r.ddRow), [sampledChartRows]);

  const spanYears = useMemo(() => {
    if (!result?.overlapStartDate || !result?.overlapEndDate) return true;
    return result.overlapStartDate.slice(0, 4) !== result.overlapEndDate.slice(0, 4);
  }, [result?.overlapStartDate, result?.overlapEndDate]);

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="stress-tests-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Stress Tests
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Historical market shocks &amp; economic eras (Growth of 100 &amp; drawdown)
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
          id="stress-tests-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {visibleEntries.length === 0 ? (
            <div className="flex h-[120px] items-center justify-center text-xs text-slate-400">
              Enable at least one series above to compare historical stress regimes.
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div
                  role="group"
                  aria-label="Historical stress regimes"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {visibleRegimes.map((info) => {
                    const isUnavailable = info.availability === 'unavailable';
                    const isPartial = info.availability === 'partial';
                    const isSelected = !isUnavailable && activeRegimeInfo?.preset.id === info.preset.id;
                    const title = isUnavailable
                      ? `${info.preset.label} (${info.preset.startDate} → ${info.preset.endDate}) — outside loaded history`
                      : isPartial
                        ? `${info.preset.label} — partial overlap (${info.overlapStartDate} → ${info.overlapEndDate})`
                        : `${info.preset.label} (${info.preset.startDate} → ${info.preset.endDate})`;

                    return (
                      <button
                        key={info.preset.id}
                        type="button"
                        disabled={isUnavailable}
                        aria-pressed={isSelected}
                        title={title}
                        onClick={() => setSelectedRegimeId(info.preset.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                          isUnavailable
                            ? 'cursor-not-allowed border-dashed border-slate-800 bg-slate-950/40 text-slate-600'
                            : isSelected
                              ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                              : 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-600 hover:text-slate-100'
                        }`}
                      >
                        {isPartial && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                            aria-hidden="true"
                          />
                        )}
                        {info.preset.shortLabel}
                      </button>
                    );
                  })}
                </div>

                {unavailableCount > 0 && (
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-400 select-none hover:text-slate-200">
                    <input
                      type="checkbox"
                      checked={showUnavailable}
                      onChange={(e) => setShowUnavailable(e.target.checked)}
                      className="h-3.5 w-3.5 cursor-pointer rounded accent-emerald-500"
                    />
                    <span>Show unavailable periods</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {unavailableCount}
                    </span>
                  </label>
                )}
              </div>

              {!result || !activeRegimeInfo ? (
                <div className="flex h-[120px] flex-col items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-4 text-center text-xs text-slate-400">
                  <p>No historical stress regimes overlap the loaded date window.</p>
                  <p className="mt-1 font-mono text-[11px] text-slate-500">
                    Loaded: {data.start_date} → {data.end_date}
                  </p>
                </div>
              ) : (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/70 bg-slate-950/50 px-3 py-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">
                          {result.preset.label}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {result.preset.startDate} → {result.preset.endDate}
                        </span>
                        {result.availability === 'partial' && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                            Partial: {result.overlapStartDate} → {result.overlapEndDate}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {result.preset.description}
                      </p>
                    </div>
                  </div>

                  <div className="mb-4 overflow-x-auto rounded-lg border border-slate-800/70">
                    <table
                      aria-label="Stress test metrics"
                      className="w-full min-w-[520px] border-collapse text-left text-xs"
                    >
                      <thead className="bg-slate-950/90">
                        <tr className="border-b border-slate-800/80 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                          <th className="px-3 py-2">Series</th>
                          <th className="px-3 py-2 text-right">Total Return</th>
                          <th className="px-3 py-2 text-right">Max DD</th>
                          <th className="px-3 py-2 text-right">Ann. Vol</th>
                          <th className="px-3 py-2 text-right">Sharpe</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/50 font-mono">
                        {visibleEntries.map((entry) => {
                          const m = result.metricsByTicker[entry.ticker];
                          const color = entryColors.get(entry.ticker) ?? '#94a3b8';
                          return (
                            <tr key={entry.ticker} className="transition hover:bg-slate-800/25">
                              <td className="px-3 py-2 font-sans text-xs font-medium text-slate-200">
                                <span className="inline-flex items-center gap-2">
                                  <span
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: color }}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{entry.label}</span>
                                  {m?.partial && (
                                    <span
                                      className="rounded bg-amber-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-amber-300"
                                      title={`Partial series overlap: ${m.startDate} → ${m.endDate}`}
                                    >
                                      partial
                                    </span>
                                  )}
                                </span>
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right font-semibold">
                                {m ? (
                                  <span
                                    className={
                                      m.totalReturn >= 0 ? 'text-emerald-300' : 'text-rose-400'
                                    }
                                  >
                                    {formatPct(m.totalReturn, 2, true)}
                                  </span>
                                ) : (
                                  <span className="text-slate-500">—</span>
                                )}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right font-semibold text-rose-400">
                                {m ? formatPct(m.maxDrawdown, 2) : <span className="text-slate-500">—</span>}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-300">
                                {m ? (
                                  formatPct(m.annualizedVolatility, 2)
                                ) : (
                                  <span className="text-slate-500">—</span>
                                )}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-200">
                                {m ? formatRatio(m.sharpeRatio) : <span className="text-slate-500">—</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {growthData.length > 1 && (
                    <div className="space-y-3">
                      <div className="rounded-lg border border-slate-800/70 bg-slate-950/50 p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Growth of 100
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            Normalized to 100 at regime start
                          </span>
                        </div>
                        <div className="h-[220px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart
                              data={growthData}
                              margin={{ top: 6, right: 10, left: 2, bottom: 2 }}
                            >
                              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                              <XAxis
                                dataKey="date"
                                stroke="#64748b"
                                tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                                tickFormatter={(v: string) => formatAxisDate(v, spanYears)}
                                minTickGap={36}
                              />
                              <YAxis
                                stroke="#64748b"
                                tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                                width={48}
                                domain={['auto', 'auto']}
                                tickFormatter={(v: number) => `${v.toFixed(0)}`}
                              />
                              <ReferenceLine y={100} stroke="#475569" strokeDasharray="3 3" />
                              <Tooltip
                                content={({ active, payload, label }) => (
                                  <StressTooltip
                                    active={active}
                                    payload={payload as readonly TooltipEntry[] | undefined}
                                    label={label}
                                    kind="growth"
                                  />
                                )}
                              />
                              {visibleEntries.map((entry) => (
                                <Line
                                  key={entry.ticker}
                                  type="monotone"
                                  dataKey={entry.ticker}
                                  name={entry.label}
                                  stroke={entryColors.get(entry.ticker) ?? '#94a3b8'}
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

                      <div className="rounded-lg border border-slate-800/70 bg-slate-950/50 p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Regime Drawdown
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            Peak-to-trough within window
                          </span>
                        </div>
                        <div className="h-[130px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart
                              data={drawdownData}
                              margin={{ top: 6, right: 10, left: 2, bottom: 2 }}
                            >
                              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                              <XAxis
                                dataKey="date"
                                stroke="#64748b"
                                tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                                tickFormatter={(v: string) => formatAxisDate(v, spanYears)}
                                minTickGap={36}
                              />
                              <YAxis
                                stroke="#64748b"
                                tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                                width={48}
                                domain={['auto', 0]}
                                tickFormatter={(v: number) => `${v.toFixed(0)}%`}
                              />
                              <ReferenceLine y={0} stroke="#334155" />
                              <Tooltip
                                content={({ active, payload, label }) => (
                                  <StressTooltip
                                    active={active}
                                    payload={payload as readonly TooltipEntry[] | undefined}
                                    label={label}
                                    kind="drawdown"
                                  />
                                )}
                              />
                              {visibleEntries.map((entry) => (
                                <Line
                                  key={entry.ticker}
                                  type="monotone"
                                  dataKey={entry.ticker}
                                  name={entry.label}
                                  stroke={entryColors.get(entry.ticker) ?? '#94a3b8'}
                                  strokeWidth={1.75}
                                  dot={false}
                                  connectNulls
                                  isAnimationActive={false}
                                />
                              ))}
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
