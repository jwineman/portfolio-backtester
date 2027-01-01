import type { Portfolio, Strategy } from '../types';
import { formatWeightPct } from '../utils';
import {
  makePortfolioFormRowId,
  type PortfolioFormRow,
  type PortfolioFormState,
} from './portfolioFormState';
import {
  isInlineTickerPortfolio,
  normalizePortfolio,
  normalizeStrategy,
  portfolioKey,
} from './strategyStore';
import { formatTickerDisplay } from './tickerSymbol';

export type ModelPresetCategory =
  | 'Classic'
  | 'Diversified'
  | 'Return Stacked & Leverage'
  | 'Quant & Adaptive';

export const MODEL_PRESET_CATEGORIES: readonly ModelPresetCategory[] = [
  'Classic',
  'Diversified',
  'Return Stacked & Leverage',
  'Quant & Adaptive',
];

export interface ModelPortfolioPreset {
  readonly id: string;
  readonly name: string;
  readonly category: ModelPresetCategory;
  readonly summary: string;
  readonly rebalanceNote: string;
  readonly portfolio: Portfolio;
}

const DRIFT_BAND_3_PCT: Strategy = normalizeStrategy({
  kind: 'drift_band_rebalance',
  name: '',
  threshold_pct: 3,
});

export const MODEL_PORTFOLIO_PRESETS: readonly ModelPortfolioPreset[] = [
  {
    id: 'classic-60-40',
    name: 'Classic 60/40',
    category: 'Classic',
    summary: 'Benchmark US stock and aggregate bond allocation for core long-term growth.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'Classic 60/40',
      slices: [
        { kind: 'ticker', symbol: 'SPY', weight: 60 },
        { kind: 'ticker', symbol: 'BND', weight: 40 },
      ],
    }),
  },
  {
    id: 'three-fund',
    name: 'Three-Fund',
    category: 'Classic',
    summary: 'Low-cost Bogleheads core spanning US stocks, international stocks, and US bonds.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'Three-Fund',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 50 },
        { kind: 'ticker', symbol: 'VXUS', weight: 30 },
        { kind: 'ticker', symbol: 'BND', weight: 20 },
      ],
    }),
  },
  {
    id: 'permanent-portfolio',
    name: 'Permanent Portfolio',
    category: 'Classic',
    summary: 'Equal quarters in stocks, long bonds, gold, and T-bills across macro regimes.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'Permanent Portfolio',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 25 },
        { kind: 'ticker', symbol: 'TLT', weight: 25 },
        { kind: 'ticker', symbol: 'GLD', weight: 25 },
        { kind: 'ticker', symbol: 'BIL', weight: 25 },
      ],
    }),
  },
  {
    id: 'golden-butterfly',
    name: 'Golden Butterfly',
    category: 'Diversified',
    summary: 'Adds small-cap value and short Treasuries to balance growth and recession defense.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'Golden Butterfly',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 20 },
        { kind: 'ticker', symbol: 'IJS', weight: 20 },
        { kind: 'ticker', symbol: 'TLT', weight: 20 },
        { kind: 'ticker', symbol: 'SHY', weight: 20 },
        { kind: 'ticker', symbol: 'GLD', weight: 20 },
      ],
    }),
  },
  {
    id: 'all-weather',
    name: 'All Weather',
    category: 'Diversified',
    summary: 'Risk-balanced mix of equities, Treasuries, gold, and broad commodities.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'All Weather',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 30 },
        { kind: 'ticker', symbol: 'TLT', weight: 40 },
        { kind: 'ticker', symbol: 'IEI', weight: 15 },
        { kind: 'ticker', symbol: 'GLD', weight: 7.5 },
        { kind: 'ticker', symbol: 'DBC', weight: 7.5 },
      ],
    }),
  },
  {
    id: 'hfea',
    name: 'HFEA',
    category: 'Return Stacked & Leverage',
    summary: 'High-octane 3x leveraged US equities paired with 3x long-duration Treasuries.',
    rebalanceNote: 'Quarterly',
    portfolio: normalizePortfolio({
      name: 'HFEA',
      slices: [
        { kind: 'ticker', symbol: 'UPRO', weight: 55 },
        { kind: 'ticker', symbol: 'TMF', weight: 45 },
      ],
    }),
  },
  {
    id: 'ntsx-90-60',
    name: 'NTSX (90/60)',
    category: 'Return Stacked & Leverage',
    summary: 'Built-in 90% US equities / 60% Treasuries inside a single capital-efficient ETF.',
    rebalanceNote: 'Quarterly',
    portfolio: normalizePortfolio({
      name: 'NTSX (90/60)',
      slices: [{ kind: 'ticker', symbol: 'NTSX', weight: 100 }],
    }),
  },
  {
    id: 'sharper-and-calmer',
    name: 'Sharper & Calmer',
    category: 'Quant & Adaptive',
    summary: 'Momentum, managed futures, anti-beta, tail hedge, gold, and bitcoin with drift bands.',
    rebalanceNote: 'Drift ±3%',
    portfolio: normalizePortfolio({
      name: 'Sharper & Calmer',
      slices: [
        { kind: 'ticker', symbol: 'SPMO', weight: 30 },
        { kind: 'ticker', symbol: 'DBMF', weight: 20 },
        { kind: 'ticker', symbol: 'BTAL', weight: 20 },
        { kind: 'ticker', symbol: 'CAOS', weight: 10 },
        { kind: 'ticker', symbol: 'GLDM', weight: 15 },
        { kind: 'ticker', symbol: 'IBIT', weight: 5 },
      ],
      strategies: [DRIFT_BAND_3_PCT],
    }),
  },
  {
    id: 'atlas-base',
    name: 'Atlas Base (Miller Momentum)',
    category: 'Quant & Adaptive',
    summary: 'Miller Momentum all-weather endurance build across value, gold, trend, and income.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'Atlas Base (Miller Momentum)',
      slices: [
        { kind: 'ticker', symbol: 'AVGV', weight: 25 },
        { kind: 'ticker', symbol: 'IAU', weight: 25 },
        { kind: 'ticker', symbol: 'DBMF', weight: 25 },
        { kind: 'ticker', symbol: 'CBYYX', weight: 25 },
      ],
    }),
  },
  {
    id: 'zenith',
    name: 'Zenith (Miller Momentum)',
    category: 'Quant & Adaptive',
    summary: 'Dec 2026 112% notional equity/MF build pairing momentum, value, and return stacking.',
    rebalanceNote: 'Annual',
    portfolio: normalizePortfolio({
      name: 'Zenith (Miller Momentum)',
      slices: [
        { kind: 'ticker', symbol: 'VFMO', weight: 30 },
        { kind: 'ticker', symbol: 'AVNV', weight: 30 },
        { kind: 'ticker', symbol: 'DBAR', weight: 40 },
      ],
    }),
  },
];

/** Formats top-level slice weights into a compact pill summary (e.g. `SPY 60% · BND 40%`). */
export function formatPresetAllocationSummary(portfolio: Portfolio): string {
  return portfolio.slices
    .map((slice) => {
      const label =
        slice.kind === 'portfolio' ? slice.portfolio.name : formatTickerDisplay(slice.symbol);
      return `${label} ${formatWeightPct(slice.weight)}`;
    })
    .join(' · ');
}

/**
 * Converts a `ModelPortfolioPreset` into a `PortfolioFormState` in `create` mode, matching
 * `PortfoliosPage`'s `loadForEdit` mapping and preserving nested sub-portfolios and strategies.
 * Any nested sub-portfolio not yet present in `existingPortfolios` is kept as
 * `embeddedPortfolio` on its row so saving does not silently mutate the saved list beforehand.
 */
export function modelPresetToFormState(
  preset: ModelPortfolioPreset,
  existingPortfolios: readonly Portfolio[] = []
): PortfolioFormState {
  const normalized = normalizePortfolio(preset.portfolio);
  const existingByKey = new Map(existingPortfolios.map((p) => [portfolioKey(p), p]));

  const rows: PortfolioFormRow[] = normalized.slices.map((slice) => {
    const weight = String(Number(slice.weight.toFixed(4)));
    if (slice.kind === 'portfolio') {
      const childKey = portfolioKey(slice.portfolio);
      const savedMatch = existingByKey.get(childKey);
      const treatAsInlineTicker =
        isInlineTickerPortfolio(slice.portfolio) &&
        !(savedMatch && savedMatch.name === slice.portfolio.name);
      if (treatAsInlineTicker && slice.portfolio.slices[0].kind === 'ticker') {
        return {
          id: makePortfolioFormRowId(),
          kind: 'ticker',
          ticker: slice.portfolio.slices[0].symbol,
          weight,
          strategies: [...(slice.portfolio.strategies ?? [])],
        };
      }
      return {
        id: makePortfolioFormRowId(),
        kind: 'portfolio',
        ticker: '',
        portfolioKey: childKey,
        ...(savedMatch ? {} : { embeddedPortfolio: slice.portfolio }),
        weight,
      };
    }
    return {
      id: makePortfolioFormRowId(),
      kind: 'ticker',
      ticker: slice.symbol,
      weight,
    };
  });

  return {
    mode: { kind: 'create' },
    portfolioName: normalized.name,
    rows,
    nativeStrategies: [...(normalized.strategies ?? [])],
  };
}
