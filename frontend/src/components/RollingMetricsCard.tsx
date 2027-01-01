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
  computeRollingMetricSeries,
  computeRollingReturnsSummary,
  resolveRollingBenchmarkTicker,
  ROLLING_WINDOW_OPTIONS,
  type RollingMetricKey,
  type RollingWindowMonths,
} from '../lib/view/rollingMetrics';
import type { CommonBacktestView } from '../types';
import { downsampleSeries, formatPct, formatRatio, resolveEntryColors } from '../utils';

interface RollingMetricsCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  benchmarkTicker?: string | null;
  className?: string;
  defaultExpanded?: boolean;
}

interface MetricOption {
  key: RollingMetricKey;
  label: string;
  isPct: boolean;
  showSign?: boolean;
  description: string;
}

const METRIC_OPTIONS: readonly MetricOption[] = [
  {
    key: 'cagr',
    label: 'CAGR',
    isPct: true,
    showSign: true,
    description: 'Annualized rolling return',
  },
  {
    key: 'volatility',
    label: 'Volatility',
    isPct: true,
    description: 'Annualized daily return volatility',
  },
  {
    key: 'sharpe',
    label: 'Sharpe',
    isPct: false,
    description: 'Excess return per unit of total volatility',
  },
  {
    key: 'sortino',
    label: 'Sortino',
    isPct: false,
    description: 'Excess return per unit of downside volatility',
  },
  {
    key: 'beta',
    label: 'Beta',
    isPct: false,
    description: 'Sensitivity relative to benchmark',
  },
  {
    key: 'correlation',
    label: 'Correlation',
    isPct: false,
    description: 'Daily return correlation with benchmark',
  },
];

const METRIC_BY_KEY = new Map<RollingMetricKey, MetricOption>(
  METRIC_OPTIONS.map((opt) => [opt.key, opt])
);

interface RollingTooltipEntry {
  dataKey?: string | number;
  name?: string | number;
  value?: number | string | null;
  color?: string;
}

interface RollingTooltipProps {
  active?: boolean;
  payload?: readonly RollingTooltipEntry[];
  label?: string | number;
  metric: MetricOption;
  windowMonths: RollingWindowMonths;
}

function RollingMetricsTooltip({
  active,
  payload,
  label,
  metric,
  windowMonths,
}: RollingTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const sorted = [...payload]
    .filter((p) => typeof p.value === 'number' && Number.isFinite(p.value))
    .sort((a, b) => Number(b.value) - Number(a.value));
  if (sorted.length === 0) return null;

  return (
    <div className="min-w-[200px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 border-b border-slate-800 pb-1.5">
        <div className="font-mono text-xs font-semibold text-slate-200">{String(label)}</div>
        <div className="mt-0.5 text-[11px] text-slate-400">
          {windowMonths}m rolling {metric.label}
        </div>
      </div>
      <div className="space-y-1">
        {sorted.map((entry) => {
          const val = Number(entry.value);
          const formatted = metric.isPct
            ? formatPct(val / 100, 2, metric.showSign)
            : formatRatio(val);
          const valueColor =
            metric.key === 'cagr' || metric.key === 'sharpe' || metric.key === 'sortino'
              ? val >= 0
                ? 'text-emerald-300'
                : 'text-rose-300'
              : 'text-slate-100';

          return (
            <div
              key={String(entry.dataKey)}
              className="flex items-center justify-between gap-4 text-xs"
            >
              <span className="flex min-w-0 items-center gap-1.5 font-mono text-slate-300">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: entry.color }}
                />
                <span className="truncate">{String(entry.name)}</span>
              </span>
              <span className={`tabular-nums font-mono font-medium ${valueColor}`}>
                {formatted}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function RollingMetricsCard({
  data,
  hidden,
  benchmarkTicker = null,
  className = '',
  defaultExpanded = false,
}: RollingMetricsCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [metric, setMetric] = useState<RollingMetricKey>('cagr');
  const [windowMonths, setWindowMonths] = useState<RollingWindowMonths>(36);
  const [summaryTicker, setSummaryTicker] = useState<string | null>(null);

  const activeMetric = METRIC_BY_KEY.get(metric) ?? METRIC_OPTIONS[0];
  const needsBenchmark = metric === 'beta' || metric === 'correlation';

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const resolvedSummaryEntry = useMemo(() => {
    if (visibleEntries.length === 0) return null;
    if (summaryTicker) {
      const found = visibleEntries.find((entry) => entry.ticker === summaryTicker);
      if (found) return found;
    }
    return visibleEntries[0];
  }, [visibleEntries, summaryTicker]);

  const summaryRows = useMemo(
    () =>
      resolvedSummaryEntry
        ? computeRollingReturnsSummary(data.series, resolvedSummaryEntry.ticker)
        : [],
    [data.series, resolvedSummaryEntry]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const resolvedBenchmark = useMemo(
    () => resolveRollingBenchmarkTicker(data.entries, benchmarkTicker),
    [data.entries, benchmarkTicker]
  );

  const benchmarkLabel = useMemo(() => {
    if (!resolvedBenchmark) return null;
    return (
      data.entries.find((entry) => entry.ticker === resolvedBenchmark)?.label ?? resolvedBenchmark
    );
  }, [data.entries, resolvedBenchmark]);

  const result = useMemo(
    () =>
      computeRollingMetricSeries(
        data.series,
        visibleEntries.map((entry) => entry.ticker),
        metric,
        windowMonths,
        data.risk_free_rate_pct,
        resolvedBenchmark
      ),
    [data.series, visibleEntries, metric, windowMonths, data.risk_free_rate_pct, resolvedBenchmark]
  );

  const chartData = useMemo(
    () =>
      downsampleSeries(result.points).map((point) => {
        const row: Record<string, string | number | null> = { date: point.date };
        for (const entry of visibleEntries) {
          const raw = point.values[entry.ticker];
          row[entry.ticker] =
            raw === null || raw === undefined
              ? null
              : activeMetric.isPct
                ? raw * 100
                : raw;
        }
        return row;
      }),
    [result.points, visibleEntries, activeMetric.isPct]
  );

  const renderEmptyMessage = (): string | null => {
    if (visibleEntries.length === 0) {
      return 'Enable at least one series above to plot rolling metrics.';
    }
    if (needsBenchmark && !resolvedBenchmark) {
      return 'Add a benchmark series to compute rolling Beta and Correlation.';
    }
    if (!result.hasSufficientHistory) {
      const approxMonths = Math.floor(Math.max(0, result.seriesLength - 1) / 21);
      return `This window has ~${approxMonths} months (${result.seriesLength} trading days), which is shorter than the selected ${windowMonths}m (${result.windowDays}-day) rolling window. Try a shorter window or wider date range.`;
    }
    if (chartData.length === 0) {
      return 'Not enough overlapping data points for the selected rolling window.';
    }
    return null;
  };

  const emptyMessage = expanded ? renderEmptyMessage() : null;

  const yDomain: [number | 'auto', number | 'auto'] =
    metric === 'correlation'
      ? [-1, 1]
      : metric === 'volatility'
        ? [0, 'auto']
        : ['auto', 'auto'];

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="rolling-metrics-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Rolling Metrics
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Sliding-window stability for returns, risk, and benchmark sensitivity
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
          id="rolling-metrics-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Rolling metric"
                className="inline-flex flex-wrap rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
              >
                {METRIC_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={metric === opt.key}
                    onClick={() => setMetric(opt.key)}
                    className={`rounded-md px-2.5 py-1 transition ${
                      metric === opt.key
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
                aria-label="Rolling window"
                className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
              >
                {ROLLING_WINDOW_OPTIONS.map((months) => (
                  <button
                    key={months}
                    type="button"
                    aria-pressed={windowMonths === months}
                    onClick={() => setWindowMonths(months)}
                    className={`rounded-md px-2.5 py-1 font-mono transition ${
                      windowMonths === months
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {months}m
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
              <span>{activeMetric.description}</span>
              {needsBenchmark && benchmarkLabel && (
                <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-semibold text-slate-200">
                  vs {benchmarkLabel}
                </span>
              )}
            </div>
          </div>

          {emptyMessage ? (
            <div className="flex h-[220px] items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-6 text-center text-xs text-slate-400">
              {emptyMessage}
            </div>
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={chartData}
                  margin={{ top: 8, right: 12, left: 4, bottom: 4 }}
                >
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="date"
                    stroke="#64748b"
                    tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                    tickMargin={8}
                    minTickGap={48}
                    tickFormatter={(v: string) => v.slice(0, 7)}
                  />
                  <YAxis
                    stroke="#64748b"
                    tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                    width={62}
                    domain={yDomain}
                    tickFormatter={(v: number) =>
                      activeMetric.isPct ? `${v.toFixed(0)}%` : v.toFixed(2)
                    }
                  />
                  {metric !== 'volatility' && <ReferenceLine y={0} stroke="#475569" />}
                  {metric === 'beta' && (
                    <ReferenceLine y={1} stroke="#334155" strokeDasharray="4 4" />
                  )}
                  <Tooltip
                    content={({ active, payload, label }) => (
                      <RollingMetricsTooltip
                        active={active}
                        payload={payload as readonly RollingTooltipEntry[] | undefined}
                        label={label}
                        metric={activeMetric}
                        windowMonths={windowMonths}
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
                      strokeWidth={entry.kind === 'backtest' ? 2.2 : 1.5}
                      strokeOpacity={0.9}
                      dot={false}
                      connectNulls={false}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}

          {resolvedSummaryEntry && (
            <section
              aria-label="Rolling Returns Summary"
              className="mt-4 border-t border-slate-800/80 pt-3.5"
            >
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-[11px] font-semibold tracking-wide text-slate-200 uppercase">
                    Rolling Returns Summary
                  </h4>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Annualized rolling CAGR distribution across holding horizons
                  </p>
                </div>

                {visibleEntries.length > 1 ? (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span>Series</span>
                    <select
                      aria-label="Summary table series"
                      value={resolvedSummaryEntry.ticker}
                      onChange={(e) => setSummaryTicker(e.target.value)}
                      className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-1 font-mono text-[11px] text-slate-200 focus:border-slate-500 focus:outline-none"
                    >
                      {visibleEntries.map((entry) => (
                        <option key={entry.ticker} value={entry.ticker}>
                          {entry.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-200">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor: entryColors.get(resolvedSummaryEntry.ticker) ?? '#94a3b8',
                      }}
                    />
                    {resolvedSummaryEntry.label}
                  </span>
                )}
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-800/70 bg-slate-950/40">
                <table className="w-full min-w-[520px] border-collapse text-left font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[10px] tracking-wide text-slate-400 uppercase">
                      <th className="px-3 py-2 font-semibold">Horizon</th>
                      <th className="px-3 py-2 text-right font-semibold">Windows</th>
                      <th className="px-3 py-2 text-right font-semibold">Worst</th>
                      <th className="px-3 py-2 text-right font-semibold">Median</th>
                      <th className="px-3 py-2 text-right font-semibold">Avg</th>
                      <th className="px-3 py-2 text-right font-semibold">Best</th>
                      <th className="px-3 py-2 text-right font-semibold">% Negative</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50">
                    {summaryRows.map((row) => {
                      const unavailable = row.windowCount === 0;
                      const signedColor = (value: number | null) =>
                        value === null
                          ? 'text-slate-600'
                          : value >= 0
                            ? 'text-emerald-300'
                            : 'text-rose-300';
                      return (
                        <tr
                          key={row.years}
                          title={
                            unavailable
                              ? `Requires at least ${Math.round(row.years * 252) + 1} trading days of history`
                              : undefined
                          }
                          className={
                            unavailable
                              ? 'text-slate-600 opacity-60'
                              : 'transition hover:bg-slate-900/40'
                          }
                        >
                          <td className="px-3 py-1.5 font-semibold text-slate-200">
                            <span className={unavailable ? 'text-slate-500' : undefined}>
                              {row.years}Y
                            </span>
                          </td>
                          <td
                            className={`px-3 py-1.5 text-right tabular-nums ${
                              unavailable ? 'text-slate-600' : 'text-slate-300'
                            }`}
                          >
                            {unavailable ? '—' : row.windowCount.toLocaleString('en-US')}
                          </td>
                          <td
                            className={`px-3 py-1.5 text-right tabular-nums ${signedColor(row.min)}`}
                          >
                            {row.min === null ? '—' : formatPct(row.min, 2, true)}
                          </td>
                          <td
                            className={`px-3 py-1.5 text-right tabular-nums ${signedColor(row.median)}`}
                          >
                            {row.median === null ? '—' : formatPct(row.median, 2, true)}
                          </td>
                          <td
                            className={`px-3 py-1.5 text-right tabular-nums ${signedColor(row.mean)}`}
                          >
                            {row.mean === null ? '—' : formatPct(row.mean, 2, true)}
                          </td>
                          <td
                            className={`px-3 py-1.5 text-right tabular-nums ${signedColor(row.max)}`}
                          >
                            {row.max === null ? '—' : formatPct(row.max, 2, true)}
                          </td>
                          <td
                            className={`px-3 py-1.5 text-right tabular-nums ${
                              row.pctNegative === null
                                ? 'text-slate-600'
                                : row.pctNegative > 0
                                  ? 'text-rose-300'
                                  : 'text-emerald-300'
                            }`}
                          >
                            {row.pctNegative === null ? '—' : formatPct(row.pctNegative, 1)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
