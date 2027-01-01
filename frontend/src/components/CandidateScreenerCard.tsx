import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runBacktest } from '../api';
import { isValidTickerSymbol, normalizeTickerSymbol } from '../lib/tickerSymbol';
import {
  buildCandidateBacktestRequest,
  candidateCacheKey,
  computeCandidateMetrics,
  defaultSortDirection,
  POPULAR_DIVERSIFIER_TICKERS,
  serializePriceFeedsKey,
  serializeRiskFreeKey,
  sortCandidateResults,
  type CandidateMetrics,
  type CandidateSeriesPoint,
  type CandidateSortKey,
  type SortDirection,
} from '../lib/view/candidateScreener';
import type { CommonBacktestView, PriceFeedRule, RiskFreeRate } from '../types';
import { formatPct, formatRatio } from '../utils';
import { TickerAutocomplete } from './TickerAutocomplete';

interface CandidateScreenerCardProps {
  data: CommonBacktestView;
  selectedKey: string;
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  riskFreeRate: RiskFreeRate;
  className?: string;
}

interface CandidateFetchEntry {
  status: 'loading' | 'ready' | 'error';
  points?: CandidateSeriesPoint[];
  error?: string;
}

function formatSignedRatio(value: number): string {
  if (Math.abs(value) < 0.005) return '0.00';
  return value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2);
}

interface SortHeaderProps {
  label: string;
  title: string;
  sortKey: CandidateSortKey;
  activeSortKey: CandidateSortKey;
  direction: SortDirection;
  onSort: (key: CandidateSortKey) => void;
  uppercase?: boolean;
}

function SortHeader({
  label,
  title,
  sortKey,
  activeSortKey,
  direction,
  onSort,
  uppercase = true,
}: SortHeaderProps) {
  const isActive = activeSortKey === sortKey;
  const ariaSort = isActive ? (direction === 'asc' ? 'ascending' : 'descending') : 'none';
  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className="px-2.5 py-2 text-right font-semibold whitespace-nowrap"
    >
      <button
        type="button"
        title={title}
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center justify-end gap-1 rounded px-1 py-0.5 text-[10px] tracking-wider transition ${
          uppercase ? 'uppercase' : ''
        } ${
          isActive
            ? 'text-emerald-300'
            : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
        }`}
      >
        <span>{label}</span>
        {isActive ? (
          direction === 'asc' ? (
            <ArrowUp className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ArrowDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          )
        ) : (
          <ArrowUpDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
        )}
      </button>
    </th>
  );
}

export function CandidateScreenerCard({
  data,
  selectedKey,
  priceFeedOverrides,
  riskFreeRate,
  className = '',
}: CandidateScreenerCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<CandidateSortKey>('appraisalRatio');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [entriesByCacheKey, setEntriesByCacheKey] = useState<Record<string, CandidateFetchEntry>>(
    {}
  );

  const cacheRef = useRef<Map<string, CandidateSeriesPoint[]>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const baseEntry = useMemo(
    () => data.entries.find((entry) => entry.ticker === selectedKey) ?? data.entries[0] ?? null,
    [data.entries, selectedKey]
  );
  const activeBaseKey = baseEntry?.ticker ?? '';

  const startDate = data.start_date || null;
  const endDate = data.end_date || null;
  const rfKey = serializeRiskFreeKey(riskFreeRate);
  const pfKey = serializePriceFeedsKey(priceFeedOverrides);

  const loadCandidate = useCallback(
    (ticker: string, forceRetry = false) => {
      const key = candidateCacheKey(ticker, startDate, endDate, riskFreeRate, priceFeedOverrides);
      const cached = cacheRef.current.get(key);
      if (cached && !forceRetry) {
        setEntriesByCacheKey((prev) =>
          prev[key]?.status === 'ready' ? prev : { ...prev, [key]: { status: 'ready', points: cached } }
        );
        return;
      }
      if (inFlightRef.current.has(key)) return;

      inFlightRef.current.add(key);
      setEntriesByCacheKey((prev) => ({
        ...prev,
        [key]: { status: 'loading' },
      }));

      const req = buildCandidateBacktestRequest(
        ticker,
        startDate,
        endDate,
        riskFreeRate,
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
          setEntriesByCacheKey((prev) => ({
            ...prev,
            [key]: { status: 'ready', points },
          }));
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : `Failed to load ${ticker}`;
          if (!mountedRef.current) return;
          setEntriesByCacheKey((prev) => ({
            ...prev,
            [key]: { status: 'error', error: message },
          }));
        })
        .finally(() => {
          inFlightRef.current.delete(key);
        });
    },
    // Intentionally excludes entriesByCacheKey/loading state to avoid refetch loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [startDate, endDate, rfKey, pfKey]
  );

  useEffect(() => {
    if (!expanded || candidates.length === 0) return;
    for (const ticker of candidates) {
      loadCandidate(ticker);
    }
  }, [expanded, candidates, loadCandidate]);

  const addCandidate = useCallback((rawTicker: string): boolean => {
    const normalized = normalizeTickerSymbol(rawTicker);
    if (!normalized || !isValidTickerSymbol(normalized)) {
      setInputError('Enter a valid ticker symbol (e.g., VTV, DBMF, GLDM).');
      return false;
    }
    setInputError(null);
    setCandidates((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]));
    return true;
  }, []);

  const removeCandidate = useCallback((ticker: string) => {
    setCandidates((prev) => prev.filter((item) => item !== ticker));
  }, []);

  const toggleChip = useCallback((ticker: string) => {
    setInputError(null);
    setCandidates((prev) =>
      prev.includes(ticker) ? prev.filter((item) => item !== ticker) : [...prev, ticker]
    );
  }, []);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (addCandidate(inputValue)) {
      setInputValue('');
    }
  };

  const handleSort = (nextKey: CandidateSortKey) => {
    if (nextKey === sortKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(nextKey);
      setSortDir(defaultSortDirection(nextKey));
    }
  };

  const rows = useMemo(() => {
    const computed: Array<{
      ticker: string;
      cacheKey: string;
      status: 'loading' | 'ready' | 'error';
      error?: string;
      metrics: CandidateMetrics | null;
    }> = candidates.map((ticker) => {
      const key = candidateCacheKey(ticker, startDate, endDate, riskFreeRate, priceFeedOverrides);
      const entry = entriesByCacheKey[key];
      const cachedPoints = entry?.points ?? cacheRef.current.get(key);
      if (cachedPoints && activeBaseKey) {
        return {
          ticker,
          cacheKey: key,
          status: 'ready',
          metrics: computeCandidateMetrics(
            ticker,
            data.series,
            activeBaseKey,
            cachedPoints,
            data.risk_free_rate_pct,
            riskFreeRate
          ),
        };
      }
      if (entry?.status === 'error') {
        return {
          ticker,
          cacheKey: key,
          status: 'error',
          error: entry.error,
          metrics: null,
        };
      }
      return {
        ticker,
        cacheKey: key,
        status: 'loading',
        metrics: null,
      };
    });

    return sortCandidateResults(computed, sortKey, sortDir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    candidates,
    startDate,
    endDate,
    rfKey,
    pfKey,
    entriesByCacheKey,
    activeBaseKey,
    data.series,
    data.risk_free_rate_pct,
    sortKey,
    sortDir,
  ]);

  const passingCount = useMemo(
    () => rows.filter((row) => row.metrics?.passesHurdle).length,
    [rows]
  );

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="candidate-screener-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Candidate Screener
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Appraisal ratio &amp; marginal Sharpe hurdle vs. selected portfolio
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
          id="candidate-screener-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <form onSubmit={handleSubmit} className="flex min-w-[240px] flex-1 items-center gap-2">
              <div className="w-full max-w-[240px]">
                <TickerAutocomplete
                  value={inputValue}
                  onChange={(next) => {
                    setInputValue(next);
                    if (inputError) setInputError(null);
                  }}
                  placeholder="Add ticker (e.g. DBMF)"
                  aria-label="Candidate ticker symbol"
                  aria-invalid={inputError ? true : undefined}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add
              </button>
            </form>

            {baseEntry && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-1 text-slate-300">
                  Base: <span className="font-semibold text-slate-100">{baseEntry.label}</span>
                  <span className="ml-1.5 text-slate-400">
                    SR {formatRatio(baseEntry.metrics.sharpe_ratio)}
                  </span>
                </span>
                {rows.length > 0 && (
                  <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-1 text-slate-300">
                    Pass: <span className="font-semibold text-emerald-300">{passingCount}</span>/
                    {rows.length}
                  </span>
                )}
              </div>
            )}
          </div>

          {inputError && (
            <p role="alert" className="mt-1.5 text-[11px] text-rose-300">
              {inputError}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
              Diversifiers
            </span>
            {POPULAR_DIVERSIFIER_TICKERS.map((ticker) => {
              const active = candidates.includes(ticker);
              return (
                <button
                  key={ticker}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleChip(ticker)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold transition ${
                    active
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      : 'border-slate-700/80 bg-slate-900/60 text-slate-300 hover:border-slate-600 hover:text-slate-100'
                  }`}
                >
                  {active ? (
                    <Check className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3 w-3 opacity-60" aria-hidden="true" />
                  )}
                  {ticker}
                </button>
              );
            })}
          </div>

          {candidates.length === 0 ? (
            <div className="mt-4 flex h-[116px] items-center justify-center rounded-lg border border-dashed border-slate-800/90 bg-slate-950/40 px-4 text-center text-xs text-slate-400">
              Add a candidate ticker or pick a diversifier chip above to screen its Appraisal Ratio
              and marginal Sharpe contribution.
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto rounded-lg border border-slate-800/80">
              <table
                aria-label="Candidate screener results"
                className="w-full min-w-[680px] border-collapse text-xs"
              >
                <thead className="border-b border-slate-800/90 bg-slate-900/70">
                  <tr>
                    <th
                      scope="col"
                      className="px-3 py-2 text-left text-[10px] font-semibold tracking-wider text-slate-400 uppercase"
                    >
                      Ticker
                    </th>
                    <SortHeader
                      label="ρ"
                      title="Correlation of daily excess returns vs. base portfolio"
                      sortKey="correlation"
                      activeSortKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                      uppercase={false}
                    />
                    <th
                      scope="col"
                      title="OLS Beta relative to base portfolio"
                      className="px-2.5 py-2 text-right text-[10px] font-semibold tracking-wider text-slate-400 whitespace-nowrap"
                    >
                      β
                    </th>
                    <SortHeader
                      label="α (Ann.)"
                      title="Annualized OLS alpha (daily intercept × 252)"
                      sortKey="alpha"
                      activeSortKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                      uppercase={false}
                    />
                    <th
                      scope="col"
                      title="Annualized residual volatility (residual std × √252)"
                      className="px-2.5 py-2 text-right text-[10px] font-semibold tracking-wider text-slate-400 whitespace-nowrap"
                    >
                      σ_ε
                    </th>
                    <SortHeader
                      label="Appraisal"
                      title="Appraisal Ratio (α / σ_ε)"
                      sortKey="appraisalRatio"
                      activeSortKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="SR_i"
                      title="Candidate Sharpe Ratio over the overlapping window"
                      sortKey="candidateSharpe"
                      activeSortKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                      uppercase={false}
                    />
                    <th
                      scope="col"
                      title="Marginal Sharpe hurdle (ρ × SR_P)"
                      className="px-2.5 py-2 text-right text-[10px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap"
                    >
                      Hurdle
                    </th>
                    <th
                      scope="col"
                      title="Pass when SR_i > ρ × SR_P"
                      className="px-3 py-2 text-center text-[10px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap"
                    >
                      Verdict
                    </th>
                    <th scope="col" className="w-8 px-2 py-2">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {rows.map((row) => {
                    const m = row.metrics;
                    const shorterOverlap =
                      m !== null &&
                      startDate !== null &&
                      m.overlapStartDate > startDate;

                    return (
                      <tr
                        key={row.ticker}
                        className="bg-slate-950/35 transition hover:bg-slate-900/45"
                      >
                        <th
                          scope="row"
                          className="px-3 py-2.5 text-left font-mono font-semibold text-slate-100 whitespace-nowrap"
                        >
                          <div>{row.ticker}</div>
                          {shorterOverlap && (
                            <div className="text-[10px] font-normal text-slate-500">
                              from {m.overlapStartDate} · {m.observations}d
                            </div>
                          )}
                        </th>

                        {row.status === 'loading' ? (
                          <td colSpan={8} className="px-3 py-2.5 text-slate-400">
                            <span className="inline-flex items-center gap-1.5 text-[11px]">
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                              Loading {row.ticker}…
                            </span>
                          </td>
                        ) : row.status === 'error' ? (
                          <td colSpan={8} className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-300">
                              <span className="truncate">{row.error ?? 'Failed to load data'}</span>
                              <button
                                type="button"
                                onClick={() => loadCandidate(row.ticker, true)}
                                className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200 transition hover:bg-rose-500/25"
                              >
                                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                Retry
                              </button>
                            </div>
                          </td>
                        ) : m === null ? (
                          <td colSpan={8} className="px-3 py-2.5 text-[11px] text-slate-400">
                            Insufficient overlapping history with {baseEntry?.label ?? 'base'}.
                          </td>
                        ) : (
                          <>
                            <td className="tabular-nums px-2.5 py-2.5 text-right font-mono text-slate-200">
                              {m.correlation === null ? '—' : formatSignedRatio(m.correlation)}
                            </td>
                            <td className="tabular-nums px-2.5 py-2.5 text-right font-mono text-slate-300">
                              {m.beta === null ? '—' : formatRatio(m.beta)}
                            </td>
                            <td
                              className={`tabular-nums px-2.5 py-2.5 text-right font-mono font-medium ${
                                m.alpha === null
                                  ? 'text-slate-500'
                                  : m.alpha > 0
                                    ? 'text-emerald-300'
                                    : m.alpha < 0
                                      ? 'text-rose-300'
                                      : 'text-slate-300'
                              }`}
                            >
                              {m.alpha === null ? '—' : formatPct(m.alpha, 2, true)}
                            </td>
                            <td className="tabular-nums px-2.5 py-2.5 text-right font-mono text-slate-300">
                              {m.residualVolatility === null
                                ? '—'
                                : formatPct(m.residualVolatility, 2)}
                            </td>
                            <td
                              className={`tabular-nums px-2.5 py-2.5 text-right font-mono font-semibold ${
                                m.appraisalRatio === null
                                  ? 'text-slate-500'
                                  : m.appraisalRatio > 0
                                    ? 'text-emerald-300'
                                    : m.appraisalRatio < 0
                                      ? 'text-rose-300'
                                      : 'text-slate-300'
                              }`}
                            >
                              {m.appraisalRatio === null
                                ? '—'
                                : formatSignedRatio(m.appraisalRatio)}
                            </td>
                            <td className="tabular-nums px-2.5 py-2.5 text-right font-mono text-slate-100">
                              {formatRatio(m.candidateSharpe)}
                            </td>
                            <td className="tabular-nums px-2.5 py-2.5 text-right font-mono text-slate-400">
                              {m.marginalSharpeHurdle === null
                                ? '—'
                                : formatRatio(m.marginalSharpeHurdle)}
                            </td>
                            <td className="px-3 py-2.5 text-center whitespace-nowrap">
                              <span
                                title={
                                  m.marginalSharpeHurdle === null || m.marginalSharpeSpread === null
                                    ? 'Insufficient variance to evaluate marginal Sharpe hurdle'
                                    : `${row.ticker} SR ${formatRatio(m.candidateSharpe)} vs hurdle ${formatRatio(m.marginalSharpeHurdle)} (${formatSignedRatio(m.marginalSharpeSpread)})`
                                }
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                  m.passesHurdle
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                    : 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                                }`}
                              >
                                {m.passesHurdle ? 'Pass' : 'Fail'}
                              </span>
                            </td>
                          </>
                        )}

                        <td className="px-2 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => removeCandidate(row.ticker)}
                            aria-label={`Remove ${row.ticker}`}
                            className="rounded p-1 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <p className="mt-3 text-[10px] text-slate-500">
            OLS on daily excess returns over each candidate&apos;s overlapping window · Appraisal
            Ratio = α / σ_ε · Pass when SR_i &gt; ρ · SR_P.
          </p>
        </div>
      )}
    </div>
  );
}
