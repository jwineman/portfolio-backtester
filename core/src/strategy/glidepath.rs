//! Stateless date-based linear glidepath allocation strategy (`StrategyPhase::BaseAllocation`).
//!
//! Smoothly interpolates target weights between 2 and 6 strictly ascending date anchors and
//! holds boundary weights flat outside the anchor span.

use super::calendar::should_check_trend;
use super::risk::assign_residual_cash;
use super::{MarketContext, WEIGHT_EPSILON};
use crate::error::BacktestError;
use crate::models::TrendRebalanceFreq;
use crate::portfolio::{Account, DayTradePlan, RebalanceTrigger};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

pub const MIN_GLIDEPATH_ANCHORS: usize = 2;
pub const MAX_GLIDEPATH_ANCHORS: usize = 6;
pub const MIN_GLIDEPATH_SLEEVES: usize = 2;
pub const MAX_GLIDEPATH_SLEEVES: usize = 20;
const WEIGHT_SUM_TOLERANCE: f64 = 0.05;

/// Single date anchor for a [`super::Strategy::Glidepath`] transition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct GlidepathAnchor {
    pub date: String,
    pub weights: Vec<f64>,
}

/// Validates and normalizes `anchors` (2–6 strictly ascending `YYYY-MM-DD`, equal sleeve counts,
/// finite non-negative percentages summing to ~100%).
///
/// # Errors
/// Returns [`BacktestError::Validation`] on malformed dates, ordering, or weight sums.
pub(super) fn validate_glidepath_anchors(
    clean_name: &str,
    anchors: &[GlidepathAnchor],
) -> Result<Vec<GlidepathAnchor>, BacktestError> {
    if anchors.len() < MIN_GLIDEPATH_ANCHORS || anchors.len() > MAX_GLIDEPATH_ANCHORS {
        return Err(BacktestError::Validation(format!(
            "Strategy '{clean_name}': glidepath requires between {MIN_GLIDEPATH_ANCHORS} and {MAX_GLIDEPATH_ANCHORS} date anchors."
        )));
    }

    let sleeve_count = anchors[0].weights.len();
    if !(MIN_GLIDEPATH_SLEEVES..=MAX_GLIDEPATH_SLEEVES).contains(&sleeve_count) {
        return Err(BacktestError::Validation(format!(
            "Strategy '{clean_name}': each glidepath anchor must define between {MIN_GLIDEPATH_SLEEVES} and {MAX_GLIDEPATH_SLEEVES} sleeve weights."
        )));
    }

    let mut prev_date: Option<NaiveDate> = None;
    let mut normalized = Vec::with_capacity(anchors.len());

    for (idx, anchor) in anchors.iter().enumerate() {
        let trimmed = anchor.date.trim();
        let parsed = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").map_err(|_| {
            BacktestError::InvalidDate {
                field: "glidepath.anchors.date",
                value: trimmed.to_string(),
            }
        })?;
        if let Some(prev) = prev_date
            && parsed <= prev
        {
            return Err(BacktestError::Validation(format!(
                "Strategy '{clean_name}': glidepath anchor dates must be strictly ascending ({trimmed} is not after {prev})."
            )));
        }
        prev_date = Some(parsed);

        if anchor.weights.len() != sleeve_count {
            return Err(BacktestError::Validation(format!(
                "Strategy '{clean_name}': glidepath anchor #{} has {} weights, expected {sleeve_count}.",
                idx + 1,
                anchor.weights.len()
            )));
        }

        let mut sum = 0.0;
        for &w in &anchor.weights {
            if !w.is_finite() || w < 0.0 {
                return Err(BacktestError::Validation(format!(
                    "Strategy '{clean_name}': glidepath weights must be finite and non-negative."
                )));
            }
            sum += w;
        }
        if (sum - 100.0).abs() > WEIGHT_SUM_TOLERANCE {
            return Err(BacktestError::Validation(format!(
                "Strategy '{clean_name}': glidepath anchor #{}, weights sum to {sum:.2}% (must sum to 100%).",
                idx + 1
            )));
        }

        // Normalize tiny rounding drift so decimal weights sum strictly to 1.0 in simulation.
        let clean_weights: Vec<f64> = anchor.weights.iter().map(|&w| (w / sum) * 100.0).collect();
        normalized.push(GlidepathAnchor {
            date: parsed.format("%Y-%m-%d").to_string(),
            weights: clean_weights,
        });
    }

    Ok(normalized)
}

/// Converts validated percentage anchors into pre-parsed `(NaiveDate, Vec<f64>)` decimal anchors.
#[must_use]
pub(super) fn compile_glidepath_anchors(anchors: &[GlidepathAnchor]) -> Vec<(NaiveDate, Vec<f64>)> {
    anchors
        .iter()
        .filter_map(|anchor| {
            let dt = NaiveDate::parse_from_str(anchor.date.trim(), "%Y-%m-%d").ok()?;
            let sum: f64 = anchor.weights.iter().sum();
            if sum <= 0.0 {
                return None;
            }
            let dec = anchor.weights.iter().map(|&w| w / sum).collect();
            Some((dt, dec))
        })
        .collect()
}

/// Linearly interpolates decimal target weights across pre-sorted anchors for `today`,
/// clamping flat before the first anchor and after the last anchor.
#[must_use]
pub fn interpolate_glidepath_weights(
    today: NaiveDate,
    anchors: &[(NaiveDate, Vec<f64>)],
) -> Vec<f64> {
    let Some((first_dt, first_w)) = anchors.first() else {
        return Vec::new();
    };
    if today <= *first_dt || anchors.len() == 1 {
        return first_w.clone();
    }
    let Some((last_dt, last_w)) = anchors.last() else {
        return first_w.clone();
    };
    if today >= *last_dt {
        return last_w.clone();
    }

    for pair in anchors.windows(2) {
        let (a_dt, a_w) = &pair[0];
        let (b_dt, b_w) = &pair[1];
        if today >= *a_dt && today <= *b_dt {
            let span_days = (*b_dt - *a_dt).num_days().max(1) as f64;
            let elapsed_days = (today - *a_dt).num_days().max(0) as f64;
            let t = (elapsed_days / span_days).clamp(0.0, 1.0);
            return a_w
                .iter()
                .zip(b_w.iter())
                .map(|(&wa, &wb)| wa + (wb - wa) * t)
                .collect();
        }
    }

    last_w.clone()
}

pub(super) fn apply_glidepath(
    mut account: Account,
    mut plan: DayTradePlan,
    ctx: &MarketContext<'_>,
    name: &str,
    anchors: &[(NaiveDate, Vec<f64>)],
    check_frequency: TrendRebalanceFreq,
) -> (Account, DayTradePlan) {
    let is_first_day = ctx.day_index == ctx.sim_start_index;
    if !is_first_day
        && !should_check_trend(
            check_frequency,
            ctx.day_index,
            ctx.sim_day_offset(),
            ctx.dates,
        )
    {
        return (account, plan);
    }

    let Some(&today) = ctx.dates.get(ctx.day_index) else {
        return (account, plan);
    };
    let targets = interpolate_glidepath_weights(today, anchors);
    if targets.len() != account.holdings.len() {
        return (account, plan);
    }

    let mut changed = false;
    let mut gross_active = 0.0;
    for (holding, &target_w) in account.holdings.iter_mut().zip(targets.iter()) {
        if (holding.base_target_weight - target_w).abs() > WEIGHT_EPSILON {
            holding.base_target_weight = target_w;
            changed = true;
        }
        let next_active = target_w * holding.exposure_scale;
        if (holding.active_target_weight - next_active).abs() > WEIGHT_EPSILON {
            holding.active_target_weight = next_active;
            changed = true;
        }
        gross_active += holding.active_target_weight;
    }

    if assign_residual_cash(&mut account, gross_active) {
        changed = true;
    }

    if changed && !is_first_day {
        plan.request_rebalance(RebalanceTrigger::Signal {
            strategy: name.to_string(),
        });
    }
    (account, plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolates_linearly_and_clamps_outside_anchors() {
        let anchors = compile_glidepath_anchors(&[
            GlidepathAnchor {
                date: "2020-01-01".to_string(),
                weights: vec![90.0, 10.0],
            },
            GlidepathAnchor {
                date: "2021-01-01".to_string(),
                weights: vec![50.0, 50.0],
            },
            GlidepathAnchor {
                date: "2022-01-01".to_string(),
                weights: vec![30.0, 70.0],
            },
        ]);

        let before = NaiveDate::from_ymd_opt(2019, 6, 1).unwrap();
        assert!((interpolate_glidepath_weights(before, &anchors)[0] - 0.90).abs() < 1e-9);

        let mid_first = NaiveDate::from_ymd_opt(2020, 7, 2).unwrap();
        let w_mid = interpolate_glidepath_weights(mid_first, &anchors);
        assert!((w_mid[0] - 0.70).abs() < 0.01);
        assert!((w_mid[1] - 0.30).abs() < 0.01);

        let mid_second = NaiveDate::from_ymd_opt(2021, 7, 2).unwrap();
        let w_mid2 = interpolate_glidepath_weights(mid_second, &anchors);
        assert!((w_mid2[0] - 0.40).abs() < 0.01);

        let after = NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        assert!((interpolate_glidepath_weights(after, &anchors)[0] - 0.30).abs() < 1e-9);
    }

    #[test]
    fn validation_rejects_bad_order_mismatch_and_non_100_sum() {
        assert!(
            validate_glidepath_anchors(
                "GP",
                &[
                    GlidepathAnchor {
                        date: "2025-01-01".to_string(),
                        weights: vec![80.0, 20.0],
                    },
                    GlidepathAnchor {
                        date: "2020-01-01".to_string(),
                        weights: vec![40.0, 60.0],
                    },
                ]
            )
            .unwrap_err()
            .to_string()
            .contains("strictly ascending")
        );

        assert!(
            validate_glidepath_anchors(
                "GP",
                &[
                    GlidepathAnchor {
                        date: "2020-01-01".to_string(),
                        weights: vec![80.0, 10.0],
                    },
                    GlidepathAnchor {
                        date: "2025-01-01".to_string(),
                        weights: vec![40.0, 60.0],
                    },
                ]
            )
            .unwrap_err()
            .to_string()
            .contains("100%")
        );

        assert!(
            validate_glidepath_anchors(
                "GP",
                &[
                    GlidepathAnchor {
                        date: "2020-01-01".to_string(),
                        weights: vec![80.0, 20.0],
                    },
                    GlidepathAnchor {
                        date: "2025-01-01".to_string(),
                        weights: vec![40.0, 30.0, 30.0],
                    },
                ]
            )
            .unwrap_err()
            .to_string()
            .contains("expected 2")
        );
    }

    #[test]
    fn portfolio_validates_glidepath_exclusivity_and_slice_count() {
        use crate::portfolio::{AllocationTarget, Portfolio, PortfolioSlice};
        use crate::strategy::Strategy;

        let gp = Strategy::Glidepath {
            name: "GP".to_string(),
            anchors: vec![
                GlidepathAnchor {
                    date: "2020-01-01".to_string(),
                    weights: vec![80.0, 20.0],
                },
                GlidepathAnchor {
                    date: "2025-01-01".to_string(),
                    weights: vec![40.0, 60.0],
                },
            ],
            check_frequency: TrendRebalanceFreq::Monthly,
        };
        let rp = Strategy::RiskParity {
            name: "RP".to_string(),
            vol_lookback_days: 63,
            check_frequency: TrendRebalanceFreq::Monthly,
        };
        let two_slices = vec![
            PortfolioSlice {
                target: AllocationTarget::Ticker {
                    symbol: "SPY".to_string(),
                },
                weight: 60.0,
            },
            PortfolioSlice {
                target: AllocationTarget::Ticker {
                    symbol: "BND".to_string(),
                },
                weight: 40.0,
            },
        ];

        let valid = Portfolio {
            name: "TDF".to_string(),
            slices: two_slices.clone(),
            strategies: vec![gp.clone()],
        };
        assert!(valid.validate().is_ok());
        assert!(valid.has_telemetry_strategy());

        let conflict = Portfolio {
            name: "Conflict".to_string(),
            slices: two_slices.clone(),
            strategies: vec![gp.clone(), rp],
        };
        assert!(
            conflict
                .validate()
                .unwrap_err()
                .to_string()
                .contains("cannot combine Glidepath and Risk Parity")
        );

        let three_slices = {
            let mut s = two_slices;
            s.push(PortfolioSlice {
                target: AllocationTarget::Ticker {
                    symbol: "GLD".to_string(),
                },
                weight: 0.0,
            });
            s[0].weight = 50.0;
            s[1].weight = 30.0;
            s[2].weight = 20.0;
            s
        };
        let mismatch = Portfolio {
            name: "Mismatch".to_string(),
            slices: three_slices,
            strategies: vec![gp],
        };
        assert!(mismatch.validate().is_err());
    }
}
