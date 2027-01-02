import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { GlidepathAnchor, Strategy, TrendRebalanceFreq } from '../../types';
import { ISO_DATE_PATTERN } from '../../utils';
import { StrategyFormFrame, withCanonicalName, type StrategySubFormProps } from './StrategyFormFrame';

const MIN_ANCHORS = 2;
const MAX_ANCHORS = 6;
const MIN_SLEEVES = 2;
const MAX_SLEEVES = 6;

interface DraftAnchor {
  date: string;
  weights: string[];
}

const DEFAULT_ANCHORS: readonly DraftAnchor[] = [
  { date: '2010-01-01', weights: ['90', '10'] },
  { date: '2025-01-01', weights: ['40', '60'] },
];

export function GlidepathForm({ strategies, onSave }: StrategySubFormProps) {
  const [sleeveCount, setSleeveCount] = useState(2);
  const [checkFrequency, setCheckFrequency] = useState<TrendRebalanceFreq>('monthly');
  const [anchors, setAnchors] = useState<DraftAnchor[]>(() =>
    DEFAULT_ANCHORS.map((a) => ({ date: a.date, weights: [...a.weights] }))
  );

  const handleSetSleeveCount = (next: number) => {
    const clamped = Math.max(MIN_SLEEVES, Math.min(MAX_SLEEVES, next));
    setSleeveCount(clamped);
    setAnchors((prev) =>
      prev.map((a) => {
        if (a.weights.length < clamped) {
          return {
            ...a,
            weights: [...a.weights, ...Array(clamped - a.weights.length).fill('0')],
          };
        }
        return { ...a, weights: a.weights.slice(0, clamped) };
      })
    );
  };

  const handleAddAnchor = () => {
    if (anchors.length >= MAX_ANCHORS) return;
    const last = anchors[anchors.length - 1];
    const nextYear = ISO_DATE_PATTERN.test(last.date)
      ? Number.parseInt(last.date.slice(0, 4), 10) + 5
      : 2030;
    setAnchors((prev) => [
      ...prev,
      {
        date: `${nextYear}-01-01`,
        weights: [...last.weights],
      },
    ]);
  };

  const handleRemoveAnchor = (idx: number) => {
    if (anchors.length <= MIN_ANCHORS) return;
    setAnchors((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpdateDate = (idx: number, date: string) => {
    setAnchors((prev) => prev.map((a, i) => (i === idx ? { ...a, date } : a)));
  };

  const handleUpdateWeight = (anchorIdx: number, sleeveIdx: number, raw: string) => {
    setAnchors((prev) =>
      prev.map((a, i) =>
        i === anchorIdx
          ? {
              ...a,
              weights: a.weights.map((w, j) => (j === sleeveIdx ? raw : w)),
            }
          : a
      )
    );
  };

  const validationError = (() => {
    if (anchors.length < MIN_ANCHORS || anchors.length > MAX_ANCHORS) {
      return `Glidepath requires ${MIN_ANCHORS} to ${MAX_ANCHORS} date anchors.`;
    }
    let prevDate = '';
    for (let i = 0; i < anchors.length; i += 1) {
      const a = anchors[i];
      const dt = a.date.trim();
      if (!ISO_DATE_PATTERN.test(dt)) {
        return `Anchor #${i + 1} needs a valid YYYY-MM-DD date.`;
      }
      if (prevDate && dt <= prevDate) {
        return `Anchor dates must be strictly ascending (${dt} is not after ${prevDate}).`;
      }
      prevDate = dt;
      let sum = 0;
      for (const rawW of a.weights) {
        const w = Number(rawW);
        if (!Number.isFinite(w) || w < 0) {
          return `Anchor #${i + 1} weights must be non-negative numbers.`;
        }
        sum += w;
      }
      if (Math.abs(sum - 100) > 0.05) {
        return `Anchor #${i + 1} weights sum to ${sum.toFixed(1)}% (must equal 100%).`;
      }
    }
    return null;
  })();

  const build = (): Strategy | null => {
    if (validationError !== null) return null;
    const parsedAnchors: GlidepathAnchor[] = anchors.map((a) => ({
      date: a.date.trim(),
      weights: a.weights.map((w) => Number(w)),
    }));
    return withCanonicalName({
      kind: 'glidepath',
      name: '',
      anchors: parsedAnchors,
      check_frequency: checkFrequency,
    });
  };

  const validStrategy = build();

  return (
    <StrategyFormFrame
      strategies={strategies}
      currentStrategy={validStrategy}
      previewStrategy={validStrategy}
      hasValidationError={validationError !== null}
      onSave={onSave}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <label htmlFor="gp-sleeve-count" className="text-[11px] font-medium text-slate-400">
              Slices
            </label>
            <div className="relative">
              <select
                id="gp-sleeve-count"
                value={sleeveCount}
                onChange={(e) => handleSetSleeveCount(Number(e.target.value))}
                className="appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1 pr-7 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {[2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="gp-check-freq" className="text-[11px] font-medium text-slate-400">
              Check Cadence
            </label>
            <div className="relative">
              <select
                id="gp-check-freq"
                value={checkFrequency}
                onChange={(e) => setCheckFrequency(e.target.value as TrendRebalanceFreq)}
                className="appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1 pr-7 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>

        <div className="space-y-2 rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5">
          <div className="flex items-center justify-between text-[10px] font-medium tracking-wider text-slate-500 uppercase">
            <span>Date Anchors (linear blend)</span>
            <button
              type="button"
              onClick={handleAddAnchor}
              disabled={anchors.length >= MAX_ANCHORS}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>Add Anchor</span>
            </button>
          </div>

          {anchors.map((anchor, idx) => {
            const sum = anchor.weights.reduce((acc, w) => acc + (Number(w) || 0), 0);
            const sumOk = Math.abs(sum - 100) <= 0.05;
            return (
              <div
                key={idx}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/50 px-2 py-1.5"
              >
                <input
                  type="text"
                  aria-label={`Glidepath anchor ${idx + 1} date`}
                  value={anchor.date}
                  onChange={(e) => handleUpdateDate(idx, e.target.value)}
                  placeholder="YYYY-MM-DD"
                  className="w-[104px] rounded border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
                <div className="flex flex-1 flex-wrap items-center gap-1.5">
                  {anchor.weights.map((w, j) => (
                    <label
                      key={j}
                      className="inline-flex items-center gap-1 text-[10px] text-slate-400"
                    >
                      <span>S{j + 1}</span>
                      <input
                        type="number"
                        aria-label={`Anchor ${idx + 1} slice ${j + 1} weight percent`}
                        min={0}
                        max={100}
                        step={1}
                        value={w}
                        onChange={(e) => handleUpdateWeight(idx, j, e.target.value)}
                        className="w-12 rounded border border-slate-700/80 bg-slate-950 px-1.5 py-1 text-right font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </label>
                  ))}
                </div>
                <span
                  className={`font-mono text-[10px] ${sumOk ? 'text-emerald-400' : 'text-amber-400'}`}
                >
                  {sum.toFixed(0)}%
                </span>
                {anchors.length > MIN_ANCHORS && (
                  <button
                    type="button"
                    onClick={() => handleRemoveAnchor(idx)}
                    aria-label={`Remove anchor ${idx + 1}`}
                    className="cursor-pointer rounded p-1 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <p className="text-[11px] text-slate-500">
          Linearly blends target slice weights across date anchors (holding boundary weights flat
          outside the range). Works on plain tickers, nested portfolios, or mixed slices. Mutually
          exclusive with Risk Parity on the same portfolio node.
        </p>

        {validationError && <p className="text-xs text-amber-400">{validationError}</p>}
      </div>
    </StrategyFormFrame>
  );
}
