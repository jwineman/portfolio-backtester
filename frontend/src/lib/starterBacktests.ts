import type { Portfolio, Strategy } from '../types';
import {
  backtestKey,
  MAX_SAVED_PORTFOLIOS,
  upsertBacktest,
  type Backtest,
} from './portfolioStore';
import { normalizeName } from '../utils';
import { normalizePortfolio, portfolioKey, upsertStrategy } from './strategyStore';

export interface StarterBacktestDef {
  portfolio: Portfolio;
  overlayStrategies: Strategy[];
  benchmark_ticker?: string;
  /** Selects this starter backtest by default when no `?d` URL parameter is present. */
  defaultSelected?: boolean;
}

const REBALANCE_YEARLY: Strategy = {
  kind: 'time_based_rebalance',
  name: 'Rebalance Yearly',
  schedule: { mode: 'calendar', cadence: 'yearly' },
};

const DCA_100_WEEKLY: Strategy = {
  kind: 'dca',
  name: 'DCA +$100 Weekly',
  direction: 'contribute',
  amount: 100,
  frequency: 'weekly',
};

export const DEFAULT_STARTER_STRATEGIES: readonly Strategy[] = [DCA_100_WEEKLY];

const CLASSIC_60_40_PORTFOLIO: Portfolio = {
  name: 'Classic 60/40',
  slices: [
    { kind: 'ticker', symbol: 'SPY', weight: 60 },
    { kind: 'ticker', symbol: 'BND', weight: 40 },
  ],
};

const PERMANENT_PORTFOLIO: Portfolio = {
  name: 'Permanent Portfolio',
  slices: [
    { kind: 'ticker', symbol: 'VTI', weight: 25 },
    { kind: 'ticker', symbol: 'TLT', weight: 25 },
    { kind: 'ticker', symbol: 'GLD', weight: 25 },
    { kind: 'ticker', symbol: 'BIL', weight: 25 },
  ],
};

export const DEFAULT_STARTER_BACKTESTS: readonly StarterBacktestDef[] = [
  {
    portfolio: CLASSIC_60_40_PORTFOLIO,
    overlayStrategies: [REBALANCE_YEARLY],
    benchmark_ticker: 'SPY',
    defaultSelected: true,
  },
  {
    portfolio: PERMANENT_PORTFOLIO,
    overlayStrategies: [REBALANCE_YEARLY],
    benchmark_ticker: 'SPY',
  },
];

function collectPortfolioStrategies(portfolio: Portfolio): Strategy[] {
  const own = portfolio.strategies ?? [];
  const nested = portfolio.slices.flatMap((slice) =>
    slice.kind === 'portfolio' ? collectPortfolioStrategies(slice.portfolio) : []
  );
  return [...own, ...nested];
}

/**
 * Ensures the default starter portfolios, strategies, and backtests are populated when the user
 * visits the app without a `?d` (or legacy `?data`/`?series`) URL parameter.
 *
 * When a user's localStorage contains a conflicting portfolio (matching a starter's name or
 * structural content key), the canonical starter definition takes precedence while unrelated
 * user portfolios are preserved up to `MAX_SAVED_PORTFOLIOS`.
 */
export function prepopulateStarterBacktests(
  existingPortfolios: readonly Portfolio[],
  existingStrategies: readonly Strategy[],
  existingBacktests: readonly Backtest[]
): {
  portfolios: Portfolio[];
  strategies: Strategy[];
  backtests: Backtest[];
  selectedBacktestKey: string | null;
} {
  let strategies = [...existingStrategies];
  let backtests = [...existingBacktests];
  let selectedBacktestKey: string | null = null;
  const starterPortfolios: Portfolio[] = [];

  for (const starter of DEFAULT_STARTER_BACKTESTS) {
    for (const strat of collectPortfolioStrategies(starter.portfolio)) {
      strategies = upsertStrategy(strategies, strat).items;
    }

    const overlayStrategies: Strategy[] = [];
    for (const strat of starter.overlayStrategies) {
      const res = upsertStrategy(strategies, strat);
      strategies = res.items;
      overlayStrategies.push(res.saved);
    }

    const canonical = normalizePortfolio(starter.portfolio);
    starterPortfolios.push(canonical);

    const btRes = upsertBacktest(backtests, {
      portfolio: canonical,
      overlay_strategies: overlayStrategies,
      ...(starter.benchmark_ticker ? { benchmark_ticker: starter.benchmark_ticker } : {}),
      initial_capital: 10000,
      risk_free_rate: { kind: 'historical' },
      align_to_benchmarks: true,
      start_date: null,
      end_date: null,
    });
    backtests = btRes.items;
    if (starter.defaultSelected) {
      selectedBacktestKey = backtestKey(btRes.backtest);
    }
  }

  for (const strat of DEFAULT_STARTER_STRATEGIES) {
    strategies = upsertStrategy(strategies, strat).items;
  }

  const starterNames = new Set(starterPortfolios.map((p) => normalizeName(p.name)));
  const starterKeys = new Set(starterPortfolios.map((p) => portfolioKey(p)));
  const nonConflictingUserPortfolios = existingPortfolios
    .map((p) => normalizePortfolio(p))
    .filter((p) => !starterNames.has(normalizeName(p.name)) && !starterKeys.has(portfolioKey(p)));

  const portfolios = [...starterPortfolios, ...nonConflictingUserPortfolios].slice(
    0,
    MAX_SAVED_PORTFOLIOS
  );

  return { portfolios, strategies, backtests, selectedBacktestKey };
}
