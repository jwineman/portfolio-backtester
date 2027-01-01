import { AlertCircle, ArrowUpDown, ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { runBacktest } from '../api';
import { priceFeedOverridesSignature } from '../lib/domain/priceFeed';
import { normalizeTickerSymbol } from '../lib/tickerSymbol';
import {
  buildAssetSeriesCacheKey,
  computeAssetAttribution,
  normalizeLeafAllocations,
  type AssetAttributionRow,
  type AssetPricePoint,
} from '../lib/view/assetAttribution';
import type { AllocationInput, CommonBacktestView, PriceFeedRule } from '../types';
import { formatPct, formatRatio, formatWeightPct, HOLDING_COLORS } from '../utils';

interface AssetAttributionCardProps {
  data: CommonBacktestView;
  allocations: readonly AllocationInput[];
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  benchmarkTicker?: string | null;
  className?: string;
}

type SortKey =
  | 'ticker'
  | 'weightPct'
  | 'cagr'
  | 'volatility'
  | 'maxDrawdown'
  | 'sharpe'
  | 'sortino'
  | 'calmar'
  | 'ulcer'
  | 'beta'
  | 'returnContribution'
  | 'riskContributionPct';

interface FetchState {
  requestKey: string;
  loading: boolean;
  seriesByTicker: ReadonlyMap<string, readonly AssetPricePoint[]>;
  errors: ReadonlyArray<{ ticker: string; message: string }>;
}

const EMPTY_FETCH_STATE: FetchState = {
  requestKey: '',
  loading: false,
  seriesByTicker: new Map(),
  errors: [],
};

const LOWER_IS_BETTER_KEYS = new Set<SortKey>(['volatility', 'ulcer']);

function correlationCellStyle(
  value: number | null,
  isDiagonal: boolean
): {
  backgroundColor: string;
  color: string;
} {
  if (isDiagonal) {
    return { backgroundColor: 'rgba(30, 41, 59, 0.75)', color: '#94a3b8' };
  }
  if (value === null) {
    return { backgroundColor: 'rgba(15, 23, 42, 0.5)', color: '#64748b' };
  }
  if (value < 0) {
    const t = Math.min(1, Math.abs(value));
    const alpha = 0.14 + t * 0.56;
    return {
      backgroundColor: `rgba(14, 165, 233, ${alpha.toFixed(2)})`,
      color: t > 0.45 ? '#f0f9ff' : '#bae6fd',
    };
  }
  if (value < 0.25) {
    return { backgroundColor: 'rgba(30, 41, 59, 0.45)', color: '#cbd5e1' };
  }
  const t = Math.min(1, (value - 0.25) / 0.75);
  const r = Math.round(217 + t * (234 - 217));
  const g = Math.round(119 + t * (88 - 119));
  const b = Math.round(6 + t * (12 - 6));
  const alpha = 0.22 + t * 0.55;
  return {
    backgroundColor: `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`,
    color: t > 0.45 ? '#fff7ed' : '#fed7aa',
  };
}

function formatAvgCorrelation(value: number): string {
  const rounded = value.toFixed(2);
  if (rounded === '-0.00') return '+0.00';
  return value >= 0 ? `+${rounded}` : rounded;
}

export function AssetAttributionCard({
  data,
  allocations,
  priceFeedOverrides,
  benchmarkTicker = null,
  className = '',
}: AssetAttributionCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('weightPct');
  const [sortAsc, setSortAsc] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [fetchState, setFetchState] = useState<FetchState>(EMPTY_FETCH_STATE);

  const cacheRef = useRef<Map<string, readonly AssetPricePoint[]>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<readonly AssetPricePoint[]>>>(new Map());
  const requestIdRef = useRef(0);
  const priceFeedsRef = useRef(priceFeedOverrides);
  priceFeedsRef.current = priceFeedOverrides;

  const normalizedAllocations = useMemo(
    () => normalizeLeafAllocations(allocations),
    [allocations]
  );

  const uniqueTickers = useMemo(
    () => normalizedAllocations.map((a) => a.ticker),
    [normalizedAllocations]
  );

  const tickerListKey = useMemo(() => uniqueTickers.join(','), [uniqueTickers]);

  const pfSig = useMemo(
    () => (priceFeedOverrides ? priceFeedOverridesSignature(priceFeedOverrides) : ''),
    [priceFeedOverrides]
  );

  const startDate = data.start_date;
  const endDate = data.end_date;
  const requestKey = `${tickerListKey}|${startDate}|${endDate}|${pfSig}`;

  useEffect(() => {
    if (!expanded) return;

    const tickers = tickerListKey ? tickerListKey.split(',') : [];
    if (tickers.length === 0 || !startDate || !endDate) {
      requestIdRef.current += 1;
      setFetchState({
        requestKey,
        loading: false,
        seriesByTicker: new Map(),
        errors: [],
      });
      return;
    }

    const reqId = ++requestIdRef.current;
    const overrides = priceFeedsRef.current;
    const hasPriceFeeds = Boolean(overrides && Object.keys(overrides).length > 0);

    const resolved = new Map<string, readonly AssetPricePoint[]>();
    const missing: Array<{ ticker: string; cacheKey: string }> = [];

    for (const ticker of tickers) {
      const cacheKey = buildAssetSeriesCacheKey(ticker, startDate, endDate, pfSig);
      const cached = cacheRef.current.get(cacheKey);
      if (cached) {
        resolved.set(ticker, cached);
      } else {
        missing.push({ ticker, cacheKey });
      }
    }

    if (missing.length === 0) {
      setFetchState({
        requestKey,
        loading: false,
        seriesByTicker: resolved,
        errors: [],
      });
      return;
    }

    setFetchState({
      requestKey,
      loading: true,
      seriesByTicker: resolved,
      errors: [],
    });

    const promises = missing.map(({ ticker, cacheKey }) => {
      let promise = inFlightRef.current.get(cacheKey);
      if (!promise) {
        promise = runBacktest({
          portfolio: {
            name: ticker,
            slices: [{ kind: 'ticker', symbol: ticker, weight: 100 }],
            strategies: [],
          },
          initial_capital: 10000,
          risk_free_rate: { kind: 'historical' },
          align_to_benchmarks: false,
          include_benchmarks: false,
          start_date: startDate,
          end_date: endDate,
          ...(hasPriceFeeds ? { price_feeds: { ...overrides } } : {}),
        })
          .then((resp) => {
            const pts: AssetPricePoint[] = resp.series.map((p) => ({
              date: p.date,
              value: p.value,
            }));
            cacheRef.current.set(cacheKey, pts);
            return pts;
          })
          .finally(() => {
            inFlightRef.current.delete(cacheKey);
          });
        inFlightRef.current.set(cacheKey, promise);
      }
      return promise.then(
        (points) => ({ ok: true as const, ticker, points }),
        (err: unknown) => ({
          ok: false as const,
          ticker,
          message: err instanceof Error ? err.message : 'Failed to load price history',
        })
      );
    });

    void Promise.all(promises).then((results) => {
      if (requestIdRef.current !== reqId) return;
      const nextSeries = new Map(resolved);
      const nextErrors: Array<{ ticker: string; message: string }> = [];
      for (const r of results) {
        if (r.ok) {
          nextSeries.set(r.ticker, r.points);
        } else {
          nextErrors.push({ ticker: r.ticker, message: r.message });
        }
      }
      setFetchState({
        requestKey,
        loading: false,
        seriesByTicker: nextSeries,
        errors: nextErrors,
      });
    });
  }, [expanded, tickerListKey, startDate, endDate, pfSig, requestKey, retryToken]);

  const effectiveBenchmarkTicker = useMemo(() => {
    if (benchmarkTicker) {
      const normalized = normalizeTickerSymbol(benchmarkTicker);
      if (
        data.entries.some((e) => normalizeTickerSymbol(e.ticker) === normalized) ||
        uniqueTickers.includes(normalized)
      ) {
        return normalized;
      }
    }
    return data.entries.find((e) => e.kind === 'benchmark')?.ticker ?? null;
  }, [benchmarkTicker, data.entries, uniqueTickers]);

  const benchmarkLabel = useMemo(() => {
    if (!effectiveBenchmarkTicker) return null;
    return (
      data.entries.find((e) => e.ticker === effectiveBenchmarkTicker)?.label ??
      effectiveBenchmarkTicker
    );
  }, [data.entries, effectiveBenchmarkTicker]);

  const activeSeries =
    fetchState.requestKey === requestKey ? fetchState.seriesByTicker : new Map();
  const activeErrors = fetchState.requestKey === requestKey ? fetchState.errors : [];
  const isLoading = expanded && (fetchState.requestKey !== requestKey || fetchState.loading);

  const attribution = useMemo(() => {
    if (!expanded || activeSeries.size === 0) return null;
    return computeAssetAttribution({
      allocations: normalizedAllocations,
      assetSeries: activeSeries,
      referenceSeries: data.series,
      startDate,
      endDate,
      fallbackRiskFreeRatePct: data.risk_free_rate_pct,
      benchmarkTicker: effectiveBenchmarkTicker,
    });
  }, [
    expanded,
    activeSeries,
    normalizedAllocations,
    data.series,
    startDate,
    endDate,
    data.risk_free_rate_pct,
    effectiveBenchmarkTicker,
  ]);

  const tickerColors = useMemo(() => {
    const map = new Map<string, string>();
    normalizedAllocations.forEach((alloc, idx) => {
      map.set(alloc.ticker, HOLDING_COLORS[idx % HOLDING_COLORS.length]);
    });
    return map;
  }, [normalizedAllocations]);

  const sortedRows = useMemo(() => {
    if (!attribution) return [];
    const copy = [...attribution.rows];
    copy.sort((a: AssetAttributionRow, b: AssetAttributionRow) => {
      if (sortKey === 'ticker') {
        const cmp = a.ticker.localeCompare(b.ticker);
        return sortAsc ? cmp : -cmp;
      }
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortAsc ? av - bv : bv - av;
    });
    return copy;
  }, [attribution, sortKey, sortAsc]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === 'ticker' || LOWER_IS_BETTER_KEYS.has(key));
    }
  };

  const barScale = useMemo(() => {
    if (!attribution || attribution.rows.length === 0) {
      return { hasNegative: false, maxAbsPct: 100 };
    }
    let hasNegative = false;
    let maxAbs = 0;
    for (const row of attribution.rows) {
      const retPct = row.returnContributionPct !== null ? row.returnContributionPct * 100 : 0;
      const riskPct = row.riskContributionPct !== null ? row.riskContributionPct * 100 : 0;
      if (retPct < -0.05 || riskPct < -0.05) hasNegative = true;
      maxAbs = Math.max(maxAbs, Math.abs(retPct), Math.abs(riskPct));
    }
    return { hasNegative, maxAbsPct: Math.max(100, maxAbs) };
  }, [attribution]);

  const showContributionBars =
    attribution !== null &&
    attribution.rows.some(
      (r) => r.returnContributionPct !== null || r.riskContributionPct !== null
    );

  const renderSortHeader = (key: SortKey, label: string, align: 'left' | 'right' = 'right') => {
    const isActive = sortKey === key;
    const ariaSort = isActive ? (sortAsc ? 'ascending' : 'descending') : 'none';
    return (
      <th
        aria-sort={ariaSort}
        className={`whitespace-nowrap px-2.5 py-2 text-[10px] font-semibold tracking-wider text-slate-400 uppercase ${
          align === 'left' ? 'text-left' : 'text-right'
        }`}
      >
        <button
          type="button"
          onClick={() => handleSort(key)}
          className={`inline-flex items-center gap-1 transition hover:text-slate-100 ${
            isActive ? 'text-emerald-300' : ''
          }`}
        >
          <span>{label}</span>
          <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />
        </button>
      </th>
    );
  };

  const renderBar = (valueFraction: number | null, colorClass: string) => {
    if (valueFraction === null) {
      return <div className="h-2 w-full rounded-full bg-slate-800/60" />;
    }
    const pct = valueFraction * 100;
    const { hasNegative, maxAbsPct } = barScale;
    if (hasNegative) {
      const widthPct = Math.min(50, (Math.abs(pct) / maxAbsPct) * 50);
      return (
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-800/70">
          <span
            className="absolute inset-y-0 left-1/2 w-px bg-slate-600/80"
            aria-hidden="true"
          />
          <div
            className={`absolute inset-y-0 ${colorClass} ${pct >= 0 ? 'rounded-r-full' : 'rounded-l-full opacity-80'}`}
            style={{
              left: pct >= 0 ? '50%' : `${50 - widthPct}%`,
              width: `${widthPct}%`,
            }}
          />
        </div>
      );
    }
    const widthPct = Math.min(100, (Math.max(0, pct) / maxAbsPct) * 100);
    return (
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800/70">
        <div
          className={`h-full rounded-full ${colorClass}`}
          style={{ width: `${widthPct}%` }}
        />
      </div>
    );
  };

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="asset-attribution-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Asset Stats &amp; Attribution
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Standalone holding metrics, return contribution, and Euler risk contribution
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
          id="asset-attribution-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {normalizedAllocations.length === 0 ? (
            <div className="flex h-[120px] items-center justify-center text-center text-xs text-slate-400">
              No leaf holdings available for the selected portfolio.
            </div>
          ) : isLoading && (!attribution || attribution.rows.length === 0) ? (
            <div className="flex h-[160px] flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
              <span>Loading standalone asset histories…</span>
            </div>
          ) : (
            <div className="space-y-4">
              {activeErrors.length > 0 && (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <div>
                      <p className="font-semibold text-rose-100">
                        Could not load {activeErrors.length}{' '}
                        {activeErrors.length === 1 ? 'holding' : 'holdings'}
                      </p>
                      {activeErrors.map((err) => (
                        <p key={err.ticker} className="mt-0.5 text-rose-200/90">
                          <span className="font-mono font-semibold">{err.ticker}:</span>{' '}
                          {err.message}
                        </p>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRetryToken((t) => t + 1)}
                    className="shrink-0 rounded-md border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 transition hover:bg-rose-500/30"
                  >
                    Retry
                  </button>
                </div>
              )}

              {attribution && attribution.rows.length > 0 && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-semibold text-slate-200">
                        {attribution.rows.length}{' '}
                        {attribution.rows.length === 1 ? 'holding' : 'holdings'}
                      </span>
                      {attribution.totalWeightedCagr !== null && (
                        <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-slate-300">
                          Σ w·CAGR:{' '}
                          <span
                            className={`font-semibold ${
                              attribution.totalWeightedCagr >= 0
                                ? 'text-emerald-300'
                                : 'text-rose-300'
                            }`}
                          >
                            {formatPct(attribution.totalWeightedCagr, 2, true)}
                          </span>
                        </span>
                      )}
                      {attribution.portfolioVolatility !== null && (
                        <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-slate-300">
                          Cov Vol:{' '}
                          <span className="font-semibold text-amber-300">
                            {formatPct(attribution.portfolioVolatility, 2)}
                          </span>
                        </span>
                      )}
                      {attribution.diversificationRatio !== null && (
                        <span
                          title="Diversification Ratio: (Σ wᵢ · σᵢ) / σₚ — 1.00 when perfectly correlated, > 1.00 when diversified"
                          className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-slate-300"
                        >
                          Div Ratio:{' '}
                          <span className="font-semibold text-sky-300">
                            {formatRatio(attribution.diversificationRatio)}
                          </span>
                        </span>
                      )}
                      {benchmarkLabel && (
                        <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-slate-300">
                          β vs <span className="font-semibold text-slate-100">{benchmarkLabel}</span>
                        </span>
                      )}
                    </div>
                    <div className="text-slate-500">
                      {attribution.commonStartDate && attribution.commonEndDate
                        ? `${attribution.commonStartDate} → ${attribution.commonEndDate} · ${attribution.sampleDays.toLocaleString()}d`
                        : `${startDate} → ${endDate}`}
                    </div>
                  </div>

                  {showContributionBars && (
                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                          Return vs. Risk Contribution %
                        </span>
                        <div className="flex items-center gap-3 text-[11px] text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-sm bg-emerald-400" aria-hidden="true" />
                            Return %
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-sm bg-amber-400" aria-hidden="true" />
                            Risk %
                          </span>
                        </div>
                      </div>
                      <div className="space-y-2.5" aria-label="Return vs Risk Contribution chart">
                        {sortedRows.map((row) => (
                          <div
                            key={row.ticker}
                            className="grid grid-cols-[minmax(68px,110px)_1fr] items-center gap-3"
                          >
                            <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs font-semibold text-slate-200">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{
                                  backgroundColor: tickerColors.get(row.ticker) ?? '#94a3b8',
                                }}
                                aria-hidden="true"
                              />
                              <span className="truncate">{row.ticker}</span>
                            </div>
                            <div className="space-y-1">
                              <div className="grid grid-cols-[1fr_52px] items-center gap-2">
                                {renderBar(row.returnContributionPct, 'bg-emerald-400')}
                                <span
                                  className={`tabular-nums text-right font-mono text-[11px] font-medium ${
                                    row.returnContributionPct !== null &&
                                    row.returnContributionPct < 0
                                      ? 'text-rose-300'
                                      : 'text-emerald-300'
                                  }`}
                                >
                                  {row.returnContributionPct !== null
                                    ? formatPct(row.returnContributionPct, 1)
                                    : '—'}
                                </span>
                              </div>
                              <div className="grid grid-cols-[1fr_52px] items-center gap-2">
                                {renderBar(row.riskContributionPct, 'bg-amber-400')}
                                <span className="tabular-nums text-right font-mono text-[11px] font-medium text-amber-300">
                                  {row.riskContributionPct !== null
                                    ? formatPct(row.riskContributionPct, 1)
                                    : '—'}
                                </span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="overflow-x-auto rounded-lg border border-slate-800/80">
                    <table
                      aria-label="Asset standalone statistics and attribution"
                      className="w-full min-w-[820px] border-collapse text-xs"
                    >
                      <thead className="border-b border-slate-800 bg-slate-900/70">
                        <tr>
                          {renderSortHeader('ticker', 'Asset', 'left')}
                          {renderSortHeader('weightPct', 'Weight')}
                          {renderSortHeader('cagr', 'CAGR')}
                          {renderSortHeader('volatility', 'Ann. Vol')}
                          {renderSortHeader('maxDrawdown', 'Max DD')}
                          {renderSortHeader('sharpe', 'Sharpe')}
                          {renderSortHeader('sortino', 'Sortino')}
                          {renderSortHeader('calmar', 'Calmar')}
                          {renderSortHeader('ulcer', 'Ulcer')}
                          {renderSortHeader('beta', 'Beta')}
                          {renderSortHeader('returnContribution', 'Ret. Contrib')}
                          {renderSortHeader('riskContributionPct', 'Risk Contrib')}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 bg-slate-950/30">
                        {sortedRows.map((row) => (
                          <tr key={row.ticker} className="transition hover:bg-slate-900/40">
                            <td className="whitespace-nowrap px-2.5 py-2 font-mono font-semibold text-slate-100">
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor: tickerColors.get(row.ticker) ?? '#94a3b8',
                                  }}
                                  aria-hidden="true"
                                />
                                {row.ticker}
                              </span>
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-200">
                              {formatWeightPct(row.weightPct, 1)}
                            </td>
                            <td
                              className={`tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono font-medium ${
                                row.cagr >= 0 ? 'text-emerald-300' : 'text-rose-300'
                              }`}
                            >
                              {formatPct(row.cagr, 2, true)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-200">
                              {formatPct(row.volatility, 2)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-rose-300">
                              {formatPct(row.maxDrawdown, 2)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-100">
                              {formatRatio(row.sharpe)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-200">
                              {formatRatio(row.sortino)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-200">
                              {formatRatio(row.calmar)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-300">
                              {formatPct(row.ulcer, 2)}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono text-slate-300">
                              {row.beta !== null ? formatRatio(row.beta) : '—'}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono">
                              <span
                                className={
                                  row.returnContribution >= 0
                                    ? 'text-emerald-300'
                                    : 'text-rose-300'
                                }
                              >
                                {formatPct(row.returnContribution, 2, true)}
                              </span>
                              {row.returnContributionPct !== null && (
                                <span className="ml-1 text-[10px] text-slate-400">
                                  ({formatPct(row.returnContributionPct, 1)})
                                </span>
                              )}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right font-mono font-medium text-amber-300">
                              {row.riskContributionPct !== null
                                ? formatPct(row.riskContributionPct, 1)
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      {attribution.hasFullCoverage && (
                        <tfoot className="border-t border-slate-700/80 bg-slate-900/60 font-mono text-[11px] font-semibold">
                          <tr>
                            <td className="px-2.5 py-2 text-slate-300">Total</td>
                            <td className="tabular-nums px-2.5 py-2 text-right text-slate-200">
                              100%
                            </td>
                            <td className="px-2.5 py-2 text-right text-slate-500">—</td>
                            <td className="tabular-nums px-2.5 py-2 text-right text-amber-300">
                              {attribution.portfolioVolatility !== null
                                ? formatPct(attribution.portfolioVolatility, 2)
                                : '—'}
                            </td>
                            <td colSpan={6} className="px-2.5 py-2 text-right text-slate-500">
                              Weighted / Euler sum
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right">
                              <span
                                className={
                                  (attribution.totalWeightedCagr ?? 0) >= 0
                                    ? 'text-emerald-300'
                                    : 'text-rose-300'
                                }
                              >
                                {attribution.totalWeightedCagr !== null
                                  ? formatPct(attribution.totalWeightedCagr, 2, true)
                                  : '—'}
                              </span>
                              {attribution.totalReturnContributionPct !== null && (
                                <span className="ml-1 text-[10px] text-slate-400">
                                  ({formatPct(attribution.totalReturnContributionPct, 1)})
                                </span>
                              )}
                            </td>
                            <td className="tabular-nums whitespace-nowrap px-2.5 py-2 text-right text-amber-300">
                              {attribution.totalRiskContributionPct !== null
                                ? formatPct(attribution.totalRiskContributionPct, 1)
                                : '—'}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>

                  {attribution.rows.length >= 2 &&
                    attribution.correlations.length === attribution.rows.length && (
                      <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
                        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                              Holdings Correlation Heatmap
                            </span>
                            <span className="text-[10px] text-slate-500">daily returns</span>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-[11px]">
                            {attribution.avgPairwiseCorrelation !== null && (
                              <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-semibold text-slate-200">
                                Avg: {formatAvgCorrelation(attribution.avgPairwiseCorrelation)}
                              </span>
                            )}
                            <span className="text-slate-500">
                              {attribution.sampleDays.toLocaleString()}d
                            </span>
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table
                            aria-label="Holdings correlation matrix"
                            className="w-full border-separate border-spacing-1 text-xs"
                          >
                            <thead>
                              <tr>
                                <th className="px-2 py-1 text-left text-[10px] font-semibold tracking-wider text-slate-500 uppercase" />
                                {attribution.rows.map((colRow) => (
                                  <th
                                    key={colRow.ticker}
                                    className="min-w-[72px] px-2 py-1 text-center font-mono text-[11px] font-semibold text-slate-300"
                                  >
                                    <span className="inline-flex max-w-[100px] items-center justify-center gap-1">
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{
                                          backgroundColor:
                                            tickerColors.get(colRow.ticker) ?? '#94a3b8',
                                        }}
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">{colRow.ticker}</span>
                                    </span>
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {attribution.rows.map((rowItem, i) => (
                                <tr key={rowItem.ticker}>
                                  <th
                                    scope="row"
                                    className="max-w-[120px] whitespace-nowrap px-2 py-1.5 text-left font-mono text-[11px] font-semibold text-slate-200"
                                  >
                                    <span className="inline-flex items-center gap-1.5">
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{
                                          backgroundColor:
                                            tickerColors.get(rowItem.ticker) ?? '#94a3b8',
                                        }}
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">{rowItem.ticker}</span>
                                    </span>
                                  </th>
                                  {attribution.rows.map((colItem, j) => {
                                    const val = attribution.correlations[i]?.[j] ?? null;
                                    const isDiag = i === j;
                                    const style = correlationCellStyle(val, isDiag);
                                    const title =
                                      val === null
                                        ? `${rowItem.ticker} vs. ${colItem.ticker}: insufficient data`
                                        : `${rowItem.ticker} vs. ${colItem.ticker}: ${formatRatio(val)} daily correlation (${attribution.sampleDays} days)`;

                                    return (
                                      <td
                                        key={colItem.ticker}
                                        title={title}
                                        style={style}
                                        className="tabular-nums rounded-md px-2 py-1.5 text-center font-mono text-[11px] font-semibold"
                                      >
                                        {val === null ? '—' : formatRatio(val)}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="mt-2.5 flex items-center justify-center gap-3 text-[10px] text-slate-400">
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="h-2.5 w-2.5 rounded-sm"
                              style={{ backgroundColor: 'rgba(14, 165, 233, 0.55)' }}
                            />
                            Negative (hedges)
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="h-2.5 w-2.5 rounded-sm"
                              style={{ backgroundColor: 'rgba(30, 41, 59, 0.6)' }}
                            />
                            ~0 Uncorrelated
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="h-2.5 w-2.5 rounded-sm"
                              style={{ backgroundColor: 'rgba(234, 88, 12, 0.68)' }}
                            />
                            +1.0 Together
                          </span>
                        </div>
                      </div>
                    )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
