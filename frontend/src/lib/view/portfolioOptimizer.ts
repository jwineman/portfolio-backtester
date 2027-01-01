import type { OptimizePoint, WeightBound } from '../../engine/wasmEngineClient';
import type { Portfolio, PortfolioSlice } from '../../types';

export type OptimizerObjectiveKey = 'sharpe_calmar' | 'sharpe' | 'calmar' | 'min_vol';
export type OptimizerAxisMode = 'vol' | 'dd';

export interface OptimizerObjectiveOption {
  readonly key: OptimizerObjectiveKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly color: string;
  readonly higherBetter: boolean;
}

export const OPTIMIZER_OBJECTIVES: readonly OptimizerObjectiveOption[] = [
  {
    key: 'sharpe_calmar',
    label: 'Max Sharpe × Calmar',
    shortLabel: 'Sharpe × Calmar',
    color: '#a78bfa',
    higherBetter: true,
  },
  {
    key: 'sharpe',
    label: 'Max Sharpe',
    shortLabel: 'Sharpe',
    color: '#34d399',
    higherBetter: true,
  },
  {
    key: 'min_vol',
    label: 'Min Volatility',
    shortLabel: 'Min Vol',
    color: '#38bdf8',
    higherBetter: false,
  },
  {
    key: 'calmar',
    label: 'Max Calmar',
    shortLabel: 'Calmar',
    color: '#fbbf24',
    higherBetter: true,
  },
];

export function getOptimizerObjectiveValue(
  pt: OptimizePoint,
  key: OptimizerObjectiveKey
): number {
  switch (key) {
    case 'sharpe_calmar':
      return pt.sharpe_calmar;
    case 'sharpe':
      return pt.sharpe;
    case 'calmar':
      return pt.calmar;
    case 'min_vol':
      return pt.volatility;
  }
}

export function buildDefaultBounds(sliceCount: number): WeightBound[] {
  return Array.from({ length: sliceCount }, () => ({
    min_pct: 0,
    max_pct: 100,
  }));
}

export function sleeveDisplayLabel(slice: PortfolioSlice): string {
  return slice.kind === 'ticker' ? slice.symbol : slice.portfolio.name;
}

export interface BoundsValidation {
  readonly valid: boolean;
  readonly minSum: number;
  readonly maxSum: number;
  readonly error: string | null;
}

export function validateOptimizerBounds(bounds: readonly WeightBound[]): BoundsValidation {
  if (bounds.length < 2) {
    return {
      valid: false,
      minSum: 0,
      maxSum: 0,
      error: 'Optimizer requires at least 2 top-level sleeves.',
    };
  }
  let minSum = 0;
  let maxSum = 0;
  for (let i = 0; i < bounds.length; i += 1) {
    const b = bounds[i];
    if (!Number.isFinite(b.min_pct) || !Number.isFinite(b.max_pct)) {
      return {
        valid: false,
        minSum: 0,
        maxSum: 0,
        error: `Sleeve ${i + 1} bounds must be valid numbers.`,
      };
    }
    if (b.min_pct < 0 || b.max_pct > 100 || b.min_pct > b.max_pct) {
      return {
        valid: false,
        minSum: 0,
        maxSum: 0,
        error: `Sleeve ${i + 1} must satisfy 0% ≤ min ≤ max ≤ 100%.`,
      };
    }
    minSum += b.min_pct;
    maxSum += b.max_pct;
  }
  if (minSum > 100.0001) {
    return {
      valid: false,
      minSum,
      maxSum,
      error: `Minimum weights sum to ${minSum.toFixed(1)}% (must be ≤ 100%).`,
    };
  }
  if (maxSum < 99.9999) {
    return {
      valid: false,
      minSum,
      maxSum,
      error: `Maximum weights sum to ${maxSum.toFixed(1)}% (must be ≥ 100%).`,
    };
  }
  return { valid: true, minSum, maxSum, error: null };
}

/**
 * Returns a smooth slate → teal → emerald hex color for a point's score inside `[min, max]`.
 */
export function optimizerScoreColor(
  value: number,
  min: number,
  max: number,
  higherBetter: boolean
): string {
  const span = max - min;
  let t = span > 1e-12 ? (value - min) / span : 0.5;
  t = Math.max(0, Math.min(1, t));
  if (!higherBetter) {
    t = 1 - t;
  }
  // Interpolate from cool indigo-slate (#475569) → sky (#0ea5e9) → emerald (#10b981)
  if (t < 0.5) {
    const u = t * 2;
    const r = Math.round(71 + (14 - 71) * u);
    const g = Math.round(85 + (165 - 85) * u);
    const b = Math.round(105 + (233 - 105) * u);
    return `rgb(${r}, ${g}, ${b})`;
  }
  const u = (t - 0.5) * 2;
  const r = Math.round(14 + (16 - 14) * u);
  const g = Math.round(165 + (185 - 165) * u);
  const b = Math.round(233 + (129 - 233) * u);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Clones `basePortfolio` with new top-level sleeve weights and an `" (Optimized)"` suffix
 * while preserving every nested sub-portfolio and strategy rule untouched.
 */
export function buildOptimizedPortfolioDraft(
  basePortfolio: Portfolio,
  weightsPct: readonly number[],
  labelSuffix = 'Optimized'
): Portfolio {
  const cleanName = basePortfolio.name.replace(/\s*\([^)]*Optimized[^)]*\)$/i, '').trim();
  return {
    name: `${cleanName || 'Portfolio'} (${labelSuffix})`,
    slices: basePortfolio.slices.map((slice, idx) => ({
      ...slice,
      weight: Number((weightsPct[idx] ?? slice.weight).toFixed(4)),
    })),
    ...(basePortfolio.strategies ? { strategies: [...basePortfolio.strategies] } : {}),
  };
}
