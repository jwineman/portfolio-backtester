import { ArrowDownToLine } from 'lucide-react';
import {
  formatPresetAllocationSummary,
  MODEL_PORTFOLIO_PRESETS,
  type ModelPortfolioPreset,
} from '../lib/modelPresets';
import {
  collectNestedBuiltInStrategies,
  formatStrategySummary,
  strategyKey,
} from '../lib/strategyStore';

interface ModelPresetsPanelProps {
  onLoadPreset: (preset: ModelPortfolioPreset) => void;
  loadedPresetId?: string | null;
  presets?: readonly ModelPortfolioPreset[];
}

export function ModelPresetsPanel({
  onLoadPreset,
  loadedPresetId = null,
  presets = MODEL_PORTFOLIO_PRESETS,
}: ModelPresetsPanelProps) {
  return (
    <div className="space-y-2" aria-label="Portfolio templates">
      {presets.map((preset) => {
        const isLoaded = loadedPresetId === preset.id;
        const rootStrategies = preset.portfolio.strategies ?? [];
        const nestedStrategies = collectNestedBuiltInStrategies(preset.portfolio);
        return (
          <article
            key={preset.id}
            className={`flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition ${
              isLoaded
                ? 'border-emerald-500/60 bg-emerald-950/20'
                : 'border-slate-800/90 bg-slate-900/70 hover:border-slate-700'
            }`}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h4 className="font-mono text-xs font-semibold text-slate-100">{preset.name}</h4>
                <span className="inline-flex items-center rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 font-mono text-[10px] text-slate-400">
                  {preset.rebalanceNote}
                </span>
                {isLoaded && (
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                    Loaded
                  </span>
                )}
              </div>

              <p className="text-[11px] leading-relaxed text-slate-400">{preset.summary}</p>

              <div className="break-words font-mono text-[11px] leading-relaxed text-slate-300">
                {formatPresetAllocationSummary(preset.portfolio)}
              </div>

              {(rootStrategies.length > 0 || nestedStrategies.length > 0) && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {rootStrategies.map((strat) => (
                    <span
                      key={strategyKey(strat)}
                      title={`Built-in strategy: ${formatStrategySummary(strat)}`}
                      className="inline-flex items-center rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-200"
                    >
                      {strat.name}
                    </span>
                  ))}
                  {nestedStrategies.map(({ scope, strategy }, idx) => (
                    <span
                      key={`${scope}:${strategyKey(strategy)}:${idx}`}
                      title={`${scope} built-in strategy: ${formatStrategySummary(strategy)}`}
                      className="inline-flex items-center rounded-full border border-violet-500/35 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] text-violet-200"
                    >
                      {scope}: {strategy.name}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onLoadPreset(preset)}
              aria-label={`Use Template: ${preset.name}`}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-emerald-500/60 hover:bg-emerald-500/10 hover:text-emerald-200"
            >
              <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
              Use Template
            </button>
          </article>
        );
      })}
    </div>
  );
}
