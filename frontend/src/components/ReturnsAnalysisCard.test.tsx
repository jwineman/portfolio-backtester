import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CommonBacktestView, PerformanceMetrics } from '../types';
import { ReturnsAnalysisCard } from './ReturnsAnalysisCard';

function makeMetrics(): PerformanceMetrics {
  return {
    cagr: 0.1,
    annualized_volatility: 0.12,
    max_drawdown: -0.15,
    max_drawdown_peak_date: '2022-01-03',
    max_drawdown_trough_date: '2022-12-30',
    sharpe_ratio: 0.85,
    total_return: 0.25,
    final_value: 12500,
    best_day: 0.03,
    worst_day: -0.02,
  };
}

function makeView(): CommonBacktestView {
  return {
    start_date: '2022-01-03',
    end_date: '2024-12-31',
    years: 3,
    initial_capital: 10000,
    risk_free_rate_pct: 4.0,
    entries: [
      {
        kind: 'backtest',
        ticker: 'bt-1',
        label: 'Core Mix',
        description: 'Custom',
        color: '#10b981',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.2,
        metrics: makeMetrics(),
        allocations: [],
        rebalance_count: 0,
        rebalance_events: [],
      },
      {
        kind: 'benchmark',
        ticker: 'SPY',
        label: 'S&P 500',
        description: 'SPY',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.09,
        metrics: makeMetrics(),
      },
      {
        kind: 'benchmark',
        ticker: 'HID',
        label: 'HiddenFund',
        description: 'Hidden',
        start_date: '2022-01-03',
        end_date: '2024-12-31',
        same_window: true,
        expense_ratio_pct: 0.1,
        metrics: makeMetrics(),
      },
    ],
    series: [
      { date: '2022-01-03', benchmarks: { 'bt-1': 10000, SPY: 10000, HID: 10000 }, benchmark_dds: {}, rebalanced: false },
      { date: '2022-03-31', benchmarks: { 'bt-1': 9800, SPY: 9500, HID: 10100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2022-06-30', benchmarks: { 'bt-1': 9200, SPY: 8600, HID: 10200 }, benchmark_dds: {}, rebalanced: false },
      { date: '2022-09-30', benchmarks: { 'bt-1': 9000, SPY: 8200, HID: 10300 }, benchmark_dds: {}, rebalanced: false },
      { date: '2022-12-30', benchmarks: { 'bt-1': 9400, SPY: 8190, HID: 10400 }, benchmark_dds: {}, rebalanced: false },
      { date: '2023-03-31', benchmarks: { 'bt-1': 10000, SPY: 8800, HID: 10500 }, benchmark_dds: {}, rebalanced: false },
      { date: '2023-06-30', benchmarks: { 'bt-1': 10400, SPY: 9500, HID: 10600 }, benchmark_dds: {}, rebalanced: false },
      { date: '2023-09-30', benchmarks: { 'bt-1': 10100, SPY: 9200, HID: 10700 }, benchmark_dds: {}, rebalanced: false },
      { date: '2023-12-29', benchmarks: { 'bt-1': 11000, SPY: 10300, HID: 10800 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-03-31', benchmarks: { 'bt-1': 11500, SPY: 11200, HID: 10900 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-06-30', benchmarks: { 'bt-1': 11900, SPY: 11700, HID: 11000 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-09-30', benchmarks: { 'bt-1': 12200, SPY: 12300, HID: 11100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-12-31', benchmarks: { 'bt-1': 12500, SPY: 12800, HID: 11200 }, benchmark_dds: {}, rebalanced: false },
    ],
  };
}

describe('ReturnsAnalysisCard', () => {
  it('starts collapsed and toggles between Annual Table, Returns Quilt, Monthly Grid, and Distribution', async () => {
    const user = userEvent.setup();
    render(
      <ReturnsAnalysisCard
        data={makeView()}
        hidden={{ HID: true }}
        selectedKey="bt-1"
      />
    );

    const toggle = screen.getByRole('button', { name: /returns analysis/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('returns-analysis-panel')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // Default tab: Bar Chart (merged AnnualReturnsChart)
    expect(screen.getByRole('tab', { name: /bar chart/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByText('Core Mix')).toBeInTheDocument();
    expect(screen.getByText('S&P 500')).toBeInTheDocument();
    expect(screen.queryByText('HiddenFund')).not.toBeInTheDocument();

    // Switch to Annual Table
    await user.click(screen.getByRole('tab', { name: /annual table/i }));
    const table = screen.getByRole('table', { name: /annual returns table/i });
    expect(within(table).getByText('Core Mix')).toBeInTheDocument();
    expect(within(table).getByText('S&P 500')).toBeInTheDocument();
    expect(within(table).queryByText('HiddenFund')).not.toBeInTheDocument();
    expect(within(table).getByText('$12,500')).toBeInTheDocument();

    // Switch to Returns Quilt
    await user.click(screen.getByRole('tab', { name: /returns quilt/i }));
    const quilt = screen.getByLabelText(/returns quilt ranking grid/i);
    expect(within(quilt).getByText('CAGR')).toBeInTheDocument();
    expect(within(quilt).getByText('Avg Year')).toBeInTheDocument();
    expect(within(quilt).getByText('Median Year')).toBeInTheDocument();

    // Switch to Monthly Grid
    await user.click(screen.getByRole('tab', { name: /monthly grid/i }));
    const monthlyGrid = screen.getByRole('table', { name: /monthly returns calendar/i });
    expect(within(monthlyGrid).getByRole('columnheader', { name: 'Year' })).toBeInTheDocument();
    expect(within(monthlyGrid).getByRole('columnheader', { name: 'Jan' })).toBeInTheDocument();
    expect(within(monthlyGrid).getByRole('columnheader', { name: 'Dec' })).toBeInTheDocument();
    expect(within(monthlyGrid).getByRole('columnheader', { name: 'YTD' })).toBeInTheDocument();
    expect(within(monthlyGrid).getByRole('rowheader', { name: '2022' })).toBeInTheDocument();
    expect(within(monthlyGrid).getByRole('rowheader', { name: '2023' })).toBeInTheDocument();
    expect(within(monthlyGrid).getByRole('rowheader', { name: '2024' })).toBeInTheDocument();
    // Active selectedKey is bt-1 ("Core Mix")
    expect(screen.getByText('Core Mix')).toBeInTheDocument();
    expect(screen.getByText(/· 3 yrs/i)).toBeInTheDocument();
    // 2022 YTD for bt-1: 9400 / 10000 - 1 = -6.0% (rose tint, bold)
    const ytd2022Cell = within(monthlyGrid).getByText('-6.0%');
    expect(ytd2022Cell.className).toContain('font-bold');
    expect(ytd2022Cell.className).toContain('bg-rose-500/');
    // 2023 YTD for bt-1: 11000 / 9400 - 1 = +17.0% (emerald tint, bold)
    const ytd2023Cell = within(monthlyGrid).getByText('+17.0%');
    expect(ytd2023Cell.className).toContain('font-bold');
    expect(ytd2023Cell.className).toContain('bg-emerald-500/');
    // Positive month cell (2023-03: 10000 / 9400 - 1 = +6.4%) gets emerald tint
    const mar2023Cell = within(monthlyGrid).getByText('+6.4%');
    expect(mar2023Cell.className).toContain('bg-emerald-500/');
    // Missing months render subtle em dash
    expect(within(monthlyGrid).getAllByText('—').length).toBeGreaterThan(0);

    // Switch to Distribution and verify frequency toggles + summary stats
    await user.click(screen.getByRole('tab', { name: /distribution/i }));
    const summary = screen.getByRole('table', { name: /return distribution summary/i });
    expect(within(summary).getByText('% Positive')).toBeInTheDocument();
    expect(within(summary).getByText('Std Dev')).toBeInTheDocument();
    expect(screen.getByText(/· 12 mos/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^quarterly$/i }));
    expect(screen.getByText(/· 11 qtrs/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^annual$/i }));
    expect(screen.getByText(/· 3 yrs/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^daily$/i }));
    expect(screen.getByText(/· 12 days/i)).toBeInTheDocument();

    // Collapse back down
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('returns-analysis-panel')).toBeNull();
  });

  it('falls back to the first visible entry in Monthly Grid when selectedKey is hidden', async () => {
    const user = userEvent.setup();
    render(
      <ReturnsAnalysisCard
        data={makeView()}
        hidden={{ 'bt-1': true, HID: true }}
        selectedKey="bt-1"
      />
    );

    await user.click(screen.getByRole('button', { name: /returns analysis/i }));
    await user.click(screen.getByRole('tab', { name: /monthly grid/i }));

    expect(screen.getByText('S&P 500')).toBeInTheDocument();
    const monthlyGrid = screen.getByRole('table', { name: /monthly returns calendar/i });
    // 2022 YTD for SPY: 8190 / 10000 - 1 = -18.1%
    const spyYtd2022 = within(monthlyGrid).getByText('-18.1%');
    expect(spyYtd2022.className).toContain('font-bold');
    expect(spyYtd2022.className).toContain('bg-rose-500/');
  });

  it('shows an empty state when all series are hidden', async () => {
    const user = userEvent.setup();
    render(
      <ReturnsAnalysisCard
        data={makeView()}
        hidden={{ 'bt-1': true, SPY: true, HID: true }}
        selectedKey=""
      />
    );

    await user.click(screen.getByRole('button', { name: /returns analysis/i }));
    expect(screen.getByText(/enable at least one series above/i)).toBeInTheDocument();
  });
});
