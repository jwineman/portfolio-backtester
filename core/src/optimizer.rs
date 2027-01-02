//! Pure, deterministic constrained portfolio optimizer built directly on `backtester-core`'s
//! exact daily simulation loop.
//!
//! Evaluates long-only allocations across a portfolio's top-level sleeves (nested sub-portfolios
//! remain atomic) using seeded Dirichlet sampling plus local coordinate-ascent polish, then
//! verifies every reported optimal point through the full backtest entrypoint.

use crate::backtest::{self, PreparedSimulation, RISK_FREE_RATE_TICKER, RiskFreeSchedule};
use crate::catalog::AssetCatalog;
use crate::error::BacktestError;
use crate::market_data::MarketData;
use crate::models::{BacktestRequest, PerformanceMetrics};
use crate::portfolio::{AllocationTarget, Portfolio, PortfolioSlice};
use crate::strategy::{RebalanceCadence, RebalanceSchedule, Strategy};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

pub const DEFAULT_OPTIMIZER_SAMPLES: usize = 1_500;
pub const MIN_OPTIMIZER_SAMPLES: usize = 100;
pub const MAX_OPTIMIZER_SAMPLES: usize = 5_000;
pub const DEFAULT_OPTIMIZER_SEED: u64 = 20_260_101;
const WEIGHT_SUM_TARGET: f64 = 100.0;
const EPS: f64 = 1e-6;
const MAX_POLISH_EVALS_PER_OBJECTIVE: usize = 600;

/// Long-only percentage bounds for a single top-level sleeve.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WeightBound {
    pub min_pct: f64,
    pub max_pct: f64,
}

fn default_sample_count() -> usize {
    DEFAULT_OPTIMIZER_SAMPLES
}

fn default_seed() -> u64 {
    DEFAULT_OPTIMIZER_SEED
}

fn default_step_pct() -> f64 {
    1.0
}

fn default_true() -> bool {
    true
}

/// Request payload for the pure Portfolio Optimizer.
#[derive(Debug, Clone, Deserialize)]
pub struct OptimizeRequest {
    pub base_request: BacktestRequest,
    #[serde(default)]
    pub bounds: Vec<WeightBound>,
    #[serde(default = "default_sample_count")]
    pub sample_count: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default = "default_step_pct")]
    pub step_pct: f64,
    #[serde(default = "default_true")]
    pub include_overlays: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizeSleeveInfo {
    pub index: usize,
    pub label: String,
    pub kind: String,
    pub current_weight_pct: f64,
    pub min_pct: f64,
    pub max_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizePoint {
    pub weights_pct: Vec<f64>,
    pub cagr: f64,
    pub volatility: f64,
    pub max_drawdown: f64,
    pub sharpe: f64,
    pub calmar: f64,
    pub sharpe_calmar: f64,
    pub final_value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizeOptima {
    pub max_sharpe: OptimizePoint,
    pub min_vol: OptimizePoint,
    pub max_calmar: OptimizePoint,
    pub max_sharpe_calmar: OptimizePoint,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizeResponse {
    pub sleeves: Vec<OptimizeSleeveInfo>,
    pub start_date: String,
    pub end_date: String,
    pub trading_days: usize,
    pub years: f64,
    pub risk_free_rate_pct: f64,
    pub has_risk_parity_overlay: bool,
    pub effective_overlays_included: bool,
    pub rebalance_label: String,
    pub current: OptimizePoint,
    pub optima: OptimizeOptima,
    pub samples: Vec<OptimizePoint>,
    pub vol_frontier: Vec<OptimizePoint>,
    pub dd_frontier: Vec<OptimizePoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Objective {
    MaxSharpe,
    MinVol,
    MaxCalmar,
    MaxSharpeCalmar,
}

impl Objective {
    fn score(self, pt: &OptimizePoint) -> f64 {
        match self {
            Self::MaxSharpe => pt.sharpe,
            Self::MinVol => -pt.volatility,
            Self::MaxCalmar => pt.calmar,
            Self::MaxSharpeCalmar => pt.sharpe_calmar,
        }
    }
}

/// Computes the composite `Sharpe × Calmar` score matching `strategyGridSearch.ts`.
#[must_use]
pub fn sharpe_calmar_score(sharpe: f64, calmar: f64) -> f64 {
    if sharpe.is_finite() && calmar.is_finite() {
        if sharpe > 0.0 && calmar > 0.0 {
            sharpe * calmar
        } else {
            sharpe * calmar.max(0.0)
        }
    } else {
        0.0
    }
}

fn point_from_metrics(weights_pct: Vec<f64>, m: &PerformanceMetrics) -> OptimizePoint {
    let sharpe = if m.sharpe_ratio.is_finite() {
        m.sharpe_ratio
    } else {
        0.0
    };
    let calmar = if m.calmar_ratio.is_finite() {
        m.calmar_ratio
    } else {
        0.0
    };
    OptimizePoint {
        weights_pct,
        cagr: if m.cagr.is_finite() { m.cagr } else { 0.0 },
        volatility: if m.annualized_volatility.is_finite() {
            m.annualized_volatility
        } else {
            0.0
        },
        max_drawdown: if m.max_drawdown.is_finite() {
            m.max_drawdown
        } else {
            0.0
        },
        sharpe,
        calmar,
        sharpe_calmar: sharpe_calmar_score(sharpe, calmar),
        final_value: if m.final_value.is_finite() {
            m.final_value
        } else {
            0.0
        },
    }
}

/// Deterministic `SplitMix64` PRNG (zero external dependencies, WASM-friendly).
struct Rng(u64);

impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64_open(&mut self) -> f64 {
        // Strictly in (0, 1) so `-ln(u)` is always finite and positive.
        let bits = (self.next_u64() >> 11) + 1;
        (bits as f64) / ((1u64 << 53) as f64 + 1.0)
    }

    fn next_exp1(&mut self) -> f64 {
        -self.next_f64_open().ln()
    }
}

fn validate_bounds(n: usize, raw: &[WeightBound]) -> Result<Vec<WeightBound>, BacktestError> {
    if n < 2 {
        return Err(BacktestError::Validation(
            "Portfolio optimizer requires at least 2 top-level sleeves.".to_string(),
        ));
    }
    let bounds = if raw.is_empty() {
        vec![
            WeightBound {
                min_pct: 0.0,
                max_pct: WEIGHT_SUM_TARGET,
            };
            n
        ]
    } else if raw.len() == n {
        raw.to_vec()
    } else {
        return Err(BacktestError::Validation(format!(
            "Expected {n} sleeve bounds, got {}.",
            raw.len()
        )));
    };

    let mut min_sum = 0.0;
    let mut max_sum = 0.0;
    for (idx, b) in bounds.iter().enumerate() {
        if !b.min_pct.is_finite() || !b.max_pct.is_finite() {
            return Err(BacktestError::Validation(format!(
                "Sleeve {} bounds must be finite numbers.",
                idx + 1
            )));
        }
        if b.min_pct < 0.0 || b.max_pct > WEIGHT_SUM_TARGET || b.min_pct > b.max_pct {
            return Err(BacktestError::Validation(format!(
                "Sleeve {} bounds must satisfy 0% <= min <= max <= 100%.",
                idx + 1
            )));
        }
        min_sum += b.min_pct;
        max_sum += b.max_pct;
    }

    if min_sum > WEIGHT_SUM_TARGET + EPS {
        return Err(BacktestError::Validation(format!(
            "Minimum weights sum to {min_sum:.1}%, which exceeds 100%."
        )));
    }
    if max_sum < WEIGHT_SUM_TARGET - EPS {
        return Err(BacktestError::Validation(format!(
            "Maximum weights sum to {max_sum:.1}%, which is less than 100%."
        )));
    }
    Ok(bounds)
}

/// Projects any weight vector onto the bounded simplex `{min <= w <= max, sum(w) == 100}`.
fn project_bounded(weights: &mut [f64], bounds: &[WeightBound]) {
    let n = weights.len();
    for i in 0..n {
        weights[i] = weights[i].clamp(bounds[i].min_pct, bounds[i].max_pct);
    }

    for _ in 0..n * 2 {
        let sum: f64 = weights.iter().sum();
        let diff = WEIGHT_SUM_TARGET - sum;
        if diff.abs() <= 1e-9 {
            break;
        }
        if diff > 0.0 {
            let cap_total: f64 = weights
                .iter()
                .zip(bounds)
                .map(|(&w, b)| (b.max_pct - w).max(0.0))
                .sum();
            if cap_total <= 1e-12 {
                break;
            }
            for i in 0..n {
                let headroom = (bounds[i].max_pct - weights[i]).max(0.0);
                if headroom > 0.0 {
                    weights[i] += diff * (headroom / cap_total);
                    weights[i] = weights[i].min(bounds[i].max_pct);
                }
            }
        } else {
            let drop_total: f64 = weights
                .iter()
                .zip(bounds)
                .map(|(&w, b)| (w - b.min_pct).max(0.0))
                .sum();
            if drop_total <= 1e-12 {
                break;
            }
            for i in 0..n {
                let slack = (weights[i] - bounds[i].min_pct).max(0.0);
                if slack > 0.0 {
                    weights[i] += diff * (slack / drop_total);
                    weights[i] = weights[i].max(bounds[i].min_pct);
                }
            }
        }
    }
}

/// Samples a feasible long-only weight vector inside `[min_i, max_i]` summing to `100%`.
fn sample_bounded_dirichlet(rng: &mut Rng, bounds: &[WeightBound]) -> Vec<f64> {
    let n = bounds.len();
    let min_sum: f64 = bounds.iter().map(|b| b.min_pct).sum();
    let slack = (WEIGHT_SUM_TARGET - min_sum).max(0.0);
    if slack <= 1e-9 {
        return bounds.iter().map(|b| b.min_pct).collect();
    }

    let mut exps: Vec<f64> = (0..n).map(|_| rng.next_exp1()).collect();
    let exp_sum: f64 = exps.iter().sum();
    let mut weights: Vec<f64> = bounds
        .iter()
        .zip(exps.iter_mut())
        .map(|(b, e)| b.min_pct + (*e / exp_sum) * slack)
        .collect();
    project_bounded(&mut weights, bounds);
    weights
}

/// Deterministic corner + midpoint seed points so boundary allocations are always represented.
fn seed_anchor_weights(bounds: &[WeightBound]) -> Vec<Vec<f64>> {
    let n = bounds.len();
    let mut out = Vec::with_capacity(n + 1);
    let mut equal = vec![WEIGHT_SUM_TARGET / (n as f64); n];
    project_bounded(&mut equal, bounds);
    out.push(equal);

    for i in 0..n {
        let mut corner: Vec<f64> = bounds.iter().map(|b| b.min_pct).collect();
        corner[i] = bounds[i].max_pct;
        project_bounded(&mut corner, bounds);
        out.push(corner);
    }
    out
}

/// Rounds weights to `step_pct` while strictly preserving `min <= w <= max` and `sum == 100.0`.
#[must_use]
pub fn round_weights_bounded(weights: &[f64], bounds: &[WeightBound], step_pct: f64) -> Vec<f64> {
    let n = weights.len();
    if step_pct <= 0.0 || !step_pct.is_finite() {
        let mut exact = weights.to_vec();
        project_bounded(&mut exact, bounds);
        return exact;
    }

    let total_units = (WEIGHT_SUM_TARGET / step_pct).round() as i64;
    if (total_units as f64 * step_pct - WEIGHT_SUM_TARGET).abs() > 1e-6 || total_units <= 0 {
        let mut exact = weights.to_vec();
        project_bounded(&mut exact, bounds);
        return exact;
    }

    let min_units: Vec<i64> = bounds
        .iter()
        .map(|b| (b.min_pct / step_pct - 1e-9).ceil() as i64)
        .collect();
    let max_units: Vec<i64> = bounds
        .iter()
        .map(|b| (b.max_pct / step_pct + 1e-9).floor() as i64)
        .collect();

    let min_u_sum: i64 = min_units.iter().sum();
    let max_u_sum: i64 = max_units.iter().sum();
    if min_u_sum > total_units || max_u_sum < total_units {
        // Bounds are finer than `step_pct`; keep exact projected weights rather than violating bounds.
        let mut exact = weights.to_vec();
        project_bounded(&mut exact, bounds);
        return exact;
    }

    let mut units = Vec::with_capacity(n);
    let mut remainders = Vec::with_capacity(n);
    for i in 0..n {
        let raw = weights[i] / step_pct;
        let floored = (raw.floor() as i64).clamp(min_units[i], max_units[i]);
        units.push(floored);
        remainders.push((i, raw - floored as f64));
    }

    let mut diff = total_units - units.iter().sum::<i64>();
    if diff > 0 {
        remainders.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(Ordering::Equal));
        while diff > 0 {
            let mut moved = false;
            for &(idx, _) in &remainders {
                if units[idx] < max_units[idx] {
                    units[idx] += 1;
                    diff -= 1;
                    moved = true;
                    if diff == 0 {
                        break;
                    }
                }
            }
            if !moved {
                break;
            }
        }
    } else if diff < 0 {
        remainders.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal));
        while diff < 0 {
            let mut moved = false;
            for &(idx, _) in &remainders {
                if units[idx] > min_units[idx] {
                    units[idx] -= 1;
                    diff += 1;
                    moved = true;
                    if diff == 0 {
                        break;
                    }
                }
            }
            if !moved {
                break;
            }
        }
    }

    units
        .into_iter()
        .map(|u| ((u as f64) * step_pct * 10_000.0).round() / 10_000.0)
        .collect()
}

fn portfolio_with_weights(template: &Portfolio, weights_pct: &[f64]) -> Portfolio {
    let slices = template
        .slices
        .iter()
        .zip(weights_pct.iter())
        .map(|(slice, &w)| PortfolioSlice {
            target: slice.target.clone(),
            weight: w,
        })
        .collect();
    Portfolio {
        name: template.name.clone(),
        slices,
        strategies: template.strategies.clone(),
    }
}

fn strip_to_rebalance_only(spec: &Portfolio) -> (Portfolio, String) {
    let rebal_only: Vec<Strategy> = spec
        .strategies
        .iter()
        .filter(|s| {
            matches!(
                s,
                Strategy::DriftBandRebalance { .. } | Strategy::TimeBasedRebalance { .. }
            )
        })
        .cloned()
        .collect();
    if let Some(first) = rebal_only.first() {
        return (
            Portfolio {
                name: spec.name.clone(),
                slices: spec.slices.clone(),
                strategies: rebal_only.clone(),
            },
            first.name().to_string(),
        );
    }
    let default_monthly = Strategy::TimeBasedRebalance {
        name: "Monthly Rebalance".to_string(),
        schedule: RebalanceSchedule::Calendar {
            cadence: RebalanceCadence::Monthly,
        },
    };
    (
        Portfolio {
            name: spec.name.clone(),
            slices: spec.slices.clone(),
            strategies: vec![default_monthly],
        },
        "Monthly Rebalance".to_string(),
    )
}

fn active_rebalance_label(spec: &Portfolio) -> String {
    spec.strategies
        .iter()
        .find(|s| {
            matches!(
                s,
                Strategy::DriftBandRebalance { .. } | Strategy::TimeBasedRebalance { .. }
            )
        })
        .map(|s| s.name().to_string())
        .unwrap_or_else(|| "Buy & Hold (active rules)".to_string())
}

fn sleeve_info(slices: &[PortfolioSlice], bounds: &[WeightBound]) -> Vec<OptimizeSleeveInfo> {
    let total_w: f64 = slices.iter().map(|s| s.weight).sum();
    slices
        .iter()
        .enumerate()
        .zip(bounds.iter())
        .map(|((index, slice), b)| {
            let (label, kind) = match &slice.target {
                AllocationTarget::Ticker { symbol } => (symbol.clone(), "ticker".to_string()),
                AllocationTarget::Portfolio { portfolio } => {
                    (portfolio.name.clone(), "portfolio".to_string())
                }
            };
            let current_weight_pct = if total_w > 0.0 {
                (slice.weight / total_w) * WEIGHT_SUM_TARGET
            } else {
                0.0
            };
            OptimizeSleeveInfo {
                index,
                label,
                kind,
                current_weight_pct,
                min_pct: b.min_pct,
                max_pct: b.max_pct,
            }
        })
        .collect()
}

fn compute_upper_frontier<F>(points: &[OptimizePoint], risk_fn: F) -> Vec<OptimizePoint>
where
    F: Fn(&OptimizePoint) -> f64,
{
    let mut sorted: Vec<&OptimizePoint> = points.iter().collect();
    sorted.sort_by(|a, b| {
        let ra = risk_fn(a);
        let rb = risk_fn(b);
        ra.partial_cmp(&rb)
            .unwrap_or(Ordering::Equal)
            .then_with(|| b.cagr.partial_cmp(&a.cagr).unwrap_or(Ordering::Equal))
    });

    let mut frontier = Vec::new();
    let mut best_cagr = f64::NEG_INFINITY;
    for pt in sorted {
        if pt.cagr > best_cagr + 1e-6 {
            best_cagr = pt.cagr;
            frontier.push(pt.clone());
        }
    }
    frontier
}

fn polish_candidate(
    start: OptimizePoint,
    objective: Objective,
    template: &Portfolio,
    prepared: &PreparedSimulation,
    bounds: &[WeightBound],
    min_step_pct: f64,
) -> OptimizePoint {
    let n = bounds.len();
    let mut best = start;
    let mut best_score = objective.score(&best);
    let mut evals = 0usize;
    let deltas = [5.0_f64, 2.0, 1.0, 0.5];

    for &delta in &deltas {
        if min_step_pct > 0.0 && delta + 1e-9 < min_step_pct {
            continue;
        }
        let mut improved = true;
        while improved && evals < MAX_POLISH_EVALS_PER_OBJECTIVE {
            improved = false;
            for i in 0..n {
                if evals >= MAX_POLISH_EVALS_PER_OBJECTIVE {
                    break;
                }
                if best.weights_pct[i] + delta > bounds[i].max_pct + 1e-9 {
                    continue;
                }
                for j in 0..n {
                    if i == j || evals >= MAX_POLISH_EVALS_PER_OBJECTIVE {
                        continue;
                    }
                    if best.weights_pct[j] - delta < bounds[j].min_pct - 1e-9 {
                        continue;
                    }
                    let mut cand_w = best.weights_pct.clone();
                    cand_w[i] = (cand_w[i] + delta).min(bounds[i].max_pct);
                    cand_w[j] = (cand_w[j] - delta).max(bounds[j].min_pct);
                    project_bounded(&mut cand_w, bounds);
                    let cand_spec = portfolio_with_weights(template, &cand_w);
                    evals += 1;
                    let Ok(metrics) = prepared.evaluate_twr_metrics(&cand_spec) else {
                        continue;
                    };
                    let cand_pt = point_from_metrics(cand_w, &metrics);
                    let cand_score = objective.score(&cand_pt);
                    if cand_score > best_score + 1e-9 {
                        best = cand_pt;
                        best_score = cand_score;
                        improved = true;
                    }
                }
            }
        }
    }
    best
}

fn verify_exact_point(
    base_request: &BacktestRequest,
    template: &Portfolio,
    weights_pct: Vec<f64>,
    rf_schedule: RiskFreeSchedule<'_>,
    market_data: &MarketData,
    catalog: &AssetCatalog,
    cpi_points: Option<&[(String, f64)]>,
) -> Result<OptimizePoint, BacktestError> {
    let spec = portfolio_with_weights(template, &weights_pct);
    let mut run_req = base_request.clone();
    run_req.portfolio = spec.clone();
    run_req.include_benchmarks = false;
    run_req.align_to_benchmarks = false;
    let resp = backtest::run_portfolio_backtest_with_catalog_and_cpi(
        &run_req,
        spec,
        rf_schedule,
        market_data,
        catalog,
        cpi_points,
    )?;
    Ok(point_from_metrics(weights_pct, &resp.portfolio.metrics))
}

/// Runs the deterministic constrained Portfolio Optimizer against loaded [`MarketData`].
///
/// # Errors
/// Returns [`BacktestError`] if bounds, portfolio slices, or market data are invalid.
pub fn run_portfolio_optimizer(
    req: &OptimizeRequest,
    market_data: &MarketData,
    catalog: &AssetCatalog,
    cpi_points: Option<&[(String, f64)]>,
) -> Result<OptimizeResponse, BacktestError> {
    let validated_full = backtest::validate_portfolio_request(&req.base_request)?;
    let n = validated_full.slices.len();
    let bounds = validate_bounds(n, &req.bounds)?;
    let has_risk_parity_overlay = validated_full
        .strategies
        .iter()
        .any(|s| matches!(s, Strategy::RiskParity { .. } | Strategy::Glidepath { .. }));

    let (template, effective_overlays_included, rebalance_label) = if req.include_overlays {
        let label = active_rebalance_label(&validated_full);
        (validated_full.clone(), true, label)
    } else {
        let (bare, label) = strip_to_rebalance_only(&validated_full);
        (bare, false, label)
    };

    let sample_count = req
        .sample_count
        .clamp(MIN_OPTIMIZER_SAMPLES, MAX_OPTIMIZER_SAMPLES);
    let step_pct = if req.step_pct.is_finite() && req.step_pct > 0.0 {
        req.step_pct
    } else {
        0.0
    };

    let rf_schedule = RiskFreeSchedule::from_rate(
        req.base_request.risk_free_rate,
        market_data.bars(RISK_FREE_RATE_TICKER),
    );
    let prepared = PreparedSimulation::build(
        &req.base_request,
        &template,
        &rf_schedule,
        market_data,
        cpi_points,
    )?;

    let sleeves = sleeve_info(&validated_full.slices, &bounds);
    let current_weights: Vec<f64> = sleeves.iter().map(|s| s.current_weight_pct).collect();

    let mut samples = Vec::with_capacity(sample_count + n + 1);
    for anchor in seed_anchor_weights(&bounds) {
        let spec = portfolio_with_weights(&template, &anchor);
        if let Ok(metrics) = prepared.evaluate_twr_metrics(&spec) {
            samples.push(point_from_metrics(anchor, &metrics));
        }
    }

    let mut rng = Rng(req.seed);
    for _ in 0..sample_count {
        let w = sample_bounded_dirichlet(&mut rng, &bounds);
        let spec = portfolio_with_weights(&template, &w);
        if let Ok(metrics) = prepared.evaluate_twr_metrics(&spec) {
            samples.push(point_from_metrics(w, &metrics));
        }
    }

    if samples.is_empty() {
        return Err(BacktestError::InsufficientData(
            "No feasible portfolio variations could be evaluated.".to_string(),
        ));
    }

    let best_sample = |obj: Objective| -> OptimizePoint {
        samples
            .iter()
            .max_by(|a, b| {
                obj.score(a)
                    .partial_cmp(&obj.score(b))
                    .unwrap_or(Ordering::Equal)
            })
            .cloned()
            .expect("samples verified non-empty")
    };

    let polish_and_verify = |obj: Objective| -> Result<OptimizePoint, BacktestError> {
        let polished = polish_candidate(
            best_sample(obj),
            obj,
            &template,
            &prepared,
            &bounds,
            step_pct,
        );
        let rounded_w = round_weights_bounded(&polished.weights_pct, &bounds, step_pct);
        verify_exact_point(
            &req.base_request,
            &template,
            rounded_w,
            rf_schedule,
            market_data,
            catalog,
            cpi_points,
        )
    };

    let current = verify_exact_point(
        &req.base_request,
        &template,
        current_weights,
        rf_schedule,
        market_data,
        catalog,
        cpi_points,
    )?;

    let optima = OptimizeOptima {
        max_sharpe: polish_and_verify(Objective::MaxSharpe)?,
        min_vol: polish_and_verify(Objective::MinVol)?,
        max_calmar: polish_and_verify(Objective::MaxCalmar)?,
        max_sharpe_calmar: polish_and_verify(Objective::MaxSharpeCalmar)?,
    };

    let mut frontier_pool = Vec::with_capacity(samples.len() + 5);
    frontier_pool.extend(samples.iter().cloned());
    frontier_pool.push(current.clone());
    frontier_pool.push(optima.max_sharpe.clone());
    frontier_pool.push(optima.min_vol.clone());
    frontier_pool.push(optima.max_calmar.clone());
    frontier_pool.push(optima.max_sharpe_calmar.clone());

    let vol_frontier = compute_upper_frontier(&frontier_pool, |p| p.volatility);
    let dd_frontier = compute_upper_frontier(&frontier_pool, |p| p.max_drawdown.abs());

    Ok(OptimizeResponse {
        sleeves,
        start_date: prepared.start_date().to_string(),
        end_date: prepared.end_date().to_string(),
        trading_days: prepared.trading_days(),
        years: prepared.years(),
        risk_free_rate_pct: prepared.effective_rf_pct(),
        has_risk_parity_overlay,
        effective_overlays_included,
        rebalance_label,
        current,
        optima,
        samples,
        vol_frontier,
        dd_frontier,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{DailyBar, RiskFreeRate};
    use std::collections::HashMap;

    fn make_synthetic_market_data() -> MarketData {
        let mut bars_a = Vec::new();
        let mut bars_b = Vec::new();
        let mut bars_c = Vec::new();
        let mut pa = 100.0;
        let mut pb = 100.0;
        let mut pc = 100.0;

        for i in 0..260 {
            let month = (i / 22) + 1;
            let day = (i % 22) + 1;
            let date = format!("2024-{month:02}-{day:02}");
            let ra = 0.0007 + ((i as f64 * 0.31).sin() * 0.015);
            let rb = 0.0004 - ((i as f64 * 0.31).sin() * 0.009);
            let rc = 0.0002 + ((i as f64 * 0.13).cos() * 0.002);
            if i > 0 {
                pa *= 1.0 + ra;
                pb *= 1.0 + rb;
                pc *= 1.0 + rc;
            }
            bars_a.push(DailyBar {
                date: date.clone(),
                close: pa,
                adj_close: pa,
            });
            bars_b.push(DailyBar {
                date: date.clone(),
                close: pb,
                adj_close: pb,
            });
            bars_c.push(DailyBar {
                date,
                close: pc,
                adj_close: pc,
            });
        }

        let mut map = HashMap::new();
        map.insert("AAA".to_string(), bars_a);
        map.insert("BBB".to_string(), bars_b);
        map.insert("CCC".to_string(), bars_c);
        MarketData::from_bars(map)
    }

    fn base_req() -> BacktestRequest {
        serde_json::from_value(serde_json::json!({
            "portfolio": {
                "name": "TriMix",
                "slices": [
                    { "kind": "ticker", "symbol": "AAA", "weight": 50.0 },
                    { "kind": "ticker", "symbol": "BBB", "weight": 30.0 },
                    { "kind": "ticker", "symbol": "CCC", "weight": 20.0 }
                ],
                "strategies": [
                    { "kind": "time_based_rebalance", "name": "Monthly", "schedule": { "mode": "calendar", "cadence": "monthly" } }
                ]
            },
            "initial_capital": 10000.0,
            "risk_free_rate": { "kind": "fixed", "rate_pct": 2.0 },
            "align_to_benchmarks": false,
            "include_benchmarks": false
        }))
        .expect("valid request")
    }

    #[test]
    fn bounded_rounding_preserves_sum_and_constraints() {
        let bounds = vec![
            WeightBound {
                min_pct: 10.0,
                max_pct: 60.0,
            },
            WeightBound {
                min_pct: 15.0,
                max_pct: 50.0,
            },
            WeightBound {
                min_pct: 20.0,
                max_pct: 40.0,
            },
        ];
        let rounded = round_weights_bounded(&[42.4, 31.3, 26.3], &bounds, 5.0);
        let sum: f64 = rounded.iter().sum();
        assert!((sum - 100.0).abs() < 1e-9, "sum was {sum}");
        for (w, b) in rounded.iter().zip(&bounds) {
            assert!(*w >= b.min_pct - 1e-9 && *w <= b.max_pct + 1e-9);
            assert!((*w / 5.0 - (*w / 5.0).round()).abs() < 1e-9);
        }
    }

    #[test]
    fn optimizer_is_deterministic_respects_bounds_and_matches_core_metrics() {
        let md = make_synthetic_market_data();
        let catalog = AssetCatalog::default();
        let bounds = vec![
            WeightBound {
                min_pct: 10.0,
                max_pct: 70.0,
            },
            WeightBound {
                min_pct: 10.0,
                max_pct: 70.0,
            },
            WeightBound {
                min_pct: 10.0,
                max_pct: 70.0,
            },
        ];
        let req = OptimizeRequest {
            base_request: base_req(),
            bounds: bounds.clone(),
            sample_count: 150,
            seed: 42,
            step_pct: 1.0,
            include_overlays: true,
        };

        let r1 = run_portfolio_optimizer(&req, &md, &catalog, None).expect("opt 1");
        let r2 = run_portfolio_optimizer(&req, &md, &catalog, None).expect("opt 2");
        assert_eq!(
            r1.optima.max_sharpe.weights_pct,
            r2.optima.max_sharpe.weights_pct
        );
        assert!(r1.optima.min_vol.volatility <= r1.current.volatility + 1e-6);
        assert!(r1.optima.max_sharpe.sharpe >= r1.current.sharpe - 1e-6);
        assert!(!r1.vol_frontier.is_empty());
        assert!(!r1.dd_frontier.is_empty());

        for pt in [
            &r1.optima.max_sharpe,
            &r1.optima.min_vol,
            &r1.optima.max_calmar,
            &r1.optima.max_sharpe_calmar,
        ] {
            let sum: f64 = pt.weights_pct.iter().sum();
            assert!((sum - 100.0).abs() < 1e-6);
            for (w, b) in pt.weights_pct.iter().zip(&bounds) {
                assert!(*w >= b.min_pct - 1e-6 && *w <= b.max_pct + 1e-6);
            }
        }

        // Verify fast PreparedSimulation matches full backtest entrypoint tightly.
        let rf = RiskFreeSchedule::from_rate(RiskFreeRate::Fixed { rate_pct: 2.0 }, None);
        let spec = req.base_request.portfolio.clone();
        let prep = PreparedSimulation::build(&req.base_request, &spec, &rf, &md, None).unwrap();
        let fast = prep.evaluate_twr_metrics(&spec).unwrap();
        assert!((fast.cagr - r1.current.cagr).abs() < 1e-12);
        assert!((fast.annualized_volatility - r1.current.volatility).abs() < 1e-12);
        assert!((fast.max_drawdown - r1.current.max_drawdown).abs() < 1e-12);
        assert!((fast.sharpe_ratio - r1.current.sharpe).abs() < 1e-12);
    }

    #[test]
    fn rejects_infeasible_bounds() {
        let md = make_synthetic_market_data();
        let catalog = AssetCatalog::default();
        let req = OptimizeRequest {
            base_request: base_req(),
            bounds: vec![
                WeightBound {
                    min_pct: 50.0,
                    max_pct: 60.0,
                },
                WeightBound {
                    min_pct: 40.0,
                    max_pct: 60.0,
                },
                WeightBound {
                    min_pct: 20.0,
                    max_pct: 40.0,
                },
            ],
            sample_count: 100,
            seed: 1,
            step_pct: 1.0,
            include_overlays: true,
        };
        let err = run_portfolio_optimizer(&req, &md, &catalog, None).unwrap_err();
        assert!(err.to_string().contains("exceeds 100%"));
    }
}
