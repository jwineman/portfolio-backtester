import { BookOpen, ChevronDown, ChevronUp, ArrowDownToLine } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  formatPresetAllocationSummary,
  MODEL_PORTFOLIO_PRESETS,
  MODEL_PRESET_CATEGORIES,
  type ModelPortfolioPreset,
  type ModelPresetCategory,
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

type CategoryFilter = 'All' | ModelPresetCategory;

const CATEGORY_BADGE_CLASS: Record<ModelPresetCategory, string> = {
  Classic: 'border-slate-600/70 bg-slate-800/80 text-slate-300',
  Diversified: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  'Return Stacked & Leverage': 'border-amber-500/35 bg-amber-500/10 text-amber-200',
  'Quant & Adaptive': 'border-sky-500/35 bg-sky-500/10 text-sky-200',
};

export function ModelPresetsPanel({
  onLoadPreset,
  loadedPresetId = null,
  presets = MODEL_PORTFOLIO_PRESETS,
}: ModelPresetsPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>('All');

  const loadedPreset = useMemo(
    () => (loadedPresetId ? presets.find((p) => p.id === loadedPresetId) ?? null : null),
    [loadedPresetId, presets]
  );

  const filteredPresets = useMemo(
    () =>
      selectedCategory === 'All'
        ? presets
        : presets.filter((preset) => preset.category === selectedCategory),
    [presets, selectedCategory]
  );

  const handleLoad = (preset: ModelPortfolioPreset) => {
    onLoadPreset(preset);
    setIsOpen(false);
  };

  return (
    <section
      aria-label="Model Portfolio Presets"
      className="mb-5 rounded-xl border border-slate-800/80 bg-slate-950/40"
    >
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-900/50"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
          <span className="text-xs font-semibold tracking-wider text-slate-200 uppercase">
            Model Portfolio Presets
          </span>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
            {presets.length}
          </span>
          {loadedPreset && (
            <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
              Loaded: {loadedPreset.name}
            </span>
          )}
          <span className="hidden text-[11px] text-slate-500 sm:inline">
            Curated classic, diversified, return-stacked, and adaptive starting points
          </span>
        </div>
        {isOpen ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        )}
      </button>

      {isOpen && (
        <div className="space-y-3 border-t border-slate-800/80 p-4">
          <div
            role="group"
            aria-label="Filter model presets by category"
            className="flex flex-wrap gap-1.5"
          >
            {(['All', ...MODEL_PRESET_CATEGORIES] as const).map((category) => {
              const active = selectedCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedCategory(category)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-700/80 bg-slate-900/60 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  {category}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {filteredPresets.map((preset) => {
              const isLoaded = loadedPresetId === preset.id;
              const rootStrategies = preset.portfolio.strategies ?? [];
              const nestedStrategies = collectNestedBuiltInStrategies(preset.portfolio);
              return (
                <article
                  key={preset.id}
                  className={`flex flex-col justify-between gap-2.5 rounded-xl border p-3 transition ${
                    isLoaded
                      ? 'border-emerald-500/60 bg-emerald-950/20'
                      : 'border-slate-800/90 bg-slate-900/65 hover:border-slate-700'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-start justify-between gap-1.5">
                      <h4 className="font-mono text-xs font-semibold text-slate-100">
                        {preset.name}
                      </h4>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${CATEGORY_BADGE_CLASS[preset.category]}`}
                      >
                        {preset.category}
                      </span>
                    </div>

                    <p className="text-[11px] leading-relaxed text-slate-400">{preset.summary}</p>

                    <div className="break-words font-mono text-[10px] leading-relaxed text-slate-300">
                      {formatPresetAllocationSummary(preset.portfolio)}
                    </div>

                    <div className="flex flex-wrap gap-1 pt-0.5">
                      <span className="inline-flex items-center rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 font-mono text-[10px] text-slate-400">
                        {preset.rebalanceNote}
                      </span>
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
                  </div>

                  <button
                    type="button"
                    onClick={() => handleLoad(preset)}
                    aria-label={`Load ${preset.name} into Builder`}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-emerald-500/60 hover:bg-emerald-500/10 hover:text-emerald-200"
                  >
                    <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
                    Load into Builder
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
