//! Water-fill DCA cash-flow routing, drift-band rebalancing, and time-based rebalancing.

use super::calendar::{
    ActiveRebalanceSchedule, should_trigger_cadence_rebalance_naive,
    should_trigger_dca_with_offset, should_trigger_interval_rebalance_naive,
};
use super::{
    CashFlowDirection, CashflowRoutingMode, DRIFT_TIE_EPSILON, DcaFrequency, DrawdownDcaTier,
    MarketContext, WEIGHT_EPSILON,
};
use crate::portfolio::{
    Account, DOLLAR_EPSILON, DayTradePlan, REPORTABLE_DOLLAR_EPSILON, RebalanceTrigger,
    ZERO_DENOMINATOR_EPSILON,
};
use chrono::NaiveDate;

fn build_water_fill_items(
    slice_values: &[f64],
    active_weights: &[f64],
    active_sum: f64,
) -> Vec<(usize, f64, f64, f64)> {
    slice_values
        .iter()
        .zip(active_weights.iter())
        .enumerate()
        .filter_map(|(idx, (&val, &w))| {
            if w > ZERO_DENOMINATOR_EPSILON {
                let p = w / active_sum;
                let v = val.max(0.0);
                Some((idx, p, v, v / p))
            } else {
                None
            }
        })
        .collect()
}

/// Allocates a dollar cash flow across slices via exact closed-form water-filling.
pub(crate) fn water_fill_slice_deltas(
    slice_values: &[f64],
    active_weights: &[f64],
    deployable: f64,
) -> Vec<f64> {
    let n = slice_values.len();
    let mut deltas = vec![0.0; n];
    if n == 0 || !deployable.is_finite() || deployable.abs() <= DOLLAR_EPSILON {
        return deltas;
    }

    let active_sum: f64 = active_weights
        .iter()
        .copied()
        .filter(|w| *w > ZERO_DENOMINATOR_EPSILON)
        .sum();

    if deployable > 0.0 {
        if active_sum <= ZERO_DENOMINATOR_EPSILON {
            return deltas;
        }
        let mut items = build_water_fill_items(slice_values, active_weights, active_sum);
        if items.is_empty() {
            return deltas;
        }
        items.sort_by(|a, b| a.3.total_cmp(&b.3).then_with(|| a.0.cmp(&b.0)));

        let mut remaining = deployable;
        let mut cur_r = items[0].3;
        let mut cum_p = 0.0;
        let mut final_r = cur_r;

        for k in 0..items.len() {
            cum_p += items[k].1;
            if k + 1 < items.len() {
                let next_r = items[k + 1].3;
                let needed = (next_r - cur_r) * cum_p;
                if remaining >= needed {
                    remaining -= needed;
                    cur_r = next_r;
                    final_r = next_r;
                } else {
                    final_r = cur_r + remaining / cum_p;
                    break;
                }
            } else {
                final_r = cur_r + remaining / cum_p;
            }
        }

        for (idx, p, v, r) in items {
            if r < final_r {
                deltas[idx] = (final_r * p - v).max(0.0);
            }
        }
        return deltas;
    }

    let mut remaining = -deployable;
    for (idx, (&val, &w)) in slice_values.iter().zip(active_weights.iter()).enumerate() {
        if w <= ZERO_DENOMINATOR_EPSILON && val > DOLLAR_EPSILON && remaining > DOLLAR_EPSILON {
            let take = val.min(remaining);
            deltas[idx] = -take;
            remaining -= take;
        }
    }
    if remaining <= DOLLAR_EPSILON || active_sum <= ZERO_DENOMINATOR_EPSILON {
        return deltas;
    }

    let mut items = build_water_fill_items(slice_values, active_weights, active_sum);
    if items.is_empty() {
        return deltas;
    }
    items.sort_by(|a, b| b.3.total_cmp(&a.3).then_with(|| a.0.cmp(&b.0)));

    let mut cur_r = items[0].3;
    let mut cum_p = 0.0;
    let mut final_r = cur_r;

    for k in 0..items.len() {
        cum_p += items[k].1;
        let next_r = if k + 1 < items.len() {
            items[k + 1].3
        } else {
            0.0
        };
        let available = (cur_r - next_r) * cum_p;
        if remaining >= available {
            remaining -= available;
            cur_r = next_r;
            final_r = next_r;
        } else {
            final_r = (cur_r - remaining / cum_p).max(0.0);
            break;
        }
    }

    for (idx, p, v, r) in items {
        if r > final_r {
            deltas[idx] = -(v - final_r * p).max(0.0);
        }
    }
    deltas
}

fn route_cashflow_deltas(
    slice_values: &[f64],
    active_weights: &[f64],
    slice_labels: &[&str],
    deployable: f64,
    mode: Option<&CashflowRoutingMode>,
) -> Vec<f64> {
    let n = slice_values.len();
    let mut deltas = vec![0.0; n];
    if n == 0 || !deployable.is_finite() || deployable.abs() <= DOLLAR_EPSILON {
        return deltas;
    }

    match mode.unwrap_or(&CashflowRoutingMode::TowardTarget) {
        CashflowRoutingMode::TowardTarget => {
            water_fill_slice_deltas(slice_values, active_weights, deployable)
        }
        CashflowRoutingMode::CurrentWeights => {
            if deployable > 0.0 {
                let value_sum: f64 = slice_values.iter().map(|v| v.max(0.0)).sum();
                if value_sum > ZERO_DENOMINATOR_EPSILON {
                    for (i, v) in slice_values.iter().enumerate() {
                        deltas[i] = deployable * (v.max(0.0) / value_sum);
                    }
                    deltas
                } else {
                    water_fill_slice_deltas(slice_values, active_weights, deployable)
                }
            } else {
                let target_out = -deployable;
                let value_sum: f64 = slice_values.iter().map(|v| v.max(0.0)).sum();
                if value_sum <= ZERO_DENOMINATOR_EPSILON {
                    return deltas;
                }
                for (i, v) in slice_values.iter().enumerate() {
                    let take = (target_out * (v.max(0.0) / value_sum)).min(v.max(0.0));
                    deltas[i] = -take;
                }
                deltas
            }
        }
        CashflowRoutingMode::Asset { ticker } => {
            let match_idx = slice_labels
                .iter()
                .position(|lbl| lbl.eq_ignore_ascii_case(ticker));
            let Some(idx) = match_idx else {
                return water_fill_slice_deltas(slice_values, active_weights, deployable);
            };
            if deployable > 0.0 {
                deltas[idx] = deployable;
                deltas
            } else {
                let want = -deployable;
                let avail = slice_values[idx].max(0.0);
                let taken = want.min(avail);
                deltas[idx] = -taken;
                let leftover = want - taken;
                if leftover > DOLLAR_EPSILON {
                    let mut rem_vals = slice_values.to_vec();
                    rem_vals[idx] = 0.0;
                    let mut rem_weights = active_weights.to_vec();
                    rem_weights[idx] = 0.0;
                    let extra = water_fill_slice_deltas(&rem_vals, &rem_weights, -leftover);
                    for i in 0..n {
                        deltas[i] += extra[i];
                    }
                }
                deltas
            }
        }
        CashflowRoutingMode::PriorityTopDown => {
            route_priority_deltas(slice_values, active_weights, deployable, false)
        }
        CashflowRoutingMode::PriorityBottomUp => {
            route_priority_deltas(slice_values, active_weights, deployable, true)
        }
    }
}

fn route_priority_deltas(
    slice_values: &[f64],
    active_weights: &[f64],
    deployable: f64,
    reverse: bool,
) -> Vec<f64> {
    let n = slice_values.len();
    let mut deltas = vec![0.0; n];
    let order: Vec<usize> = if reverse {
        (0..n).rev().collect()
    } else {
        (0..n).collect()
    };

    if deployable > 0.0 {
        let target_idx = order
            .iter()
            .copied()
            .find(|&i| active_weights[i] > ZERO_DENOMINATOR_EPSILON)
            .unwrap_or(order[0]);
        deltas[target_idx] = deployable;
    } else {
        let mut remaining = -deployable;
        for idx in order {
            if remaining <= DOLLAR_EPSILON {
                break;
            }
            let avail = slice_values[idx].max(0.0);
            if avail > DOLLAR_EPSILON {
                let take = avail.min(remaining);
                deltas[idx] = -take;
                remaining -= take;
            }
        }
    }
    deltas
}

fn execute_cashflow(
    mut account: Account,
    mut plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    direction: CashFlowDirection,
    amount: f64,
) -> (Account, DayTradePlan) {
    let current_val = ctx.portfolio_value(&account).max(0.0);
    let signed_flow = match direction {
        CashFlowDirection::Contribute => amount,
        CashFlowDirection::Withdraw => -amount.min(current_val),
    };

    if signed_flow.abs() <= DOLLAR_EPSILON {
        return (account, plan);
    }

    account.cash += signed_flow;
    plan.cash_flow += signed_flow;

    let post_flow_total = (current_val + signed_flow).max(0.0);
    let target_cash = post_flow_total * account.cash_target_weight;
    let existing_deltas = plan.slice_adjustments();
    let queued_deployed: f64 = existing_deltas.iter().sum();
    let deployable = (account.cash - queued_deployed) - target_cash;

    if deployable.abs() > DOLLAR_EPSILON {
        let slice_values: Vec<f64> = account
            .holdings
            .iter()
            .enumerate()
            .map(|(i, h)| {
                (ctx.holding_value(h) + existing_deltas.get(i).copied().unwrap_or(0.0)).max(0.0)
            })
            .collect();
        let active_weights: Vec<f64> = account
            .holdings
            .iter()
            .map(|h| h.active_target_weight.max(0.0))
            .collect();
        let slice_labels: Vec<&str> = account.holdings.iter().map(|h| h.label()).collect();
        let deltas = route_cashflow_deltas(
            &slice_values,
            &active_weights,
            &slice_labels,
            deployable,
            account.policies.cashflow_routing.as_ref(),
        );
        plan.request_slice_adjustments(account.holdings.len(), deltas);
    }

    (account, plan)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_dca(
    account: Account,
    plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    direction: CashFlowDirection,
    amount: f64,
    frequency: DcaFrequency,
    end_date: Option<NaiveDate>,
    annual_growth_pct: f64,
    inflation_indexed: bool,
) -> (Account, DayTradePlan) {
    let sim_offset = ctx.sim_day_offset();
    if let (Some(end), Some(&today)) = (end_date, ctx.dates.get(ctx.day_index))
        && today > end
    {
        return (account, plan);
    }
    if !should_trigger_dca_with_offset(frequency, ctx.day_index, sim_offset, ctx.dates) {
        return (account, plan);
    }

    let mut scaled_amount = amount;
    if annual_growth_pct.abs() >= 1e-12
        && let (Some(&today), Some(&start)) = (
            ctx.dates.get(ctx.day_index),
            ctx.dates.get(ctx.sim_start_index),
        )
    {
        let elapsed_days = (today - start).num_days().max(0) as f64;
        let years = elapsed_days / 365.25;
        scaled_amount *= (1.0 + annual_growth_pct / 100.0).powf(years);
    }
    if inflation_indexed {
        scaled_amount *= ctx.cpi_multiplier_at(ctx.day_index);
    }

    if !scaled_amount.is_finite() || scaled_amount <= DOLLAR_EPSILON {
        return (account, plan);
    }

    execute_cashflow(account, plan, ctx, direction, scaled_amount)
}

/// Returns the contribution multiplier for the highest matched ascending drawdown tier,
/// defaulting to `1.0x` below the first tier.
pub(super) fn matched_dca_multiplier(tiers: &[DrawdownDcaTier], twr_drawdown_pct: f64) -> f64 {
    let mut mult = 1.0;
    for tier in tiers {
        if twr_drawdown_pct + 1e-12 >= tier.drawdown_pct {
            mult = tier.multiplier;
        } else {
            break;
        }
    }
    mult
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_dynamic_dca(
    account: Account,
    plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    amount: f64,
    frequency: DcaFrequency,
    tiers: &[DrawdownDcaTier],
    end_date: Option<NaiveDate>,
    inflation_indexed: bool,
) -> (Account, DayTradePlan) {
    let sim_offset = ctx.sim_day_offset();
    if let (Some(end), Some(&today)) = (end_date, ctx.dates.get(ctx.day_index))
        && today > end
    {
        return (account, plan);
    }
    if !should_trigger_dca_with_offset(frequency, ctx.day_index, sim_offset, ctx.dates) {
        return (account, plan);
    }

    let mut scaled_amount = amount * matched_dca_multiplier(tiers, ctx.twr_drawdown_pct);
    if inflation_indexed {
        scaled_amount *= ctx.cpi_multiplier_at(ctx.day_index);
    }

    if !scaled_amount.is_finite() || scaled_amount <= DOLLAR_EPSILON {
        return (account, plan);
    }

    execute_cashflow(
        account,
        plan,
        ctx,
        CashFlowDirection::Contribute,
        scaled_amount,
    )
}

pub(super) fn apply_one_time_cashflow(
    account: Account,
    plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    direction: CashFlowDirection,
    amount: f64,
    target_date: NaiveDate,
) -> (Account, DayTradePlan) {
    let Some(&today) = ctx.dates.get(ctx.day_index) else {
        return (account, plan);
    };
    if today < target_date {
        return (account, plan);
    }
    let fired_already = ctx.sim_day_offset() > 0
        && ctx
            .dates
            .get(ctx.day_index.saturating_sub(1))
            .is_some_and(|&prev| prev >= target_date);
    if fired_already {
        return (account, plan);
    }
    execute_cashflow(account, plan, ctx, direction, amount)
}

fn worst_slice_drift(
    portfolio: &Account,
    plan: &DayTradePlan,
    ctx: &MarketContext<'_>,
) -> Option<(String, f64)> {
    let total_value = ctx.portfolio_value(portfolio);
    if total_value <= DOLLAR_EPSILON {
        return None;
    }

    let pending_deltas = plan.slice_adjustments();
    let deployed_sum: f64 = pending_deltas.iter().sum();

    let mut max_abs_drift = -1.0;
    let mut worst_signed_drift = 0.0;
    let mut worst_label = portfolio.name.clone();

    for (i, holding) in portfolio.holdings.iter().enumerate() {
        let child_val =
            (ctx.holding_value(holding) + pending_deltas.get(i).copied().unwrap_or(0.0)).max(0.0);
        let current_w = child_val / total_value;
        let drift = current_w - holding.active_target_weight;
        let abs_d = drift.abs();
        if abs_d > max_abs_drift + DRIFT_TIE_EPSILON
            || ((abs_d - max_abs_drift).abs() <= DRIFT_TIE_EPSILON && drift > 0.0)
        {
            max_abs_drift = abs_d;
            worst_signed_drift = drift;
            worst_label = holding.label().to_string();
        }
    }

    let effective_cash = portfolio.cash - deployed_sum;
    if portfolio.cash_target_weight.abs() > WEIGHT_EPSILON
        || effective_cash.abs() > REPORTABLE_DOLLAR_EPSILON
    {
        let cash_w = effective_cash / total_value;
        let drift = cash_w - portfolio.cash_target_weight;
        let abs_d = drift.abs();
        if abs_d > max_abs_drift + DRIFT_TIE_EPSILON {
            worst_signed_drift = drift;
            worst_label = "CASH".to_string();
        }
    }

    Some((worst_label, worst_signed_drift))
}

pub(super) fn apply_drift_band_rebalance(
    account: Account,
    mut plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    threshold_pct: f64,
) -> (Account, DayTradePlan) {
    if ctx.sim_day_offset() == 0 {
        return (account, plan);
    }
    let band = threshold_pct / 100.0;
    if let Some((worst_label, signed_drift)) = worst_slice_drift(&account, &plan, ctx)
        && signed_drift.abs() >= band - WEIGHT_EPSILON
    {
        plan.request_rebalance(RebalanceTrigger::DriftBand {
            ticker: worst_label,
            drift_pct: signed_drift * 100.0,
        });
    }
    (account, plan)
}

pub(super) fn apply_time_based_rebalance(
    account: Account,
    mut plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    name: &str,
    schedule: ActiveRebalanceSchedule,
) -> (Account, DayTradePlan) {
    if ctx.sim_day_offset() == 0 {
        return (account, plan);
    }
    let triggered = match schedule {
        ActiveRebalanceSchedule::Calendar { cadence } => {
            should_trigger_cadence_rebalance_naive(cadence, ctx.day_index, ctx.dates)
        }
        ActiveRebalanceSchedule::Interval {
            anchor,
            interval_days,
        } => {
            should_trigger_interval_rebalance_naive(anchor, interval_days, ctx.day_index, ctx.dates)
        }
    };

    if !triggered {
        return (account, plan);
    }
    let drift_pct = worst_slice_drift(&account, &plan, ctx).map_or(0.0, |(_, d)| d * 100.0);
    plan.request_rebalance(RebalanceTrigger::Calendar {
        strategy: name.to_string(),
        drift_pct,
    });
    (account, plan)
}
