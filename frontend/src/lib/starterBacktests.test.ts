import { describe, expect, it } from 'vitest';
import type { Portfolio } from '../types';
import { backtestKey, MAX_SAVED_PORTFOLIOS } from './portfolioStore';
import { prepopulateStarterBacktests } from './starterBacktests';

describe('prepopulateStarterBacktests', () => {
  it('populates Classic 60/40 and Permanent Portfolio vs SPY and selects Classic 60/40 by default', () => {
    const result = prepopulateStarterBacktests([], [], []);

    expect(result.portfolios.map((p) => p.name)).toEqual([
      'Classic 60/40',
      'Permanent Portfolio',
    ]);

    expect(result.portfolios[0].slices).toEqual([
      { kind: 'ticker', symbol: 'SPY', weight: 60 },
      { kind: 'ticker', symbol: 'BND', weight: 40 },
    ]);
    expect(result.portfolios[1].slices).toEqual([
      { kind: 'ticker', symbol: 'VTI', weight: 25 },
      { kind: 'ticker', symbol: 'TLT', weight: 25 },
      { kind: 'ticker', symbol: 'GLD', weight: 25 },
      { kind: 'ticker', symbol: 'BIL', weight: 25 },
    ]);

    expect(result.strategies.map((s) => s.name)).toEqual([
      'Rebalance Yearly',
      'DCA +$100 Weekly',
    ]);

    expect(result.backtests).toHaveLength(2);
    expect(result.backtests[0].overlay_strategies.map((s) => s.name)).toEqual(['Rebalance Yearly']);
    expect(result.backtests[0].benchmark_ticker).toBe('SPY');
    expect(result.backtests[1].overlay_strategies.map((s) => s.name)).toEqual(['Rebalance Yearly']);
    expect(result.backtests[1].benchmark_ticker).toBe('SPY');

    expect(result.selectedBacktestKey).toBe(backtestKey(result.backtests[0]));
  });

  it('reuses identical existing portfolios and strategies without creating duplicates', () => {
    const first = prepopulateStarterBacktests([], [], []);
    const second = prepopulateStarterBacktests(first.portfolios, first.strategies, first.backtests);

    expect(second.portfolios).toEqual(first.portfolios);
    expect(second.strategies).toEqual(first.strategies);
    expect(second.backtests).toEqual(first.backtests);
    expect(second.selectedBacktestKey).toBe(first.selectedBacktestKey);
  });

  it('prefers starter definitions over conflicting user portfolios by name or identical content while keeping unrelated user portfolios', () => {
    const staleClassic: Portfolio = {
      name: 'classic 60/40',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 60 },
        { kind: 'ticker', symbol: 'TLT', weight: 40 },
      ],
    };
    const renamedPermanent: Portfolio = {
      name: 'My Renamed Permanent',
      slices: [
        { kind: 'ticker', symbol: 'VTI', weight: 25 },
        { kind: 'ticker', symbol: 'TLT', weight: 25 },
        { kind: 'ticker', symbol: 'GLD', weight: 25 },
        { kind: 'ticker', symbol: 'BIL', weight: 25 },
      ],
    };
    const unrelatedUserPortfolio: Portfolio = {
      name: 'My Custom Income',
      slices: [
        { kind: 'ticker', symbol: 'SCHD', weight: 70 },
        { kind: 'ticker', symbol: 'SGOV', weight: 30 },
      ],
    };

    const result = prepopulateStarterBacktests(
      [staleClassic, renamedPermanent, unrelatedUserPortfolio],
      [],
      []
    );

    expect(result.portfolios.map((p) => p.name)).toEqual([
      'Classic 60/40',
      'Permanent Portfolio',
      'My Custom Income',
    ]);

    expect(result.portfolios[0].slices).toEqual([
      { kind: 'ticker', symbol: 'SPY', weight: 60 },
      { kind: 'ticker', symbol: 'BND', weight: 40 },
    ]);
  });

  it('keeps both starter portfolios even when user localStorage is already at MAX_SAVED_PORTFOLIOS', () => {
    const fullUserPortfolios: Portfolio[] = Array.from({ length: MAX_SAVED_PORTFOLIOS }, (_, i) => ({
      name: `User Portfolio ${i + 1}`,
      slices: [
        { kind: 'ticker', symbol: 'SPY', weight: 50 + i },
        { kind: 'ticker', symbol: 'BND', weight: 50 - i },
      ],
    }));

    const result = prepopulateStarterBacktests(fullUserPortfolios, [], []);

    expect(result.portfolios).toHaveLength(MAX_SAVED_PORTFOLIOS);
    expect(result.portfolios.slice(0, 2).map((p) => p.name)).toEqual([
      'Classic 60/40',
      'Permanent Portfolio',
    ]);
  });
});
