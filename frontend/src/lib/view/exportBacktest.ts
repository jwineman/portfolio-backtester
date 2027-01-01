import type {
  CommonBacktestView,
  PortfolioResult,
  PriceFeedRule,
  RebalanceTrigger,
  SeriesEntry,
  Trade,
} from '../../types';
import { formatCurrency, formatPct, formatRatio } from '../../utils';
import { computeCalendarYearReturns, computeSeriesBetas } from './quantMetrics';

export interface ExportMetricsOptions {
  benchmarkTicker?: string | null;
  isMoneyWeighted?: boolean;
}

export interface ExportAiOptions extends ExportMetricsOptions {
  priceFeedOverrides?: Readonly<Record<string, PriceFeedRule>>;
  activePortfolio?: PortfolioResult | null;
  exportedAt?: string;
}

export type ExportFileKind =
  | 'metrics'
  | 'daily-series'
  | 'annual-returns'
  | 'rebalances'
  | 'ai-json';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Escapes a single cell according to RFC 4180 CSV rules. */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const text = typeof value === 'boolean' ? (value ? 'true' : 'false') : value;
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsvRow(cells: ReadonlyArray<string | number | boolean | null | undefined>): string {
  return cells.map(csvCell).join(',');
}

function formatPctNumber(value: number | null | undefined, decimals = 4): string {
  if (!isFiniteNumber(value)) return '';
  return (value * 100).toFixed(decimals);
}

function formatNumberFixed(value: number | null | undefined, decimals = 4): string {
  if (!isFiniteNumber(value)) return '';
  return value.toFixed(decimals);
}

function formatDurationDays(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return '0d';
  if (days >= 365) return `${(days / 365.25).toFixed(1)}y`;
  return `${Math.round(days)}d`;
}

function slugifyFilenamePart(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'portfolio';
}

export function buildExportFilename(
  kind: ExportFileKind,
  data: Pick<CommonBacktestView, 'start_date' | 'end_date'>,
  label?: string
): string {
  const windowPart = `${data.start_date}-to-${data.end_date}`;
  switch (kind) {
    case 'metrics':
      return `backtest-metrics-${windowPart}.csv`;
    case 'daily-series':
      return `backtest-daily-series-${windowPart}.csv`;
    case 'annual-returns':
      return `backtest-annual-returns-${windowPart}.csv`;
    case 'rebalances':
      return `backtest-rebalances-${slugifyFilenamePart(label ?? 'portfolio')}-${windowPart}.csv`;
    case 'ai-json':
      return `backtest-ai-export-${windowPart}.json`;
  }
}

export function getVisibleEntries(
  data: Pick<CommonBacktestView, 'entries'>,
  hidden: Readonly<Record<string, boolean>>
): SeriesEntry[] {
  return data.entries.filter((entry) => !hidden[entry.ticker]);
}

function resolveEffectiveBenchmarkTicker(
  data: Pick<CommonBacktestView, 'entries'>,
  benchmarkTicker?: string | null
): string | null {
  if (benchmarkTicker && data.entries.some((e) => e.ticker === benchmarkTicker)) {
    return benchmarkTicker;
  }
  return data.entries.find((e) => e.kind === 'benchmark')?.ticker ?? null;
}

function buildEntryColumnNames(entries: readonly SeriesEntry[]): Map<string, string> {
  const baseNames = entries.map((entry) =>
    entry.kind === 'benchmark' ? entry.ticker : entry.label
  );
  const counts = new Map<string, number>();
  for (const name of baseNames) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const map = new Map<string, string>();
  entries.forEach((entry, idx) => {
    const base = baseNames[idx];
    const display = (counts.get(base) ?? 0) > 1 ? `${base} (${entry.ticker})` : base;
    map.set(entry.ticker, display);
  });
  return map;
}

function resolveEntryMwrr(entry: SeriesEntry): number | null {
  return entry.kind === 'backtest' && isFiniteNumber(entry.mwrr) ? entry.mwrr : null;
}

/**
 * Generates a CSV covering all currently visible rows in `MetricsTable`, matching the expanded
 * summary metric columns (including MWRR and Beta when present).
 */
export function buildMetricsCsv(
  data: CommonBacktestView,
  hidden: Readonly<Record<string, boolean>>,
  options: ExportMetricsOptions = {}
): string {
  const visibleEntries = getVisibleEntries(data, hidden);
  const effectiveBenchmark = resolveEffectiveBenchmarkTicker(data, options.benchmarkTicker);
  const betaMap = computeSeriesBetas(
    data.series,
    data.entries.map((e) => e.ticker),
    effectiveBenchmark
  );

  const hasMwrr = visibleEntries.some((entry) => resolveEntryMwrr(entry) !== null);
  const hasBeta =
    effectiveBenchmark !== null &&
    visibleEntries.some((entry) => isFiniteNumber(betaMap.get(entry.ticker)));

  const headers: string[] = [
    'Ticker',
    'Label',
    'Type',
    'Description',
    'Start Date',
    'End Date',
    'Same Window',
    options.isMoneyWeighted ? 'CAGR / XIRR (%)' : 'CAGR (%)',
  ];
  if (hasMwrr) headers.push('MWRR (%)');
  headers.push(
    'Dividend Yield (%)',
    'Annualized Volatility (%)',
    'Max Drawdown (%)',
    'Max DD Peak Date',
    'Max DD Trough Date',
    'Avg Drawdown (%)',
    'Longest Drawdown (days)',
    'Ulcer Index (%)',
    'Sharpe',
    'Sortino',
    'Calmar',
    'UPI'
  );
  if (hasBeta) headers.push('Beta');
  headers.push('Total Return (%)', 'Final Value (USD)', 'Expense Ratio (%)');

  const lines: string[] = [toCsvRow(headers)];

  for (const entry of visibleEntries) {
    const m = entry.metrics;
    const row: Array<string | number | boolean | null> = [
      entry.ticker,
      entry.label,
      entry.kind === 'backtest' ? 'Portfolio' : 'Benchmark',
      entry.description,
      entry.start_date,
      entry.end_date,
      entry.same_window,
      formatPctNumber(m.cagr),
    ];
    if (hasMwrr) row.push(formatPctNumber(resolveEntryMwrr(entry)));
    row.push(
      formatPctNumber(m.dividend_yield ?? 0),
      formatPctNumber(m.annualized_volatility),
      formatPctNumber(m.max_drawdown),
      m.max_drawdown_peak_date,
      m.max_drawdown_trough_date,
      formatPctNumber(m.avg_drawdown ?? 0),
      Math.round(m.longest_drawdown_days ?? 0),
      formatPctNumber(m.ulcer_index ?? 0),
      formatNumberFixed(m.sharpe_ratio),
      formatNumberFixed(m.sortino_ratio ?? 0),
      formatNumberFixed(m.calmar_ratio ?? 0),
      formatNumberFixed(m.ulcer_performance_index ?? 0)
    );
    if (hasBeta) row.push(formatNumberFixed(betaMap.get(entry.ticker) ?? null));
    row.push(
      formatPctNumber(m.total_return),
      formatNumberFixed(m.final_value, 2),
      entry.expense_ratio_pct !== null ? entry.expense_ratio_pct.toFixed(4) : ''
    );
    lines.push(toCsvRow(row));
  }

  return lines.join('\n');
}

/**
 * Generates a daily CSV with dates plus equity values and drawdowns for every visible series.
 */
export function buildDailySeriesCsv(
  data: CommonBacktestView,
  hidden: Readonly<Record<string, boolean>>
): string {
  const visibleEntries = getVisibleEntries(data, hidden);
  const colNames = buildEntryColumnNames(visibleEntries);
  const hasRf = data.series.some((pt) => isFiniteNumber(pt.rf_pct));
  const hasNetInvested = data.series.some((pt) => isFiniteNumber(pt.net_invested));

  const headers: string[] = ['Date'];
  for (const entry of visibleEntries) {
    const name = colNames.get(entry.ticker) ?? entry.ticker;
    headers.push(`${name} Value (USD)`, `${name} Drawdown (%)`);
  }
  if (hasRf) headers.push('Risk-Free Rate (%)');
  if (hasNetInvested) headers.push('Net Invested (USD)');

  const lines: string[] = [toCsvRow(headers)];

  for (const pt of data.series) {
    const row: Array<string | number> = [pt.date];
    for (const entry of visibleEntries) {
      const value = pt.benchmarks[entry.ticker];
      const dd = pt.benchmark_dds[entry.ticker];
      row.push(formatNumberFixed(value, 2), formatPctNumber(dd, 4));
    }
    if (hasRf) row.push(formatNumberFixed(pt.rf_pct, 4));
    if (hasNetInvested) row.push(formatNumberFixed(pt.net_invested, 2));
    lines.push(toCsvRow(row));
  }

  return lines.join('\n');
}

/**
 * Generates a calendar-year time-weighted return CSV reusing `computeCalendarYearReturns`.
 */
export function buildAnnualReturnsCsv(
  data: CommonBacktestView,
  hidden: Readonly<Record<string, boolean>>
): string {
  const visibleEntries = getVisibleEntries(data, hidden);
  const colNames = buildEntryColumnNames(visibleEntries);
  const rows = computeCalendarYearReturns(
    data.series,
    visibleEntries.map((entry) => entry.ticker)
  );

  const headers: string[] = ['Year', 'Period Start', 'Period End', 'Partial'];
  for (const entry of visibleEntries) {
    const name = colNames.get(entry.ticker) ?? entry.ticker;
    headers.push(`${name} (%)`);
  }

  const lines: string[] = [toCsvRow(headers)];
  for (const row of rows) {
    const cells: Array<string | number | boolean> = [
      row.label,
      row.periodStart,
      row.periodEnd,
      row.isPartial,
    ];
    for (const entry of visibleEntries) {
      cells.push(formatPctNumber(row.returns[entry.ticker], 4));
    }
    lines.push(toCsvRow(cells));
  }

  return lines.join('\n');
}

function formatTrigger(trigger: RebalanceTrigger): string {
  if (trigger.kind === 'signal') {
    return trigger.strategy;
  }
  const sign = trigger.drift_pct > 0 ? '+' : '';
  const drift =
    Math.abs(trigger.drift_pct) >= 0.005 ? ` ${sign}${trigger.drift_pct.toFixed(2)}%` : '';
  const label = trigger.kind === 'drift_band' ? trigger.ticker : trigger.strategy;
  return `${label}${drift}`;
}

function formatTrade(trade: Trade): string {
  return `${trade.side.toUpperCase()} ${trade.ticker} $${trade.dollar_amount.toFixed(2)} (${trade.shares.toFixed(4)} sh @ $${trade.price.toFixed(2)})`;
}

/**
 * Generates a CSV of all logged rebalance events for a portfolio result.
 */
export function buildRebalanceLogCsv(portfolio: PortfolioResult): string {
  const tickerSet = new Set(portfolio.allocations.map((a) => a.ticker));
  let hasCash = false;
  for (const ev of portfolio.rebalance_events) {
    for (const key of Object.keys(ev.weights_before)) {
      if (key === 'CASH') hasCash = true;
      else tickerSet.add(key);
    }
    for (const key of Object.keys(ev.weights_after)) {
      if (key === 'CASH') hasCash = true;
      else tickerSet.add(key);
    }
  }
  const tickers = [...tickerSet];
  if (hasCash) tickers.push('CASH');

  const headers: string[] = [
    '#',
    'Date',
    'Portfolio Value (USD)',
    'Triggers',
    'Trades',
    'FIFO ST Gain (USD)',
    'FIFO LT Gain (USD)',
    'HIFO ST Gain (USD)',
    'HIFO LT Gain (USD)',
  ];
  for (const ticker of tickers) {
    headers.push(`${ticker} Before (%)`, `${ticker} After (%)`);
  }

  const lines: string[] = [toCsvRow(headers)];

  portfolio.rebalance_events.forEach((ev, idx) => {
    const triggers = (ev.triggers ?? []).map(formatTrigger).join('; ');
    const trades = (ev.trades ?? []).map(formatTrade).join('; ');
    const fifo = ev.realized_gains?.fifo;
    const hifo = ev.realized_gains?.hifo;

    const cells: Array<string | number> = [
      idx + 1,
      ev.date,
      formatNumberFixed(ev.portfolio_value, 2),
      triggers,
      trades,
      fifo ? formatNumberFixed(fifo.short_term, 2) : '',
      fifo ? formatNumberFixed(fifo.long_term, 2) : '',
      hifo ? formatNumberFixed(hifo.short_term, 2) : '',
      hifo ? formatNumberFixed(hifo.long_term, 2) : '',
    ];
    for (const ticker of tickers) {
      cells.push(
        formatNumberFixed(ev.weights_before[ticker], 2),
        formatNumberFixed(ev.weights_after[ticker], 2)
      );
    }
    lines.push(toCsvRow(cells));
  });

  return lines.join('\n');
}

function formatPriceFeedRule(rule: PriceFeedRule): string {
  switch (rule.kind) {
    case 'direct':
      return 'direct (override disabled)';
    case 'proxy': {
      const feeText = rule.fee_drag_bps ? `, ${rule.fee_drag_bps} bps fee adj` : '';
      return `proxy -> ${rule.source_symbol}${rule.label || feeText ? ` (${rule.label ?? ''}${rule.label && feeText ? feeText : feeText.replace(/^, /, '')})` : ''}`;
    }
    case 'stitch': {
      const sourceText =
        rule.source.kind === 'portfolio'
          ? `portfolio "${rule.source.portfolio.name}"`
          : `${rule.source.kind} ${rule.source.symbol}`;
      const boundaryText =
        rule.boundary.kind === 'live_inception'
          ? 'live inception'
          : `before ${rule.boundary.date}`;
      return `stitch ${sourceText} (${boundaryText}, ${rule.fee_drag_bps} bps fee drag${rule.label ? `, ${rule.label}` : ''})`;
    }
    case 'date_switch': {
      const legText = (leg: typeof rule.prior) =>
        leg.kind === 'portfolio' ? `portfolio "${leg.portfolio.name}"` : `${leg.kind} ${leg.symbol}`;
      const feeText = rule.fee_drag_bps ? `, ${rule.fee_drag_bps} bps prior fee adj` : '';
      return `date_switch ${legText(rule.prior)} -> ${legText(rule.after)} on ${rule.switch_date}${feeText}${rule.label ? ` (${rule.label})` : ''}`;
    }
    case 'treasury_sim': {
      const feeText = rule.fee_drag_bps ? `, ${rule.fee_drag_bps} bps fee adj` : '';
      return `treasury_sim ${rule.maturity}${feeText}${rule.label ? ` (${rule.label})` : ''}`;
    }
  }
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Generates a concise, AI-ready Markdown summary containing the window, active portfolios and
 * benchmarks, price-feed overrides, expanded metrics table, annual returns, and rebalance summary.
 */
export function buildAiMarkdownSummary(
  data: CommonBacktestView,
  hidden: Readonly<Record<string, boolean>>,
  options: ExportAiOptions = {}
): string {
  const visibleEntries = getVisibleEntries(data, hidden);
  const effectiveBenchmark = resolveEffectiveBenchmarkTicker(data, options.benchmarkTicker);
  const betaMap = computeSeriesBetas(
    data.series,
    data.entries.map((e) => e.ticker),
    effectiveBenchmark
  );
  const hasMwrr = visibleEntries.some((entry) => resolveEntryMwrr(entry) !== null);
  const hasBeta =
    effectiveBenchmark !== null &&
    visibleEntries.some((entry) => isFiniteNumber(betaMap.get(entry.ticker)));
  const annualRows = computeCalendarYearReturns(
    data.series,
    visibleEntries.map((entry) => entry.ticker)
  );
  const colNames = buildEntryColumnNames(visibleEntries);
  const overrideEntries = Object.entries(options.priceFeedOverrides ?? {}).sort(([a], [b]) =>
    a.localeCompare(b)
  );

  const lines: string[] = [
    '# Portfolio Backtest Summary',
    '',
    '## Window & Assumptions',
    `- **Period:** ${data.start_date} to ${data.end_date} (${data.years.toFixed(2)} years)`,
    `- **Initial Capital:** ${formatCurrency(data.initial_capital, 0)}`,
    `- **Risk-Free Rate:** ${data.risk_free_rate_pct.toFixed(2)}%`,
    `- **Return Basis:** ${options.isMoneyWeighted ? 'Money-Weighted (XIRR & dollar drawdown for DCA portfolios)' : 'Time-Weighted (TWR)'}`,
  ];
  if (effectiveBenchmark) {
    lines.push(`- **Beta Reference:** ${effectiveBenchmark}`);
  }

  lines.push('', '## Active Portfolios & Benchmarks');
  if (visibleEntries.length === 0) {
    lines.push('- None currently visible.');
  } else {
    for (const entry of visibleEntries) {
      const kindLabel = entry.kind === 'backtest' ? 'Portfolio' : 'Benchmark';
      const windowNote = entry.same_window
        ? ''
        : ` _(window: ${entry.start_date} to ${entry.end_date})_`;
      const erNote =
        entry.expense_ratio_pct !== null ? ` · ER ${entry.expense_ratio_pct.toFixed(2)}%` : '';
      lines.push(
        `- **${entry.label}** (${kindLabel})${erNote}${windowNote}: ${entry.description}`
      );
      if (entry.kind === 'backtest') {
        if (entry.allocations.length > 0) {
          const allocText = entry.allocations
            .map((a) => `${a.ticker} ${Number(a.weight.toFixed(2))}%`)
            .join(', ');
          lines.push(`  - Allocations: ${allocText}`);
        }
        if (entry.strategies && entry.strategies.length > 0) {
          lines.push(`  - Strategies: ${entry.strategies.join(' · ')}`);
        }
        if (entry.rebalance_count > 0 || entry.rebalance_events.length > 0) {
          const count = entry.rebalance_count || entry.rebalance_events.length;
          lines.push(`  - Rebalance Events: ${count}`);
        }
      }
    }
  }

  if (overrideEntries.length > 0) {
    lines.push('', '## Price-Feed Overrides');
    for (const [symbol, rule] of overrideEntries) {
      if (!rule) continue;
      lines.push(`- \`${symbol}\`: ${formatPriceFeedRule(rule)}`);
    }
  }

  lines.push('', '## Performance Metrics');
  if (visibleEntries.length === 0) {
    lines.push('_No visible series to summarize._');
  } else {
    const headers: string[] = [
      'Series',
      options.isMoneyWeighted ? 'CAGR / XIRR' : 'CAGR',
    ];
    if (hasMwrr) headers.push('MWRR');
    headers.push(
      'Div Yield',
      'Vol',
      'Max DD',
      'Avg DD',
      'Longest DD',
      'Ulcer Idx',
      'Sharpe',
      'Sortino',
      'Calmar',
      'UPI'
    );
    if (hasBeta) headers.push('Beta');
    headers.push('Total Return', 'Final Value', 'ER');

    lines.push(`| ${headers.join(' | ')} |`);
    lines.push(`| ${headers.map((_, idx) => (idx === 0 ? '---' : '---:')).join(' | ')} |`);

    for (const entry of visibleEntries) {
      const m = entry.metrics;
      const mwrr = resolveEntryMwrr(entry);
      const beta = betaMap.get(entry.ticker) ?? null;
      const cells: string[] = [
        escapeMdCell(entry.label),
        formatPct(m.cagr, 2, true),
      ];
      if (hasMwrr) cells.push(mwrr !== null ? formatPct(mwrr, 2, true) : '—');
      cells.push(
        formatPct(m.dividend_yield ?? 0, 2),
        formatPct(m.annualized_volatility, 2),
        formatPct(m.max_drawdown, 2),
        formatPct(m.avg_drawdown ?? 0, 2),
        formatDurationDays(m.longest_drawdown_days ?? 0),
        formatPct(m.ulcer_index ?? 0, 2),
        formatRatio(m.sharpe_ratio),
        formatRatio(m.sortino_ratio ?? 0),
        formatRatio(m.calmar_ratio ?? 0),
        formatRatio(m.ulcer_performance_index ?? 0)
      );
      if (hasBeta) cells.push(beta !== null ? formatRatio(beta) : '—');
      cells.push(
        formatPct(m.total_return, 2, true),
        formatCurrency(m.final_value, 0),
        entry.expense_ratio_pct !== null ? `${entry.expense_ratio_pct.toFixed(2)}%` : '—'
      );
      lines.push(`| ${cells.join(' | ')} |`);
    }
  }

  lines.push('', '## Annual Returns (TWR)');
  if (visibleEntries.length === 0 || annualRows.length === 0) {
    lines.push('_Not enough data in this window to compute annual returns._');
  } else {
    const annualHeaders = [
      'Year',
      ...visibleEntries.map((entry) => escapeMdCell(colNames.get(entry.ticker) ?? entry.ticker)),
    ];
    lines.push(`| ${annualHeaders.join(' | ')} |`);
    lines.push(`| ${annualHeaders.map((_, idx) => (idx === 0 ? '---' : '---:')).join(' | ')} |`);
    for (const row of annualRows) {
      const cells = [
        row.label,
        ...visibleEntries.map((entry) => {
          const v = row.returns[entry.ticker];
          return isFiniteNumber(v) ? formatPct(v, 2, true) : '—';
        }),
      ];
      lines.push(`| ${cells.join(' | ')} |`);
    }
  }

  if (options.activePortfolio) {
    const p = options.activePortfolio;
    const total = p.rebalance_count || p.rebalance_events.length;
    lines.push('', '## Rebalance Summary');
    lines.push(`- **Portfolio:** ${p.label}`);
    lines.push(`- **Total Events:** ${total}`);
    if (p.strategies && p.strategies.length > 0) {
      lines.push(`- **Active Strategies:** ${p.strategies.join(' · ')}`);
    }
  }

  return lines.join('\n');
}

/**
 * Generates a structured JSON export bundle suitable for AI assistants or programmatic scripts.
 */
export function buildAiExportJson(
  data: CommonBacktestView,
  hidden: Readonly<Record<string, boolean>>,
  options: ExportAiOptions = {}
): string {
  const visibleEntries = getVisibleEntries(data, hidden);
  const effectiveBenchmark = resolveEffectiveBenchmarkTicker(data, options.benchmarkTicker);
  const betaMap = computeSeriesBetas(
    data.series,
    data.entries.map((e) => e.ticker),
    effectiveBenchmark
  );
  const annualReturns = computeCalendarYearReturns(
    data.series,
    visibleEntries.map((entry) => entry.ticker)
  );

  const payload = {
    exported_at: options.exportedAt ?? new Date().toISOString(),
    window: {
      start_date: data.start_date,
      end_date: data.end_date,
      years: data.years,
      initial_capital: data.initial_capital,
      risk_free_rate_pct: data.risk_free_rate_pct,
      benchmark_ticker: effectiveBenchmark,
      is_money_weighted: Boolean(options.isMoneyWeighted),
    },
    series: visibleEntries.map((entry) => ({
      ticker: entry.ticker,
      label: entry.label,
      kind: entry.kind,
      description: entry.description,
      start_date: entry.start_date,
      end_date: entry.end_date,
      same_window: entry.same_window,
      expense_ratio_pct: entry.expense_ratio_pct,
      beta: betaMap.get(entry.ticker) ?? null,
      mwrr: resolveEntryMwrr(entry),
      metrics: entry.metrics,
      ...(entry.kind === 'backtest'
        ? {
            allocations: entry.allocations,
            strategies: entry.strategies ?? [],
            strategy_metadata: entry.strategy_metadata ?? [],
            rebalance_count: entry.rebalance_count,
            ...(entry.tax_drag_summary ? { tax_drag_summary: entry.tax_drag_summary } : {}),
          }
        : {}),
    })),
    price_feed_overrides: options.priceFeedOverrides ?? {},
    annual_returns: annualReturns,
    ...(options.activePortfolio
      ? {
          rebalance_log: {
            portfolio_label: options.activePortfolio.label,
            strategies: options.activePortfolio.strategies ?? [],
            rebalance_count:
              options.activePortfolio.rebalance_count ||
              options.activePortfolio.rebalance_events.length,
            events: options.activePortfolio.rebalance_events,
          },
        }
      : {}),
  };

  return JSON.stringify(payload, null, 2);
}

/** Triggers a client-side file download via an ephemeral Blob URL. */
export function downloadTextFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Copies plain text to the clipboard, returning `false` if unavailable or rejected. */
export async function copyTextToClipboard(
  text: string,
  writeText?: (value: string) => Promise<void>
): Promise<boolean> {
  const writer =
    writeText ??
    (typeof navigator !== 'undefined' && navigator.clipboard?.writeText
      ? (value: string) => navigator.clipboard.writeText(value)
      : null);
  if (!writer) return false;
  try {
    await writer(text);
    return true;
  } catch (err) {
    console.warn('Unable to write export text to clipboard.', err);
    return false;
  }
}
