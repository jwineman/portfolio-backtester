import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { CashFlowDirection, Strategy } from '../../types';
import {
  resolveNumericField,
  StrategyFormFrame,
  withCanonicalName,
  type StrategySubFormProps,
} from './StrategyFormFrame';

export function OneTimeCashflowForm({ strategies, onSave }: StrategySubFormProps) {
  const [direction, setDirection] = useState<CashFlowDirection>('contribute');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('2020-03-23');

  const amountNum = Number.parseFloat(amount);
  const isAmountValid = Number.isFinite(amountNum) && amountNum > 0;
  const isDateValid = /^\d{4}-\d{2}-\d{2}$/.test(date.trim());
  const showAmountError = amount.trim().length > 0 && !isAmountValid;

  const build = (useDefaults: boolean): Strategy | null => {
    const amt = resolveNumericField(amount, amountNum, isAmountValid, 5000, useDefaults);
    if (amt === null || !isDateValid) return null;
    return withCanonicalName({
      kind: 'one_time_cashflow',
      name: '',
      direction,
      amount: amt,
      date: date.trim(),
    });
  };

  return (
    <StrategyFormFrame
      strategies={strategies}
      currentStrategy={build(false)}
      previewStrategy={build(true)}
      hasValidationError={showAmountError || !isDateValid}
      onSave={onSave}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label
            htmlFor="one-time-direction"
            className="block text-[11px] font-medium text-slate-400"
          >
            Direction
          </label>
          <div className="relative mt-1">
            <select
              id="one-time-direction"
              value={direction}
              onChange={(e) => setDirection(e.target.value as CashFlowDirection)}
              className="w-full appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-8 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              <option value="contribute">Deposit (In)</option>
              <option value="withdraw">Withdrawal (Out)</option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
          </div>
        </div>
        <div>
          <label htmlFor="one-time-amount" className="block text-[11px] font-medium text-slate-400">
            Amount ($)
          </label>
          <input
            id="one-time-amount"
            type="number"
            min="1"
            step="100"
            placeholder="5000"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor="one-time-date" className="block text-[11px] font-medium text-slate-400">
            Date
          </label>
          <input
            id="one-time-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
        </div>
        {showAmountError && (
          <p className="text-xs text-amber-400 sm:col-span-3">Amount must be greater than $0.</p>
        )}
      </div>
    </StrategyFormFrame>
  );
}
