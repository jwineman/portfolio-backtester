import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { normalizeTickerSymbol } from '../../lib/tickerSymbol';
import type { CashflowRoutingMode, Strategy } from '../../types';
import { StrategyFormFrame, withCanonicalName, type StrategySubFormProps } from './StrategyFormFrame';

type RoutingModeKey = CashflowRoutingMode['mode'];

export function CashflowRoutingForm({ strategies, onSave }: StrategySubFormProps) {
  const [modeKey, setModeKey] = useState<RoutingModeKey>('current_weights');
  const [ticker, setTicker] = useState('');

  const normalizedTicker = normalizeTickerSymbol(ticker);
  const needsTicker = modeKey === 'asset';
  const isTickerValid = !needsTicker || normalizedTicker.length > 0;

  const build = (useDefaults: boolean): Strategy | null => {
    if (needsTicker && !isTickerValid) {
      if (!useDefaults) return null;
      return withCanonicalName({
        kind: 'cashflow_routing',
        name: '',
        mode: { mode: 'asset', ticker: 'SGOV' },
      });
    }
    const mode: CashflowRoutingMode =
      modeKey === 'asset' ? { mode: 'asset', ticker: normalizedTicker } : { mode: modeKey };
    return withCanonicalName({
      kind: 'cashflow_routing',
      name: '',
      mode,
    });
  };

  return (
    <StrategyFormFrame
      strategies={strategies}
      currentStrategy={build(false)}
      previewStrategy={build(true)}
      hasValidationError={needsTicker && ticker.trim().length > 0 && !isTickerValid}
      onSave={onSave}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="routing-mode" className="block text-[11px] font-medium text-slate-400">
            Routing Policy
          </label>
          <div className="relative mt-1">
            <select
              id="routing-mode"
              value={modeKey}
              onChange={(e) => setModeKey(e.target.value as RoutingModeKey)}
              className="w-full appearance-none rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-8 pl-2.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              <option value="toward_target">Toward Target (Water-Fill Default)</option>
              <option value="current_weights">Current Weights (Proportional)</option>
              <option value="asset">Specific Asset First</option>
              <option value="priority_top_down">Priority (Top-to-Bottom)</option>
              <option value="priority_bottom_up">Priority (Bottom-to-Top)</option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
          </div>
        </div>
        {needsTicker && (
          <div>
            <label
              htmlFor="routing-ticker"
              className="block text-[11px] font-medium text-slate-400"
            >
              Target Ticker
            </label>
            <input
              id="routing-ticker"
              type="text"
              placeholder="e.g. SGOV"
              value={ticker}
              onChange={(e) => setTicker(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 uppercase placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>
        )}
      </div>
    </StrategyFormFrame>
  );
}
