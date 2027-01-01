import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { CashFlowDirection, DcaFrequency, Strategy } from '../../types';
import {
  resolveNumericField,
  StrategyFormFrame,
  withCanonicalName,
  type StrategySubFormProps,
} from './StrategyFormFrame';

export function DcaForm({ strategies, onSave }: StrategySubFormProps) {
  const [direction, setDirection] = useState<CashFlowDirection>('contribute');
  const [amount, setAmount] = useState('');
  const [dcaFrequency, setDcaFrequency] = useState<DcaFrequency>('monthly');
  const [showModifiers, setShowModifiers] = useState(false);
  const [endDate, setEndDate] = useState('');
  const [annualGrowthPct, setAnnualGrowthPct] = useState('');
  const [inflationIndexed, setInflationIndexed] = useState(false);

  const amountNum = Number.parseFloat(amount);
  const isDcaValid = Number.isFinite(amountNum) && amountNum > 0;
  const showDcaError = amount.trim().length > 0 && !isDcaValid;

  const trimmedGrowth = annualGrowthPct.trim();
  const growthNum = trimmedGrowth.length > 0 ? Number.parseFloat(trimmedGrowth) : 0;
  const isGrowthValid = Number.isFinite(growthNum) && growthNum >= -50 && growthNum <= 100;
  const showGrowthError = trimmedGrowth.length > 0 && !isGrowthValid;

  const build = (useDefaults: boolean): Strategy | null => {
    const amt = resolveNumericField(amount, amountNum, isDcaValid, 500, useDefaults);
    if (amt === null || (!useDefaults && showGrowthError)) return null;
    const trimmedEnd = endDate.trim();
    return withCanonicalName({
      kind: 'dca',
      name: '',
      direction,
      amount: amt,
      frequency: dcaFrequency,
      ...(trimmedEnd ? { end_date: trimmedEnd } : {}),
      ...(isGrowthValid && growthNum !== 0 ? { annual_growth_pct: growthNum } : {}),
      ...(inflationIndexed ? { inflation_indexed: true } : {}),
    });
  };

  return (
    <StrategyFormFrame
      strategies={strategies}
      currentStrategy={build(false)}
      previewStrategy={build(true)}
      hasValidationError={showDcaError || showGrowthError}
      onSave={onSave}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="dca-direction" className="block text-[11px] font-medium text-slate-400">
            Direction
          </label>
          <div className="relative mt-1">
            <select
              id="dca-direction"
              value={direction}
              onChange={(e) => setDirection(e.target.value as CashFlowDirection)}
              className="w-full appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-8 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              <option value="contribute">Contribute (In)</option>
              <option value="withdraw">Withdraw (Out)</option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
          </div>
        </div>
        <div>
          <label htmlFor="dca-amount" className="block text-[11px] font-medium text-slate-400">
            Amount ($)
          </label>
          <input
            id="dca-amount"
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
          <label htmlFor="dca-frequency" className="block text-[11px] font-medium text-slate-400">
            Frequency
          </label>
          <div className="relative mt-1">
            <select
              id="dca-frequency"
              value={dcaFrequency}
              onChange={(e) => setDcaFrequency(e.target.value as DcaFrequency)}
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
        {showDcaError && (
          <p className="text-xs text-amber-400 sm:col-span-3">Amount must be greater than $0.</p>
        )}
        <div className="sm:col-span-3">
          <button
            type="button"
            aria-expanded={showModifiers}
            onClick={() => setShowModifiers((prev) => !prev)}
            className="text-[11px] font-medium text-emerald-400 transition hover:text-emerald-300"
          >
            {showModifiers ? 'Hide modifiers' : '+ End date, growth & CPI indexing'}
          </button>
          {showModifiers && (
            <div className="mt-2.5 grid grid-cols-1 gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="dca-end-date"
                  className="block text-[11px] font-medium text-slate-400"
                >
                  End Date (optional)
                </label>
                <input
                  id="dca-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="dca-annual-growth"
                  className="block text-[11px] font-medium text-slate-400"
                >
                  Annual Growth (%)
                </label>
                <input
                  id="dca-annual-growth"
                  type="number"
                  min="-50"
                  max="100"
                  step="0.5"
                  placeholder="0"
                  value={annualGrowthPct}
                  onChange={(e) => setAnnualGrowthPct(e.target.value)}
                  className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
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
              {showGrowthError && (
                <p className="text-xs text-amber-400 sm:col-span-3">
                  Annual growth must be between -50% and 100%.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </StrategyFormFrame>
  );
}
