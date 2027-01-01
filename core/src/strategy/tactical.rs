//! Multi-signal tactical rule strategy (Price/SMA, SMA crossover, Wilder's RSI, ATH drawdown,
//! and close-level predicates combined with AND/OR) routing risk-off exposure to cash or a
//! defensive ETF.

use super::calendar::should_check_trend;
use super::trend::route_unallocated_exposure;
use super::{
    ComparisonOp, CompiledTacticalCondition, MarketContext, TacticalCombinator, WEIGHT_EPSILON,
};
use crate::models::TrendRebalanceFreq;
use crate::portfolio::{Account, DayTradePlan, Position, RebalanceTrigger};
use crate::price_table::TickerId;

fn compare(lhs: f64, op: ComparisonOp, rhs: f64) -> bool {
    match op {
        ComparisonOp::Gt => lhs > rhs,
        ComparisonOp::Lt => lhs < rhs,
    }
}

fn sma_at(series: &[f64], day_index: usize, lookback_days: usize) -> Option<f64> {
    if lookback_days == 0 || day_index + 1 < lookback_days || day_index >= series.len() {
        return None;
    }
    let start = day_index + 1 - lookback_days;
    let mut sum = 0.0;
    for &p in &series[start..=day_index] {
        if !p.is_finite() || p <= 0.0 {
            return None;
        }
        sum += p;
    }
    Some(sum / (lookback_days as f64))
}

/// Wilder's smoothed RSI(`lookback_days`) ending on `day_index`, bounded to at most
/// `lookback_days * 12` trailing bars for O(n) daily runtime and <1e-5 smoothing error.
fn rsi_at(series: &[f64], day_index: usize, lookback_days: usize) -> Option<f64> {
    if lookback_days == 0 || day_index < lookback_days || day_index >= series.len() {
        return None;
    }
    let cur = series[day_index];
    if !cur.is_finite() || cur <= 0.0 {
        return None;
    }

    // Walk backward to locate the contiguous positive-finite run ending at `day_index`,
    // capped to avoid O(N^2) work across multi-decade daily backtests.
    let max_bars = lookback_days.saturating_mul(12).max(lookback_days + 1);
    let min_start = (day_index + 1).saturating_sub(max_bars);
    let mut start = day_index;
    while start > min_start {
        let prev = series[start - 1];
        if !prev.is_finite() || prev <= 0.0 {
            break;
        }
        start -= 1;
    }

    // Need at least `lookback_days + 1` valid closes (`lookback_days` daily changes).
    if day_index - start < lookback_days {
        return None;
    }

    let n = lookback_days as f64;
    let mut gain_sum = 0.0;
    let mut loss_sum = 0.0;
    for idx in (start + 1)..=(start + lookback_days) {
        let diff = series[idx] - series[idx - 1];
        if diff > 0.0 {
            gain_sum += diff;
        } else {
            loss_sum -= diff;
        }
    }
    let mut avg_gain = gain_sum / n;
    let mut avg_loss = loss_sum / n;

    for idx in (start + lookback_days + 1)..=day_index {
        let diff = series[idx] - series[idx - 1];
        let gain = if diff > 0.0 { diff } else { 0.0 };
        let loss = if diff < 0.0 { -diff } else { 0.0 };
        avg_gain = (avg_gain * (n - 1.0) + gain) / n;
        avg_loss = (avg_loss * (n - 1.0) + loss) / n;
    }

    if avg_gain == 0.0 && avg_loss == 0.0 {
        Some(50.0)
    } else if avg_loss == 0.0 {
        Some(100.0)
    } else {
        let rs = avg_gain / avg_loss;
        Some(100.0 - (100.0 / (1.0 + rs)))
    }
}

/// Positive percentage drawdown below the running all-time-high close across `0..=day_index`.
fn drawdown_pct_at(series: &[f64], day_index: usize) -> Option<f64> {
    if day_index >= series.len() {
        return None;
    }
    let cur = series[day_index];
    if !cur.is_finite() || cur <= 0.0 {
        return None;
    }
    let mut peak = 0.0_f64;
    for &p in &series[..=day_index] {
        if p.is_finite() && p > peak {
            peak = p;
        }
    }
    if peak <= 0.0 {
        return None;
    }
    Some((((peak - cur) / peak) * 100.0).max(0.0))
}

/// Evaluates a single compiled predicate. Missing bars or insufficient warmup history always
/// return `true` (neutral risk-on) so signal tickers never truncate portfolio history.
fn eval_condition(cond: &CompiledTacticalCondition, ctx: &MarketContext<'_>) -> bool {
    match cond {
        CompiledTacticalCondition::PriceVsSma {
            ticker,
            ticker_id,
            lookback_days,
            op,
        } => {
            let Some(series) = ctx.total_return_series(*ticker_id, ticker) else {
                return true;
            };
            let Some(cur) = series
                .get(ctx.day_index)
                .copied()
                .filter(|p| p.is_finite() && *p > 0.0)
            else {
                return true;
            };
            let Some(sma) = sma_at(series, ctx.day_index, *lookback_days) else {
                return true;
            };
            compare(cur, *op, sma)
        }
        CompiledTacticalCondition::SmaCrossover {
            ticker,
            ticker_id,
            fast_lookback_days,
            slow_lookback_days,
            op,
        } => {
            let Some(series) = ctx.total_return_series(*ticker_id, ticker) else {
                return true;
            };
            let (Some(fast), Some(slow)) = (
                sma_at(series, ctx.day_index, *fast_lookback_days),
                sma_at(series, ctx.day_index, *slow_lookback_days),
            ) else {
                return true;
            };
            compare(fast, *op, slow)
        }
        CompiledTacticalCondition::RsiThreshold {
            ticker,
            ticker_id,
            lookback_days,
            op,
            threshold,
        } => {
            let Some(series) = ctx.total_return_series(*ticker_id, ticker) else {
                return true;
            };
            let Some(rsi) = rsi_at(series, ctx.day_index, *lookback_days) else {
                return true;
            };
            compare(rsi, *op, *threshold)
        }
        CompiledTacticalCondition::DrawdownThreshold {
            ticker,
            ticker_id,
            op,
            threshold_pct,
        } => {
            let Some(series) = ctx.total_return_series(*ticker_id, ticker) else {
                return true;
            };
            let Some(dd_pct) = drawdown_pct_at(series, ctx.day_index) else {
                return true;
            };
            compare(dd_pct, *op, *threshold_pct)
        }
        CompiledTacticalCondition::TickerLevel {
            ticker,
            ticker_id,
            op,
            threshold,
        } => {
            let Some(cur) = ctx.price_at_leaf(*ticker_id, ticker, ctx.day_index) else {
                return true;
            };
            compare(cur, *op, *threshold)
        }
    }
}

pub(super) fn evaluate_tactical_signal(
    combinator: TacticalCombinator,
    conditions: &[CompiledTacticalCondition],
    ctx: &MarketContext<'_>,
) -> bool {
    if conditions.is_empty() {
        return true;
    }
    match combinator {
        TacticalCombinator::All => conditions.iter().all(|c| eval_condition(c, ctx)),
        TacticalCombinator::Any => conditions.iter().any(|c| eval_condition(c, ctx)),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_tactical_rule(
    mut account: Account,
    mut plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    name: &str,
    combinator: TacticalCombinator,
    conditions: &[CompiledTacticalCondition],
    check_frequency: TrendRebalanceFreq,
    cash_ticker: Option<&str>,
    cash_ticker_id: Option<TickerId>,
) -> (Account, DayTradePlan) {
    if !should_check_trend(
        check_frequency,
        ctx.day_index,
        ctx.sim_day_offset(),
        ctx.dates,
    ) {
        return (account, plan);
    }

    let risk_on = evaluate_tactical_signal(combinator, conditions, ctx);
    let mult = if risk_on { 1.0 } else { 0.0 };

    let mut changed = false;
    let mut active_sum = 0.0;

    for holding in &mut account.holdings {
        let is_synthetic_parking = matches!(
            &holding.position,
            Position::Leaf { ticker, .. }
                if holding.base_target_weight == 0.0 && cash_ticker == Some(ticker.as_str())
        );
        if is_synthetic_parking {
            continue;
        }
        if (holding.exposure_scale - mult).abs() > WEIGHT_EPSILON {
            holding.exposure_scale = mult;
        }
        let next_weight = holding.base_target_weight * mult;
        if (next_weight - holding.active_target_weight).abs() > WEIGHT_EPSILON {
            holding.active_target_weight = next_weight;
            changed = true;
        }
        active_sum += holding.active_target_weight;
    }

    if route_unallocated_exposure(&mut account, ctx, active_sum, cash_ticker, cash_ticker_id) {
        changed = true;
    }

    if changed {
        plan.request_rebalance(RebalanceTrigger::Signal {
            strategy: name.to_string(),
        });
    }

    (account, plan)
}
