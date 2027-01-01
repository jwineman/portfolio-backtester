import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  isValidDrawdownDcaTiers,
  MAX_DCA_TIER_MULTIPLIER,
  MAX_DCA_TIERS,
} from '../../lib/domain/strategy';
import type { DcaFrequency, DrawdownDcaTier, Strategy } from '../../types';
import {
  resolveNumericField,
  StrategyFormFrame,
  withCanonicalName,
  type StrategySubFormProps,
} from './StrategyFormFrame';

const DEFAULT_TIERS: DrawdownDcaTier[] = [
  { drawdown_pct: 10, multiplier: 1.5 },
  { drawdown_pct: 20, multiplier: 2 },
];

export function DynamicDcaForm({ strategies, onSave }: StrategySubFormProps) {
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState<DcaFrequency>('monthly');
  const [tiers, setTiers] = useState<DrawdownDcaTier[]>(DEFAULT_TIERS);
  const [showModifiers, setShowModifiers] = useState(false);
  const [endDate, setEndDate] = useState('');
  const [inflationIndexed, setInflationIndexed] = useState(false);

  const amountNum = Number.parseFloat(amount);
  const isAmountValid = Number.isFinite(amountNum) && amountNum > 0;
  const showAmountError = amount.trim().length > 0 && !isAmountValid;
  const tiersValid = isValidDrawdownDcaTiers(tiers);

  const updateTier = (index: number, patch: Partial<DrawdownDcaTier>) => {
    setTiers((prev) => prev.map((t, idx) => (idx === index ? { ...t, ...patch } : t)));
  };

  const addTier = () => {
    setTiers((prev) => {
      if (prev.length >= MAX_DCA_TIERS) return prev;
      const last = prev[prev.length - 1];
      const nextDd = last ? Math.min(100, last.drawdown_pct + 10) : 10;
      const nextMult = last ? Math.min(MAX_DCA_TIER_MULTIPLIER, last.multiplier + 0.5) : 1.5;
      return [...prev, { drawdown_pct: nextDd, multiplier: nextMult }];
    });
  };

  const removeTier = (index: number) => {
    setTiers((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== index)));
  };

  const build = (useDefaults: boolean): Strategy | null => {
    const amt = resolveNumericField(amount, amountNum, isAmountValid, 500, useDefaults);
    if (amt === null || !tiersValid) return null;
    const trimmedEnd = endDate.trim();
    return withCanonicalName({
      kind: 'dynamic_dca',
      name: '',
      amount: amt,
      frequency,
      tiers,
      ...(trimmedEnd ? { end_date: trimmedEnd } : {}),
      ...(inflationIndexed ? { inflation_indexed: true } : {}),
    });
  };

  return (
    <StrategyFormFrame
      strategies={strategies}
      currentStrategy={build(false)}
      previewStrategy={build(true)}
      hasValidationError={showAmountError || !tiersValid}
      onSave={onSave}
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="dyn-dca-amount"
              className="block text-[11px] font-medium text-slate-400"
            >
              Base Amount ($)
            </label>
            <input
              id="dyn-dca-amount"
              type="number"
              min="1"
              step="50"
              placeholder="500"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="dyn-dca-frequency"
              className="block text-[11px] font-medium text-slate-400"
            >
              Frequency
            </label>
            <div className="relative mt-1">
              <select
                id="dyn-dca-frequency"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as DcaFrequency)}
                className="w-full appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-8 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="weekly">Weekly</option>
                <option value="biweekly">Biweekly</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-slate-400">
              TWR Drawdown Tiers (1× below first tier)
            </span>
            <button
              type="button"
              onClick={addTier}
              disabled={tiers.length >= MAX_DCA_TIERS}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-emerald-500/60 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              Add Tier ({tiers.length}/{MAX_DCA_TIERS})
            </button>
          </div>

          {tiers.map((tier, idx) => (
            <div
              key={idx}
              className="grid grid-cols-11 items-end gap-2 rounded-xl border border-slate-800/90 bg-slate-950/60 p-2.5"
            >
              <div className="col-span-5">
                <label
                  htmlFor={`dyn-dca-dd-${idx}`}
                  className="block text-[10px] font-medium text-slate-400"
                >
                  Drawdown ≥ (%)
                </label>
                <input
                  id={`dyn-dca-dd-${idx}`}
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  value={tier.drawdown_pct}
                  onChange={(e) =>
                    updateTier(idx, { drawdown_pct: Number.parseFloat(e.target.value) })
                  }
                  className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div className="col-span-5">
                <label
                  htmlFor={`dyn-dca-mult-${idx}`}
                  className="block text-[10px] font-medium text-slate-400"
                >
                  Multiplier (×)
                </label>
                <input
                  id={`dyn-dca-mult-${idx}`}
                  type="number"
                  min="0.1"
                  max={MAX_DCA_TIER_MULTIPLIER}
                  step="0.25"
                  value={tier.multiplier}
                  onChange={(e) =>
                    updateTier(idx, { multiplier: Number.parseFloat(e.target.value) })
                  }
                  className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div className="col-span-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => removeTier(idx)}
                  disabled={tiers.length <= 1}
                  aria-label={`Remove tier ${idx + 1}`}
                  className="cursor-pointer rounded-lg border border-slate-800 p-1.5 text-slate-500 transition hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div>
          <button
            type="button"
            aria-expanded={showModifiers}
            onClick={() => setShowModifiers((prev) => !prev)}
            className="text-[11px] font-medium text-emerald-400 transition hover:text-emerald-300"
          >
            {showModifiers ? 'Hide modifiers' : '+ End date & CPI indexing'}
          </button>
          {showModifiers && (
            <div className="mt-2 grid grid-cols-1 gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="dyn-dca-end-date"
                  className="block text-[11px] font-medium text-slate-400"
                >
                  End Date (optional)
                </label>
                <input
                  id="dyn-dca-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <label className="mt-5 flex items-center gap-2 text-[11px] font-medium text-slate-300">
                <input
                  type="checkbox"
                  checked={inflationIndexed}
                  onChange={(e) => setInflationIndexed(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500/40"
                />
                Inflation Indexed (CPI)
              </label>
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-500">
          Drawdown is measured from the portfolio&apos;s running TWR peak so deposits never mask
          drawdowns. Respects any attached Cashflow Routing policy.
        </p>

        {showAmountError && (
          <p className="text-xs text-amber-400">Base amount must be greater than $0.</p>
        )}
        {!tiersValid && (
          <p className="text-xs text-amber-400">
            Tiers must use strictly ascending drawdowns (0–100%) and multipliers up to 5×.
          </p>
        )}
      </div>
    </StrategyFormFrame>
  );
}
