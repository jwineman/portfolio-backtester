import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MetricsTable } from './MetricsTable';
import type { CommonBacktestView, PerformanceMetrics } from '../types';

function makeMetrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
    cagr: 0.12,
    annualized_volatility: 0.15,
    max_drawdown: -0.2,
    max_drawdown_peak_date: '2022-03-29',
    max_drawdown_trough_date: '2022-10-12',
    sharpe_ratio: 0.8,
    total_return: 0.72,
    final_value: 17200,
    best_day: 0.04,
    worst_day: -0.04,
    ...overrides,
  };
}

function makeView(): CommonBacktestView {
  return {
    start_date: '2022-02-22',
    end_date: '2026-12-04',
    years: 4.78,
    initial_capital: 10000,
    risk_free_rate_pct: 0,
    entries: [
      {
        kind: 'backtest',
        ticker: 'BOGLE',
        label: 'Bogle 3-Fund',
        description: '60/20/20 VTI/VXUS/BND · ±3% drift rebalance',
        start_date: '2022-02-22',
        end_date: '2026-12-04',
        same_window: true,
        expense_ratio_pct: 0.034,
        allocations: [],
        rebalance_count: 0,
        rebalance_events: [],
        color: '#10b981',
        metrics: makeMetrics({ cagr: 0.10, sharpe_ratio: 0.75 }),
      },
      {
        kind: 'benchmark',
        ticker: 'RAZOR_SHARPE',
        label: 'Razor Sharpe',
        description: 'Multi-factor sleeve',
        start_date: '2022-02-22',
        end_date: '2026-12-04',
        same_window: true,
        expense_ratio_pct: 0.497,
        metrics: makeMetrics({ cagr: 0.15, sharpe_ratio: 1.15 }),
      },
      {
        kind: 'benchmark',
        ticker: 'VT',
        label: 'Global Stock Market',
        description: 'Vanguard Total World Stock ETF',
        start_date: '2022-02-22',
        end_date: '2026-12-04',
        same_window: true,
        expense_ratio_pct: 0.06,
        metrics: makeMetrics({ cagr: 0.11, sharpe_ratio: 0.82 }),
      },
      {
        kind: 'benchmark',
        ticker: 'UNKNOWN_ETF',
        label: 'Unknown Fee Fund',
        description: 'Unlisted ETF',
        start_date: '2022-02-22',
        end_date: '2026-12-04',
        same_window: true,
        expense_ratio_pct: null,
        metrics: makeMetrics({ cagr: 0.09, sharpe_ratio: 0.6 }),
      },
    ],
    series: [],
  };
}

describe('MetricsTable', () => {
  it('filters out hidden series and highlights the lowest visible expense ratio', () => {
    render(
      <MetricsTable
        data={makeView()}
        hidden={{ BOGLE: true }}
        selectedKey="RAZOR_SHARPE"
        onSelect={vi.fn()}
      />
    );

    expect(screen.queryByText('Bogle 3-Fund')).not.toBeInTheDocument();
    expect(screen.queryByText(/best in column highlighted/i)).not.toBeInTheDocument();
    expect(screen.getByText('Razor Sharpe')).toBeInTheDocument();
    expect(screen.getByText('Global Stock Market')).toBeInTheDocument();

    // VT (0.06%) is the lowest visible fee while portfolio (0.03%) is hidden
    const vtFee = screen.getByText('0.06%');
    expect(vtFee.className).toContain('text-emerald-400');

    const rsFee = screen.getByText('0.50%');
    expect(rsFee.className).not.toContain('text-emerald-400');

    // Unknown ETF renders an em dash
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('sorts Expense Ratio ascending first (keeping null last) and toggles descending', async () => {
    const user = userEvent.setup();
    render(
      <MetricsTable
        data={makeView()}
        hidden={{}}
        selectedKey="RAZOR_SHARPE"
        onSelect={vi.fn()}
      />
    );

    const erHeaderButton = screen.getByRole('button', { name: /expense ratio/i });
    await user.click(erHeaderButton);

    const getRowOrder = () =>
      screen
        .getAllByRole('row')
        .slice(1) // skip header row
        .map((row) => within(row).getAllByRole('cell')[0].textContent ?? '');

    const ascRows = getRowOrder();
    expect(ascRows[0]).toContain('Bogle 3-Fund');
    expect(ascRows[1]).toContain('Global Stock Market');
    expect(ascRows[2]).toContain('Razor Sharpe');
    expect(ascRows[3]).toContain('Unknown Fee Fund');

    // Second click sorts descending while keeping unknown (null) at the bottom
    await user.click(erHeaderButton);
    const descRows = getRowOrder();
    expect(descRows[0]).toContain('Razor Sharpe');
    expect(descRows[1]).toContain('Global Stock Market');
    expect(descRows[2]).toContain('Bogle 3-Fund');
    expect(descRows[3]).toContain('Unknown Fee Fund');
  });

  it('notifies parent when a strategy row is clicked', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <MetricsTable
        data={makeView()}
        hidden={{ BOGLE: true }}
        selectedKey="RAZOR_SHARPE"
        onSelect={onSelect}
      />
    );

    await user.click(screen.getByText('Global Stock Market'));
    expect(onSelect).toHaveBeenCalledWith('VT');
  });

  it('renders a helpful prompt when no strategies are selected', () => {
    render(
      <MetricsTable
        data={makeView()}
        hidden={{ BOGLE: true, RAZOR_SHARPE: true, VT: true, UNKNOWN_ETF: true }}
        selectedKey="VT"
        onSelect={vi.fn()}
      />
    );

    expect(
      screen.getByText(/enable at least one strategy on the chart tab to compare growth of \$10,000/i)
    ).toBeInTheDocument();
  });

  it('sorts visible rows by Sharpe Ratio descending by default', () => {
    render(
      <MetricsTable
        data={makeView()}
        hidden={{}}
        selectedKey="RAZOR_SHARPE"
        onSelect={vi.fn()}
      />
    );

    const rowOrder = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0].textContent ?? '');

    // Razor Sharpe (1.15) > Global Stock Market (0.82) > Bogle 3-Fund (0.75) > Unknown Fee Fund (0.60)
    expect(rowOrder[0]).toContain('Razor Sharpe');
    expect(rowOrder[1]).toContain('Global Stock Market');
    expect(rowOrder[2]).toContain('Bogle 3-Fund');
    expect(rowOrder[3]).toContain('Unknown Fee Fund');
  });

  it('displays Dividend Yield column, highlights the highest visible yield, and sorts descending then ascending', async () => {
    const user = userEvent.setup();
    const view = makeView();
    view.entries[0].metrics = makeMetrics({ cagr: 0.1, sharpe_ratio: 0.75, dividend_yield: 0.0185 });
    view.entries[1].metrics = makeMetrics({ cagr: 0.15, sharpe_ratio: 1.15, dividend_yield: 0.009 });
    view.entries[2].metrics = makeMetrics({ cagr: 0.11, sharpe_ratio: 0.82, dividend_yield: 0.0245 });
    view.entries[3].metrics = makeMetrics({ cagr: 0.09, sharpe_ratio: 0.6 }); // omitted -> 0.00%

    render(
      <MetricsTable
        data={view}
        hidden={{}}
        selectedKey="RAZOR_SHARPE"
        onSelect={vi.fn()}
      />
    );

    // Highest visible dividend yield (VT 2.45%) is highlighted; others are not
    const vtDiv = screen.getByText('2.45%');
    expect(vtDiv.className).toContain('text-emerald-400');
    const bogleDiv = screen.getByText('1.85%');
    expect(bogleDiv.className).not.toContain('text-emerald-400');
    expect(screen.getByText('0.90%')).toBeInTheDocument();
    expect(screen.getByText('0.00%')).toBeInTheDocument();

    // Clicking Dividend Yield sorts descending first, then ascending
    const divHeaderButton = screen.getByRole('button', { name: /dividend yield/i });
    await user.click(divHeaderButton);

    const getRowOrder = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent ?? '');

    expect(getRowOrder()).toEqual([
      expect.stringContaining('Global Stock Market'),
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Unknown Fee Fund'),
    ]);

    await user.click(divHeaderButton);
    expect(getRowOrder()).toEqual([
      expect.stringContaining('Unknown Fee Fund'),
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Global Stock Market'),
    ]);
  });

  it('toggles between Compact and All metrics columns and displays Beta and MWRR', async () => {
    const user = userEvent.setup();
    const view = makeView();
    view.entries[0] = {
      ...view.entries[0],
      mwrr: 0.145,
      metrics: makeMetrics({
        cagr: 0.1,
        sharpe_ratio: 0.75,
        sortino_ratio: 1.12,
        calmar_ratio: 0.95,
        avg_drawdown: -0.04,
        longest_drawdown_days: 400,
        ulcer_index: 0.05,
        ulcer_performance_index: 1.35,
      }),
    } as typeof view.entries[0];
    view.series = [
      { date: '2024-01-01', benchmarks: { BOGLE: 100, VT: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-01-02', benchmarks: { BOGLE: 101, VT: 102 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-01-03', benchmarks: { BOGLE: 100, VT: 100 }, benchmark_dds: {}, rebalanced: false },
      { date: '2024-01-04', benchmarks: { BOGLE: 102, VT: 104 }, benchmark_dds: {}, rebalanced: false },
    ];

    render(
      <MetricsTable
        data={view}
        hidden={{}}
        selectedKey="BOGLE"
        onSelect={vi.fn()}
        benchmarkTicker="VT"
      />
    );

    // Compact view shows Sortino, Calmar, Beta, and hides All-only columns
    expect(screen.getByRole('button', { name: /sortino/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /calmar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /beta/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ulcer index/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mwrr/i })).not.toBeInTheDocument();
    expect(screen.getByText('1.12')).toBeInTheDocument();
    expect(screen.getByText('0.95')).toBeInTheDocument();
    expect(screen.getByText('0.50')).toBeInTheDocument(); // Beta of BOGLE vs VT

    // Switching to All metrics reveals Avg DD, Longest DD, Ulcer Index, UPI, and MWRR
    await user.click(screen.getByRole('button', { name: /all metrics/i }));
    expect(screen.getByRole('button', { name: /avg dd/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /longest dd/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ulcer index/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upi/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /mwrr/i })).toBeInTheDocument();
    expect(screen.getByText('+14.50%')).toBeInTheDocument();
    expect(screen.getByText('1.1y')).toBeInTheDocument();
    expect(screen.getByText('1.35')).toBeInTheDocument();
  });

  it('shows capture ratios, best/worst year, and % positive months only in All metrics with sorting and best-in-column highlighting', async () => {
    const user = userEvent.setup();
    const view = makeView();
    // 3 strategies + 1 null/unlisted ticker across 2022–2023 (with 2021-12-31 opening baseline stub)
    // Monthly transitions:
    //   2022-06: VT +10% (100->110),  RAZOR_SHARPE +15% (100->115), BOGLE +6% (100->106)
    //   2022-12: VT -20% (110->88),   RAZOR_SHARPE -25% (115->86.25), BOGLE +2% (106->108.12)
    //   2023-06: VT +20% (88->105.6), RAZOR_SHARPE +25% (86.25->107.8125), BOGLE +5% (108.12->113.526)
    //   2023-12: VT -5%  (105.6->100.32), RAZOR_SHARPE -10% (107.8125->97.03125), BOGLE -1% (113.526->112.39074)
    view.series = [
      {
        date: '2021-12-31',
        benchmarks: { BOGLE: 100, RAZOR_SHARPE: 100, VT: 100 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2022-06-30',
        benchmarks: { BOGLE: 106, RAZOR_SHARPE: 115, VT: 110 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2022-12-30',
        benchmarks: { BOGLE: 108.12, RAZOR_SHARPE: 86.25, VT: 88 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2023-06-30',
        benchmarks: { BOGLE: 113.526, RAZOR_SHARPE: 107.8125, VT: 105.6 },
        benchmark_dds: {},
        rebalanced: false,
      },
      {
        date: '2023-12-29',
        benchmarks: { BOGLE: 112.39074, RAZOR_SHARPE: 97.03125, VT: 100.32 },
        benchmark_dds: {},
        rebalanced: false,
      },
    ];

    render(
      <MetricsTable
        data={view}
        hidden={{}}
        selectedKey="BOGLE"
        onSelect={vi.fn()}
        benchmarkTicker="VT"
      />
    );

    // Compact view must stay clean and hide all 5 new columns
    expect(screen.queryByRole('button', { name: /upside capture/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /downside capture/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /best year/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /worst year/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /% pos\. months/i })).not.toBeInTheDocument();

    // Switch to All metrics
    await user.click(screen.getByRole('button', { name: /all metrics/i }));

    expect(screen.getByRole('button', { name: /upside capture/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /downside capture/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /best year/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /worst year/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /% pos\. months/i })).toBeInTheDocument();

    const getRowOrder = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent ?? '');

    // Best-in-column emerald highlights:
    // - Upside Capture: RAZOR_SHARPE (highest)
    // - Downside Capture: BOGLE (lowest, negative!)
    // - Best Year: VT (+14.0% in 2023 > RAZOR_SHARPE +12.5% > BOGLE +8.1%)
    // - Worst Year: BOGLE (+4.0% in 2023 is least negative / max)
    // - % Pos. Months: BOGLE (75.0% > 50.0% = 50.0%)
    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent?.trim() ?? '');
    const upsideIdx = headers.findIndex((h) => /upside capture/i.test(h));
    const downsideIdx = headers.findIndex((h) => /downside capture/i.test(h));
    const bestYearIdx = headers.findIndex((h) => /best year/i.test(h));
    const worstYearIdx = headers.findIndex((h) => /worst year/i.test(h));
    const posMonthsIdx = headers.findIndex((h) => /% pos\. months/i.test(h));

    const rsRow = screen.getByText('Razor Sharpe').closest('tr')!;
    const vtRow = screen.getByText('Global Stock Market').closest('tr')!;
    const bogleRow = screen.getByText('Bogle 3-Fund').closest('tr')!;

    expect(within(rsRow).getAllByRole('cell')[upsideIdx].innerHTML).toContain('text-emerald-400');
    expect(within(vtRow).getAllByRole('cell')[upsideIdx].innerHTML).not.toContain('text-emerald-400');
    expect(within(bogleRow).getAllByRole('cell')[downsideIdx].innerHTML).toContain('text-emerald-400');
    expect(within(rsRow).getAllByRole('cell')[downsideIdx].innerHTML).not.toContain('text-emerald-400');
    expect(within(vtRow).getAllByRole('cell')[bestYearIdx].innerHTML).toContain('text-emerald-400');
    expect(within(vtRow).getAllByRole('cell')[bestYearIdx].textContent).toContain('+14.0%');
    expect(within(bogleRow).getAllByRole('cell')[worstYearIdx].innerHTML).toContain('text-emerald-400');
    expect(within(bogleRow).getAllByRole('cell')[worstYearIdx].textContent).toContain('+3.9%');
    expect(within(bogleRow).getAllByRole('cell')[posMonthsIdx].innerHTML).toContain('text-emerald-400');
    expect(within(bogleRow).getAllByRole('cell')[posMonthsIdx].textContent).toBe('75.0%');

    // Upside Capture sorts descending first (null last)
    await user.click(screen.getByRole('button', { name: /upside capture/i }));
    expect(getRowOrder()).toEqual([
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Global Stock Market'),
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Unknown Fee Fund'),
    ]);

    // Downside Capture sorts ascending first (lowest / negative first, null last)
    await user.click(screen.getByRole('button', { name: /downside capture/i }));
    expect(getRowOrder()).toEqual([
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Global Stock Market'),
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Unknown Fee Fund'),
    ]);
    // Second click reverses Downside Capture while keeping null last
    await user.click(screen.getByRole('button', { name: /downside capture/i }));
    expect(getRowOrder()).toEqual([
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Global Stock Market'),
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Unknown Fee Fund'),
    ]);

    // Best Year sorts descending first (null last)
    await user.click(screen.getByRole('button', { name: /best year/i }));
    expect(getRowOrder()).toEqual([
      expect.stringContaining('Global Stock Market'),
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Unknown Fee Fund'),
    ]);

    // Worst Year sorts descending first (least negative first, null last)
    await user.click(screen.getByRole('button', { name: /worst year/i }));
    expect(getRowOrder()).toEqual([
      expect.stringContaining('Bogle 3-Fund'),
      expect.stringContaining('Global Stock Market'),
      expect.stringContaining('Razor Sharpe'),
      expect.stringContaining('Unknown Fee Fund'),
    ]);

    // % Pos. Months sorts descending first (null last)
    await user.click(screen.getByRole('button', { name: /% pos\. months/i }));
    expect(getRowOrder()[0]).toContain('Bogle 3-Fund');
    expect(getRowOrder()[3]).toContain('Unknown Fee Fund');
  });

  it('supports defaultView="all" and renders "See all metrics →" when onOpenAllMetrics is provided in compact mode', async () => {
    const user = userEvent.setup();
    const onOpenAllMetrics = vi.fn();

    const { unmount } = render(
      <MetricsTable
        data={makeView()}
        hidden={{}}
        selectedKey="RAZOR_SHARPE"
        onSelect={vi.fn()}
        defaultView="compact"
        onOpenAllMetrics={onOpenAllMetrics}
      />
    );

    const linkBtn = screen.getByRole('button', { name: /see all metrics/i });
    await user.click(linkBtn);
    expect(onOpenAllMetrics).toHaveBeenCalledTimes(1);
    unmount();

    render(
      <MetricsTable
        data={makeView()}
        hidden={{}}
        selectedKey="RAZOR_SHARPE"
        onSelect={vi.fn()}
        defaultView="all"
        onOpenAllMetrics={onOpenAllMetrics}
      />
    );
    expect(screen.getByRole('button', { name: /^all metrics$/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByRole('button', { name: /see all metrics/i })).not.toBeInTheDocument();
  });
});
