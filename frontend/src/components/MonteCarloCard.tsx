import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  DEFAULT_BLOCK_SIZE_MONTHS,
  DEFAULT_MONTE_CARLO_HORIZON_YEARS,
  DEFAULT_MONTE_CARLO_RUNS,
  DEFAULT_MONTE_CARLO_SEED,
  MONTE_CARLO_HORIZON_OPTIONS,
  MONTE_CARLO_RUN_OPTIONS,
  nextMonteCarloSeed,
  runMonteCarloSimulation,
  type MonteCarloMethod,
  type MonteCarloYearPoint,
} from '../lib/view/monteCarlo';
import type { CommonBacktestView } from '../types';
import { formatCurrency, formatPct, resolveEntryColors } from '../utils';

interface MonteCarloCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey: string;
  className?: string;
}

type FanChartScale = 'linear' | 'log';

interface FanChartDatum extends MonteCarloYearPoint {
  outerRange: [number, number];
  innerRange: [number, number];
  p10Plot: number;
  p50Plot: number;
  p90Plot: number;
}

interface FanTooltipPayloadItem {
  payload?: FanChartDatum;
}

function formatCompactCurrency(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(abs >= 1e10 ? 0 : 1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

function formatOutcomeCurrency(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1e7) return formatCompactCurrency(value);
  return formatCurrency(value, 0);
}

function parseCashflowInput(raw: string): number {
  const cleaned = raw.replace(/[$,\s]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '+') return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

function MonteCarloTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: readonly FanTooltipPayloadItem[];
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;

  const rows = [
    { label: 'P90 (Good)', value: point.p90, color: '#38bdf8', textClass: 'text-sky-300' },
    { label: 'P75', value: point.p75, color: '#6ee7b7', textClass: 'text-emerald-200' },
    { label: 'Median (P50)', value: point.p50, color: '#34d399', textClass: 'text-emerald-300 font-semibold' },
    { label: 'P25', value: point.p25, color: '#94a3b8', textClass: 'text-slate-200' },
    { label: 'P10 (Bad)', value: point.p10, color: '#fb7185', textClass: 'text-rose-300' },
  ];

  return (
    <div className="min-w-[200px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 border-b border-slate-800 pb-1.5 font-mono text-xs font-semibold text-slate-200">
        Year {point.year}
      </div>
      <div className="space-y-1">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-4 text-xs">
            <span className="flex items-center gap-1.5 text-slate-300">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: row.color }}
                aria-hidden="true"
              />
              <span>{row.label}</span>
            </span>
            <span className={`tabular-nums font-mono ${row.textClass}`}>
              {formatOutcomeCurrency(row.value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function successRateTone(rate: number): string {
  if (rate >= 0.8) return 'text-emerald-300';
  if (rate >= 0.5) return 'text-amber-300';
  return 'text-rose-400';
}

export function MonteCarloCard({
  data,
  hidden,
  selectedKey,
  className = '',
}: MonteCarloCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [method, setMethod] = useState<MonteCarloMethod>('block');
  const [runs, setRuns] = useState<number>(DEFAULT_MONTE_CARLO_RUNS);
  const [horizonYears, setHorizonYears] = useState<number>(DEFAULT_MONTE_CARLO_HORIZON_YEARS);
  const [annualCashflowInput, setAnnualCashflowInput] = useState('0');
  const [scale, setScale] = useState<FanChartScale>('linear');
  const [seed, setSeed] = useState<number>(DEFAULT_MONTE_CARLO_SEED);
  const [seriesOverride, setSeriesOverride] = useState<string | null>(null);

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const activeEntry = useMemo(() => {
    if (visibleEntries.length === 0) return null;
    if (seriesOverride) {
      const overrideMatch = visibleEntries.find((entry) => entry.ticker === seriesOverride);
      if (overrideMatch) return overrideMatch;
    }
    return (
      visibleEntries.find((entry) => entry.ticker === selectedKey) ?? visibleEntries[0] ?? null
    );
  }, [visibleEntries, seriesOverride, selectedKey]);

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const initialCapital = data.initial_capital > 0 ? data.initial_capital : 10000;
  const annualCashflow = useMemo(
    () => parseCashflowInput(annualCashflowInput),
    [annualCashflowInput]
  );

  // Only execute simulation when expanded so collapsed cards incur zero initial cost.
  const outcome = useMemo(() => {
    if (!expanded || !activeEntry) return null;
    return runMonteCarloSimulation(data.series, activeEntry.ticker, {
      method,
      runs,
      horizonYears,
      initialCapital,
      annualCashflow,
      targetBalance: initialCapital,
      blockSizeMonths: DEFAULT_BLOCK_SIZE_MONTHS,
      seed,
    });
  }, [
    expanded,
    activeEntry,
    data.series,
    method,
    runs,
    horizonYears,
    initialCapital,
    annualCashflow,
    seed,
  ]);

  const chartData = useMemo<FanChartDatum[]>(() => {
    if (!outcome || !outcome.ok) return [];
    const clamp = (v: number) => (scale === 'log' ? Math.max(v, 1) : Math.max(v, 0));
    return outcome.yearPoints.map((pt) => {
      const p10Plot = clamp(pt.p10);
      const p25Plot = clamp(pt.p25);
      const p50Plot = clamp(pt.p50);
      const p75Plot = clamp(pt.p75);
      const p90Plot = clamp(pt.p90);
      return {
        ...pt,
        outerRange: [p10Plot, p90Plot],
        innerRange: [p25Plot, p75Plot],
        p10Plot,
        p50Plot,
        p90Plot,
      };
    });
  }, [outcome, scale]);

  const handleRerun = () => {
    setSeed((prev) => nextMonteCarloSeed(prev));
  };

  const percentileRows = useMemo(() => {
    if (!outcome || !outcome.ok) return [];
    const { endingBalance, cagr } = outcome.summary;
    return [
      { label: 'P10 (Bad)', balance: endingBalance.p10, cagr: cagr.p10, tone: 'text-rose-300' },
      { label: 'P25', balance: endingBalance.p25, cagr: cagr.p25, tone: 'text-slate-200' },
      { label: 'Median (P50)', balance: endingBalance.p50, cagr: cagr.p50, tone: 'text-emerald-300 font-semibold' },
      { label: 'P75', balance: endingBalance.p75, cagr: cagr.p75, tone: 'text-emerald-200' },
      { label: 'P90 (Good)', balance: endingBalance.p90, cagr: cagr.p90, tone: 'text-sky-300' },
    ];
  }, [outcome]);

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="monte-carlo-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Monte Carlo Simulation
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Bootstrapped wealth paths &amp; sequence-of-returns risk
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
          id="monte-carlo-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {!activeEntry ? (
            <div className="flex h-[140px] items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-6 text-center text-xs text-slate-400">
              Enable at least one series above to run Monte Carlo simulations.
            </div>
          ) : (
            <>
              {/* Controls */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Bootstrap method"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    <button
                      type="button"
                      aria-pressed={method === 'block'}
                      onClick={() => setMethod('block')}
                      className={`rounded-md px-2.5 py-1 transition ${
                        method === 'block'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Block Bootstrap
                    </button>
                    <button
                      type="button"
                      aria-pressed={method === 'iid'}
                      onClick={() => setMethod('iid')}
                      className={`rounded-md px-2.5 py-1 transition ${
                        method === 'iid'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      i.i.d.
                    </button>
                  </div>

                  <div
                    role="group"
                    aria-label="Simulation runs"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    {MONTE_CARLO_RUN_OPTIONS.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={runs === opt}
                        onClick={() => setRuns(opt)}
                        className={`rounded-md px-2 py-1 font-mono transition ${
                          runs === opt
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>

                  <div
                    role="group"
                    aria-label="Simulation horizon"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    {MONTE_CARLO_HORIZON_OPTIONS.map((yrs) => (
                      <button
                        key={yrs}
                        type="button"
                        aria-pressed={horizonYears === yrs}
                        onClick={() => setHorizonYears(yrs)}
                        className={`rounded-md px-2 py-1 font-mono transition ${
                          horizonYears === yrs
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {yrs}Y
                      </button>
                    ))}
                  </div>

                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-[11px] text-slate-400">
                    <span className="whitespace-nowrap">Cashflow/yr</span>
                    <input
                      type="number"
                      step={500}
                      aria-label="Annual cashflow"
                      value={annualCashflowInput}
                      onChange={(e) => setAnnualCashflowInput(e.target.value)}
                      placeholder="0"
                      className="w-20 bg-transparent text-right font-mono text-[11px] text-slate-100 focus:outline-none"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {visibleEntries.length > 1 ? (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span>Series</span>
                      <select
                        aria-label="Simulated series"
                        value={activeEntry.ticker}
                        onChange={(e) => setSeriesOverride(e.target.value)}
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
                          backgroundColor: entryColors.get(activeEntry.ticker) ?? '#10b981',
                        }}
                      />
                      {activeEntry.label}
                    </span>
                  )}

                  <div
                    role="group"
                    aria-label="Chart scale"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    {(['linear', 'log'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={scale === mode}
                        onClick={() => setScale(mode)}
                        className={`rounded-md px-2 py-1 capitalize transition ${
                          scale === mode
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleRerun}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Re-run
                  </button>
                </div>
              </div>

              {outcome && !outcome.ok ? (
                <div className="flex h-[180px] flex-col items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-6 text-center text-xs text-slate-400">
                  <p>{outcome.message}</p>
                  <p className="mt-1 font-mono text-[11px] text-slate-500">
                    Loaded: {data.start_date} → {data.end_date}
                  </p>
                </div>
              ) : outcome && outcome.ok ? (
                <>
                  {/* KPI pills */}
                  <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                        Success Rate
                      </div>
                      <div
                        className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${successRateTone(
                          outcome.summary.successRate
                        )}`}
                      >
                        {formatPct(outcome.summary.successRate, 1)}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        ≥ {formatCompactCurrency(outcome.summary.targetBalance)}
                        {outcome.summary.depletionRate > 0
                          ? ` · ${formatPct(outcome.summary.depletionRate, 1)} depleted`
                          : ' · no depletion'}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                        P10 (Bad)
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-rose-300 tabular-nums">
                        {formatOutcomeCurrency(outcome.summary.endingBalance.p10)}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        CAGR {formatPct(outcome.summary.cagr.p10, 1, true)}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                        Median (P50)
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                        {formatOutcomeCurrency(outcome.summary.endingBalance.p50)}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        CAGR {formatPct(outcome.summary.cagr.p50, 1, true)}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                        P90 (Good)
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-sky-300 tabular-nums">
                        {formatOutcomeCurrency(outcome.summary.endingBalance.p90)}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        CAGR {formatPct(outcome.summary.cagr.p90, 1, true)}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                      <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                        P90 Max DD
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-rose-400 tabular-nums">
                        {formatPct(outcome.summary.maxDrawdown.p90Worst, 1)}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        P95 worst {formatPct(outcome.summary.maxDrawdown.p95Worst, 1)}
                      </div>
                    </div>
                  </div>

                  {/* Percentile Fan Chart */}
                  <div className="mb-3 rounded-lg border border-slate-800/70 bg-slate-950/50 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Percentile Wealth Fan ({outcome.summary.horizonYears}Y · {outcome.summary.runs} paths)
                      </span>
                      <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-sm bg-sky-400/35" />
                          P10–P90
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-sm bg-emerald-400/45" />
                          P25–P75
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-0.5 w-3 bg-emerald-400" />
                          Median
                        </span>
                        <span>
                          {outcome.summary.sourceMonths}m history ·{' '}
                          {outcome.summary.method === 'block'
                            ? `${outcome.summary.blockSizeMonths}m blocks`
                            : 'i.i.d.'}
                        </span>
                      </div>
                    </div>

                    <div className="h-[260px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart
                          data={chartData}
                          margin={{ top: 8, right: 12, left: 4, bottom: 4 }}
                        >
                          <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                          <XAxis
                            dataKey="year"
                            stroke="#64748b"
                            tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                            tickFormatter={(v: number) => `Y${v}`}
                          />
                          <YAxis
                            scale={scale}
                            domain={scale === 'log' ? [1, 'auto'] : [0, 'auto']}
                            allowDataOverflow={scale === 'log'}
                            stroke="#64748b"
                            tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                            width={68}
                            tickFormatter={(v: number) => formatCompactCurrency(v)}
                          />
                          {outcome.summary.targetBalance > 0 && (
                            <ReferenceLine
                              y={scale === 'log' ? Math.max(outcome.summary.targetBalance, 1) : outcome.summary.targetBalance}
                              stroke="#64748b"
                              strokeDasharray="4 4"
                            />
                          )}
                          <Tooltip content={<MonteCarloTooltip />} />
                          <Area
                            type="monotone"
                            dataKey="outerRange"
                            fill="#38bdf8"
                            fillOpacity={0.14}
                            stroke="none"
                            isAnimationActive={false}
                          />
                          <Area
                            type="monotone"
                            dataKey="innerRange"
                            fill="#10b981"
                            fillOpacity={0.24}
                            stroke="none"
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="p90Plot"
                            stroke="#38bdf8"
                            strokeWidth={1.1}
                            strokeDasharray="3 3"
                            strokeOpacity={0.75}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="p10Plot"
                            stroke="#fb7185"
                            strokeWidth={1.1}
                            strokeDasharray="3 3"
                            strokeOpacity={0.75}
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey="p50Plot"
                            stroke="#34d399"
                            strokeWidth={2.2}
                            dot={false}
                            isAnimationActive={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Summary Tables */}
                  <div className="grid gap-3 lg:grid-cols-2">
                    <div className="overflow-x-auto rounded-lg border border-slate-800/70 bg-slate-950/40">
                      <div className="border-b border-slate-800/80 px-3 py-2">
                        <h4 className="text-[11px] font-semibold tracking-wide text-slate-200 uppercase">
                          Ending Outcome &amp; Drawdown Percentiles
                        </h4>
                      </div>
                      <table
                        aria-label="Ending outcome percentiles"
                        className="w-full min-w-[300px] border-collapse text-left font-mono text-[11px]"
                      >
                        <thead>
                          <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[10px] tracking-wide text-slate-400 uppercase">
                            <th className="px-3 py-1.5 font-semibold">Percentile</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Ending Balance</th>
                            <th className="px-3 py-1.5 text-right font-semibold">
                              {annualCashflow !== 0 ? 'Growth Rate' : 'CAGR'}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50">
                          {percentileRows.map((row) => (
                            <tr key={row.label} className="transition hover:bg-slate-900/40">
                              <td className="px-3 py-1.5 font-sans text-slate-200">{row.label}</td>
                              <td className={`px-3 py-1.5 text-right tabular-nums ${row.tone}`}>
                                {formatOutcomeCurrency(row.balance)}
                              </td>
                              <td
                                className={`px-3 py-1.5 text-right tabular-nums ${
                                  row.cagr >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                }`}
                              >
                                {formatPct(row.cagr, 2, true)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="grid grid-cols-3 divide-x divide-slate-800/70 border-t border-slate-800/80 bg-slate-900/35 px-2 py-2 text-center font-mono text-[11px]">
                        <div>
                          <div className="text-[9px] text-slate-400 uppercase">Median MaxDD</div>
                          <div className="mt-0.5 font-semibold text-rose-300 tabular-nums">
                            {formatPct(outcome.summary.maxDrawdown.median, 1)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-slate-400 uppercase">P90 Worst DD</div>
                          <div className="mt-0.5 font-semibold text-rose-400 tabular-nums">
                            {formatPct(outcome.summary.maxDrawdown.p90Worst, 1)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-slate-400 uppercase">P95 Worst DD</div>
                          <div className="mt-0.5 font-semibold text-rose-400 tabular-nums">
                            {formatPct(outcome.summary.maxDrawdown.p95Worst, 1)}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="overflow-x-auto rounded-lg border border-slate-800/70 bg-slate-950/40">
                      <div className="border-b border-slate-800/80 px-3 py-2">
                        <h4 className="text-[11px] font-semibold tracking-wide text-slate-200 uppercase">
                          First-{outcome.summary.sorrHorizonYears}Y Sequence-of-Returns Risk
                        </h4>
                      </div>
                      <table
                        aria-label="Sequence of returns risk quartiles"
                        className="w-full min-w-[340px] border-collapse text-left font-mono text-[11px]"
                      >
                        <thead>
                          <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[10px] tracking-wide text-slate-400 uppercase">
                            <th className="px-3 py-1.5 font-semibold">Start Regime</th>
                            <th className="px-3 py-1.5 text-right font-semibold">
                              1st-{outcome.summary.sorrHorizonYears}Y Med
                            </th>
                            <th className="px-3 py-1.5 text-right font-semibold">Median Final</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Success</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50">
                          {outcome.summary.sorrQuartiles.map((q) => (
                            <tr key={q.id} className="transition hover:bg-slate-900/40">
                              <td className="px-3 py-1.5 font-sans text-slate-200">
                                <div className="font-medium">{q.label}</div>
                                <div className="font-mono text-[10px] text-slate-500">
                                  {q.runCount} runs
                                </div>
                              </td>
                              <td
                                className={`px-3 py-1.5 text-right tabular-nums ${
                                  q.first5yCagrMedian >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                }`}
                              >
                                {formatPct(q.first5yCagrMedian, 1, true)}
                              </td>
                              <td className="px-3 py-1.5 text-right text-slate-100 tabular-nums">
                                {formatOutcomeCurrency(q.medianEndingBalance)}
                              </td>
                              <td
                                className={`px-3 py-1.5 text-right font-semibold tabular-nums ${successRateTone(
                                  q.successRate
                                )}`}
                              >
                                {formatPct(q.successRate, 1)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="border-t border-slate-800/80 bg-slate-900/35 px-3 py-2 text-[10px] text-slate-400">
                        Groups paths by market return over the first{' '}
                        {outcome.summary.sorrHorizonYears} years (excluding cashflows) to show how
                        early bear vs. bull markets impact ending wealth.
                        {annualCashflow < 0 && (
                          <span className="ml-1 text-amber-300/90">
                            Withdrawals amplify early drawdown risk.
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      )}
    </div>
  );
}
