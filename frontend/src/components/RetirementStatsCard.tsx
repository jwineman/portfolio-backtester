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
  computeRetirementStats,
  computeStartYearSensitivity,
  extractMonthlyReturns,
  FIXED_WITHDRAWAL_RATES,
  resolveRetirementSeriesEntry,
  RETIREMENT_HORIZONS,
  type RetirementHorizonYears,
  type StartYearRow,
  type StartYearStatus,
} from '../lib/view/retirementStats';
import type { CommonBacktestView } from '../types';
import { formatCurrency, formatPct, resolveEntryColors } from '../utils';

interface RetirementStatsCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey?: string;
  className?: string;
  defaultExpanded?: boolean;
}

const STATUS_COLOR: Record<StartYearStatus, string> = {
  preserved: '#10b981', // emerald-500
  survived: '#f59e0b', // amber-500
  depleted: '#f43f5e', // rose-500
};

const STATUS_LABEL: Record<StartYearStatus, string> = {
  preserved: 'Preserved',
  survived: 'Survived',
  depleted: 'Depleted',
};

const STATUS_BADGE_CLASS: Record<StartYearStatus, string> = {
  preserved: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  survived: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  depleted: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
};

function formatCompactCurrency(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(0)}k`;
  return `$${Math.round(value)}`;
}

interface StartYearTooltipProps {
  active?: boolean;
  payload?: readonly { payload?: StartYearRow }[];
  initialBalance: number;
}

function StartYearTooltip({ active, payload, initialBalance }: StartYearTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="min-w-[200px] max-w-[calc(100vw-3rem)] rounded-xl border border-slate-700/90 bg-slate-950/95 p-3 shadow-2xl backdrop-blur">
      <div className="mb-2 flex items-center justify-between gap-3 border-b border-slate-800 pb-1.5">
        <span className="font-mono text-xs font-semibold text-slate-200">
          {row.startYear} → {row.endYear}
          {row.isPartial ? ' (partial)' : ''}
        </span>
        <span
          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${STATUS_BADGE_CLASS[row.status]}`}
        >
          {STATUS_LABEL[row.status]}
        </span>
      </div>
      <div className="space-y-1 font-mono text-xs">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Ending Balance</span>
          <span className="tabular-nums font-semibold text-slate-100">
            {formatCurrency(row.endingBalance)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Initial</span>
          <span className="tabular-nums text-slate-300">{formatCurrency(initialBalance)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Span</span>
          <span className="tabular-nums text-slate-300">{row.years.toFixed(1)}y</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Balance CAGR</span>
          <span className="tabular-nums text-slate-200">
            {row.cagr === null ? '—' : formatPct(row.cagr, 2, true)}
          </span>
        </div>
        {row.depletedAfterMonths !== null && (
          <div className="flex items-center justify-between gap-4 text-rose-300">
            <span>Depleted after</span>
            <span className="tabular-nums">{(row.depletedAfterMonths / 12).toFixed(1)}y</span>
          </div>
        )}
      </div>
    </div>
  );
}

function survivalPctColor(rate: number | null): string {
  if (rate === null) return 'text-slate-600';
  if (rate >= 0.95) return 'text-emerald-300';
  if (rate >= 0.75) return 'text-amber-300';
  return 'text-rose-300';
}

export function RetirementStatsCard({
  data,
  hidden,
  selectedKey = '',
  className = '',
  defaultExpanded = false,
}: RetirementStatsCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [overrideTicker, setOverrideTicker] = useState<string | null>(null);
  const [selectedHorizon, setSelectedHorizon] = useState<RetirementHorizonYears | null>(null);
  const [withdrawalRatePct, setWithdrawalRatePct] = useState<number>(4);
  const [showCashflowOptions, setShowCashflowOptions] = useState(false);
  const [annualContribution, setAnnualContribution] = useState<number>(0);
  const [annualGrowthPct, setAnnualGrowthPct] = useState<number>(0);

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const activeEntry = useMemo(
    () =>
      resolveRetirementSeriesEntry(
        data.entries,
        hidden,
        overrideTicker && visibleEntries.some((e) => e.ticker === overrideTicker)
          ? overrideTicker
          : selectedKey
      ),
    [data.entries, hidden, overrideTicker, visibleEntries, selectedKey]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const initialBalance =
    Number.isFinite(data.initial_capital) && data.initial_capital > 0
      ? data.initial_capital
      : 10000;

  const monthlyReturns = useMemo(
    () => (activeEntry ? extractMonthlyReturns(data.series, activeEntry.ticker) : []),
    [data.series, activeEntry]
  );

  const stats = useMemo(() => computeRetirementStats(monthlyReturns), [monthlyReturns]);

  const activeHorizon: RetirementHorizonYears = selectedHorizon ?? stats.defaultHorizon;

  const activeHorizonRow = useMemo(
    () => stats.horizons.find((row) => row.years === activeHorizon) ?? stats.horizons[2],
    [stats.horizons, activeHorizon]
  );

  const startYearRows = useMemo(
    () =>
      computeStartYearSensitivity(monthlyReturns, {
        initialBalance,
        horizonYears: activeHorizon,
        withdrawalRate: Math.max(0, withdrawalRatePct) / 100,
        annualContribution: showCashflowOptions ? Math.max(0, annualContribution) : 0,
        annualCashflowGrowthPct: showCashflowOptions ? annualGrowthPct : 0,
      }),
    [
      monthlyReturns,
      initialBalance,
      activeHorizon,
      withdrawalRatePct,
      showCashflowOptions,
      annualContribution,
      annualGrowthPct,
    ]
  );

  const badgeText =
    stats.badgeHorizon !== null && stats.badgeWorstSwr !== null
      ? `SWR ${stats.badgeHorizon}Y: ${formatPct(stats.badgeWorstSwr, 2)}`
      : null;

  const handleWithdrawalInput = (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setWithdrawalRatePct(0);
      return;
    }
    setWithdrawalRatePct(Math.max(0, Math.min(50, parsed)));
  };

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="retirement-stats-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
              Withdrawal &amp; Retirement Stats
            </h3>
            {badgeText ? (
              <span className="rounded-md border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 tabular-nums">
                {badgeText}
              </span>
            ) : (
              stats.monthCount > 0 && (
                <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300 tabular-nums">
                  {stats.monthCount}m &lt; 10Y
                </span>
              )
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Safe &amp; perpetual withdrawal rates (SWR / PWR) and start-year sensitivity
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
          id="retirement-stats-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {!activeEntry ? (
            <div className="flex h-[120px] items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-4 text-center text-xs text-slate-400">
              Enable at least one series above to compute withdrawal statistics.
            </div>
          ) : monthlyReturns.length === 0 ? (
            <div className="flex h-[120px] items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-4 text-center text-xs text-slate-400">
              Not enough monthly price history to compute withdrawal statistics.
            </div>
          ) : (
            <div className="space-y-4">
              {/* Controls bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Retirement horizon"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    {RETIREMENT_HORIZONS.map((years) => {
                      const row = stats.horizons.find((h) => h.years === years);
                      const hasCohorts = (row?.cohortCount ?? 0) > 0;
                      const isActive = activeHorizon === years;
                      return (
                        <button
                          key={years}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => setSelectedHorizon(years)}
                          title={
                            hasCohorts
                              ? `${years}Y horizon (${row?.cohortCount ?? 0} rolling cohorts)`
                              : `${years}Y horizon (shorter history — start-year chart shows partial cohorts)`
                          }
                          className={`rounded-md px-2.5 py-1 font-mono transition ${
                            isActive
                              ? 'bg-slate-800 text-slate-100'
                              : hasCohorts
                                ? 'text-slate-400 hover:text-slate-200'
                                : 'text-slate-600 hover:text-slate-400'
                          }`}
                        >
                          {years}Y
                        </button>
                      );
                    })}
                  </div>

                  <div
                    role="group"
                    aria-label="Withdrawal rate presets"
                    className="inline-flex items-center gap-0.5 rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    {FIXED_WITHDRAWAL_RATES.map((rate) => {
                      const pct = rate * 100;
                      const isSelected = Math.abs(withdrawalRatePct - pct) < 1e-6;
                      return (
                        <button
                          key={pct}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setWithdrawalRatePct(pct)}
                          className={`rounded-md px-2 py-1 font-mono transition ${
                            isSelected
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {pct}%
                        </button>
                      );
                    })}
                    <label className="inline-flex items-center gap-1 px-1.5 font-mono text-[11px] text-slate-400">
                      <span className="sr-only">Custom withdrawal rate (%)</span>
                      <input
                        type="number"
                        aria-label="Custom withdrawal rate"
                        min={0}
                        max={50}
                        step={0.25}
                        value={withdrawalRatePct}
                        onChange={(e) => handleWithdrawalInput(e.target.value)}
                        className="w-12 rounded bg-slate-900 px-1 py-0.5 text-right font-mono text-[11px] text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500/60"
                      />
                      <span>%</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    aria-pressed={showCashflowOptions}
                    onClick={() => setShowCashflowOptions((prev) => !prev)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      showCashflowOptions
                        ? 'border-slate-600 bg-slate-800 text-slate-100'
                        : 'border-slate-700/80 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    + Cashflow
                  </button>
                </div>

                {visibleEntries.length > 1 ? (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                    <span>Series</span>
                    <select
                      aria-label="Retirement stats series"
                      value={activeEntry.ticker}
                      onChange={(e) => setOverrideTicker(e.target.value)}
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
                        backgroundColor: entryColors.get(activeEntry.ticker) ?? '#94a3b8',
                      }}
                    />
                    {activeEntry.label}
                  </span>
                )}
              </div>

              {showCashflowOptions && (
                <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2 text-[11px] text-slate-300">
                  <label className="inline-flex items-center gap-2">
                    <span className="text-slate-400">Annual Contribution ($)</span>
                    <input
                      type="number"
                      aria-label="Annual contribution"
                      min={0}
                      step={500}
                      value={annualContribution}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setAnnualContribution(Number.isFinite(val) ? Math.max(0, val) : 0);
                      }}
                      className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-right font-mono text-slate-100 focus:border-slate-500 focus:outline-none"
                    />
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <span className="text-slate-400">Annual Cashflow Growth (%)</span>
                    <input
                      type="number"
                      aria-label="Annual cashflow growth"
                      min={-10}
                      max={20}
                      step={0.5}
                      value={annualGrowthPct}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setAnnualGrowthPct(
                          Number.isFinite(val) ? Math.max(-10, Math.min(20, val)) : 0
                        );
                      }}
                      className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-right font-mono text-slate-100 focus:border-slate-500 focus:outline-none"
                    />
                  </label>
                  <span className="font-mono text-[10px] text-slate-500">
                    Applies to Start-Year Sensitivity (follows active Nominal / Real CPI mode)
                  </span>
                </div>
              )}

              {stats.badgeHorizon === null && stats.monthCount > 0 && (
                <div
                  role="note"
                  className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200/90"
                >
                  Loaded window has{' '}
                  <span className="font-mono font-semibold">
                    {(stats.monthCount / 12).toFixed(1)} yrs ({stats.monthCount} mos)
                  </span>{' '}
                  — at least <span className="font-mono font-semibold">10 yrs (120 mos)</span> is
                  needed for full SWR/PWR cohorts. Hide shorter-history series or extend the date
                  range to populate these tables; partial start-year cohorts are shown below.
                </div>
              )}

              {/* SWR / PWR & Survival tables */}
              <div className="grid gap-3 lg:grid-cols-3">
                <section
                  aria-label="SWR and PWR by Horizon"
                  className="overflow-x-auto rounded-lg border border-slate-800/70 bg-slate-950/40 lg:col-span-2"
                >
                  <table className="w-full min-w-[440px] border-collapse text-left font-mono text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[10px] tracking-wide text-slate-400 uppercase">
                        <th className="px-3 py-2 font-semibold">Horizon</th>
                        <th className="px-3 py-2 text-right font-semibold">Cohorts</th>
                        <th className="px-3 py-2 text-right font-semibold">Worst SWR</th>
                        <th className="px-3 py-2 text-right font-semibold">Median SWR</th>
                        <th className="px-3 py-2 text-right font-semibold">Worst PWR</th>
                        <th className="px-3 py-2 text-right font-semibold">Median PWR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50">
                      {stats.horizons.map((row) => {
                        const unavailable = row.cohortCount === 0;
                        const isSelected = row.years === activeHorizon;
                        return (
                          <tr
                            key={row.years}
                            title={
                              unavailable
                                ? `Requires at least ${row.months} months of history (${stats.monthCount} loaded)`
                                : `Best SWR: ${row.swr ? formatPct(row.swr.max, 2) : '—'} · Best PWR: ${row.pwr ? formatPct(row.pwr.max, 2) : '—'}`
                            }
                            className={
                              unavailable
                                ? 'text-slate-600 opacity-60'
                                : isSelected
                                  ? 'bg-emerald-500/5 transition'
                                  : 'transition hover:bg-slate-900/40'
                            }
                          >
                            <td className="px-3 py-1.5 font-semibold text-slate-200">
                              <span className={unavailable ? 'text-slate-500' : undefined}>
                                {row.years}Y
                              </span>
                            </td>
                            <td className="tabular-nums px-3 py-1.5 text-right text-slate-300">
                              {unavailable ? '—' : row.cohortCount.toLocaleString('en-US')}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-1.5 text-right font-semibold ${
                                unavailable ? 'text-slate-600' : 'text-emerald-300'
                              }`}
                            >
                              {row.swr ? formatPct(row.swr.min, 2) : '—'}
                            </td>
                            <td className="tabular-nums px-3 py-1.5 text-right text-slate-200">
                              {row.swr ? formatPct(row.swr.median, 2) : '—'}
                            </td>
                            <td
                              className={`tabular-nums px-3 py-1.5 text-right font-semibold ${
                                unavailable ? 'text-slate-600' : 'text-sky-300'
                              }`}
                            >
                              {row.pwr ? formatPct(row.pwr.min, 2) : '—'}
                            </td>
                            <td className="tabular-nums px-3 py-1.5 text-right text-slate-200">
                              {row.pwr ? formatPct(row.pwr.median, 2) : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </section>

                <section
                  aria-label="Survival and Preservation Rates"
                  className="overflow-x-auto rounded-lg border border-slate-800/70 bg-slate-950/40"
                >
                  <table className="w-full min-w-[230px] border-collapse text-left font-mono text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[10px] tracking-wide text-slate-400 uppercase">
                        <th className="px-3 py-2 font-semibold">Rate ({activeHorizon}Y)</th>
                        <th className="px-3 py-2 text-right font-semibold">Survival</th>
                        <th className="px-3 py-2 text-right font-semibold">Preserved</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50">
                      {(activeHorizonRow?.fixedRates ?? []).map((fr) => (
                        <tr key={fr.rate} className="transition hover:bg-slate-900/40">
                          <td className="px-3 py-1.5 font-semibold text-slate-200">
                            {(fr.rate * 100).toFixed(0)}%
                          </td>
                          <td
                            className={`tabular-nums px-3 py-1.5 text-right font-semibold ${survivalPctColor(fr.survivalRate)}`}
                          >
                            {fr.survivalRate === null ? '—' : formatPct(fr.survivalRate, 1)}
                          </td>
                          <td
                            className={`tabular-nums px-3 py-1.5 text-right ${survivalPctColor(fr.preservationRate)}`}
                          >
                            {fr.preservationRate === null
                              ? '—'
                              : formatPct(fr.preservationRate, 1)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {activeHorizonRow && activeHorizonRow.cohortCount === 0 && (
                    <div className="border-t border-slate-800/60 px-3 py-1.5 text-[10px] text-slate-500">
                      Loaded history ({stats.monthCount}m) &lt; {activeHorizonRow.months}m needed for
                      full {activeHorizon}Y cohorts.
                    </div>
                  )}
                </section>
              </div>

              {/* Start-Year Sensitivity */}
              <section
                aria-label="Start-Year Sensitivity"
                className="space-y-3 border-t border-slate-800/80 pt-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-[11px] font-semibold tracking-wide text-slate-200 uppercase">
                      Start-Year Sensitivity ({activeHorizon}Y · {withdrawalRatePct}% WD)
                    </h4>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Ending balance from {formatCurrency(initialBalance)} initial capital starting
                      each historical calendar year
                      {showCashflowOptions && annualContribution > 0
                        ? ` + ${formatCurrency(annualContribution)}/yr contribution`
                        : ''}
                      {showCashflowOptions && annualGrowthPct !== 0
                        ? ` (${annualGrowthPct > 0 ? '+' : ''}${annualGrowthPct}%/yr step-up)`
                        : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-emerald-500" />
                      Preserved (≥ initial)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-amber-500" />
                      Survived (&gt; $0)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-rose-500" />
                      Depleted
                    </span>
                  </div>
                </div>

                {startYearRows.length > 0 && (
                  <>
                    <div className="h-[220px] w-full rounded-lg border border-slate-800/70 bg-slate-950/50 p-3">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={startYearRows}
                          margin={{ top: 6, right: 10, left: 4, bottom: 2 }}
                        >
                          <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
                          <XAxis
                            dataKey="startYear"
                            stroke="#64748b"
                            tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                            minTickGap={16}
                          />
                          <YAxis
                            stroke="#64748b"
                            tick={{ fill: '#94a3b8', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                            width={56}
                            tickFormatter={formatCompactCurrency}
                          />
                          <ReferenceLine
                            y={initialBalance}
                            stroke="#64748b"
                            strokeDasharray="4 4"
                          />
                          <Tooltip
                            cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                            content={({ active, payload }) => (
                              <StartYearTooltip
                                active={active}
                                payload={payload as readonly { payload?: StartYearRow }[] | undefined}
                                initialBalance={initialBalance}
                              />
                            )}
                          />
                          <Bar dataKey="endingBalance" isAnimationActive={false} radius={[3, 3, 0, 0]}>
                            {startYearRows.map((row) => (
                              <Cell
                                key={row.startYear}
                                fill={STATUS_COLOR[row.status]}
                                fillOpacity={row.isPartial ? 0.55 : 0.9}
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>

                    <div className="max-h-[240px] overflow-auto rounded-lg border border-slate-800/70 bg-slate-950/40">
                      <table
                        aria-label="Start-year sensitivity results"
                        className="w-full min-w-[520px] border-collapse text-left font-mono text-[11px]"
                      >
                        <thead className="sticky top-0 bg-slate-950/95">
                          <tr className="border-b border-slate-800/80 text-[10px] tracking-wide text-slate-400 uppercase">
                            <th className="px-3 py-2 font-semibold">Start Year</th>
                            <th className="px-3 py-2 font-semibold">End Year</th>
                            <th className="px-3 py-2 text-right font-semibold">Years</th>
                            <th className="px-3 py-2 text-right font-semibold">Ending Balance</th>
                            <th className="px-3 py-2 text-right font-semibold">CAGR</th>
                            <th className="px-3 py-2 text-right font-semibold">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50">
                          {startYearRows.map((row) => (
                            <tr
                              key={row.startYear}
                              className="transition hover:bg-slate-900/40"
                            >
                              <td className="px-3 py-1.5 font-semibold text-slate-200">
                                {row.startYear}
                              </td>
                              <td className="px-3 py-1.5 text-slate-300">
                                {row.endYear}
                                {row.isPartial && (
                                  <span
                                    className="ml-1.5 rounded bg-slate-800 px-1 py-0.5 text-[9px] font-semibold text-slate-400"
                                    title="Truncated at end of loaded history"
                                  >
                                    partial
                                  </span>
                                )}
                              </td>
                              <td className="tabular-nums px-3 py-1.5 text-right text-slate-300">
                                {row.years.toFixed(1)}
                              </td>
                              <td className="tabular-nums px-3 py-1.5 text-right font-semibold text-slate-100">
                                {formatCurrency(row.endingBalance)}
                              </td>
                              <td
                                className={`tabular-nums px-3 py-1.5 text-right ${
                                  row.cagr === null
                                    ? 'text-slate-500'
                                    : row.cagr >= 0
                                      ? 'text-emerald-300'
                                      : 'text-rose-300'
                                }`}
                              >
                                {row.cagr === null ? '—' : formatPct(row.cagr, 2, true)}
                              </td>
                              <td className="px-3 py-1.5 text-right">
                                <span
                                  className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${STATUS_BADGE_CLASS[row.status]}`}
                                >
                                  {STATUS_LABEL[row.status]}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
