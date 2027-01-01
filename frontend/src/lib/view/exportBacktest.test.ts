import { describe, expect, it, vi } from 'vitest';
import type {
  CommonBacktestView,
  PerformanceMetrics,
  PortfolioResult,
  PriceFeedRule,
} from '../../types';
import {
  buildAiExportJson,
  buildAiMarkdownSummary,
  buildAnnualReturnsCsv,
  buildDailySeriesCsv,
  buildExportFilename,
  buildMetricsCsv,
  buildRebalanceLogCsv,
  copyTextToClipboard,
  csvCell,
} from './exportBacktest';

function makeMetrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
    cagr: 0.123456,
    annualized_volatility: 0.15,
    dividend_yield: 0.0185,
    max_drawdown: -0.215,
    max_drawdown_peak_date: '2022-03-29',
    max_drawdown_trough_date: '2022-10-12',
    avg_drawdown: -0.062,
    longest_drawdown_days: 420,
    ulcer_index: 0.081,
    ulcer_performance_index: 1.02,
    sharpe_ratio: 0.85,
    sortino_ratio: 1.24,
    calmar_ratio: 0.57,
    total_return: 0.4178,
    final_value: 14178.45,
    best_day: 0.041,
    worst_day: -0.039,
    ...overrides,
  };
}

function makeView(): CommonBacktestView {
  return {
    start_date: '2022-01-03',
    end_date: '2024-12-31',
    years: 2.99,
    initial_capital: 10000,
    risk_free_rate_pct: 4.36,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Bogle "Classic" 60/40',
        description: '60/40 VTI/BND, ±3% drift',
        color: '#10b981',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.03,
        mwrr: 0.1312,
        allocations: [
          { ticker: 'VTI', weight: 60 },
          { ticker: 'BND', weight: 40 },
        ],
        strategies: ['±3% Drift Band'],
        strategy_metadata: [{ name: '±3% Drift Band', kind: 'drift_band_rebalance' }],
        rebalance_count: 1,
        rebalance_events: [],
        metrics: makeMetrics(),
      },
      {
        kind: 'benchmark',
        ticker: 'VT',
        label: 'Global Stock Market',
        description: 'Vanguard Total World Stock ETF',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics({
          cagr: 0.095,
          sharpe_ratio: 0.62,
          final_value: 13120,
          total_return: 0.312,
        }),
      },
      {
        kind: 'benchmark',
        ticker: 'SPY',
        label: 'S&P 500',
        description: 'SPDR S&P 500 ETF Trust',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.09,
        metrics: makeMetrics({ cagr: 0.11, sharpe_ratio: 0.72 }),
      },
    ],
    series: [
      {
        date: '2022-01-03',
        benchmarks: { 'bt-1': 10000, VT: 10000, SPY: 10000 },
        benchmark_dds: { 'bt-1': 0, VT: 0, SPY: 0 },
        rebalanced: false,
        rf_pct: 1.5,
        net_invested: 10000,
      },
      {
        date: '2022-12-30',
        benchmarks: { 'bt-1': 9200, VT: 8400, SPY: 8100 },
        benchmark_dds: { 'bt-1': -0.08, VT: -0.16, SPY: -0.19 },
        rebalanced: true,
        rf_pct: 4.3,
        net_invested: 11000,
      },
      {
        date: '2023-12-29',
        benchmarks: { 'bt-1': 11500, VT: 10200, SPY: 10400 },
        benchmark_dds: { 'bt-1': 0, VT: 0, SPY: 0 },
        rebalanced: false,
        rf_pct: 5.2,
        net_invested: 12000,
      },
      {
        date: '2024-12-31',
        benchmarks: { 'bt-1': 14178.45, VT: 13120, SPY: 12800 },
        benchmark_dds: { 'bt-1': 0, VT: 0, SPY: 0 },
        rebalanced: false,
        rf_pct: 4.5,
        net_invested: 13000,
      },
    ],
  };
}

function makeRebalancePortfolio(): PortfolioResult {
  return {
    label: 'Bogle "Classic" 60/40',
    allocations: [
      { ticker: 'VTI', weight: 60 },
      { ticker: 'BND', weight: 40 },
    ],
    rebalance_count: 2,
    expense_ratio_pct: 0.03,
    metrics: makeMetrics(),
    strategies: ['±3% Drift Band', '200D Trend'],
    rebalance_events: [
      {
        date: '2022-12-30',
        portfolio_value: 9200.5,
        triggers: [
          { kind: 'drift_band', ticker: 'VTI', drift_pct: -4.25 },
          { kind: 'signal', strategy: '200D Trend' },
        ],
        weights_before: { VTI: 55.75, BND: 39.25, CASH: 5.0 },
        weights_after: { VTI: 60.0, BND: 40.0, CASH: 0.0 },
        trades: [
          {
            ticker: 'VTI',
            side: 'buy',
            shares: 2.0,
            dollar_amount: 391.02,
            price: 195.51,
          },
          {
            ticker: 'BND',
            side: 'buy',
            shares: 1.0,
            dollar_amount: 69.0,
            price: 69.0,
          },
        ],
        realized_gains: {
          fifo: { short_term: -12.34, long_term: 150.0 },
          hifo: { short_term: -25.0, long_term: 120.5 },
        },
      },
      {
        date: '2024-06-28',
        portfolio_value: 12800.0,
        triggers: [{ kind: 'calendar', strategy: 'Quarterly', drift_pct: 1.2 }],
        weights_before: { VTI: 61.2, BND: 38.8 },
        weights_after: { VTI: 60.0, BND: 40.0 },
      },
    ],
  };
}

describe('csvCell', () => {
  it('escapes quotes, commas, and newlines per RFC 4180 and formats empties cleanly', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
    expect(csvCell(true)).toBe('true');
    expect(csvCell(-12.5)).toBe('-12.5');
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });
});

describe('buildExportFilename', () => {
  it('builds consistent filenames and slugifies portfolio labels', () => {
    const view = { start_date: '2022-01-03', end_date: '2024-12-31' };
    expect(buildExportFilename('metrics', view)).toBe('backtest-metrics-2022-01-03-to-2024-12-31.csv');
    expect(buildExportFilename('daily-series', view)).toBe(
      'backtest-daily-series-2022-01-03-to-2024-12-31.csv'
    );
    expect(buildExportFilename('annual-returns', view)).toBe(
      'backtest-annual-returns-2022-01-03-to-2024-12-31.csv'
    );
    expect(buildExportFilename('rebalances', view, 'Bogle "Classic" 60/40!')).toBe(
      'backtest-rebalances-bogle-classic-60-40-2022-01-03-to-2024-12-31.csv'
    );
    expect(buildExportFilename('ai-json', view)).toBe(
      'backtest-ai-export-2022-01-03-to-2024-12-31.json'
    );
  });
});

describe('buildMetricsCsv', () => {
  it('exports visible rows with expanded summary metrics, MWRR, and Beta', () => {
    const csv = buildMetricsCsv(makeView(), { SPY: true }, {
      benchmarkTicker: 'VT',
      isMoneyWeighted: true,
    });
    const lines = csv.split('\n');
    expect(lines).toHaveLength(3); // header + 2 visible rows

    expect(lines[0]).toContain('CAGR / XIRR (%)');
    expect(lines[0]).toContain('MWRR (%)');
    expect(lines[0]).toContain('Dividend Yield (%)');
    expect(lines[0]).toContain('Annualized Volatility (%)');
    expect(lines[0]).toContain('Max Drawdown (%)');
    expect(lines[0]).toContain('Avg Drawdown (%)');
    expect(lines[0]).toContain('Longest Drawdown (days)');
    expect(lines[0]).toContain('Ulcer Index (%)');
    expect(lines[0]).toContain('Sharpe');
    expect(lines[0]).toContain('Sortino');
    expect(lines[0]).toContain('Calmar');
    expect(lines[0]).toContain('UPI');
    expect(lines[0]).toContain('Beta');
    expect(lines[0]).toContain('Total Return (%)');
    expect(lines[0]).toContain('Final Value (USD)');
    expect(lines[0]).toContain('Expense Ratio (%)');

    expect(lines[1]).toContain('"Bogle ""Classic"" 60/40"');
    expect(lines[1]).toContain('12.3456');
    expect(lines[1]).toContain('13.1200');
    expect(lines[1]).toContain('14178.45');
    expect(lines[2]).toContain('Global Stock Market');
    expect(lines[2]).toContain('1.0000'); // VT beta to itself
    expect(csv).not.toContain('S&P 500');
  });

  it('omits MWRR column when no visible backtest has finite mwrr', () => {
    const csv = buildMetricsCsv(makeView(), { 'bt-1': true, SPY: true });
    expect(csv.split('\n')[0]).not.toContain('MWRR (%)');
  });
});

describe('buildDailySeriesCsv', () => {
  it('exports dates, visible equity values/drawdowns, RF rate, and net invested', () => {
    const csv = buildDailySeriesCsv(makeView(), { SPY: true });
    const lines = csv.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain('Date,');
    expect(lines[0]).toContain('"Bogle ""Classic"" 60/40 Value (USD)"');
    expect(lines[0]).toContain('"Bogle ""Classic"" 60/40 Drawdown (%)"');
    expect(lines[0]).toContain('VT Value (USD)');
    expect(lines[0]).toContain('VT Drawdown (%)');
    expect(lines[0]).toContain('Risk-Free Rate (%)');
    expect(lines[0]).toContain('Net Invested (USD)');
    expect(lines[0]).not.toContain('SPY');
    expect(lines[2]).toBe('2022-12-30,9200.00,-8.0000,8400.00,-16.0000,4.3000,11000.00');
  });

  it('disambiguates duplicate labels across visible entries', () => {
    const view = makeView();
    view.entries[0] = { ...view.entries[0], label: 'VT' };
    const csv = buildDailySeriesCsv(view, { SPY: true });
    const header = csv.split('\n')[0];
    expect(header).toContain('VT (bt-1) Value (USD)');
    expect(header).toContain('VT (VT) Value (USD)');
  });
});

describe('buildAnnualReturnsCsv', () => {
  it('reuses calendar-year return compounding and excludes hidden series', () => {
    const csv = buildAnnualReturnsCsv(makeView(), { SPY: true });
    const lines = csv.split('\n');
    expect(lines).toHaveLength(4); // header + 2022, 2023, 2024
    expect(lines[0]).toContain('Year,Period Start,Period End,Partial');
    expect(lines[0]).toContain('VT (%)');
    expect(lines[0]).not.toContain('SPY');
    // 2022: bt-1 went 10000 -> 9200 (-8.0000%), VT went 10000 -> 8400 (-16.0000%)
    expect(lines[1]).toBe('2022,2022-01-03,2022-12-30,false,-8.0000,-16.0000');
    // 2023: bt-1 went 9200 -> 11500 (+25.0000%)
    expect(lines[2]).toContain('2023,2022-12-30,2023-12-29,false,25.0000,');
  });
});

describe('buildRebalanceLogCsv', () => {
  it('formats triggers, trades, tax gains, and before/after weights including CASH', () => {
    const csv = buildRebalanceLogCsv(makeRebalancePortfolio());
    const lines = csv.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('CASH Before (%),CASH After (%)');
    expect(lines[1]).toContain('VTI -4.25%; 200D Trend');
    expect(lines[1]).toContain('BUY VTI $391.02 (2.0000 sh @ $195.51)');
    expect(lines[1]).toContain('-12.34,150.00,-25.00,120.50');
    expect(lines[1]).toContain('55.75,60.00,39.25,40.00,5.00,0.00');
    expect(lines[2]).toContain('Quarterly +1.20%');
  });
});

describe('buildAiMarkdownSummary', () => {
  it('generates a clean Markdown report with specs, price feeds, metrics, and annual returns', () => {
    const overrides: Record<string, PriceFeedRule> = {
      VXUS: {
        kind: 'stitch',
        source: { kind: 'ticker', symbol: 'VEU' },
        label: 'Pre-2011 backfill',
        fee_drag_bps: 4,
        boundary: { kind: 'live_inception' },
      },
      BND: { kind: 'proxy', source_symbol: 'VBMFX', label: 'Mutual fund proxy' },
      QQQ: { kind: 'direct' },
    };

    const md = buildAiMarkdownSummary(makeView(), { SPY: true }, {
      benchmarkTicker: 'VT',
      priceFeedOverrides: overrides,
      activePortfolio: makeRebalancePortfolio(),
    });

    expect(md).toContain('# Portfolio Backtest Summary');
    expect(md).toContain('2022-01-03 to 2024-12-31 (2.99 years)');
    expect(md).toContain('Allocations: VTI 60%, BND 40%');
    expect(md).toContain('Strategies: ±3% Drift Band');
    expect(md).toContain('## Price-Feed Overrides');
    expect(md).toContain('`VXUS`: stitch ticker VEU (live inception, 4 bps fee drag, Pre-2011 backfill)');
    expect(md).toContain('`BND`: proxy -> VBMFX (Mutual fund proxy)');
    expect(md).toContain('`QQQ`: direct (override disabled)');
    expect(md).toContain('## Performance Metrics');
    expect(md).toContain('| Series | CAGR | MWRR | Div Yield |');
    expect(md).toContain('## Annual Returns (TWR)');
    expect(md).toContain('| 2022 | -8.00% | -16.00% |');
    expect(md).toContain('## Rebalance Summary');
    expect(md).not.toContain('S&P 500');
  });
});

describe('buildAiExportJson', () => {
  it('outputs structured JSON with deterministic timestamp and active overrides', () => {
    const overrides: Record<string, PriceFeedRule> = {
      VTI: { kind: 'proxy', source_symbol: 'VTSMX' },
    };
    const raw = buildAiExportJson(makeView(), { SPY: true }, {
      benchmarkTicker: 'VT',
      priceFeedOverrides: overrides,
      activePortfolio: makeRebalancePortfolio(),
      exportedAt: '2027-01-01T00:00:00.000Z',
    });

    const parsed = JSON.parse(raw);
    expect(parsed.exported_at).toBe('2027-01-01T00:00:00.000Z');
    expect(parsed.window).toMatchObject({
      start_date: '2022-01-03',
      end_date: '2024-12-31',
      benchmark_ticker: 'VT',
      is_money_weighted: false,
    });
    expect(parsed.series).toHaveLength(2);
    expect(parsed.series[0].allocations).toEqual([
      { ticker: 'VTI', weight: 60 },
      { ticker: 'BND', weight: 40 },
    ]);
    expect(parsed.price_feed_overrides).toEqual(overrides);
    expect(parsed.annual_returns).toHaveLength(3);
    expect(parsed.rebalance_log.events).toHaveLength(2);
  });
});

describe('copyTextToClipboard', () => {
  it('returns true when clipboard write succeeds and false on failure', async () => {
    const okWriter = vi.fn().mockResolvedValue(undefined);
    await expect(copyTextToClipboard('hello', okWriter)).resolves.toBe(true);
    expect(okWriter).toHaveBeenCalledWith('hello');

    const failWriter = vi.fn().mockRejectedValue(new Error('denied'));
    await expect(copyTextToClipboard('hello', failWriter)).resolves.toBe(false);
  });
});
