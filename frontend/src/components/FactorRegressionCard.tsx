import { ChevronDown, ChevronUp, Loader2, Plus, X } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { runBacktest } from '../api';
import { isValidTickerSymbol, normalizeTickerSymbol } from '../lib/tickerSymbol';
import {
  buildCandidateBacktestRequest,
  candidateCacheKey,
  serializePriceFeedsKey,
  serializeRiskFreeKey,
  type CandidateSeriesPoint,
} from '../lib/view/candidateScreener';
import {
  computeFactorRegression,
  type RegressionSeriesInput,
  type SignificanceLevel,
} from '../lib/view/factorRegression';
import type { ReturnFrequency } from '../lib/view/quantMetrics';
import type { CommonBacktestView, PriceFeedRule, RiskFreeRate } from '../types';
import { downsampleSeries, formatPct, formatRatio, resolveEntryColors } from '../utils';
import { TickerAutocomplete } from './TickerAutocomplete';

interface FactorRegressionCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  selectedKey?: string;
  riskFreeRate?: RiskFreeRate;
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  className?: string;
}

type RegressionChartMode = 'scatter' | 'residuals';

interface CustomFactorEntry {
  status: 'loading' | 'ready' | 'error';
  points?: CandidateSeriesPoint[];
  error?: string;
}

function formatSignedRatio(value: number): string {
  if (Math.abs(value) < 0.005) return '0.00';
  return value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2);
}

function formatPValue(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return 'n/a';
  if (p < 0.0001) return '< 0.0001';
  return p.toFixed(4);
}

function sigBadgeClasses(sig: SignificanceLevel): string {
  switch (sig) {
    case 'p < 0.01':
      return 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300';
    case 'p < 0.05':
      return 'border-sky-500/45 bg-sky-500/15 text-sky-300';
    case 'p < 0.10':
      return 'border-amber-500/45 bg-amber-500/15 text-amber-300';
    default:
      return 'border-slate-700/80 bg-slate-800/60 text-slate-400';
  }
}

function customFactorId(ticker: string): string {
  return `custom:${ticker}`;
}

interface ScatterDatum {
  date: string;
  fittedPct: number;
  actualPct: number;
  residualPct: number;
}

function ScatterFitTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: ScatterDatum }>;
}) {
  const pt = payload?.[0]?.payload;
  if (!active || !pt) return null;
  return (
    <div className="min-w-[170px] rounded-xl border border-slate-700/90 bg-slate-950/95 p-2.5 shadow-2xl backdrop-blur">
      <div className="mb-1.5 border-b border-slate-800 pb-1 font-mono text-[11px] font-semibold text-slate-200">
        {pt.date}
      </div>
      <div className="space-y-0.5 font-mono text-[11px]">
        <div className="flex justify-between gap-4">
          <span className="text-slate-400">Actual</span>
          <span className={pt.actualPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
            {formatPct(pt.actualPct / 100, 2, true)}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-400">Fitted</span>
          <span className="text-slate-200">{formatPct(pt.fittedPct / 100, 2, true)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-400">Residual</span>
          <span className={pt.residualPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
            {formatPct(pt.residualPct / 100, 2, true)}
          </span>
        </div>
      </div>
    </div>
  );
}

function ResidualLineTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: ScatterDatum }>;
  label?: string | number;
}) {
  const pt = payload?.[0]?.payload;
  if (!active || !pt) return null;
  return (
    <div className="min-w-[170px] rounded-xl border border-slate-700/90 bg-slate-950/95 p-2.5 shadow-2xl backdrop-blur">
      <div className="mb-1.5 border-b border-slate-800 pb-1 font-mono text-[11px] font-semibold text-slate-200">
        {String(label ?? pt.date)}
      </div>
      <div className="space-y-0.5 font-mono text-[11px]">
        <div className="flex justify-between gap-4">
          <span className="text-slate-400">Residual</span>
          <span className={pt.residualPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
            {formatPct(pt.residualPct / 100, 2, true)}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-400">Actual</span>
          <span className="text-slate-200">{formatPct(pt.actualPct / 100, 2, true)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-400">Fitted</span>
          <span className="text-slate-300">{formatPct(pt.fittedPct / 100, 2, true)}</span>
        </div>
      </div>
    </div>
  );
}

export function FactorRegressionCard({
  data,
  hidden,
  selectedKey = '',
  riskFreeRate,
  priceFeedOverrides,
  className = '',
}: FactorRegressionCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [frequency, setFrequency] = useState<ReturnFrequency>('monthly');
  const [includeIntercept, setIncludeIntercept] = useState(true);
  const [chartMode, setChartMode] = useState<RegressionChartMode>('scatter');

  const [dependentKey, setDependentKey] = useState<string>('');
  const [selectedFactorIds, setSelectedFactorIds] = useState<string[] | null>(null);
  const [customTickers, setCustomTickers] = useState<string[]>([]);
  const [tickerInput, setTickerInput] = useState('');
  const [tickerError, setTickerError] = useState<string | null>(null);
  const [customByCacheKey, setCustomByCacheKey] = useState<Record<string, CustomFactorEntry>>({});

  const cacheRef = useRef<Map<string, CandidateSeriesPoint[]>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const effectiveDependentKey = useMemo(() => {
    if (dependentKey && visibleEntries.some((e) => e.ticker === dependentKey)) {
      return dependentKey;
    }
    if (selectedKey && visibleEntries.some((e) => e.ticker === selectedKey)) {
      return selectedKey;
    }
    return visibleEntries[0]?.ticker ?? '';
  }, [dependentKey, selectedKey, visibleEntries]);

  const loadedFactorCandidates = useMemo(
    () => visibleEntries.filter((entry) => entry.ticker !== effectiveDependentKey),
    [visibleEntries, effectiveDependentKey]
  );

  const effectiveRf: RiskFreeRate = useMemo(
    () => riskFreeRate ?? { kind: 'fixed', rate_pct: data.risk_free_rate_pct },
    [riskFreeRate, data.risk_free_rate_pct]
  );

  const startDate = data.start_date || null;
  const endDate = data.end_date || null;
  const rfKey = serializeRiskFreeKey(effectiveRf);
  const pfKey = serializePriceFeedsKey(priceFeedOverrides);

  const loadCustomTicker = useCallback(
    (ticker: string, forceRetry = false) => {
      const key = candidateCacheKey(ticker, startDate, endDate, effectiveRf, priceFeedOverrides);
      const cached = cacheRef.current.get(key);
      if (cached && !forceRetry) {
        setCustomByCacheKey((prev) =>
          prev[key]?.status === 'ready'
            ? prev
            : { ...prev, [key]: { status: 'ready', points: cached } }
        );
        return;
      }
      if (inFlightRef.current.has(key)) return;

      inFlightRef.current.add(key);
      setCustomByCacheKey((prev) => ({
        ...prev,
        [key]: { status: 'loading' },
      }));

      const req = buildCandidateBacktestRequest(
        ticker,
        startDate,
        endDate,
        effectiveRf,
        priceFeedOverrides
      );

      void runBacktest(req)
        .then((resp) => {
          const points: CandidateSeriesPoint[] = resp.series.map((pt) => ({
            date: pt.date,
            value: pt.value,
            ...(pt.rf_pct !== undefined ? { rf_pct: pt.rf_pct } : {}),
          }));
          cacheRef.current.set(key, points);
          if (!mountedRef.current) return;
          setCustomByCacheKey((prev) => ({
            ...prev,
            [key]: { status: 'ready', points },
          }));
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : `Failed to load ${ticker}`;
          if (!mountedRef.current) return;
          setCustomByCacheKey((prev) => ({
            ...prev,
            [key]: { status: 'error', error: message },
          }));
        })
        .finally(() => {
          inFlightRef.current.delete(key);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [startDate, endDate, rfKey, pfKey]
  );

  useEffect(() => {
    if (!expanded || customTickers.length === 0) return;
    for (const ticker of customTickers) {
      loadCustomTicker(ticker);
    }
  }, [expanded, customTickers, loadCustomTicker]);

  // Pre-select first benchmark (if present) otherwise first other loaded series.
  const defaultFactorIds = useMemo(() => {
    const firstBenchmark = loadedFactorCandidates.find((entry) => entry.kind === 'benchmark');
    if (firstBenchmark) return [firstBenchmark.ticker];
    if (loadedFactorCandidates[0]) return [loadedFactorCandidates[0].ticker];
    if (customTickers[0]) return [customFactorId(customTickers[0])];
    return [];
  }, [loadedFactorCandidates, customTickers]);

  const validFactorIds = useMemo(() => {
    const set = new Set<string>(loadedFactorCandidates.map((entry) => entry.ticker));
    for (const ticker of customTickers) set.add(customFactorId(ticker));
    return set;
  }, [loadedFactorCandidates, customTickers]);

  const activeFactorIds = useMemo(() => {
    if (selectedFactorIds === null) return defaultFactorIds;
    return selectedFactorIds.filter((id) => validFactorIds.has(id));
  }, [selectedFactorIds, defaultFactorIds, validFactorIds]);

  const toggleFactorId = useCallback(
    (id: string) => {
      setSelectedFactorIds((prev) => {
        const base = (prev ?? defaultFactorIds).filter((item) => validFactorIds.has(item));
        return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
      });
    },
    [defaultFactorIds, validFactorIds]
  );

  const handleAddTicker = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const normalized = normalizeTickerSymbol(tickerInput);
    if (!normalized || !isValidTickerSymbol(normalized)) {
      setTickerError('Enter a valid ticker symbol (e.g., TLT, GLD, VTV).');
      return;
    }
    setTickerError(null);
    setTickerInput('');
    const id = customFactorId(normalized);
    setCustomTickers((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]));
    setSelectedFactorIds((prev) => {
      const base = (prev ?? defaultFactorIds).filter((item) => validFactorIds.has(item));
      return base.includes(id) ? base : [...base, id];
    });
  };

  const handleRemoveCustomTicker = useCallback((ticker: string) => {
    const id = customFactorId(ticker);
    setCustomTickers((prev) => prev.filter((item) => item !== ticker));
    setSelectedFactorIds((prev) => (prev ? prev.filter((item) => item !== id) : null));
  }, []);

  const customMeta = useMemo(() => {
    const map = new Map<
      string,
      { ticker: string; cacheKey: string; entry?: CustomFactorEntry; points?: CandidateSeriesPoint[] }
    >();
    for (const ticker of customTickers) {
      const key = candidateCacheKey(ticker, startDate, endDate, effectiveRf, priceFeedOverrides);
      const entry = customByCacheKey[key];
      const points = entry?.points ?? cacheRef.current.get(key);
      map.set(customFactorId(ticker), { ticker, cacheKey: key, entry, points });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customTickers, startDate, endDate, rfKey, pfKey, customByCacheKey]);

  const seriesInputForEntry = useCallback(
    (entryKey: string): RegressionSeriesInput | null => {
      const entry = visibleEntries.find((e) => e.ticker === entryKey);
      if (!entry) return null;
      const points = data.series
        .map((pt) => ({
          date: pt.date,
          value: pt.benchmarks[entry.ticker],
          ...(pt.rf_pct !== undefined ? { rf_pct: pt.rf_pct } : {}),
        }))
        .filter((pt) => typeof pt.value === 'number' && Number.isFinite(pt.value) && pt.value > 0);
      return { id: entry.ticker, label: entry.label, points };
    },
    [visibleEntries, data.series]
  );

  const selectedCustomStatus = useMemo(() => {
    let loadingTicker: string | null = null;
    let errorTicker: { ticker: string; message: string } | null = null;
    for (const id of activeFactorIds) {
      const meta = customMeta.get(id);
      if (!meta) continue;
      if (meta.entry?.status === 'error' && !meta.points) {
        errorTicker = { ticker: meta.ticker, message: meta.entry.error ?? 'Failed to load' };
      } else if (!meta.points) {
        loadingTicker = meta.ticker;
      }
    }
    return { loadingTicker, errorTicker };
  }, [activeFactorIds, customMeta]);

  const dailyRfByDate = useMemo(() => {
    const out: Record<string, number | undefined> = {};
    for (const pt of data.series) {
      if (typeof pt.rf_pct === 'number' && Number.isFinite(pt.rf_pct)) {
        out[pt.date] = pt.rf_pct;
      }
    }
    return out;
  }, [data.series]);

  const regression = useMemo(() => {
    if (!effectiveDependentKey || activeFactorIds.length === 0) return null;
    if (selectedCustomStatus.loadingTicker || selectedCustomStatus.errorTicker) return null;

    const dependent = seriesInputForEntry(effectiveDependentKey);
    if (!dependent) return null;

    const factorInputs: RegressionSeriesInput[] = [];
    for (const id of activeFactorIds) {
      const meta = customMeta.get(id);
      if (meta) {
        if (!meta.points) return null;
        factorInputs.push({
          id,
          label: meta.ticker,
          points: meta.points,
        });
      } else {
        const input = seriesInputForEntry(id);
        if (input) factorInputs.push(input);
      }
    }

    if (factorInputs.length === 0) return null;

    const useExcess = Boolean(riskFreeRate);
    return computeFactorRegression(dependent, factorInputs, {
      frequency,
      includeIntercept,
      excessReturns: useExcess,
      fixedRiskFreeRatePct:
        useExcess && riskFreeRate?.kind === 'fixed' ? riskFreeRate.rate_pct : null,
      fallbackRiskFreeRatePct: data.risk_free_rate_pct,
      dailyRfByDate: useExcess ? dailyRfByDate : undefined,
    });
  }, [
    effectiveDependentKey,
    activeFactorIds,
    selectedCustomStatus.loadingTicker,
    selectedCustomStatus.errorTicker,
    seriesInputForEntry,
    customMeta,
    frequency,
    includeIntercept,
    riskFreeRate,
    data.risk_free_rate_pct,
    dailyRfByDate,
  ]);

  const chartPoints = useMemo<ScatterDatum[]>(() => {
    if (!regression || !regression.ok) return [];
    const sampled =
      regression.data.points.length > 800
        ? downsampleSeries(regression.data.points)
        : regression.data.points;
    return sampled.map((pt) => ({
      date: pt.date,
      actualPct: pt.actual * 100,
      fittedPct: pt.fitted * 100,
      residualPct: pt.residual * 100,
    }));
  }, [regression]);

  const diagonalExtent = useMemo(() => {
    if (chartPoints.length === 0) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const pt of chartPoints) {
      if (pt.fittedPct < lo) lo = pt.fittedPct;
      if (pt.actualPct < lo) lo = pt.actualPct;
      if (pt.fittedPct > hi) hi = pt.fittedPct;
      if (pt.actualPct > hi) hi = pt.actualPct;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi) return null;
    return { lo, hi };
  }, [chartPoints]);

  const hasEnoughSeries = visibleEntries.length >= 2 || customTickers.length >= 1;
  const freqUnit = frequency === 'monthly' ? 'mos' : 'days';

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="factor-regression-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Factor Regression (OLS)
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Multi-factor alpha, beta exposures, t-stats, and residual fit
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
          id="factor-regression-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {visibleEntries.length === 0 ? (
            <div className="flex h-[120px] items-center justify-center text-center text-xs text-slate-400">
              Enable at least one visible series above to run factor regression.
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-[180px]">
                    <label
                      htmlFor="regression-dependent-select"
                      className="mb-1 block text-[10px] font-semibold tracking-wider text-slate-400 uppercase"
                    >
                      Dependent (Y)
                    </label>
                    <select
                      id="regression-dependent-select"
                      value={effectiveDependentKey}
                      onChange={(e) => setDependentKey(e.target.value)}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/90 px-2.5 py-1.5 text-xs font-medium text-slate-100 transition hover:border-slate-600 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    >
                      {visibleEntries.map((entry) => (
                        <option key={entry.ticker} value={entry.ticker}>
                          {entry.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    role="group"
                    aria-label="Regression frequency"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    <button
                      type="button"
                      aria-pressed={frequency === 'daily'}
                      onClick={() => setFrequency('daily')}
                      className={`rounded-md px-2.5 py-1 transition ${
                        frequency === 'daily'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Daily
                    </button>
                    <button
                      type="button"
                      aria-pressed={frequency === 'monthly'}
                      onClick={() => setFrequency('monthly')}
                      className={`rounded-md px-2.5 py-1 transition ${
                        frequency === 'monthly'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Monthly
                    </button>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-2 pb-1 text-xs text-slate-300 select-none hover:text-slate-100">
                    <input
                      type="checkbox"
                      checked={includeIntercept}
                      onChange={(e) => setIncludeIntercept(e.target.checked)}
                      className="h-3.5 w-3.5 cursor-pointer rounded accent-emerald-500"
                    />
                    <span>Intercept (Alpha)</span>
                  </label>
                </div>

                <form onSubmit={handleAddTicker} className="flex items-end gap-1.5">
                  <div className="w-[150px]">
                    <label
                      htmlFor="regression-add-factor"
                      className="mb-1 block text-[10px] font-semibold tracking-wider text-slate-400 uppercase"
                    >
                      Add factor ticker
                    </label>
                    <TickerAutocomplete
                      id="regression-add-factor"
                      value={tickerInput}
                      onChange={(val) => {
                        setTickerInput(val);
                        if (tickerError) setTickerError(null);
                      }}
                      placeholder="e.g. TLT, GLD"
                      aria-label="Factor ticker symbol"
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/90 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/50 hover:bg-slate-800 hover:text-white"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add
                  </button>
                </form>
              </div>

              {tickerError && (
                <p className="mb-2 text-[11px] text-rose-300" role="alert">
                  {tickerError}
                </p>
              )}

              {!hasEnoughSeries ? (
                <div className="flex h-[120px] items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-4 text-center text-xs text-slate-400">
                  Add a benchmark or second portfolio to run regression (or add a factor ticker
                  above).
                </div>
              ) : (
                <>
                  <div className="mb-4">
                    <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                      Independent Factors (X)
                    </div>
                    <div
                      role="group"
                      aria-label="Independent factors"
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {loadedFactorCandidates.map((entry) => {
                        const checked = activeFactorIds.includes(entry.ticker);
                        const color = entryColors.get(entry.ticker) ?? '#94a3b8';
                        return (
                          <label
                            key={entry.ticker}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition select-none ${
                              checked
                                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-100'
                                : 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-600 hover:text-slate-100'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleFactorId(entry.ticker)}
                              className="sr-only"
                            />
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: color }}
                              aria-hidden="true"
                            />
                            <span className="max-w-[160px] truncate">{entry.label}</span>
                          </label>
                        );
                      })}

                      {customTickers.map((ticker) => {
                        const id = customFactorId(ticker);
                        const checked = activeFactorIds.includes(id);
                        const meta = customMeta.get(id);
                        const isLoading = !meta?.points && meta?.entry?.status !== 'error';
                        const isError = !meta?.points && meta?.entry?.status === 'error';
                        return (
                          <span
                            key={id}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                              isError
                                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                                : checked
                                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-100'
                                  : 'border-slate-700/80 bg-slate-900/70 text-slate-300'
                            }`}
                          >
                            <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleFactorId(id)}
                                className="sr-only"
                              />
                              {isLoading && (
                                <Loader2
                                  className="h-3 w-3 animate-spin text-emerald-300"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="font-mono">{ticker}</span>
                            </label>
                            <button
                              type="button"
                              aria-label={`Remove factor ${ticker}`}
                              onClick={() => handleRemoveCustomTicker(ticker)}
                              className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  {activeFactorIds.length === 0 ? (
                    <div className="flex h-[120px] items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/40 px-4 text-center text-xs text-slate-400">
                      Select at least one independent factor above to compute OLS regression.
                    </div>
                  ) : selectedCustomStatus.loadingTicker ? (
                    <div className="flex h-[120px] items-center justify-center gap-2 rounded-lg border border-slate-800/70 bg-slate-950/40 text-xs text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
                      Loading factor history for {selectedCustomStatus.loadingTicker}…
                    </div>
                  ) : selectedCustomStatus.errorTicker ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
                      <span>
                        Failed to load factor{' '}
                        <span className="font-mono font-semibold">
                          {selectedCustomStatus.errorTicker.ticker}
                        </span>
                        : {selectedCustomStatus.errorTicker.message}
                      </span>
                      <button
                        type="button"
                        onClick={() => loadCustomTicker(selectedCustomStatus.errorTicker!.ticker, true)}
                        className="shrink-0 rounded border border-rose-400/40 bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/30"
                      >
                        Retry
                      </button>
                    </div>
                  ) : regression && !regression.ok ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
                    >
                      {regression.error.message}
                    </div>
                  ) : regression && regression.ok ? (
                    <>
                      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                        <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                          <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            R²
                          </div>
                          <div className="mt-0.5 tabular-nums font-mono text-sm font-semibold text-slate-100">
                            {regression.data.rSquared === null
                              ? '—'
                              : formatPct(regression.data.rSquared, 1)}
                          </div>
                        </div>

                        <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                          <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Adj. R²
                          </div>
                          <div className="mt-0.5 tabular-nums font-mono text-sm font-semibold text-slate-100">
                            {regression.data.adjustedRSquared === null
                              ? '—'
                              : formatPct(regression.data.adjustedRSquared, 1)}
                          </div>
                        </div>

                        <div
                          className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2"
                          title={
                            regression.data.alpha
                              ? `Period alpha: ${formatPct(regression.data.alpha.periodAlpha, 3, true)} | t-stat: ${
                                  regression.data.alpha.tStat === null
                                    ? '—'
                                    : formatSignedRatio(regression.data.alpha.tStat)
                                } | p = ${formatPValue(regression.data.alpha.pValue)}`
                              : 'Enable Intercept (Alpha) to estimate alpha'
                          }
                        >
                          <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Ann. Alpha
                          </div>
                          <div
                            className={`mt-0.5 tabular-nums font-mono text-sm font-semibold ${
                              !regression.data.alpha
                                ? 'text-slate-500'
                                : regression.data.alpha.annualizedAlpha > 0
                                  ? 'text-emerald-300'
                                  : regression.data.alpha.annualizedAlpha < 0
                                    ? 'text-rose-300'
                                    : 'text-slate-200'
                            }`}
                          >
                            {regression.data.alpha
                              ? formatPct(regression.data.alpha.annualizedAlpha, 2, true)
                              : '—'}
                          </div>
                        </div>

                        <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                          <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Residual Vol
                          </div>
                          <div className="mt-0.5 tabular-nums font-mono text-sm font-semibold text-slate-200">
                            {formatPct(regression.data.residualVolatility, 2)}
                          </div>
                        </div>

                        <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2">
                          <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Appraisal Ratio
                          </div>
                          <div
                            className={`mt-0.5 tabular-nums font-mono text-sm font-semibold ${
                              regression.data.appraisalRatio === null
                                ? 'text-slate-500'
                                : regression.data.appraisalRatio > 0
                                  ? 'text-emerald-300'
                                  : regression.data.appraisalRatio < 0
                                    ? 'text-rose-300'
                                    : 'text-slate-200'
                            }`}
                          >
                            {regression.data.appraisalRatio === null
                              ? '—'
                              : formatSignedRatio(regression.data.appraisalRatio)}
                          </div>
                        </div>

                        <div
                          className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2"
                          title={`${regression.data.startDate} → ${regression.data.endDate} (df = ${regression.data.degreesOfFreedom})`}
                        >
                          <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            n
                          </div>
                          <div className="mt-0.5 tabular-nums font-mono text-sm font-semibold text-slate-100">
                            {regression.data.sampleCount}{' '}
                            <span className="text-[11px] font-normal text-slate-400">
                              {freqUnit}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="mb-4 overflow-x-auto rounded-lg border border-slate-800/70">
                        <table
                          aria-label="OLS factor regression results"
                          className="w-full min-w-[520px] border-collapse text-left text-xs"
                        >
                          <thead className="bg-slate-950/90">
                            <tr className="border-b border-slate-800/80 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                              <th scope="col" className="px-3 py-2">
                                Factor
                              </th>
                              <th scope="col" className="px-3 py-2 text-right normal-case">
                                β
                              </th>
                              <th scope="col" className="px-3 py-2 text-right">
                                Std Error
                              </th>
                              <th scope="col" className="px-3 py-2 text-right">
                                t-stat
                              </th>
                              <th scope="col" className="px-3 py-2 text-right">
                                Var. Share
                              </th>
                              <th scope="col" className="px-3 py-2 text-center">
                                Sig.
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/50 font-mono">
                            {regression.data.alpha && (
                              <tr className="transition hover:bg-slate-800/25">
                                <td className="px-3 py-2 font-sans text-xs font-medium text-slate-200">
                                  Alpha (ann.)
                                </td>
                                <td
                                  title={`Period alpha: ${formatPct(regression.data.alpha.periodAlpha, 3, true)}`}
                                  className={`tabular-nums px-3 py-2 text-right font-semibold ${
                                    regression.data.alpha.annualizedAlpha > 0
                                      ? 'text-emerald-300'
                                      : regression.data.alpha.annualizedAlpha < 0
                                        ? 'text-rose-300'
                                        : 'text-slate-200'
                                  }`}
                                >
                                  {formatPct(regression.data.alpha.annualizedAlpha, 2, true)}
                                </td>
                                <td className="tabular-nums px-3 py-2 text-right text-slate-400">
                                  {formatPct(regression.data.alpha.annualizedStdError, 2)}
                                </td>
                                <td className="tabular-nums px-3 py-2 text-right text-slate-200">
                                  {regression.data.alpha.tStat === null
                                    ? '—'
                                    : formatSignedRatio(regression.data.alpha.tStat)}
                                </td>
                                <td className="tabular-nums px-3 py-2 text-right text-slate-500">
                                  —
                                </td>
                                <td className="px-3 py-2 text-center whitespace-nowrap">
                                  <span
                                    title={`Two-sided p = ${formatPValue(regression.data.alpha.pValue)}`}
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 font-sans text-[10px] font-semibold ${sigBadgeClasses(
                                      regression.data.alpha.significance
                                    )}`}
                                  >
                                    {regression.data.alpha.significance}
                                  </span>
                                </td>
                              </tr>
                            )}

                            {regression.data.factors.map((factor) => {
                              const color = entryColors.get(factor.id) ?? '#38bdf8';
                              return (
                                <tr key={factor.id} className="transition hover:bg-slate-800/25">
                                  <td className="px-3 py-2 font-sans text-xs font-medium text-slate-200">
                                    <span className="inline-flex items-center gap-2">
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: color }}
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">{factor.label}</span>
                                    </span>
                                  </td>
                                  <td className="tabular-nums px-3 py-2 text-right font-semibold text-slate-100">
                                    {formatRatio(factor.beta)}
                                  </td>
                                  <td className="tabular-nums px-3 py-2 text-right text-slate-400">
                                    {factor.stdError.toFixed(3)}
                                  </td>
                                  <td className="tabular-nums px-3 py-2 text-right text-slate-200">
                                    {factor.tStat === null ? '—' : formatSignedRatio(factor.tStat)}
                                  </td>
                                  <td className="tabular-nums px-3 py-2 text-right text-slate-300">
                                    {factor.varianceShare === null
                                      ? '—'
                                      : formatPct(factor.varianceShare, 1)}
                                  </td>
                                  <td className="px-3 py-2 text-center whitespace-nowrap">
                                    <span
                                      title={`Two-sided p = ${formatPValue(factor.pValue)}`}
                                      className={`inline-flex items-center rounded-full border px-2 py-0.5 font-sans text-[10px] font-semibold ${sigBadgeClasses(
                                        factor.significance
                                      )}`}
                                    >
                                      {factor.significance}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      <div className="rounded-lg border border-slate-800/70 bg-slate-950/50 p-3">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <div
                            role="group"
                            aria-label="Diagnostic chart view"
                            className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                          >
                            <button
                              type="button"
                              aria-pressed={chartMode === 'scatter'}
                              onClick={() => setChartMode('scatter')}
                              className={`rounded-md px-2.5 py-1 transition ${
                                chartMode === 'scatter'
                                  ? 'bg-slate-800 text-slate-100'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              Actual vs Fit
                            </button>
                            <button
                              type="button"
                              aria-pressed={chartMode === 'residuals'}
                              onClick={() => setChartMode('residuals')}
                              className={`rounded-md px-2.5 py-1 transition ${
                                chartMode === 'residuals'
                                  ? 'bg-slate-800 text-slate-100'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              Residuals
                            </button>
                          </div>
                          <span className="font-mono text-[10px] text-slate-500">
                            {chartMode === 'scatter'
                              ? 'Actual vs. fitted period returns (%)'
                              : 'Unexplained return residuals over time (%)'}
                          </span>
                        </div>

                        <div className="h-[200px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            {chartMode === 'scatter' ? (
                              <ScatterChart margin={{ top: 8, right: 12, left: 2, bottom: 4 }}>
                                <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                                <XAxis
                                  type="number"
                                  dataKey="fittedPct"
                                  name="Fitted"
                                  stroke="#64748b"
                                  tick={{
                                    fill: '#94a3b8',
                                    fontSize: 10,
                                    fontFamily: 'JetBrains Mono',
                                  }}
                                  tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                                />
                                <YAxis
                                  type="number"
                                  dataKey="actualPct"
                                  name="Actual"
                                  stroke="#64748b"
                                  width={48}
                                  tick={{
                                    fill: '#94a3b8',
                                    fontSize: 10,
                                    fontFamily: 'JetBrains Mono',
                                  }}
                                  tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                                />
                                <Tooltip content={<ScatterFitTooltip />} />
                                {diagonalExtent && (
                                  <ReferenceLine
                                    segment={[
                                      { x: diagonalExtent.lo, y: diagonalExtent.lo },
                                      { x: diagonalExtent.hi, y: diagonalExtent.hi },
                                    ]}
                                    stroke="#475569"
                                    strokeDasharray="4 4"
                                  />
                                )}
                                <Scatter
                                  name="Periods"
                                  data={chartPoints}
                                  fill="#10b981"
                                  fillOpacity={0.7}
                                  isAnimationActive={false}
                                />
                              </ScatterChart>
                            ) : (
                              <LineChart
                                data={chartPoints}
                                margin={{ top: 8, right: 12, left: 2, bottom: 4 }}
                              >
                                <CartesianGrid
                                  stroke="#1e293b"
                                  strokeDasharray="3 3"
                                  vertical={false}
                                />
                                <XAxis
                                  dataKey="date"
                                  stroke="#64748b"
                                  minTickGap={36}
                                  tick={{
                                    fill: '#94a3b8',
                                    fontSize: 10,
                                    fontFamily: 'JetBrains Mono',
                                  }}
                                  tickFormatter={(v: string) => v.slice(0, 7)}
                                />
                                <YAxis
                                  stroke="#64748b"
                                  width={48}
                                  tick={{
                                    fill: '#94a3b8',
                                    fontSize: 10,
                                    fontFamily: 'JetBrains Mono',
                                  }}
                                  tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                                />
                                <ReferenceLine y={0} stroke="#475569" strokeDasharray="3 3" />
                                <Tooltip content={<ResidualLineTooltip />} />
                                <Line
                                  type="monotone"
                                  dataKey="residualPct"
                                  stroke="#38bdf8"
                                  strokeWidth={1.5}
                                  dot={false}
                                  isAnimationActive={false}
                                />
                              </LineChart>
                            )}
                          </ResponsiveContainer>
                        </div>
                      </div>

                      <p className="mt-2.5 text-[10px] text-slate-500">
                        OLS on {frequency}{' '}
                        {regression.data.excessReturns
                          ? `excess returns (avg Rf ${
                              regression.data.avgRiskFreeRatePct?.toFixed(2) ?? '0.00'
                            }%)`
                          : 'total returns'}{' '}
                        · {regression.data.startDate} → {regression.data.endDate} · df ={' '}
                        {regression.data.degreesOfFreedom} · Appraisal Ratio = Ann. Alpha /
                        Residual Vol.
                      </p>
                    </>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
