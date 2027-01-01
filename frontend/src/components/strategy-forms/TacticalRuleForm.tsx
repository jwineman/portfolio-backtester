import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  isValidTacticalCondition,
  MAX_LOOKBACK_DAYS,
  MAX_RSI_LOOKBACK_DAYS,
  MAX_TACTICAL_CONDITIONS,
} from '../../lib/domain/strategy';
import { normalizeTickerSymbol } from '../../lib/tickerSymbol';
import type {
  ComparisonOp,
  Strategy,
  TacticalCombinator,
  TacticalCondition,
  TrendRebalanceFreq,
} from '../../types';
import { TickerAutocomplete } from '../TickerAutocomplete';
import {
  StrategyFormFrame,
  withCanonicalName,
  type StrategySubFormProps,
} from './StrategyFormFrame';

type ConditionType = TacticalCondition['type'];

const CONDITION_TYPES: ReadonlyArray<{ value: ConditionType; label: string }> = [
  { value: 'price_vs_sma', label: 'Price vs SMA' },
  { value: 'sma_crossover', label: 'SMA Crossover' },
  { value: 'rsi_threshold', label: 'RSI' },
  { value: 'drawdown_threshold', label: 'Drawdown' },
  { value: 'ticker_level', label: 'Ticker Level' },
];

function defaultCondition(type: ConditionType): TacticalCondition {
  switch (type) {
    case 'price_vs_sma':
      return { type: 'price_vs_sma', ticker: 'SPY', lookback_days: 200, op: 'gt' };
    case 'sma_crossover':
      return {
        type: 'sma_crossover',
        ticker: 'SPY',
        fast_lookback_days: 50,
        slow_lookback_days: 200,
        op: 'gt',
      };
    case 'rsi_threshold':
      return { type: 'rsi_threshold', ticker: 'SPY', lookback_days: 14, op: 'lt', threshold: 70 };
    case 'drawdown_threshold':
      return { type: 'drawdown_threshold', ticker: 'SPY', op: 'lt', threshold_pct: 10 };
    case 'ticker_level':
      return { type: 'ticker_level', ticker: '^VIX', op: 'lt', threshold: 30 };
  }
}

export function TacticalRuleForm({ strategies, onSave }: StrategySubFormProps) {
  const [combinator, setCombinator] = useState<TacticalCombinator>('all');
  const [conditions, setConditions] = useState<TacticalCondition[]>([
    defaultCondition('price_vs_sma'),
  ]);
  const [checkFrequency, setCheckFrequency] = useState<TrendRebalanceFreq>('weekly');
  const [cashTicker, setCashTicker] = useState('');

  const updateCondition = (index: number, next: TacticalCondition) => {
    setConditions((prev) => prev.map((c, idx) => (idx === index ? next : c)));
  };

  const changeConditionType = (index: number, type: ConditionType) => {
    setConditions((prev) =>
      prev.map((c, idx) => {
        if (idx !== index) return c;
        const fresh = defaultCondition(type);
        const keepTicker = c.ticker.trim();
        if (keepTicker && type !== 'ticker_level') {
          return { ...fresh, ticker: keepTicker };
        }
        return fresh;
      })
    );
  };

  const addCondition = () => {
    setConditions((prev) => {
      if (prev.length >= MAX_TACTICAL_CONDITIONS) return prev;
      const nextType: ConditionType = prev.length === 1 ? 'ticker_level' : 'rsi_threshold';
      return [...prev, defaultCondition(nextType)];
    });
  };

  const removeCondition = (index: number) => {
    setConditions((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== index)));
  };

  const normalizedConditions = conditions.map((c) => ({
    ...c,
    ticker: normalizeTickerSymbol(c.ticker),
  }));
  const allConditionsValid =
    normalizedConditions.length >= 1 &&
    normalizedConditions.length <= MAX_TACTICAL_CONDITIONS &&
    normalizedConditions.every(isValidTacticalCondition);

  const build = (): Strategy | null => {
    if (!allConditionsValid) return null;
    const cleanCash = normalizeTickerSymbol(cashTicker);
    return withCanonicalName({
      kind: 'tactical_rule',
      name: '',
      combinator,
      conditions: normalizedConditions,
      check_frequency: checkFrequency,
      cash_ticker: cleanCash.length > 0 ? cleanCash : null,
    });
  };

  const built = build();

  return (
    <StrategyFormFrame
      strategies={strategies}
      currentStrategy={built}
      previewStrategy={built}
      hasValidationError={!allConditionsValid}
      onSave={onSave}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-slate-400">Risk-On when</span>
            <div
              role="group"
              aria-label="Condition combinator"
              className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950 p-0.5"
            >
              {(['all', 'any'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setCombinator(mode)}
                  className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    combinator === mode
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {mode === 'all' ? 'ALL (AND)' : 'ANY (OR)'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={addCondition}
            disabled={conditions.length >= MAX_TACTICAL_CONDITIONS}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-emerald-500/60 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add Condition ({conditions.length}/{MAX_TACTICAL_CONDITIONS})
          </button>
        </div>

        <div className="space-y-2">
          {conditions.map((cond, idx) => (
            <div
              key={idx}
              className="grid grid-cols-1 gap-2 rounded-xl border border-slate-800/90 bg-slate-950/60 p-2.5 sm:grid-cols-12 sm:items-end"
            >
              <div className="sm:col-span-3">
                <label
                  htmlFor={`tactical-type-${idx}`}
                  className="block text-[10px] font-medium text-slate-400"
                >
                  Signal Type
                </label>
                <div className="relative mt-1">
                  <select
                    id={`tactical-type-${idx}`}
                    value={cond.type}
                    onChange={(e) => changeConditionType(idx, e.target.value as ConditionType)}
                    className="w-full appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-7 pl-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  >
                    {CONDITION_TYPES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute top-1/2 right-2 h-3 w-3 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                </div>
              </div>

              <div className="sm:col-span-3">
                <label
                  htmlFor={`tactical-ticker-${idx}`}
                  className="block text-[10px] font-medium text-slate-400"
                >
                  Ticker
                </label>
                <TickerAutocomplete
                  id={`tactical-ticker-${idx}`}
                  value={cond.ticker}
                  onChange={(ticker) => updateCondition(idx, { ...cond, ticker })}
                  placeholder={cond.type === 'ticker_level' ? '^VIX' : 'SPY'}
                  className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 uppercase placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-1">
                <label
                  htmlFor={`tactical-op-${idx}`}
                  className="block text-[10px] font-medium text-slate-400"
                >
                  Op
                </label>
                <select
                  id={`tactical-op-${idx}`}
                  value={cond.op}
                  onChange={(e) =>
                    updateCondition(idx, { ...cond, op: e.target.value as ComparisonOp })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="gt">&gt;</option>
                  <option value="lt">&lt;</option>
                </select>
              </div>

              <div className="sm:col-span-4">
                {cond.type === 'price_vs_sma' && (
                  <div>
                    <label
                      htmlFor={`tactical-sma-${idx}`}
                      className="block text-[10px] font-medium text-slate-400"
                    >
                      SMA Days
                    </label>
                    <input
                      id={`tactical-sma-${idx}`}
                      type="number"
                      min="1"
                      max={MAX_LOOKBACK_DAYS}
                      value={cond.lookback_days}
                      onChange={(e) =>
                        updateCondition(idx, {
                          ...cond,
                          lookback_days: Number.parseInt(e.target.value, 10) || 0,
                        })
                      }
                      className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                )}

                {cond.type === 'sma_crossover' && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label
                        htmlFor={`tactical-fast-${idx}`}
                        className="block text-[10px] font-medium text-slate-400"
                      >
                        Fast
                      </label>
                      <input
                        id={`tactical-fast-${idx}`}
                        type="number"
                        min="1"
                        max={MAX_LOOKBACK_DAYS}
                        value={cond.fast_lookback_days}
                        onChange={(e) =>
                          updateCondition(idx, {
                            ...cond,
                            fast_lookback_days: Number.parseInt(e.target.value, 10) || 0,
                          })
                        }
                        className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`tactical-slow-${idx}`}
                        className="block text-[10px] font-medium text-slate-400"
                      >
                        Slow
                      </label>
                      <input
                        id={`tactical-slow-${idx}`}
                        type="number"
                        min="2"
                        max={MAX_LOOKBACK_DAYS}
                        value={cond.slow_lookback_days}
                        onChange={(e) =>
                          updateCondition(idx, {
                            ...cond,
                            slow_lookback_days: Number.parseInt(e.target.value, 10) || 0,
                          })
                        }
                        className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {cond.type === 'rsi_threshold' && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label
                        htmlFor={`tactical-rsi-len-${idx}`}
                        className="block text-[10px] font-medium text-slate-400"
                      >
                        Days
                      </label>
                      <input
                        id={`tactical-rsi-len-${idx}`}
                        type="number"
                        min="1"
                        max={MAX_RSI_LOOKBACK_DAYS}
                        value={cond.lookback_days}
                        onChange={(e) =>
                          updateCondition(idx, {
                            ...cond,
                            lookback_days: Number.parseInt(e.target.value, 10) || 0,
                          })
                        }
                        className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`tactical-rsi-thr-${idx}`}
                        className="block text-[10px] font-medium text-slate-400"
                      >
                        RSI
                      </label>
                      <input
                        id={`tactical-rsi-thr-${idx}`}
                        type="number"
                        min="0"
                        max="100"
                        step="1"
                        value={cond.threshold}
                        onChange={(e) =>
                          updateCondition(idx, {
                            ...cond,
                            threshold: Number.parseFloat(e.target.value),
                          })
                        }
                        className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {cond.type === 'drawdown_threshold' && (
                  <div>
                    <label
                      htmlFor={`tactical-dd-${idx}`}
                      className="block text-[10px] font-medium text-slate-400"
                    >
                      DD % (from ATH)
                    </label>
                    <input
                      id={`tactical-dd-${idx}`}
                      type="number"
                      min="0"
                      max="100"
                      step="0.5"
                      value={cond.threshold_pct}
                      onChange={(e) =>
                        updateCondition(idx, {
                          ...cond,
                          threshold_pct: Number.parseFloat(e.target.value),
                        })
                      }
                      className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                )}

                {cond.type === 'ticker_level' && (
                  <div>
                    <label
                      htmlFor={`tactical-lvl-${idx}`}
                      className="block text-[10px] font-medium text-slate-400"
                    >
                      Level
                    </label>
                    <input
                      id={`tactical-lvl-${idx}`}
                      type="number"
                      step="0.5"
                      value={cond.threshold}
                      onChange={(e) =>
                        updateCondition(idx, {
                          ...cond,
                          threshold: Number.parseFloat(e.target.value),
                        })
                      }
                      className="tabular-nums mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end sm:col-span-1">
                <button
                  type="button"
                  onClick={() => removeCondition(idx)}
                  disabled={conditions.length <= 1}
                  aria-label={`Remove condition ${idx + 1}`}
                  className="cursor-pointer rounded-lg border border-slate-800 p-1.5 text-slate-500 transition hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="tactical-check-freq"
              className="block text-[11px] font-medium text-slate-400"
            >
              Check Cadence
            </label>
            <div className="relative mt-1">
              <select
                id="tactical-check-freq"
                value={checkFrequency}
                onChange={(e) => setCheckFrequency(e.target.value as TrendRebalanceFreq)}
                className="w-full appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-8 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
            </div>
          </div>
          <div>
            <label
              htmlFor="tactical-cash-ticker"
              className="block text-[11px] font-medium text-slate-400"
            >
              Risk-Off Ticker (optional)
            </label>
            <TickerAutocomplete
              id="tactical-cash-ticker"
              value={cashTicker}
              onChange={setCashTicker}
              placeholder="Blank = Cash (Risk-Free Rate)"
              className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:font-sans placeholder:normal-case placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        <p className="text-[11px] text-slate-500">
          Missing bars or warmup periods evaluate as neutral risk-on so signal tickers never
          truncate portfolio history.
        </p>

        {!allConditionsValid && (
          <p className="text-xs text-amber-400">
            Check each condition: tickers required, fast SMA must be shorter than slow SMA, RSI and
            drawdown must be within 0–100.
          </p>
        )}
      </div>
    </StrategyFormFrame>
  );
}
