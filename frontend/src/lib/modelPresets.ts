import type { Portfolio } from '../types';
import { formatWeightPct } from '../utils';
import {
  makePortfolioFormRowId,
  type PortfolioFormRow,
  type PortfolioFormState,
} from './portfolioFormState';
import {
  isInlineTickerPortfolio,
  normalizePortfolio,
  portfolioKey,
} from './strategyStore';
import { formatTickerDisplay } from './tickerSymbol';

export interface ModelPortfolioPreset {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly rebalanceNote: string;
  readonly portfolio: Portfolio;
}

export const MODEL_PORTFOLIO_PRESETS: readonly ModelPortfolioPreset[] = [
  {
    id: 'classic-60-40',
    name: 'Classic 60/40',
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
