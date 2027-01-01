import { ChevronDown, ChevronUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  computeCorrelationBetaMatrix,
  type ReturnFrequency,
} from '../lib/view/quantMetrics';
import type { CommonBacktestView } from '../types';
import { formatRatio, resolveEntryColors } from '../utils';

interface CorrelationMatrixCardProps {
  data: CommonBacktestView;
  hidden: Record<string, boolean>;
  className?: string;
  defaultExpanded?: boolean;
}

type MatrixMode = 'correlation' | 'beta';

function correlationCellStyle(value: number | null, isDiagonal: boolean): {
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

function betaCellStyle(value: number | null, isDiagonal: boolean): {
  backgroundColor: string;
  color: string;
} {
  if (isDiagonal) {
    return { backgroundColor: 'rgba(30, 41, 59, 0.75)', color: '#94a3b8' };
  }
  if (value === null) {
    return { backgroundColor: 'rgba(15, 23, 42, 0.5)', color: '#64748b' };
  }
  if (value < -0.1) {
    const t = Math.min(1, Math.abs(value) / 1.5);
    return {
      backgroundColor: `rgba(14, 165, 233, ${(0.18 + t * 0.45).toFixed(2)})`,
      color: '#e0f2fe',
    };
  }
  if (value <= 0.25) {
    return { backgroundColor: 'rgba(30, 41, 59, 0.45)', color: '#cbd5e1' };
  }
  const t = Math.min(1, (value - 0.25) / 1.25);
  return {
    backgroundColor: `rgba(16, 185, 129, ${(0.14 + t * 0.38).toFixed(2)})`,
    color: t > 0.5 ? '#ecfdf5' : '#a7f3d0',
  };
}

export function CorrelationMatrixCard({
  data,
  hidden,
  className = '',
  defaultExpanded = false,
}: CorrelationMatrixCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [mode, setMode] = useState<MatrixMode>('correlation');
  const [frequency, setFrequency] = useState<ReturnFrequency>('monthly');

  const visibleEntries = useMemo(
    () => data.entries.filter((entry) => !hidden[entry.ticker]),
    [data.entries, hidden]
  );

  const entryColors = useMemo(() => resolveEntryColors(data.entries), [data.entries]);

  const matrix = useMemo(
    () =>
      computeCorrelationBetaMatrix(
        data.series,
        visibleEntries.map((entry) => entry.ticker),
        frequency
      ),
    [data.series, visibleEntries, frequency]
  );

  const activeGrid = mode === 'correlation' ? matrix.correlations : matrix.betas;
  const avgCorr = matrix.avgPairwiseCorrelation;
  const freqLabel = frequency === 'monthly' ? 'mos' : 'days';

  return (
    <div
      className={`overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/60 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-controls="correlation-matrix-panel"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Correlation &amp; Beta Matrix
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Pairwise return correlation and beta across visible series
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
          id="correlation-matrix-panel"
          className="border-t border-slate-800/80 bg-slate-950/35 p-4"
        >
          {visibleEntries.length < 2 || matrix.sampleCount < 2 ? (
            <div className="flex h-[140px] items-center justify-center text-center text-xs text-slate-400">
              {visibleEntries.length < 2
                ? 'Enable at least two visible series above to compute pairwise correlations and betas.'
                : 'Not enough overlapping return periods in this window (try Daily frequency or a wider date range).'}
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Matrix metric"
                    className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/80 p-0.5 text-[11px] font-semibold"
                  >
                    <button
                      type="button"
                      aria-pressed={mode === 'correlation'}
                      onClick={() => setMode('correlation')}
                      className={`rounded-md px-2.5 py-1 transition ${
                        mode === 'correlation'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Correlation
                    </button>
                    <button
                      type="button"
                      aria-pressed={mode === 'beta'}
                      onClick={() => setMode('beta')}
                      className={`rounded-md px-2.5 py-1 transition ${
                        mode === 'beta'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Beta
                    </button>
                  </div>

                  <div
                    role="group"
                    aria-label="Return frequency"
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
                </div>

                <div className="flex items-center gap-2 font-mono text-[11px]">
                  {mode === 'correlation' && avgCorr !== null && (
                    <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-1 font-semibold text-slate-200">
                      Avg: {avgCorr >= 0 ? `+${avgCorr.toFixed(2)}` : avgCorr.toFixed(2)}
                    </span>
                  )}
                  <span className="text-slate-500">
                    {matrix.sampleCount} {freqLabel}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table
                  aria-label={`${frequency === 'monthly' ? 'Monthly' : 'Daily'} ${
                    mode === 'correlation' ? 'Correlation' : 'Beta'
                  } Matrix`}
                  className="w-full border-separate border-spacing-1 text-xs"
                >
                  <thead>
                    <tr>
                      <th className="px-2 py-1.5 text-left text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                        {mode === 'beta' ? 'Row β vs Col' : ''}
                      </th>
                      {visibleEntries.map((entry) => (
                        <th
                          key={entry.ticker}
                          className="min-w-[84px] px-2 py-1.5 text-center font-mono text-[11px] font-semibold text-slate-300"
                        >
                          <span className="inline-flex max-w-[120px] items-center justify-center gap-1">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: entryColors.get(entry.ticker) ?? '#94a3b8' }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{entry.label}</span>
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleEntries.map((rowEntry, i) => (
                      <tr key={rowEntry.ticker}>
                        <th
                          scope="row"
                          className="max-w-[180px] px-2 py-2 text-left font-mono text-[11px] font-semibold text-slate-200 whitespace-nowrap"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: entryColors.get(rowEntry.ticker) ?? '#94a3b8',
                              }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{rowEntry.label}</span>
                          </span>
                        </th>
                        {visibleEntries.map((colEntry, j) => {
                          const val = activeGrid[i]?.[j] ?? null;
                          const isDiag = i === j;
                          const style =
                            mode === 'correlation'
                              ? correlationCellStyle(val, isDiag)
                              : betaCellStyle(val, isDiag);
                          const title =
                            val === null
                              ? `${rowEntry.label} vs. ${colEntry.label}: insufficient data`
                              : mode === 'correlation'
                                ? `${rowEntry.label} vs. ${colEntry.label}: ${formatRatio(val)} ${frequency} correlation (${matrix.sampleCount} ${freqLabel})`
                                : `Beta of ${rowEntry.label} relative to ${colEntry.label}: ${formatRatio(val)} (${frequency}, ${matrix.sampleCount} ${freqLabel})`;

                          return (
                            <td
                              key={colEntry.ticker}
                              title={title}
                              style={style}
                              className="tabular-nums rounded-md px-2 py-2 text-center font-mono text-[11px] font-semibold"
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

              {mode === 'correlation' && (
                <div className="mt-3 flex items-center justify-center gap-3 text-[10px] text-slate-400">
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
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
