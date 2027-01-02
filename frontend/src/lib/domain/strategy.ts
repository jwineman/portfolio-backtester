import type {
  BorrowRate,
  CashFlowDirection,
  CashflowRoutingMode,
  ComparisonOp,
  DcaFrequency,
  DrawdownDcaTier,
  LeverageCheckFreq,
  LeverageMode,
  RebalanceCadence,
  RebalanceSchedule,
  Strategy,
  TacticalCombinator,
  TacticalCondition,
  TrendRebalanceFreq,
  VolTargetMode,
} from '../../types';
import { ISO_DATE_PATTERN } from '../../utils';
import { formatTickerDisplay, normalizeTickerSymbol } from '../tickerSymbol';

export const STRATEGIES_STORAGE_KEY = 'portfolio-backtester:saved-strategies:v1';
export const MAX_SAVED_STRATEGIES = 20;
export const MIN_VOL_LOOKBACK_DAYS = 5;
export const MAX_VOL_LOOKBACK_DAYS = 504;
export const MAX_DCA_TIERS = 3;
export const MAX_DCA_TIER_MULTIPLIER = 5;
export const MAX_TACTICAL_CONDITIONS = 4;
export const MAX_RSI_LOOKBACK_DAYS = 252;
export const MAX_LOOKBACK_DAYS = 2520;
export const DEFAULT_BORROW_SPREAD_PCT = 1.5;

const VALID_TACTICAL_COMBINATORS = new Set<TacticalCombinator>(['all', 'any']);
const VALID_COMPARISON_OPS = new Set<ComparisonOp>(['gt', 'lt']);

export function isValidTacticalCondition(raw: unknown): raw is TacticalCondition {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;
  if (typeof c.ticker !== 'string' || c.ticker.trim().length === 0) return false;
  if (typeof c.op !== 'string' || !VALID_COMPARISON_OPS.has(c.op as ComparisonOp)) return false;

  switch (c.type) {
    case 'price_vs_sma':
      return (
        typeof c.lookback_days === 'number' &&
        Number.isInteger(c.lookback_days) &&
        c.lookback_days >= 1 &&
        c.lookback_days <= MAX_LOOKBACK_DAYS
      );
    case 'sma_crossover':
      return (
        typeof c.fast_lookback_days === 'number' &&
        Number.isInteger(c.fast_lookback_days) &&
        c.fast_lookback_days >= 1 &&
        typeof c.slow_lookback_days === 'number' &&
        Number.isInteger(c.slow_lookback_days) &&
        c.slow_lookback_days > c.fast_lookback_days &&
        c.slow_lookback_days <= MAX_LOOKBACK_DAYS
      );
    case 'rsi_threshold':
      return (
        typeof c.lookback_days === 'number' &&
        Number.isInteger(c.lookback_days) &&
        c.lookback_days >= 1 &&
        c.lookback_days <= MAX_RSI_LOOKBACK_DAYS &&
        typeof c.threshold === 'number' &&
        Number.isFinite(c.threshold) &&
        c.threshold >= 0 &&
        c.threshold <= 100
      );
    case 'drawdown_threshold':
      return (
        typeof c.threshold_pct === 'number' &&
        Number.isFinite(c.threshold_pct) &&
        c.threshold_pct >= 0 &&
        c.threshold_pct <= 100
      );
    case 'ticker_level':
      return typeof c.threshold === 'number' && Number.isFinite(c.threshold);
    default:
      return false;
  }
}

export function normalizeTacticalCondition(cond: TacticalCondition): TacticalCondition {
  const ticker = normalizeTickerSymbol(cond.ticker);
  switch (cond.type) {
    case 'price_vs_sma':
      return { ...cond, ticker };
    case 'sma_crossover':
      return { ...cond, ticker };
    case 'rsi_threshold':
      return { ...cond, ticker };
    case 'drawdown_threshold':
      return { ...cond, ticker };
    case 'ticker_level':
      return { ...cond, ticker };
  }
}

export function formatTacticalConditionLabel(cond: TacticalCondition): string {
  const sym = formatTickerDisplay(normalizeTickerSymbol(cond.ticker));
  const op = cond.op === 'gt' ? '>' : '<';
  switch (cond.type) {
    case 'price_vs_sma':
      return `${sym} ${op} SMA(${cond.lookback_days})`;
    case 'sma_crossover':
      return `${sym} SMA(${cond.fast_lookback_days}) ${op} SMA(${cond.slow_lookback_days})`;
    case 'rsi_threshold':
      return `${sym} RSI(${cond.lookback_days}) ${op} ${cond.threshold}`;
    case 'drawdown_threshold':
      return `${sym} DD ${op} ${cond.threshold_pct}%`;
    case 'ticker_level':
      return `${sym} ${op} ${cond.threshold}`;
  }
}

const VALID_TREND_FREQS = new Set<TrendRebalanceFreq>(['daily', 'weekly', 'monthly']);
const VALID_LEVERAGE_FREQS = new Set<LeverageCheckFreq>([
  'daily',
  'weekly',
  'monthly',
  'quarterly',
]);
const VALID_DCA_DIRECTIONS = new Set<CashFlowDirection>(['contribute', 'withdraw']);
const VALID_DCA_FREQS = new Set<DcaFrequency>(['weekly', 'biweekly', 'monthly', 'quarterly']);
const VALID_REBALANCE_CADENCES = new Set<RebalanceCadence>([
  'daily',
  'monthly',
  'quarterly',
  'yearly',
]);

function parseBorrowRate(raw: unknown): BorrowRate | null {
  if (raw === undefined) {
    return { kind: 'risk_free_plus_spread', spread_pct: DEFAULT_BORROW_SPREAD_PCT };
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    obj.kind === 'risk_free_plus_spread' &&
    typeof obj.spread_pct === 'number' &&
    Number.isFinite(obj.spread_pct) &&
    obj.spread_pct >= 0 &&
    obj.spread_pct <= 50
  ) {
    return { kind: 'risk_free_plus_spread', spread_pct: obj.spread_pct };
  }
  if (
    obj.kind === 'fixed' &&
    typeof obj.rate_pct === 'number' &&
    Number.isFinite(obj.rate_pct) &&
    obj.rate_pct >= 0 &&
    obj.rate_pct <= 50
  ) {
    return { kind: 'fixed', rate_pct: obj.rate_pct };
  }
  return null;
}

function parseLeverageMode(raw: unknown): LeverageMode | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    obj.mode === 'fixed_ratio' &&
    typeof obj.target_leverage === 'number' &&
    Number.isFinite(obj.target_leverage) &&
    obj.target_leverage >= 1 &&
    obj.target_leverage <= 5 &&
    typeof obj.check_frequency === 'string' &&
    VALID_LEVERAGE_FREQS.has(obj.check_frequency as LeverageCheckFreq)
  ) {
    return {
      mode: 'fixed_ratio',
      target_leverage: obj.target_leverage,
      check_frequency: obj.check_frequency as LeverageCheckFreq,
    };
  }
  if (
    obj.mode === 'fixed_debt' &&
    typeof obj.debt_amount === 'number' &&
    Number.isFinite(obj.debt_amount) &&
    obj.debt_amount > 0 &&
    obj.debt_amount <= 1e9 &&
    typeof obj.check_frequency === 'string' &&
    VALID_LEVERAGE_FREQS.has(obj.check_frequency as LeverageCheckFreq)
  ) {
    return {
      mode: 'fixed_debt',
      debt_amount: obj.debt_amount,
      check_frequency: obj.check_frequency as LeverageCheckFreq,
    };
  }
  if (
    obj.mode === 'max_leverage' &&
    typeof obj.max_leverage === 'number' &&
    Number.isFinite(obj.max_leverage) &&
    obj.max_leverage >= 1 &&
    obj.max_leverage <= 5
  ) {
    return {
      mode: 'max_leverage',
      max_leverage: obj.max_leverage,
    };
  }
  return null;
}

export function formatBorrowRate(rate: BorrowRate): string {
  if (rate.kind === 'fixed') {
    return `${rate.rate_pct}% fixed`;
  }
  return rate.spread_pct === 0 ? '^IRX' : `^IRX + ${rate.spread_pct}%`;
}

function parseTimeBasedSchedule(raw: Record<string, unknown>): RebalanceSchedule | null {
  const scheduleObj =
    raw.schedule && typeof raw.schedule === 'object'
      ? (raw.schedule as Record<string, unknown>)
      : raw;

  if (
    (scheduleObj.mode === 'calendar' || raw.schedule === undefined) &&
    typeof scheduleObj.cadence === 'string' &&
    VALID_REBALANCE_CADENCES.has(scheduleObj.cadence as RebalanceCadence)
  ) {
    return { mode: 'calendar', cadence: scheduleObj.cadence as RebalanceCadence };
  }

  if (
    (scheduleObj.mode === 'interval' || raw.schedule === undefined) &&
    typeof scheduleObj.start_date === 'string' &&
    ISO_DATE_PATTERN.test(scheduleObj.start_date.trim()) &&
    typeof scheduleObj.interval_days === 'number' &&
    Number.isInteger(scheduleObj.interval_days) &&
    scheduleObj.interval_days >= 1 &&
    scheduleObj.interval_days <= 3650
  ) {
    return {
      mode: 'interval',
      start_date: scheduleObj.start_date.trim(),
      interval_days: scheduleObj.interval_days,
    };
  }

  return null;
}

export function isValidDrawdownDcaTiers(raw: unknown): raw is DrawdownDcaTier[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_DCA_TIERS) return false;
  let prevDd = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object') return false;
    const t = item as Record<string, unknown>;
    if (
      typeof t.drawdown_pct !== 'number' ||
      !Number.isFinite(t.drawdown_pct) ||
      t.drawdown_pct <= 0 ||
      t.drawdown_pct > 100 ||
      t.drawdown_pct <= prevDd
    ) {
      return false;
    }
    if (
      typeof t.multiplier !== 'number' ||
      !Number.isFinite(t.multiplier) ||
      t.multiplier <= 0 ||
      t.multiplier > MAX_DCA_TIER_MULTIPLIER
    ) {
      return false;
    }
    prevDd = t.drawdown_pct;
  }
  return true;
}

export function isValidStrategy(raw: unknown): raw is Strategy {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;
  if (typeof c.name !== 'string' || c.name.trim().length === 0) return false;

  if (c.kind === 'trend_following') {
    return (
      typeof c.fast_lookback_days === 'number' &&
      Number.isInteger(c.fast_lookback_days) &&
      c.fast_lookback_days > 0 &&
      typeof c.slow_lookback_days === 'number' &&
      Number.isInteger(c.slow_lookback_days) &&
      c.slow_lookback_days > c.fast_lookback_days &&
      typeof c.check_frequency === 'string' &&
      VALID_TREND_FREQS.has(c.check_frequency as TrendRebalanceFreq) &&
      (c.cash_ticker === undefined ||
        c.cash_ticker === null ||
        typeof c.cash_ticker === 'string')
    );
  }

  if (c.kind === 'tactical_rule') {
    return (
      typeof c.combinator === 'string' &&
      VALID_TACTICAL_COMBINATORS.has(c.combinator as TacticalCombinator) &&
      Array.isArray(c.conditions) &&
      c.conditions.length >= 1 &&
      c.conditions.length <= MAX_TACTICAL_CONDITIONS &&
      c.conditions.every(isValidTacticalCondition) &&
      typeof c.check_frequency === 'string' &&
      VALID_TREND_FREQS.has(c.check_frequency as TrendRebalanceFreq) &&
      (c.cash_ticker === undefined ||
        c.cash_ticker === null ||
        typeof c.cash_ticker === 'string')
    );
  }

  if (c.kind === 'dca') {
    const validEndDate =
      c.end_date === undefined ||
      c.end_date === null ||
      (typeof c.end_date === 'string' &&
        (c.end_date.trim() === '' || ISO_DATE_PATTERN.test(c.end_date.trim())));
    const validGrowth =
      c.annual_growth_pct === undefined ||
      (typeof c.annual_growth_pct === 'number' &&
        Number.isFinite(c.annual_growth_pct) &&
        c.annual_growth_pct >= -50 &&
        c.annual_growth_pct <= 100);
    const validIndexed =
      c.inflation_indexed === undefined || typeof c.inflation_indexed === 'boolean';
    return (
      typeof c.direction === 'string' &&
      VALID_DCA_DIRECTIONS.has(c.direction as CashFlowDirection) &&
      typeof c.amount === 'number' &&
      Number.isFinite(c.amount) &&
      c.amount > 0 &&
      typeof c.frequency === 'string' &&
      VALID_DCA_FREQS.has(c.frequency as DcaFrequency) &&
      validEndDate &&
      validGrowth &&
      validIndexed
    );
  }

  if (c.kind === 'dynamic_dca') {
    const validEndDate =
      c.end_date === undefined ||
      c.end_date === null ||
      (typeof c.end_date === 'string' &&
        (c.end_date.trim() === '' || ISO_DATE_PATTERN.test(c.end_date.trim())));
    const validIndexed =
      c.inflation_indexed === undefined || typeof c.inflation_indexed === 'boolean';
    return (
      typeof c.amount === 'number' &&
      Number.isFinite(c.amount) &&
      c.amount > 0 &&
      typeof c.frequency === 'string' &&
      VALID_DCA_FREQS.has(c.frequency as DcaFrequency) &&
      isValidDrawdownDcaTiers(c.tiers) &&
      validEndDate &&
      validIndexed
    );
  }

  if (c.kind === 'one_time_cashflow') {
    return (
      typeof c.direction === 'string' &&
      VALID_DCA_DIRECTIONS.has(c.direction as CashFlowDirection) &&
      typeof c.amount === 'number' &&
      Number.isFinite(c.amount) &&
      c.amount > 0 &&
      typeof c.date === 'string' &&
      ISO_DATE_PATTERN.test(c.date.trim())
    );
  }

  if (c.kind === 'cashflow_routing') {
    if (!c.mode || typeof c.mode !== 'object') return false;
    const mode = c.mode as Record<string, unknown>;
    if (
      mode.mode === 'toward_target' ||
      mode.mode === 'current_weights' ||
      mode.mode === 'priority_top_down' ||
      mode.mode === 'priority_bottom_up'
    ) {
      return true;
    }
    return mode.mode === 'asset' && typeof mode.ticker === 'string' && mode.ticker.trim().length > 0;
  }

  if (c.kind === 'drift_band_rebalance') {
    return (
      typeof c.threshold_pct === 'number' &&
      Number.isFinite(c.threshold_pct) &&
      c.threshold_pct >= 0.1 &&
      c.threshold_pct < 100
    );
  }

  if (c.kind === 'time_based_rebalance') {
    return parseTimeBasedSchedule(c) !== null;
  }

  if (c.kind === 'risk_parity') {
    return (
      typeof c.vol_lookback_days === 'number' &&
      Number.isInteger(c.vol_lookback_days) &&
      c.vol_lookback_days >= MIN_VOL_LOOKBACK_DAYS &&
      c.vol_lookback_days <= MAX_VOL_LOOKBACK_DAYS &&
      typeof c.check_frequency === 'string' &&
      VALID_TREND_FREQS.has(c.check_frequency as TrendRebalanceFreq)
    );
  }

  if (c.kind === 'glidepath') {
    if (!Array.isArray(c.anchors) || c.anchors.length < 2 || c.anchors.length > 6) {
      return false;
    }
    const freq = c.check_frequency ?? 'monthly';
    if (typeof freq !== 'string' || !VALID_TREND_FREQS.has(freq as TrendRebalanceFreq)) {
      return false;
    }
    let expectedLen = -1;
    let prevDate = '';
    for (const rawAnchor of c.anchors) {
      if (!rawAnchor || typeof rawAnchor !== 'object') return false;
      const a = rawAnchor as Record<string, unknown>;
      if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date.trim())) return false;
      const dt = a.date.trim();
      if (prevDate && dt <= prevDate) return false;
      prevDate = dt;
      if (!Array.isArray(a.weights) || a.weights.length < 2 || a.weights.length > 20) return false;
      if (expectedLen === -1) expectedLen = a.weights.length;
      if (a.weights.length !== expectedLen) return false;
      let sum = 0;
      for (const w of a.weights) {
        if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) return false;
        sum += w;
      }
      if (Math.abs(sum - 100) > 0.05) return false;
    }
    return true;
  }

  if (c.kind === 'volatility_targeting') {
    return (
      typeof c.target_vol_pct === 'number' &&
      Number.isFinite(c.target_vol_pct) &&
      c.target_vol_pct > 0 &&
      c.target_vol_pct <= 100 &&
      typeof c.vol_lookback_days === 'number' &&
      Number.isInteger(c.vol_lookback_days) &&
      c.vol_lookback_days >= MIN_VOL_LOOKBACK_DAYS &&
      c.vol_lookback_days <= MAX_VOL_LOOKBACK_DAYS &&
      (c.target_mode === 'fixed' || c.target_mode === 'breadth_scaled') &&
      typeof c.check_frequency === 'string' &&
      VALID_TREND_FREQS.has(c.check_frequency as TrendRebalanceFreq)
    );
  }

  if (c.kind === 'leverage') {
    return parseLeverageMode(c.mode) !== null && parseBorrowRate(c.borrow_rate) !== null;
  }

  if (c.kind === 'dividend_reinvestment') {
    const policy = c.policy ?? c.mode;
    return policy === 'water_fill' || policy === 'drip';
  }

  if (c.kind === 'tax_drag') {
    const lotMethod = c.lot_method ?? 'fifo';
    return (
      (lotMethod === 'fifo' || lotMethod === 'hifo') &&
      typeof c.short_term_rate_pct === 'number' &&
      Number.isFinite(c.short_term_rate_pct) &&
      c.short_term_rate_pct >= 0 &&
      c.short_term_rate_pct <= 100 &&
      typeof c.long_term_rate_pct === 'number' &&
      Number.isFinite(c.long_term_rate_pct) &&
      c.long_term_rate_pct >= 0 &&
      c.long_term_rate_pct <= 100 &&
      typeof c.dividend_rate_pct === 'number' &&
      Number.isFinite(c.dividend_rate_pct) &&
      c.dividend_rate_pct >= 0 &&
      c.dividend_rate_pct <= 100
    );
  }

  return false;
}

/**
 * Deterministic, content-based canonical identity key for an immutable `Strategy` value.
 * Two strategies with the same kind and parameters always produce the exact same key.
 */
export function strategyKey(strategy: Strategy): string {
  const norm = normalizeStrategy(strategy);
  switch (norm.kind) {
    case 'drift_band_rebalance':
      return `drift_band_rebalance:${norm.threshold_pct}`;
    case 'time_based_rebalance':
      return norm.schedule.mode === 'calendar'
        ? `time_based_rebalance:cadence:${norm.schedule.cadence}`
        : `time_based_rebalance:interval:${norm.schedule.start_date}:${norm.schedule.interval_days}`;
    case 'risk_parity':
      return `risk_parity:${norm.vol_lookback_days}:${norm.check_frequency}`;
    case 'glidepath':
      return `glidepath:${norm.check_frequency ?? 'monthly'}:${norm.anchors
        .map((a) => `${a.date}=${a.weights.map((w) => w.toFixed(2)).join(',')}`)
        .join('|')}`;
    case 'trend_following':
      return `trend_following:${norm.fast_lookback_days}:${norm.slow_lookback_days}:${norm.check_frequency}:${norm.cash_ticker ?? ''}`;
    case 'tactical_rule': {
      const condKeys = norm.conditions
        .map((c) => {
          switch (c.type) {
            case 'price_vs_sma':
              return `sma:${c.ticker}:${c.op}:${c.lookback_days}`;
            case 'sma_crossover':
              return `x:${c.ticker}:${c.op}:${c.fast_lookback_days}:${c.slow_lookback_days}`;
            case 'rsi_threshold':
              return `rsi:${c.ticker}:${c.op}:${c.lookback_days}:${c.threshold}`;
            case 'drawdown_threshold':
              return `dd:${c.ticker}:${c.op}:${c.threshold_pct}`;
            case 'ticker_level':
              return `lvl:${c.ticker}:${c.op}:${c.threshold}`;
          }
        })
        .join('|');
      return `tactical_rule:${norm.combinator}:${norm.check_frequency}:${norm.cash_ticker ?? ''}:${condKeys}`;
    }
    case 'volatility_targeting':
      return `volatility_targeting:${norm.target_vol_pct}:${norm.vol_lookback_days}:${norm.target_mode}:${norm.check_frequency}`;
    case 'leverage': {
      const rateKey =
        norm.borrow_rate.kind === 'fixed'
          ? `fixed:${norm.borrow_rate.rate_pct}`
          : `rf:${norm.borrow_rate.spread_pct}`;
      if (norm.mode.mode === 'fixed_ratio') {
        return `leverage:fixed_ratio:${norm.mode.target_leverage}:${norm.mode.check_frequency}:${rateKey}`;
      }
      if (norm.mode.mode === 'fixed_debt') {
        return `leverage:fixed_debt:${norm.mode.debt_amount}:${norm.mode.check_frequency}:${rateKey}`;
      }
      return `leverage:max_leverage:${norm.mode.max_leverage}:${rateKey}`;
    }
    case 'dca': {
      const endKey = norm.end_date ?? '';
      const growthKey = norm.annual_growth_pct ?? 0;
      const cpiKey = norm.inflation_indexed ? '1' : '0';
      if (!endKey && growthKey === 0 && cpiKey === '0') {
        return `dca:${norm.direction}:${norm.amount}:${norm.frequency}`;
      }
      return `dca:${norm.direction}:${norm.amount}:${norm.frequency}:${endKey}:${growthKey}:${cpiKey}`;
    }
    case 'dynamic_dca': {
      const tiersKey = norm.tiers.map((t) => `${t.drawdown_pct}x${t.multiplier}`).join(',');
      const endKey = norm.end_date ?? '';
      const cpiKey = norm.inflation_indexed ? '1' : '0';
      return `dynamic_dca:${norm.amount}:${norm.frequency}:${tiersKey}:${endKey}:${cpiKey}`;
    }
    case 'one_time_cashflow':
      return `one_time_cashflow:${norm.direction}:${norm.amount}:${norm.date}`;
    case 'cashflow_routing':
      return norm.mode.mode === 'asset'
        ? `cashflow_routing:asset:${norm.mode.ticker}`
        : `cashflow_routing:${norm.mode.mode}`;
    case 'dividend_reinvestment':
      return `dividend_reinvestment:${norm.policy}`;
    case 'tax_drag':
      return `tax_drag:${norm.lot_method}:${norm.short_term_rate_pct}:${norm.long_term_rate_pct}:${norm.dividend_rate_pct}`;
  }
}

export interface DedupeStrategiesResult {
  strategies: Strategy[];
  /** True when duplicates were removed or legacy names/wrappers were normalized. */
  changed: boolean;
}

/**
 * Normalizes every strategy to its deterministic name and collapses duplicates by content key.
 */
export function dedupeStrategies(rawStrategies: readonly Strategy[]): DedupeStrategiesResult {
  const strategies: Strategy[] = [];
  const seen = new Set<string>();
  let changed = false;

  for (const item of rawStrategies) {
    const clean = normalizeStrategy(item);
    if (clean.name !== item.name) {
      changed = true;
    }
    const key = strategyKey(clean);
    if (seen.has(key)) {
      changed = true;
      continue;
    }
    seen.add(key);
    strategies.push(clean);
  }

  return { strategies, changed };
}

function capitalizeWord(value: string): string {
  return value.length > 0 ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

/**
 * Generates a canonical, deterministic display name directly from a strategy's type and parameters.
 * Examples: `"Drift Band ±3%"`, `"Rebalance Quarterly"`, `"DCA +$100 Weekly"`, `"Trend 21/126d Weekly"`.
 */
export function formatStrategyName(strategy: Strategy): string {
  switch (strategy.kind) {
    case 'drift_band_rebalance':
      return `Drift Band ±${strategy.threshold_pct}%`;
    case 'time_based_rebalance':
      return strategy.schedule.mode === 'calendar'
        ? `Rebalance ${capitalizeWord(strategy.schedule.cadence)}`
        : `Rebalance Every ${strategy.schedule.interval_days}d`;
    case 'risk_parity':
      return `Risk Parity ${strategy.vol_lookback_days}d ${capitalizeWord(strategy.check_frequency)}`;
    case 'glidepath': {
      const first = strategy.anchors[0];
      const last = strategy.anchors[strategy.anchors.length - 1];
      const startYr = first ? first.date.slice(0, 4) : '';
      const endYr = last ? last.date.slice(0, 4) : '';
      return `Glidepath ${startYr}→${endYr} (${strategy.anchors.length} anchors)`;
    }
    case 'trend_following': {
      const cash = strategy.cash_ticker ? normalizeTickerSymbol(strategy.cash_ticker) : '';
      const dest = cash ? ` → ${formatTickerDisplay(cash)}` : '';
      return `Trend ${strategy.fast_lookback_days}/${strategy.slow_lookback_days}d ${capitalizeWord(strategy.check_frequency)}${dest}`;
    }
    case 'tactical_rule': {
      const joiner = strategy.combinator === 'any' ? ' OR ' : ' AND ';
      const expr = strategy.conditions.map(formatTacticalConditionLabel).join(joiner);
      const cash = strategy.cash_ticker ? normalizeTickerSymbol(strategy.cash_ticker) : '';
      const dest = cash ? ` → ${formatTickerDisplay(cash)}` : '';
      const full = `Tactical: ${expr}${dest}`;
      if (full.length <= 48) return full;
      return `Tactical (${strategy.conditions.length} ${strategy.combinator === 'any' ? 'OR' : 'AND'})${dest}`;
    }
    case 'volatility_targeting': {
      const modeSuffix = strategy.target_mode === 'breadth_scaled' ? ' Breadth' : '';
      return `Vol Target ${strategy.target_vol_pct}% ${strategy.vol_lookback_days}d ${capitalizeWord(strategy.check_frequency)}${modeSuffix}`;
    }
    case 'leverage': {
      const rate = formatBorrowRate(strategy.borrow_rate);
      if (strategy.mode.mode === 'fixed_ratio') {
        return `Fixed Leverage ${strategy.mode.target_leverage}x ${capitalizeWord(strategy.mode.check_frequency)} (${rate})`;
      }
      if (strategy.mode.mode === 'fixed_debt') {
        const amt = strategy.mode.debt_amount.toLocaleString('en-US', {
          maximumFractionDigits: 2,
        });
        return `Fixed Debt $${amt} ${capitalizeWord(strategy.mode.check_frequency)} (${rate})`;
      }
      return `Max Leverage ${strategy.mode.max_leverage}x (${rate})`;
    }
    case 'dca': {
      const sign = strategy.direction === 'contribute' ? '+' : '-';
      const formattedAmt = strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 2 });
      const mods: string[] = [];
      if (strategy.annual_growth_pct && strategy.annual_growth_pct !== 0) {
        mods.push(`+${strategy.annual_growth_pct}%/yr`);
      }
      if (strategy.inflation_indexed) mods.push('CPI');
      if (strategy.end_date) mods.push(`→${strategy.end_date}`);
      const suffix = mods.length > 0 ? ` (${mods.join(' ')})` : '';
      return `DCA ${sign}$${formattedAmt} ${capitalizeWord(strategy.frequency)}${suffix}`;
    }
    case 'dynamic_dca': {
      const formattedAmt = strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 2 });
      const maxMult = strategy.tiers.reduce((acc, t) => Math.max(acc, t.multiplier), 1);
      const mods: string[] = [];
      if (strategy.inflation_indexed) mods.push('CPI');
      if (strategy.end_date) mods.push(`→${strategy.end_date}`);
      const suffix = mods.length > 0 ? ` ${mods.join(' ')}` : '';
      return `DD-DCA $${formattedAmt} ${capitalizeWord(strategy.frequency)} (up to ${maxMult}x)${suffix}`;
    }
    case 'one_time_cashflow': {
      const sign = strategy.direction === 'contribute' ? '+' : '-';
      const formattedAmt = strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 2 });
      return `One-Time ${sign}$${formattedAmt} ${strategy.date}`;
    }
    case 'cashflow_routing': {
      switch (strategy.mode.mode) {
        case 'toward_target':
          return 'Cashflow Routing (Toward Target)';
        case 'current_weights':
          return 'Cashflow Routing (Current Weights)';
        case 'asset':
          return `Cashflow Routing (${formatTickerDisplay(normalizeTickerSymbol(strategy.mode.ticker))})`;
        case 'priority_top_down':
          return 'Cashflow Routing (Top-Down)';
        case 'priority_bottom_up':
          return 'Cashflow Routing (Bottom-Up)';
      }
    }
    case 'dividend_reinvestment':
      return strategy.policy === 'water_fill'
        ? 'Dividend Reinvestment (Water-Fill)'
        : 'Dividend Reinvestment (DRIP)';
    case 'tax_drag': {
      const methodLabel = strategy.lot_method === 'hifo' ? 'HIFO' : 'FIFO';
      return `Tax Drag (${methodLabel} ${strategy.short_term_rate_pct}/${strategy.long_term_rate_pct}/${strategy.dividend_rate_pct}%)`;
    }
  }
}

export function normalizeStrategy(strategy: Strategy): Strategy {
  if (strategy.kind === 'trend_following') {
    const cash = strategy.cash_ticker ? normalizeTickerSymbol(strategy.cash_ticker) : '';
    const cleaned: Strategy = {
      ...strategy,
      cash_ticker: cash.length > 0 ? cash : null,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'tactical_rule') {
    const cash = strategy.cash_ticker ? normalizeTickerSymbol(strategy.cash_ticker) : '';
    const cleaned: Strategy = {
      kind: 'tactical_rule',
      name: '',
      combinator: strategy.combinator === 'any' ? 'any' : 'all',
      conditions: strategy.conditions.map(normalizeTacticalCondition),
      check_frequency: strategy.check_frequency,
      cash_ticker: cash.length > 0 ? cash : null,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'time_based_rebalance') {
    const schedule =
      parseTimeBasedSchedule(strategy as unknown as Record<string, unknown>) ?? strategy.schedule;
    const cleaned: Strategy = {
      kind: 'time_based_rebalance',
      name: '',
      schedule:
        schedule.mode === 'calendar'
          ? { mode: 'calendar', cadence: schedule.cadence }
          : {
              mode: 'interval',
              start_date: schedule.start_date.trim(),
              interval_days: schedule.interval_days,
            },
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'glidepath') {
    const cleaned: Strategy = {
      kind: 'glidepath',
      name: '',
      anchors: strategy.anchors.map((a) => ({
        date: a.date.trim(),
        weights: a.weights.map((w) => Number(w.toFixed(4))),
      })),
      check_frequency: strategy.check_frequency ?? 'monthly',
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'volatility_targeting') {
    const target_mode: VolTargetMode =
      strategy.target_mode === 'fixed' ? 'fixed' : 'breadth_scaled';
    const cleaned: Strategy = {
      kind: 'volatility_targeting',
      name: '',
      target_vol_pct: strategy.target_vol_pct,
      vol_lookback_days: strategy.vol_lookback_days,
      target_mode,
      check_frequency: strategy.check_frequency,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'leverage') {
    const mode = parseLeverageMode(strategy.mode) ?? strategy.mode;
    const borrow_rate = parseBorrowRate(strategy.borrow_rate) ?? {
      kind: 'risk_free_plus_spread',
      spread_pct: DEFAULT_BORROW_SPREAD_PCT,
    };
    const cleaned: Strategy = {
      kind: 'leverage',
      name: '',
      mode,
      borrow_rate,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'dca') {
    const trimmedEnd = strategy.end_date?.trim() ?? '';
    const growth =
      typeof strategy.annual_growth_pct === 'number' && Number.isFinite(strategy.annual_growth_pct)
        ? strategy.annual_growth_pct
        : 0;
    const indexed = Boolean(strategy.inflation_indexed);
    const cleaned: Strategy = {
      kind: 'dca',
      name: '',
      direction: strategy.direction,
      amount: strategy.amount,
      frequency: strategy.frequency,
      ...(trimmedEnd ? { end_date: trimmedEnd } : {}),
      ...(growth !== 0 ? { annual_growth_pct: growth } : {}),
      ...(indexed ? { inflation_indexed: true } : {}),
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'dynamic_dca') {
    const trimmedEnd = strategy.end_date?.trim() ?? '';
    const indexed = Boolean(strategy.inflation_indexed);
    const cleaned: Strategy = {
      kind: 'dynamic_dca',
      name: '',
      amount: strategy.amount,
      frequency: strategy.frequency,
      tiers: strategy.tiers.map((t) => ({
        drawdown_pct: t.drawdown_pct,
        multiplier: t.multiplier,
      })),
      ...(trimmedEnd ? { end_date: trimmedEnd } : {}),
      ...(indexed ? { inflation_indexed: true } : {}),
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'one_time_cashflow') {
    const cleaned: Strategy = {
      kind: 'one_time_cashflow',
      name: '',
      direction: strategy.direction,
      amount: strategy.amount,
      date: strategy.date.trim(),
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'cashflow_routing') {
    const mode: CashflowRoutingMode =
      strategy.mode.mode === 'asset'
        ? { mode: 'asset', ticker: normalizeTickerSymbol(strategy.mode.ticker) }
        : { mode: strategy.mode.mode };
    const cleaned: Strategy = {
      kind: 'cashflow_routing',
      name: '',
      mode,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'dividend_reinvestment') {
    const raw = strategy as unknown as { policy?: unknown; mode?: unknown };
    const policy = raw.policy === 'drip' || raw.mode === 'drip' ? 'drip' : 'water_fill';
    const cleaned: Strategy = {
      kind: 'dividend_reinvestment',
      name: '',
      policy,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  if (strategy.kind === 'tax_drag') {
    const cleaned: Strategy = {
      kind: 'tax_drag',
      name: '',
      lot_method: strategy.lot_method === 'hifo' ? 'hifo' : 'fifo',
      short_term_rate_pct: strategy.short_term_rate_pct,
      long_term_rate_pct: strategy.long_term_rate_pct,
      dividend_rate_pct: strategy.dividend_rate_pct,
    };
    return {
      ...cleaned,
      name: formatStrategyName(cleaned).slice(0, 48),
    };
  }
  return {
    ...strategy,
    name: formatStrategyName(strategy).slice(0, 48),
  };
}

export function upsertStrategy(
  existing: readonly Strategy[],
  strategy: Strategy
): { items: Strategy[]; saved: Strategy } {
  const clean = normalizeStrategy(strategy);
  const targetKey = strategyKey(clean);

  const existingIdx = existing.findIndex((item) => strategyKey(item) === targetKey);
  if (existingIdx >= 0) {
    const items = existing.map((item, idx) => (idx === existingIdx ? clean : item));
    return { items, saved: clean };
  }

  const items = [...existing, clean].slice(-MAX_SAVED_STRATEGIES);
  return { items, saved: clean };
}

export function removeStrategy(existing: readonly Strategy[], targetKey: string): Strategy[] {
  return existing.filter((item) => strategyKey(item) !== targetKey);
}

export function dedupeStrategyValues(strategies: readonly Strategy[]): Strategy[] {
  const out: Strategy[] = [];
  const seen = new Set<string>();
  for (const s of strategies) {
    const clean = normalizeStrategy(s);
    const key = strategyKey(clean);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function formatStrategySummary(strategy: Strategy): string {
  switch (strategy.kind) {
    case 'trend_following': {
      const dest = strategy.cash_ticker ? `→ ${strategy.cash_ticker}` : '→ Cash';
      return `Trend ${strategy.fast_lookback_days}d/${strategy.slow_lookback_days}d · ${strategy.check_frequency} ${dest}`;
    }
    case 'tactical_rule': {
      const joiner = strategy.combinator === 'any' ? ' OR ' : ' AND ';
      const expr = strategy.conditions.map(formatTacticalConditionLabel).join(joiner);
      const cash = strategy.cash_ticker ? normalizeTickerSymbol(strategy.cash_ticker) : '';
      const dest = cash ? `→ ${formatTickerDisplay(cash)}` : '→ Cash';
      return `${expr} · ${strategy.check_frequency} ${dest}`;
    }
    case 'drift_band_rebalance':
      return `Rebalance · Drift ±${strategy.threshold_pct}%`;
    case 'time_based_rebalance': {
      if (strategy.schedule.mode === 'calendar') {
        const label =
          strategy.schedule.cadence.charAt(0).toUpperCase() + strategy.schedule.cadence.slice(1);
        return `Rebalance · ${label}`;
      }
      return `Rebalance · every ${strategy.schedule.interval_days}d from ${strategy.schedule.start_date}`;
    }
    case 'risk_parity':
      return `Risk Parity · ${strategy.vol_lookback_days}d vol · ${strategy.check_frequency}`;
    case 'glidepath': {
      const first = strategy.anchors[0];
      const last = strategy.anchors[strategy.anchors.length - 1];
      const range = first && last ? `${first.date} → ${last.date}` : '';
      const freq = strategy.check_frequency ?? 'monthly';
      return `Glidepath · ${range} · ${strategy.anchors.length} anchors · ${freq}`;
    }
    case 'volatility_targeting': {
      const modeLabel =
        strategy.target_mode === 'breadth_scaled' ? ' · breadth-scaled' : ' · fixed';
      return `Vol Target ${strategy.target_vol_pct}% · ${strategy.vol_lookback_days}d · ${strategy.check_frequency}${modeLabel}`;
    }
    case 'leverage': {
      const rate = formatBorrowRate(strategy.borrow_rate);
      if (strategy.mode.mode === 'fixed_ratio') {
        return `Fixed Leverage · ${strategy.mode.target_leverage}x · ${strategy.mode.check_frequency} · ${rate}`;
      }
      if (strategy.mode.mode === 'fixed_debt') {
        const amt = strategy.mode.debt_amount.toLocaleString('en-US', {
          maximumFractionDigits: 0,
        });
        return `Fixed Debt · $${amt} · ${strategy.mode.check_frequency} · ${rate}`;
      }
      return `Max Leverage · up to ${strategy.mode.max_leverage}x · ${rate}`;
    }
    case 'dividend_reinvestment':
      return strategy.policy === 'water_fill'
        ? 'Dividends · Water-fill underweight slices (Default)'
        : 'Dividends · Reinvest in same equity (DRIP)';
    case 'tax_drag': {
      const methodLabel = strategy.lot_method === 'hifo' ? 'HIFO' : 'FIFO';
      return `Annual Tax Drag · ${methodLabel} · ${strategy.short_term_rate_pct}% ST / ${strategy.long_term_rate_pct}% LT / ${strategy.dividend_rate_pct}% Div (paid Apr 15)`;
    }
    case 'dca': {
      const sign = strategy.direction === 'contribute' ? '+' : '-';
      const formattedAmt = `$${strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
      const mods: string[] = [];
      if (strategy.annual_growth_pct && strategy.annual_growth_pct !== 0) {
        mods.push(`${strategy.annual_growth_pct}%/yr`);
      }
      if (strategy.inflation_indexed) mods.push('CPI-indexed');
      if (strategy.end_date) mods.push(`until ${strategy.end_date}`);
      return `DCA ${sign}${formattedAmt} · ${strategy.frequency}${mods.length > 0 ? ` · ${mods.join(' · ')}` : ''}`;
    }
    case 'dynamic_dca': {
      const formattedAmt = `$${strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
      const tierStr = strategy.tiers.map((t) => `${t.drawdown_pct}% DD→${t.multiplier}x`).join(', ');
      const mods: string[] = [];
      if (strategy.inflation_indexed) mods.push('CPI-indexed');
      if (strategy.end_date) mods.push(`until ${strategy.end_date}`);
      return `DD-DCA ${formattedAmt} · ${strategy.frequency} · ${tierStr}${mods.length > 0 ? ` · ${mods.join(' · ')}` : ''}`;
    }
    case 'one_time_cashflow': {
      const sign = strategy.direction === 'contribute' ? '+' : '-';
      const formattedAmt = `$${strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
      return `One-Time Cashflow · ${sign}${formattedAmt} on ${strategy.date}`;
    }
    case 'cashflow_routing': {
      switch (strategy.mode.mode) {
        case 'toward_target':
          return 'Cashflow Routing · Water-fill toward target weights';
        case 'current_weights':
          return 'Cashflow Routing · Proportional to current weights';
        case 'asset':
          return `Cashflow Routing · Route via ${strategy.mode.ticker} first`;
        case 'priority_top_down':
          return 'Cashflow Routing · Priority top-to-bottom';
        case 'priority_bottom_up':
          return 'Cashflow Routing · Priority bottom-to-top';
      }
    }
  }
}

/** Matches Rust `StrategyPhase` execution order so portfolio display names are order-independent. */
export function strategyPhaseRank(strategy: Strategy): number {
  switch (strategy.kind) {
    case 'dca':
    case 'dynamic_dca':
    case 'one_time_cashflow':
    case 'cashflow_routing':
    case 'dividend_reinvestment':
    case 'tax_drag':
      return 0;
    case 'risk_parity':
    case 'glidepath':
      return 1;
    case 'trend_following':
    case 'tactical_rule':
      return 2;
    case 'volatility_targeting':
    case 'leverage':
      return 3;
    case 'drift_band_rebalance':
    case 'time_based_rebalance':
      return 4;
  }
}

const DCA_FREQ_UNIT: Record<DcaFrequency, string> = {
  weekly: '/week',
  biweekly: '/2wk',
  monthly: '/mo',
  quarterly: '/qtr',
};

/** Abbreviated human-readable tag appended after a portfolio's base name. */
export function formatShortStrategyTag(strategy: Strategy): string {
  switch (strategy.kind) {
    case 'dca': {
      const sign = strategy.direction === 'withdraw' ? '-' : '';
      const amount = `$${strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
      const cpi = strategy.inflation_indexed ? ' CPI' : '';
      const growth =
        strategy.annual_growth_pct && strategy.annual_growth_pct !== 0
          ? ` +${strategy.annual_growth_pct}%/yr`
          : '';
      return `${sign}${amount}${DCA_FREQ_UNIT[strategy.frequency]}${growth}${cpi}`;
    }
    case 'dynamic_dca': {
      const amount = `$${strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
      const maxMult = strategy.tiers.reduce((acc, t) => Math.max(acc, t.multiplier), 1);
      const cpi = strategy.inflation_indexed ? ' CPI' : '';
      return `DD-DCA ${amount}${DCA_FREQ_UNIT[strategy.frequency]} (${maxMult}x)${cpi}`;
    }
    case 'one_time_cashflow': {
      const sign = strategy.direction === 'withdraw' ? '-' : '+';
      const amount = `$${strategy.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
      return `${sign}${amount} ${strategy.date}`;
    }
    case 'cashflow_routing': {
      switch (strategy.mode.mode) {
        case 'toward_target':
          return 'Route: Target';
        case 'current_weights':
          return 'Route: Current';
        case 'asset':
          return `Route: ${strategy.mode.ticker}`;
        case 'priority_top_down':
          return 'Route: Top-Down';
        case 'priority_bottom_up':
          return 'Route: Bottom-Up';
      }
    }
    case 'drift_band_rebalance':
      return `±${strategy.threshold_pct}% rebalance`;
    case 'time_based_rebalance':
      return strategy.schedule.mode === 'calendar'
        ? `${strategy.schedule.cadence} rebalance`
        : `${strategy.schedule.interval_days}d rebalance`;
    case 'risk_parity':
      return `RP ${strategy.vol_lookback_days}d`;
    case 'glidepath': {
      const first = strategy.anchors[0];
      const last = strategy.anchors[strategy.anchors.length - 1];
      return `Glide ${first ? first.date.slice(0, 4) : ''}→${last ? last.date.slice(0, 4) : ''}`;
    }
    case 'trend_following': {
      const dest = strategy.cash_ticker ? `→${strategy.cash_ticker}` : '';
      return `Trend ${strategy.fast_lookback_days}/${strategy.slow_lookback_days}${dest}`;
    }
    case 'tactical_rule': {
      const cash = strategy.cash_ticker ? normalizeTickerSymbol(strategy.cash_ticker) : '';
      const dest = cash ? `→${formatTickerDisplay(cash)}` : '';
      const joiner = strategy.combinator === 'any' ? 'OR' : 'AND';
      const base =
        strategy.conditions.length === 1
          ? 'Tactical (1 rule)'
          : `Tactical (${strategy.conditions.length} ${joiner})`;
      return `${base}${dest}`;
    }
    case 'dividend_reinvestment':
      return strategy.policy === 'water_fill' ? 'Div Water-Fill' : 'DRIP';
    case 'tax_drag':
      return `Tax ${strategy.short_term_rate_pct}/${strategy.long_term_rate_pct}/${strategy.dividend_rate_pct}%`;
    case 'leverage': {
      if (strategy.mode.mode === 'fixed_ratio') {
        return `${strategy.mode.target_leverage}x lev`;
      }
      if (strategy.mode.mode === 'fixed_debt') {
        const amt = strategy.mode.debt_amount.toLocaleString('en-US', {
          maximumFractionDigits: 0,
        });
        return `$${amt} debt`;
      }
      return `max ${strategy.mode.max_leverage}x lev`;
    }
    case 'volatility_targeting':
      return `${strategy.target_vol_pct}% vol`;
  }
}
