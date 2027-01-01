import { describe, expect, it } from 'vitest';
import {
  formatPresetAllocationSummary,
  MODEL_PORTFOLIO_PRESETS,
  modelPresetToFormState,
} from './modelPresets';
import { isValidPortfolio } from './portfolioStore';
import {
  isValidStrategy,
  normalizePortfolio,
  normalizeStrategy,
  portfolioKey,
  type Portfolio,
} from './strategyStore';
import { isValidTickerSymbol, normalizeTickerSymbol } from './tickerSymbol';

function assertPortfolioTreeValid(portfolio: Portfolio, label: string): void {
  expect(isValidPortfolio(portfolio), `${label} should pass isValidPortfolio`).toBe(true);

  const totalWeight = portfolio.slices.reduce((sum, slice) => sum + slice.weight, 0);
  expect(totalWeight, `${label} weights should sum to 100%`).toBeCloseTo(100, 6);

  for (const strategy of portfolio.strategies ?? []) {
    expect(isValidStrategy(strategy), `${label} strategy ${strategy.name} should be valid`).toBe(
      true
    );
    expect(
      normalizeStrategy(strategy).name,
      `${label} strategy ${strategy.name} should be normalized`
    ).toBe(strategy.name);
  }

  for (const slice of portfolio.slices) {
    if (slice.kind === 'ticker') {
      expect(
        normalizeTickerSymbol(slice.symbol),
        `${label} ticker ${slice.symbol} should already be normalized`
      ).toBe(slice.symbol);
      expect(isValidTickerSymbol(slice.symbol), `${label} ticker ${slice.symbol} should be valid`).toBe(
        true
      );
    } else {
      assertPortfolioTreeValid(slice.portfolio, `${label} › ${slice.portfolio.name}`);
    }
  }
}

describe('MODEL_PORTFOLIO_PRESETS', () => {
  it('contains strictly the 5 classic presets with unique IDs and names', () => {
    expect(MODEL_PORTFOLIO_PRESETS.map((p) => p.name)).toEqual([
      'Classic 60/40',
      'Three-Fund',
      'Permanent Portfolio',
      'Golden Butterfly',
      'All Weather',
    ]);

    const ids = new Set(MODEL_PORTFOLIO_PRESETS.map((p) => p.id));
    const names = new Set(MODEL_PORTFOLIO_PRESETS.map((p) => p.name));
    expect(ids.size).toBe(5);
    expect(names.size).toBe(5);

    for (const preset of MODEL_PORTFOLIO_PRESETS) {
      expect(preset.summary.trim().length).toBeGreaterThan(0);
      expect(preset.rebalanceNote).toBe('Annual');
      expect(preset.portfolio.name).toBe(preset.name);
    }
  });

  it('has weights summing strictly to 100%, valid normalized tickers, and valid strategies at every depth', () => {
    for (const preset of MODEL_PORTFOLIO_PRESETS) {
      assertPortfolioTreeValid(preset.portfolio, preset.name);
      expect(normalizePortfolio(preset.portfolio)).toEqual(preset.portfolio);
    }
  });

  it('matches the canonical allocations for all 5 classic templates', () => {
    expect(
      MODEL_PORTFOLIO_PRESETS.map((preset) => ({
        name: preset.name,
        summary: formatPresetAllocationSummary(preset.portfolio),
      }))
    ).toEqual([
      { name: 'Classic 60/40', summary: 'SPY 60% · BND 40%' },
      { name: 'Three-Fund', summary: 'VTI 50% · VXUS 30% · BND 20%' },
      { name: 'Permanent Portfolio', summary: 'VTI 25% · TLT 25% · GLD 25% · BIL 25%' },
      {
        name: 'Golden Butterfly',
        summary: 'VTI 20% · IJS 20% · TLT 20% · SHY 20% · GLD 20%',
      },
      {
        name: 'All Weather',
        summary: 'VTI 30% · TLT 40% · IEI 15% · GLD 7.5% · DBC 7.5%',
      },
    ]);
  });

  it('formats compact top-level allocation summaries for flat and nested portfolios', () => {
    const classic = MODEL_PORTFOLIO_PRESETS.find((p) => p.id === 'classic-60-40')!;
    expect(formatPresetAllocationSummary(classic.portfolio)).toBe('SPY 60% · BND 40%');

    const nestedPortfolio = normalizePortfolio({
      name: 'Nested Example',
      slices: [
        { kind: 'ticker', symbol: 'SPY', weight: 70 },
        {
          kind: 'portfolio',
          weight: 30,
          portfolio: normalizePortfolio({
            name: 'Sleeve A',
            slices: [
              { kind: 'ticker', symbol: 'GLDM', weight: 50 },
              { kind: 'ticker', symbol: 'DBMF', weight: 50 },
            ],
          }),
        },
      ],
    });
    expect(formatPresetAllocationSummary(nestedPortfolio)).toBe('SPY 70% · Sleeve A 30%');
  });

  it('converts presets into create-mode form state while preserving nested portfolios and strategies', () => {
    const allWeather = MODEL_PORTFOLIO_PRESETS.find((p) => p.id === 'all-weather')!;
    const awForm = modelPresetToFormState(allWeather);
    expect(awForm.mode).toEqual({ kind: 'create' });
    expect(awForm.portfolioName).toBe('All Weather');
    expect(awForm.nativeStrategies).toEqual([]);
    expect(awForm.rows).toHaveLength(5);
    expect(awForm.rows[0]).toMatchObject({ kind: 'ticker', ticker: 'VTI', weight: '30' });
    expect(awForm.rows[3]).toMatchObject({ kind: 'ticker', ticker: 'GLD', weight: '7.5' });

    const sleeve = normalizePortfolio({
      name: 'Sleeve A',
      slices: [
        { kind: 'ticker', symbol: 'GLDM', weight: 50 },
        { kind: 'ticker', symbol: 'DBMF', weight: 50 },
      ],
      strategies: [{ kind: 'drift_band_rebalance', name: 'Drift Band ±5%', threshold_pct: 5 }],
    });
    const nestedPreset = {
      ...allWeather,
      id: 'nested-example',
      name: 'Nested Example',
      portfolio: normalizePortfolio({
        name: 'Nested Example',
        slices: [
          { kind: 'ticker', symbol: 'SPY', weight: 70 },
          { kind: 'portfolio', portfolio: sleeve, weight: 30 },
        ],
        strategies: [{ kind: 'drift_band_rebalance', name: 'Drift Band ±3%', threshold_pct: 3 }],
      }),
    };

    // Without sleeve saved yet, the form row preserves it via embeddedPortfolio
    const formWithoutSaved = modelPresetToFormState(nestedPreset, []);
    expect(formWithoutSaved.nativeStrategies).toEqual(nestedPreset.portfolio.strategies);
    const embeddedRow = formWithoutSaved.rows.find((r) => r.kind === 'portfolio');
    expect(embeddedRow).toBeDefined();
    expect(embeddedRow!.portfolioKey).toBe(portfolioKey(sleeve));
    expect(embeddedRow!.embeddedPortfolio).toEqual(sleeve);
    expect(embeddedRow!.weight).toBe('30');

    // When sleeve already exists in saved portfolios, it references it directly without embedding
    const formWithSaved = modelPresetToFormState(nestedPreset, [sleeve]);
    const linkedRow = formWithSaved.rows.find((r) => r.kind === 'portfolio');
    expect(linkedRow).toBeDefined();
    expect(linkedRow!.portfolioKey).toBe(portfolioKey(sleeve));
    expect(linkedRow!.embeddedPortfolio).toBeUndefined();
  });
});
