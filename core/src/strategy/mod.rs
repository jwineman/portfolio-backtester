//! Stateless portfolio strategies (DCA, Dividend Reinvestment, Annual Tax Drag, Risk Parity,
//! Trend Following, Volatility Targeting, Leverage, Drift Band, and Time-Based Rebalancing)
//! partitioned cleanly into account-level [`AccountPolicies`] and phase-ordered [`ActiveStrategy`]
//! daily rules.

mod calendar;
mod glidepath;
mod rebalance;
mod risk;
mod tactical;
#[cfg(test)]
mod tests;
mod trend;

pub use glidepath::{
    GlidepathAnchor, MAX_GLIDEPATH_ANCHORS, MIN_GLIDEPATH_ANCHORS, interpolate_glidepath_weights,
};

const fn default_monthly_trend_freq() -> TrendRebalanceFreq {
    TrendRebalanceFreq::Monthly
}

pub use calendar::{
    ActiveRebalanceSchedule, should_trigger_cadence_rebalance, should_trigger_dca,
    should_trigger_time_rebalance,
};
pub(crate) use rebalance::water_fill_slice_deltas;

use crate::backtest::{MIN_REBALANCE_THRESHOLD_PCT, TRADING_DAYS_PER_YEAR};
use crate::error::BacktestError;
use crate::models::TrendRebalanceFreq;
use crate::portfolio::{Account, DayTradePlan, Holding, Position, RebalanceTrigger};
use crate::price_table::{PriceTable, TickerId};
use crate::tax::{LotMethod, TaxDragConfig};
use crate::yahoo_parse::normalize_ticker;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::mem;

/// Maximum allowed lookback window (trading days, ~10 years) for trend strategies.
pub const MAX_LOOKBACK_DAYS: usize = 2520;
/// Maximum allowed RSI lookback window (trading days, ~1 year) for tactical rule predicates.
pub const MAX_RSI_LOOKBACK_DAYS: usize = 252;
/// Maximum number of flat boolean conditions allowed in a single [`Strategy::TacticalRule`].
pub const MAX_TACTICAL_CONDITIONS: usize = 4;
/// Maximum allowed rolling lookback window (trading days, ~2 years) for volatility strategies.
pub const MAX_VOL_LOOKBACK_DAYS: usize = 504;
/// Maximum per-period DCA contribution or withdrawal amount.
pub const MAX_DCA_AMOUNT: f64 = 1e9;
/// Maximum number of drawdown tiers in a single [`Strategy::DynamicDca`].
pub const MAX_DCA_TIERS: usize = 3;
/// Maximum contribution multiplier allowed for any [`DrawdownDcaTier`].
pub const MAX_DCA_TIER_MULTIPLIER: f64 = 5.0;
/// Minimum allowed annual DCA cashflow growth rate percentage (`-50%`).
pub const MIN_DCA_ANNUAL_GROWTH_PCT: f64 = -50.0;
/// Maximum allowed annual DCA cashflow growth rate percentage (`100%`).
pub const MAX_DCA_ANNUAL_GROWTH_PCT: f64 = 100.0;

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_zero_f64(value: &f64) -> bool {
    value.abs() < 1e-12
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_false(value: &bool) -> bool {
    !*value
}
/// Maximum interval in calendar days for time-based rebalancing (10 years).
pub const MAX_REBALANCE_INTERVAL_DAYS: u32 = 3650;
/// Minimum rolling lookback window (trading days) for volatility estimation.
pub const MIN_VOL_LOOKBACK_DAYS: usize = 5;
/// Default annualized margin borrowing spread above the risk-free rate (`^IRX + 1.50%`).
pub const DEFAULT_BORROW_SPREAD_PCT: f64 = 1.5;
/// Minimum allowed spread above the risk-free rate for floating margin borrowing (`0%`).
pub const MIN_BORROW_SPREAD_PCT: f64 = 0.0;
/// Maximum allowed spread above the risk-free rate for floating margin borrowing (`50%`).
pub const MAX_BORROW_SPREAD_PCT: f64 = 50.0;
/// Minimum allowed fixed annualized margin borrowing rate (`0%`).
pub const MIN_FIXED_BORROW_RATE_PCT: f64 = 0.0;
/// Maximum allowed fixed annualized margin borrowing rate (`50%`).
pub const MAX_FIXED_BORROW_RATE_PCT: f64 = 50.0;
/// Minimum allowed target or max leverage multiplier (`1.0x` = unlevered).
pub const MIN_LEVERAGE_RATIO: f64 = 1.0;
/// Maximum allowed target or max leverage multiplier (`5.0x`).
pub const MAX_LEVERAGE_RATIO: f64 = 5.0;
/// Maximum allowed fixed margin debt amount (`$1B`).
pub const MAX_DEBT_AMOUNT: f64 = 1e9;
/// Minimum allowed annual tax rate percentage (`0%`).
pub const MIN_TAX_RATE_PCT: f64 = 0.0;
/// Maximum allowed annual tax rate percentage (`100%`).
pub const MAX_TAX_RATE_PCT: f64 = 100.0;

pub(super) const WEIGHT_EPSILON: f64 = 1e-9;
pub(super) const DRIFT_TIE_EPSILON: f64 = 1e-12;
pub(super) const MIN_ANNUALIZED_VOL_EPSILON: f64 = 1e-6;

/// Direction of a scheduled DCA cashflow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum CashFlowDirection {
    Contribute,
    Withdraw,
}

/// Cadence for scheduled DCA contributions or withdrawals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum DcaFrequency {
    Weekly,
    Biweekly,
    Monthly,
    Quarterly,
}

/// Calendar cadence for periodic time-based rebalancing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum RebalanceCadence {
    Daily,
    Monthly,
    Quarterly,
    Yearly,
}

/// Declarative schedule for [`Strategy::TimeBasedRebalance`]: either a calendar cadence or a
/// fixed day-interval anchored to `start_date`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum RebalanceSchedule {
    Calendar {
        cadence: RebalanceCadence,
    },
    Interval {
        start_date: String,
        interval_days: u32,
    },
}

/// Policy governing how external cash flows (`Dca` and `OneTimeCashflow`) are routed across
/// slices of an [`Account`].
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum CashflowRoutingMode {
    /// Water-fill deposits into the most underweight / withdraw from the most overweight active slices.
    #[default]
    TowardTarget,
    /// Allocate proportionally to current slice market values (preserves current drift).
    CurrentWeights,
    /// Route cash flows into or out of a single holding ticker first (falling back to remaining slices on shortage).
    Asset { ticker: String },
    /// Route deposits to the first active slice; drain withdrawals sequentially from first to last.
    PriorityTopDown,
    /// Route deposits to the last active slice; drain withdrawals sequentially from last to first.
    PriorityBottomUp,
}

/// Policy governing how cash dividends are reinvested across an [`Account`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum DividendPolicy {
    /// Pool cash dividends and deploy into the most underweight active slices (reduces turnover).
    #[default]
    WaterFill,
    /// Reinvest each asset's dividends directly back into additional shares of the same asset.
    Drip,
}

/// How [`Strategy::VolatilityTargeting`] computes its effective annualized target volatility.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum VolTargetMode {
    /// Scale target volatility proportionally to equal-weighted portfolio trend breadth.
    #[default]
    BreadthScaled,
    /// Maintain a constant annualized target volatility regardless of trend breadth.
    Fixed,
}

/// Annualized margin financing cost charged daily on negative cash balances.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BorrowRate {
    /// Floating margin rate: daily risk-free rate (`^IRX` or fixed RF) plus `spread_pct` (e.g. `1.5` = +1.50%).
    RiskFreePlusSpread { spread_pct: f64 },
    /// Constant annualized margin rate in percentage points (e.g. `6.5` = 6.50%/yr).
    Fixed { rate_pct: f64 },
}

impl Default for BorrowRate {
    fn default() -> Self {
        Self::RiskFreePlusSpread {
            spread_pct: DEFAULT_BORROW_SPREAD_PCT,
        }
    }
}

impl BorrowRate {
    /// Converts this annualized financing specification into a per-trading-day decimal interest rate.
    #[must_use]
    pub fn daily_rate(self, daily_rf_rate: f64) -> f64 {
        match self {
            Self::RiskFreePlusSpread { spread_pct } => {
                (daily_rf_rate + (spread_pct / 100.0) / TRADING_DAYS_PER_YEAR).max(0.0)
            }
            Self::Fixed { rate_pct } => ((rate_pct / 100.0) / TRADING_DAYS_PER_YEAR).max(0.0),
        }
    }

    fn validate(self, strategy_name: &str) -> Result<Self, BacktestError> {
        match self {
            Self::RiskFreePlusSpread { spread_pct } => {
                if !spread_pct.is_finite()
                    || !(MIN_BORROW_SPREAD_PCT..=MAX_BORROW_SPREAD_PCT).contains(&spread_pct)
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': borrow spread must be between {MIN_BORROW_SPREAD_PCT}% and {MAX_BORROW_SPREAD_PCT}%."
                    )));
                }
                Ok(Self::RiskFreePlusSpread { spread_pct })
            }
            Self::Fixed { rate_pct } => {
                if !rate_pct.is_finite()
                    || !(MIN_FIXED_BORROW_RATE_PCT..=MAX_FIXED_BORROW_RATE_PCT).contains(&rate_pct)
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': fixed borrow rate must be between {MIN_FIXED_BORROW_RATE_PCT}% and {MAX_FIXED_BORROW_RATE_PCT}%."
                    )));
                }
                Ok(Self::Fixed { rate_pct })
            }
        }
    }
}

/// Cadence for checking and resetting [`LeverageMode::FixedRatio`] or [`LeverageMode::FixedDebt`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum LeverageCheckFreq {
    Daily,
    Weekly,
    #[default]
    Monthly,
    Quarterly,
}

/// Declarative leverage mode for [`Strategy::Leverage`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum LeverageMode {
    FixedRatio {
        target_leverage: f64,
        #[serde(default)]
        check_frequency: LeverageCheckFreq,
    },
    FixedDebt {
        debt_amount: f64,
        #[serde(default)]
        check_frequency: LeverageCheckFreq,
    },
    MaxLeverage {
        max_leverage: f64,
    },
}

/// Passive margin financing and leverage ceiling policy extracted from [`Strategy::Leverage`] once
/// at [`Account`] initialization.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MarginPolicy {
    /// Maximum gross exposure allowed for volatility targeting (`1.0` = unlevered by default).
    pub max_leverage: f64,
    /// Optional explicit borrow rate override attached directly to this account node.
    pub borrow_rate: Option<BorrowRate>,
}

impl Default for MarginPolicy {
    fn default() -> Self {
        Self {
            max_leverage: 1.0,
            borrow_rate: None,
        }
    }
}

/// Declarative account-level policies (dividend routing, cashflow routing, annual tax drag,
/// margin financing/cap) evaluated directly by [`Account`] and the backtest harness rather than
/// as no-op daily strategies.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AccountPolicies {
    pub dividend: Option<DividendPolicy>,
    pub cashflow_routing: Option<CashflowRoutingMode>,
    pub tax_drag: Option<TaxDragConfig>,
    pub margin: MarginPolicy,
}

/// A single ascending time-weighted drawdown tier for [`Strategy::DynamicDca`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct DrawdownDcaTier {
    /// Positive TWR drawdown threshold percentage in `(0, 100]` (e.g. `10.0` means `-10%` DD).
    pub drawdown_pct: f64,
    /// Contribution multiplier in `(0, 5.0]` applied when TWR drawdown meets or exceeds threshold.
    pub multiplier: f64,
}

/// Read-only market data slice passed to stateless strategies for deterministic evaluation.
#[derive(Debug, Clone, Copy)]
pub struct MarketContext<'a> {
    pub day_index: usize,
    pub sim_start_index: usize,
    pub dates: &'a [NaiveDate],
    pub prices: &'a PriceTable,
    /// Optional CPI multiplier (`cpi(date) / cpi(sim_start_date)`) aligned with `dates`.
    pub cpi_scale: Option<&'a [f64]>,
    /// Portfolio's pre-flow time-weighted drawdown percentage (`0..=100`, positive below TWR peak).
    pub twr_drawdown_pct: f64,
}

impl MarketContext<'_> {
    /// Returns the number of trading days elapsed since the start of the active simulation window.
    #[must_use]
    pub fn sim_day_offset(&self) -> usize {
        self.day_index.saturating_sub(self.sim_start_index)
    }

    /// Returns the CPI scaling factor on `day_index`, defaulting to `1.0` when unavailable.
    #[must_use]
    pub fn cpi_multiplier_at(&self, day_index: usize) -> f64 {
        self.cpi_scale
            .and_then(|series| series.get(day_index).copied())
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(1.0)
    }

    /// Returns the total-return closing price of a leaf (`O(1)` when `id` is `Some`).
    #[must_use]
    pub fn price_at_leaf(
        &self,
        id: Option<TickerId>,
        ticker: &str,
        day_index: usize,
    ) -> Option<f64> {
        let resolved = id.or_else(|| self.prices.id(ticker))?;
        self.prices.total_return_at(resolved, day_index)
    }

    /// Returns the total-return closing price of `ticker` on `day_index`, if available and positive.
    #[must_use]
    pub fn price_at(&self, ticker: &str, day_index: usize) -> Option<f64> {
        self.price_at_leaf(None, ticker, day_index)
    }

    /// Returns the split-adjusted ex-dividend valuation price of a leaf (`O(1)` when `id` is `Some`).
    #[must_use]
    pub fn valuation_price_at_leaf(
        &self,
        id: Option<TickerId>,
        ticker: &str,
        day_index: usize,
    ) -> Option<f64> {
        let resolved = id.or_else(|| self.prices.id(ticker))?;
        self.prices.valuation_at(resolved, day_index)
    }

    /// Returns the total-return price series slice for a leaf (`O(1)` when `id` is `Some`).
    #[must_use]
    pub fn total_return_series(&self, id: Option<TickerId>, ticker: &str) -> Option<&[f64]> {
        let resolved = id.or_else(|| self.prices.id(ticker))?;
        self.prices.total_return_series(resolved)
    }

    /// Computes market value of a single direct `holding` at the current `day_index`.
    #[must_use]
    pub fn holding_value(&self, holding: &Holding) -> f64 {
        match &holding.position {
            Position::Leaf { id, ticker, shares } => {
                self.valuation_price_at_leaf(*id, ticker, self.day_index)
                    .unwrap_or(0.0)
                    * shares
            }
            Position::SubAccount(sub) => self.portfolio_value(sub),
        }
    }

    /// Computes total market value of `portfolio` at the current `day_index`.
    #[must_use]
    pub fn portfolio_value(&self, portfolio: &Account) -> f64 {
        let mut total = portfolio.cash;
        for holding in &portfolio.holdings {
            total += self.holding_value(holding);
        }
        total
    }
}

/// Canonical execution phase for stateless strategies on an [`Account`] node.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum StrategyPhase {
    CashFlow,
    BaseAllocation,
    SignalOverlay,
    RiskScaling,
    RebalanceCheck,
}

/// Boolean combinator joining [`TacticalCondition`] predicates in a [`Strategy::TacticalRule`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum TacticalCombinator {
    /// Every condition must evaluate to `true` (logical AND).
    #[default]
    All,
    /// At least one condition must evaluate to `true` (logical OR).
    Any,
}

/// Binary comparison operator used in [`TacticalCondition`] predicates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ComparisonOp {
    Gt,
    Lt,
}

/// Declarative single predicate evaluated by [`Strategy::TacticalRule`].
///
/// Missing bars or insufficient warmup history always evaluate to `true` (neutral risk-on)
/// so signal tickers never truncate portfolio history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TacticalCondition {
    PriceVsSma {
        ticker: String,
        lookback_days: usize,
        op: ComparisonOp,
    },
    SmaCrossover {
        ticker: String,
        fast_lookback_days: usize,
        slow_lookback_days: usize,
        op: ComparisonOp,
    },
    RsiThreshold {
        ticker: String,
        lookback_days: usize,
        op: ComparisonOp,
        threshold: f64,
    },
    DrawdownThreshold {
        ticker: String,
        op: ComparisonOp,
        threshold_pct: f64,
    },
    TickerLevel {
        ticker: String,
        op: ComparisonOp,
        threshold: f64,
    },
}

impl TacticalCondition {
    /// Returns the signal ticker symbol referenced by this predicate.
    #[must_use]
    pub fn ticker(&self) -> &str {
        match self {
            Self::PriceVsSma { ticker, .. }
            | Self::SmaCrossover { ticker, .. }
            | Self::RsiThreshold { ticker, .. }
            | Self::DrawdownThreshold { ticker, .. }
            | Self::TickerLevel { ticker, .. } => ticker,
        }
    }

    fn validate(&self, strategy_name: &str) -> Result<Self, BacktestError> {
        match self {
            Self::PriceVsSma {
                ticker,
                lookback_days,
                op,
            } => {
                let norm = normalize_ticker(ticker)?;
                if *lookback_days == 0 || *lookback_days > MAX_LOOKBACK_DAYS {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': SMA lookback must be between 1 and {MAX_LOOKBACK_DAYS} trading days."
                    )));
                }
                Ok(Self::PriceVsSma {
                    ticker: norm,
                    lookback_days: *lookback_days,
                    op: *op,
                })
            }
            Self::SmaCrossover {
                ticker,
                fast_lookback_days,
                slow_lookback_days,
                op,
            } => {
                let norm = normalize_ticker(ticker)?;
                if *fast_lookback_days == 0 || *slow_lookback_days == 0 {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': SMA crossover lookbacks must be at least 1 trading day."
                    )));
                }
                if *fast_lookback_days >= *slow_lookback_days {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': fast SMA ({fast_lookback_days}d) must be shorter than slow SMA ({slow_lookback_days}d)."
                    )));
                }
                if *slow_lookback_days > MAX_LOOKBACK_DAYS {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': slow SMA must not exceed {MAX_LOOKBACK_DAYS} trading days."
                    )));
                }
                Ok(Self::SmaCrossover {
                    ticker: norm,
                    fast_lookback_days: *fast_lookback_days,
                    slow_lookback_days: *slow_lookback_days,
                    op: *op,
                })
            }
            Self::RsiThreshold {
                ticker,
                lookback_days,
                op,
                threshold,
            } => {
                let norm = normalize_ticker(ticker)?;
                if *lookback_days == 0 || *lookback_days > MAX_RSI_LOOKBACK_DAYS {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': RSI lookback must be between 1 and {MAX_RSI_LOOKBACK_DAYS} trading days."
                    )));
                }
                if !threshold.is_finite() || !(0.0..=100.0).contains(threshold) {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': RSI threshold must be between 0 and 100."
                    )));
                }
                Ok(Self::RsiThreshold {
                    ticker: norm,
                    lookback_days: *lookback_days,
                    op: *op,
                    threshold: *threshold,
                })
            }
            Self::DrawdownThreshold {
                ticker,
                op,
                threshold_pct,
            } => {
                let norm = normalize_ticker(ticker)?;
                if !threshold_pct.is_finite() || !(0.0..=100.0).contains(threshold_pct) {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': drawdown threshold must be between 0% and 100%."
                    )));
                }
                Ok(Self::DrawdownThreshold {
                    ticker: norm,
                    op: *op,
                    threshold_pct: *threshold_pct,
                })
            }
            Self::TickerLevel {
                ticker,
                op,
                threshold,
            } => {
                let norm = normalize_ticker(ticker)?;
                if !threshold.is_finite() {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{strategy_name}': ticker level threshold must be finite."
                    )));
                }
                Ok(Self::TickerLevel {
                    ticker: norm,
                    op: *op,
                    threshold: *threshold,
                })
            }
        }
    }

    fn compile(&self, table: Option<&PriceTable>) -> CompiledTacticalCondition {
        let id = |sym: &str| table.and_then(|t| t.id(sym));
        match self {
            Self::PriceVsSma {
                ticker,
                lookback_days,
                op,
            } => CompiledTacticalCondition::PriceVsSma {
                ticker: ticker.clone(),
                ticker_id: id(ticker),
                lookback_days: *lookback_days,
                op: *op,
            },
            Self::SmaCrossover {
                ticker,
                fast_lookback_days,
                slow_lookback_days,
                op,
            } => CompiledTacticalCondition::SmaCrossover {
                ticker: ticker.clone(),
                ticker_id: id(ticker),
                fast_lookback_days: *fast_lookback_days,
                slow_lookback_days: *slow_lookback_days,
                op: *op,
            },
            Self::RsiThreshold {
                ticker,
                lookback_days,
                op,
                threshold,
            } => CompiledTacticalCondition::RsiThreshold {
                ticker: ticker.clone(),
                ticker_id: id(ticker),
                lookback_days: *lookback_days,
                op: *op,
                threshold: *threshold,
            },
            Self::DrawdownThreshold {
                ticker,
                op,
                threshold_pct,
            } => CompiledTacticalCondition::DrawdownThreshold {
                ticker: ticker.clone(),
                ticker_id: id(ticker),
                op: *op,
                threshold_pct: *threshold_pct,
            },
            Self::TickerLevel {
                ticker,
                op,
                threshold,
            } => CompiledTacticalCondition::TickerLevel {
                ticker: ticker.clone(),
                ticker_id: id(ticker),
                op: *op,
                threshold: *threshold,
            },
        }
    }
}

/// Pre-compiled predicate with interned [`TickerId`] for zero-allocation daily evaluation.
#[derive(Debug, Clone, PartialEq)]
pub enum CompiledTacticalCondition {
    PriceVsSma {
        ticker: String,
        ticker_id: Option<TickerId>,
        lookback_days: usize,
        op: ComparisonOp,
    },
    SmaCrossover {
        ticker: String,
        ticker_id: Option<TickerId>,
        fast_lookback_days: usize,
        slow_lookback_days: usize,
        op: ComparisonOp,
    },
    RsiThreshold {
        ticker: String,
        ticker_id: Option<TickerId>,
        lookback_days: usize,
        op: ComparisonOp,
        threshold: f64,
    },
    DrawdownThreshold {
        ticker: String,
        ticker_id: Option<TickerId>,
        op: ComparisonOp,
        threshold_pct: f64,
    },
    TickerLevel {
        ticker: String,
        ticker_id: Option<TickerId>,
        op: ComparisonOp,
        threshold: f64,
    },
}

/// Discriminant tag for a [`Strategy`] emitted in response metadata so UI consumers never need to
/// regex-parse human-readable strategy display names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum StrategyKind {
    TrendFollowing,
    TacticalRule,
    Dca,
    DynamicDca,
    OneTimeCashflow,
    CashflowRouting,
    DriftBandRebalance,
    TimeBasedRebalance,
    RiskParity,
    Glidepath,
    VolatilityTargeting,
    Leverage,
    DividendReinvestment,
    TaxDrag,
}

/// Wire-serializable specification for a reusable strategy or account policy attached to a
/// [`crate::portfolio::Portfolio`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Strategy {
    TrendFollowing {
        name: String,
        fast_lookback_days: usize,
        slow_lookback_days: usize,
        check_frequency: TrendRebalanceFreq,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts-export", ts(optional = nullable))]
        cash_ticker: Option<String>,
    },
    TacticalRule {
        name: String,
        #[serde(default)]
        combinator: TacticalCombinator,
        conditions: Vec<TacticalCondition>,
        check_frequency: TrendRebalanceFreq,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts-export", ts(optional = nullable))]
        cash_ticker: Option<String>,
    },
    Dca {
        name: String,
        direction: CashFlowDirection,
        amount: f64,
        frequency: DcaFrequency,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts-export", ts(optional = nullable))]
        end_date: Option<String>,
        #[serde(default, skip_serializing_if = "is_zero_f64")]
        #[cfg_attr(feature = "ts-export", ts(as = "Option<f64>", optional))]
        annual_growth_pct: f64,
        #[serde(default, skip_serializing_if = "is_false")]
        #[cfg_attr(feature = "ts-export", ts(as = "Option<bool>", optional))]
        inflation_indexed: bool,
    },
    DynamicDca {
        name: String,
        amount: f64,
        frequency: DcaFrequency,
        tiers: Vec<DrawdownDcaTier>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts-export", ts(optional = nullable))]
        end_date: Option<String>,
        #[serde(default, skip_serializing_if = "is_false")]
        #[cfg_attr(feature = "ts-export", ts(as = "Option<bool>", optional))]
        inflation_indexed: bool,
    },
    OneTimeCashflow {
        name: String,
        direction: CashFlowDirection,
        amount: f64,
        date: String,
    },
    CashflowRouting {
        #[serde(default)]
        name: String,
        #[serde(default)]
        mode: CashflowRoutingMode,
    },
    DriftBandRebalance {
        name: String,
        threshold_pct: f64,
    },
    TimeBasedRebalance {
        name: String,
        schedule: RebalanceSchedule,
    },
    RiskParity {
        name: String,
        vol_lookback_days: usize,
        check_frequency: TrendRebalanceFreq,
    },
    Glidepath {
        name: String,
        anchors: Vec<GlidepathAnchor>,
        #[serde(default = "default_monthly_trend_freq")]
        check_frequency: TrendRebalanceFreq,
    },
    VolatilityTargeting {
        name: String,
        target_vol_pct: f64,
        vol_lookback_days: usize,
        #[serde(default)]
        target_mode: VolTargetMode,
        check_frequency: TrendRebalanceFreq,
    },
    Leverage {
        #[serde(default)]
        name: String,
        mode: LeverageMode,
        #[serde(default)]
        borrow_rate: BorrowRate,
    },
    DividendReinvestment {
        #[serde(default)]
        name: String,
        #[serde(default, alias = "mode")]
        policy: DividendPolicy,
    },
    TaxDrag {
        #[serde(default)]
        name: String,
        #[serde(default)]
        lot_method: LotMethod,
        short_term_rate_pct: f64,
        long_term_rate_pct: f64,
        dividend_rate_pct: f64,
    },
}

/// Compiled, phase-ordered daily strategy containing **only** variants that execute in the daily
/// simulation loop (account-level policies live separately in [`AccountPolicies`], eliminating
/// every no-op match arm and per-day string/date parse).
#[derive(Debug, Clone, PartialEq)]
pub enum ActiveStrategy {
    TrendFollowing {
        name: String,
        fast_lookback_days: usize,
        slow_lookback_days: usize,
        check_frequency: TrendRebalanceFreq,
        cash_ticker: Option<String>,
        cash_ticker_id: Option<TickerId>,
    },
    TacticalRule {
        name: String,
        combinator: TacticalCombinator,
        conditions: Vec<CompiledTacticalCondition>,
        check_frequency: TrendRebalanceFreq,
        cash_ticker: Option<String>,
        cash_ticker_id: Option<TickerId>,
    },
    Dca {
        name: String,
        direction: CashFlowDirection,
        amount: f64,
        frequency: DcaFrequency,
        end_date: Option<NaiveDate>,
        annual_growth_pct: f64,
        inflation_indexed: bool,
    },
    DynamicDca {
        name: String,
        amount: f64,
        frequency: DcaFrequency,
        tiers: Vec<DrawdownDcaTier>,
        end_date: Option<NaiveDate>,
        inflation_indexed: bool,
    },
    OneTimeCashflow {
        name: String,
        direction: CashFlowDirection,
        amount: f64,
        date: NaiveDate,
    },
    DriftBandRebalance {
        name: String,
        threshold_pct: f64,
    },
    TimeBasedRebalance {
        name: String,
        schedule: ActiveRebalanceSchedule,
    },
    RiskParity {
        name: String,
        vol_lookback_days: usize,
        check_frequency: TrendRebalanceFreq,
    },
    Glidepath {
        name: String,
        anchors: Vec<(NaiveDate, Vec<f64>)>,
        check_frequency: TrendRebalanceFreq,
    },
    VolatilityTargeting {
        name: String,
        target_vol_pct: f64,
        vol_lookback_days: usize,
        target_mode: VolTargetMode,
        check_frequency: TrendRebalanceFreq,
    },
    FixedRatioLeverage {
        name: String,
        target_leverage: f64,
        check_frequency: LeverageCheckFreq,
    },
    FixedDebtLeverage {
        name: String,
        debt_amount: f64,
        check_frequency: LeverageCheckFreq,
    },
}

impl ActiveStrategy {
    /// Returns the canonical execution phase for this active daily strategy.
    #[must_use]
    pub const fn phase(&self) -> StrategyPhase {
        match self {
            Self::Dca { .. } | Self::DynamicDca { .. } | Self::OneTimeCashflow { .. } => {
                StrategyPhase::CashFlow
            }
            Self::RiskParity { .. } | Self::Glidepath { .. } => StrategyPhase::BaseAllocation,
            Self::TrendFollowing { .. } | Self::TacticalRule { .. } => StrategyPhase::SignalOverlay,
            Self::VolatilityTargeting { .. }
            | Self::FixedRatioLeverage { .. }
            | Self::FixedDebtLeverage { .. } => StrategyPhase::RiskScaling,
            Self::DriftBandRebalance { .. } | Self::TimeBasedRebalance { .. } => {
                StrategyPhase::RebalanceCheck
            }
        }
    }

    /// Applies this active strategy to `(account, plan)` for the current trading day.
    ///
    /// Every variant performs real daily work; passive account policies (`DividendPolicy`,
    /// `TaxDragConfig`, `MarginPolicy`) are never represented here.
    pub fn apply(
        &self,
        account: Account,
        plan: DayTradePlan,
        ctx: &MarketContext<'_>,
    ) -> (Account, DayTradePlan) {
        match self {
            Self::TrendFollowing {
                name,
                fast_lookback_days,
                slow_lookback_days,
                check_frequency,
                cash_ticker,
                cash_ticker_id,
            } => trend::apply_trend_following(
                account,
                plan,
                ctx,
                name,
                *fast_lookback_days,
                *slow_lookback_days,
                *check_frequency,
                cash_ticker.as_deref(),
                *cash_ticker_id,
            ),
            Self::TacticalRule {
                name,
                combinator,
                conditions,
                check_frequency,
                cash_ticker,
                cash_ticker_id,
            } => tactical::apply_tactical_rule(
                account,
                plan,
                ctx,
                name,
                *combinator,
                conditions,
                *check_frequency,
                cash_ticker.as_deref(),
                *cash_ticker_id,
            ),
            Self::Dca {
                direction,
                amount,
                frequency,
                end_date,
                annual_growth_pct,
                inflation_indexed,
                ..
            } => rebalance::apply_dca(
                account,
                plan,
                ctx,
                *direction,
                *amount,
                *frequency,
                *end_date,
                *annual_growth_pct,
                *inflation_indexed,
            ),
            Self::DynamicDca {
                amount,
                frequency,
                tiers,
                end_date,
                inflation_indexed,
                ..
            } => rebalance::apply_dynamic_dca(
                account,
                plan,
                ctx,
                *amount,
                *frequency,
                tiers,
                *end_date,
                *inflation_indexed,
            ),
            Self::OneTimeCashflow {
                direction,
                amount,
                date,
                ..
            } => rebalance::apply_one_time_cashflow(account, plan, ctx, *direction, *amount, *date),
            Self::DriftBandRebalance { threshold_pct, .. } => {
                rebalance::apply_drift_band_rebalance(account, plan, ctx, *threshold_pct)
            }
            Self::TimeBasedRebalance { name, schedule } => {
                rebalance::apply_time_based_rebalance(account, plan, ctx, name, *schedule)
            }
            Self::RiskParity {
                name,
                vol_lookback_days,
                check_frequency,
            } => risk::apply_risk_parity(
                account,
                plan,
                ctx,
                name,
                *vol_lookback_days,
                *check_frequency,
            ),
            Self::Glidepath {
                name,
                anchors,
                check_frequency,
            } => glidepath::apply_glidepath(account, plan, ctx, name, anchors, *check_frequency),
            Self::VolatilityTargeting {
                name,
                target_vol_pct,
                vol_lookback_days,
                target_mode,
                check_frequency,
            } => {
                let max_leverage = account.policies.margin.max_leverage;
                risk::apply_volatility_targeting(
                    account,
                    plan,
                    ctx,
                    name,
                    *target_vol_pct,
                    *vol_lookback_days,
                    max_leverage,
                    *target_mode,
                    *check_frequency,
                )
            }
            Self::FixedRatioLeverage {
                name,
                target_leverage,
                check_frequency,
            } => risk::apply_fixed_ratio_leverage(
                account,
                plan,
                ctx,
                name,
                *target_leverage,
                *check_frequency,
            ),
            Self::FixedDebtLeverage {
                name,
                debt_amount,
                check_frequency,
            } => risk::apply_fixed_debt_leverage(
                account,
                plan,
                ctx,
                name,
                *debt_amount,
                *check_frequency,
            ),
        }
    }
}

/// Partitions wire [`Strategy`] specs into passive [`AccountPolicies`] and phase-ordered
/// [`ActiveStrategy`] daily rules (pre-parsing interval dates and interning trend cash tickers).
#[must_use]
pub fn partition_strategies(
    strategies: &[Strategy],
    table: Option<&PriceTable>,
) -> (AccountPolicies, Vec<ActiveStrategy>) {
    let mut policies = AccountPolicies::default();
    let mut active = Vec::with_capacity(strategies.len());

    for strategy in strategies {
        match strategy {
            Strategy::DividendReinvestment { policy, .. } => {
                policies.dividend = Some(*policy);
            }
            Strategy::CashflowRouting { mode, .. } => {
                policies.cashflow_routing = Some(mode.clone());
            }
            Strategy::TaxDrag {
                name,
                lot_method,
                short_term_rate_pct,
                long_term_rate_pct,
                dividend_rate_pct,
            } => {
                policies.tax_drag = Some(TaxDragConfig {
                    name: name.clone(),
                    lot_method: *lot_method,
                    short_term_rate_pct: *short_term_rate_pct,
                    long_term_rate_pct: *long_term_rate_pct,
                    dividend_rate_pct: *dividend_rate_pct,
                });
            }
            Strategy::Leverage {
                name,
                mode,
                borrow_rate,
            } => {
                policies.margin.borrow_rate = Some(*borrow_rate);
                match mode {
                    LeverageMode::MaxLeverage { max_leverage } => {
                        policies.margin.max_leverage = *max_leverage;
                    }
                    LeverageMode::FixedRatio {
                        target_leverage,
                        check_frequency,
                    } => {
                        active.push(ActiveStrategy::FixedRatioLeverage {
                            name: name.clone(),
                            target_leverage: *target_leverage,
                            check_frequency: *check_frequency,
                        });
                    }
                    LeverageMode::FixedDebt {
                        debt_amount,
                        check_frequency,
                    } => {
                        active.push(ActiveStrategy::FixedDebtLeverage {
                            name: name.clone(),
                            debt_amount: *debt_amount,
                            check_frequency: *check_frequency,
                        });
                    }
                }
            }
            Strategy::TrendFollowing {
                name,
                fast_lookback_days,
                slow_lookback_days,
                check_frequency,
                cash_ticker,
            } => {
                let cash_ticker_id = cash_ticker
                    .as_deref()
                    .and_then(|sym| table.and_then(|t| t.id(sym)));
                active.push(ActiveStrategy::TrendFollowing {
                    name: name.clone(),
                    fast_lookback_days: *fast_lookback_days,
                    slow_lookback_days: *slow_lookback_days,
                    check_frequency: *check_frequency,
                    cash_ticker: cash_ticker.clone(),
                    cash_ticker_id,
                });
            }
            Strategy::TacticalRule {
                name,
                combinator,
                conditions,
                check_frequency,
                cash_ticker,
            } => {
                let cash_ticker_id = cash_ticker
                    .as_deref()
                    .and_then(|sym| table.and_then(|t| t.id(sym)));
                let compiled_conditions = conditions.iter().map(|c| c.compile(table)).collect();
                active.push(ActiveStrategy::TacticalRule {
                    name: name.clone(),
                    combinator: *combinator,
                    conditions: compiled_conditions,
                    check_frequency: *check_frequency,
                    cash_ticker: cash_ticker.clone(),
                    cash_ticker_id,
                });
            }
            Strategy::Dca {
                name,
                direction,
                amount,
                frequency,
                end_date,
                annual_growth_pct,
                inflation_indexed,
            } => {
                let parsed_end = end_date
                    .as_deref()
                    .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok());
                active.push(ActiveStrategy::Dca {
                    name: name.clone(),
                    direction: *direction,
                    amount: *amount,
                    frequency: *frequency,
                    end_date: parsed_end,
                    annual_growth_pct: *annual_growth_pct,
                    inflation_indexed: *inflation_indexed,
                });
            }
            Strategy::DynamicDca {
                name,
                amount,
                frequency,
                tiers,
                end_date,
                inflation_indexed,
            } => {
                let parsed_end = end_date
                    .as_deref()
                    .and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok());
                active.push(ActiveStrategy::DynamicDca {
                    name: name.clone(),
                    amount: *amount,
                    frequency: *frequency,
                    tiers: tiers.clone(),
                    end_date: parsed_end,
                    inflation_indexed: *inflation_indexed,
                });
            }
            Strategy::OneTimeCashflow {
                name,
                direction,
                amount,
                date,
            } => {
                if let Ok(parsed_date) = NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d") {
                    active.push(ActiveStrategy::OneTimeCashflow {
                        name: name.clone(),
                        direction: *direction,
                        amount: *amount,
                        date: parsed_date,
                    });
                }
            }
            Strategy::DriftBandRebalance {
                name,
                threshold_pct,
            } => {
                active.push(ActiveStrategy::DriftBandRebalance {
                    name: name.clone(),
                    threshold_pct: *threshold_pct,
                });
            }
            Strategy::TimeBasedRebalance { name, schedule } => {
                let compiled_schedule = match schedule {
                    RebalanceSchedule::Calendar { cadence } => {
                        Some(ActiveRebalanceSchedule::Calendar { cadence: *cadence })
                    }
                    RebalanceSchedule::Interval {
                        start_date,
                        interval_days,
                    } => NaiveDate::parse_from_str(start_date.trim(), "%Y-%m-%d")
                        .ok()
                        .map(|anchor| ActiveRebalanceSchedule::Interval {
                            anchor,
                            interval_days: *interval_days,
                        }),
                };
                if let Some(schedule) = compiled_schedule {
                    active.push(ActiveStrategy::TimeBasedRebalance {
                        name: name.clone(),
                        schedule,
                    });
                }
            }
            Strategy::RiskParity {
                name,
                vol_lookback_days,
                check_frequency,
            } => {
                active.push(ActiveStrategy::RiskParity {
                    name: name.clone(),
                    vol_lookback_days: *vol_lookback_days,
                    check_frequency: *check_frequency,
                });
            }
            Strategy::Glidepath {
                name,
                anchors,
                check_frequency,
            } => {
                active.push(ActiveStrategy::Glidepath {
                    name: name.clone(),
                    anchors: glidepath::compile_glidepath_anchors(anchors),
                    check_frequency: *check_frequency,
                });
            }
            Strategy::VolatilityTargeting {
                name,
                target_vol_pct,
                vol_lookback_days,
                target_mode,
                check_frequency,
            } => {
                active.push(ActiveStrategy::VolatilityTargeting {
                    name: name.clone(),
                    target_vol_pct: *target_vol_pct,
                    vol_lookback_days: *vol_lookback_days,
                    target_mode: *target_mode,
                    check_frequency: *check_frequency,
                });
            }
        }
    }

    active.sort_by_key(ActiveStrategy::phase);
    (policies, active)
}

impl Strategy {
    /// Returns the structured [`StrategyKind`] discriminant for this strategy.
    #[must_use]
    pub const fn kind(&self) -> StrategyKind {
        match self {
            Self::TrendFollowing { .. } => StrategyKind::TrendFollowing,
            Self::TacticalRule { .. } => StrategyKind::TacticalRule,
            Self::Dca { .. } => StrategyKind::Dca,
            Self::DynamicDca { .. } => StrategyKind::DynamicDca,
            Self::OneTimeCashflow { .. } => StrategyKind::OneTimeCashflow,
            Self::CashflowRouting { .. } => StrategyKind::CashflowRouting,
            Self::DriftBandRebalance { .. } => StrategyKind::DriftBandRebalance,
            Self::TimeBasedRebalance { .. } => StrategyKind::TimeBasedRebalance,
            Self::RiskParity { .. } => StrategyKind::RiskParity,
            Self::Glidepath { .. } => StrategyKind::Glidepath,
            Self::VolatilityTargeting { .. } => StrategyKind::VolatilityTargeting,
            Self::Leverage { .. } => StrategyKind::Leverage,
            Self::DividendReinvestment { .. } => StrategyKind::DividendReinvestment,
            Self::TaxDrag { .. } => StrategyKind::TaxDrag,
        }
    }

    /// Returns the human-readable strategy name.
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Self::TrendFollowing { name, .. }
            | Self::TacticalRule { name, .. }
            | Self::Dca { name, .. }
            | Self::DynamicDca { name, .. }
            | Self::OneTimeCashflow { name, .. }
            | Self::CashflowRouting { name, .. }
            | Self::DriftBandRebalance { name, .. }
            | Self::TimeBasedRebalance { name, .. }
            | Self::RiskParity { name, .. }
            | Self::Glidepath { name, .. }
            | Self::VolatilityTargeting { name, .. }
            | Self::Leverage { name, .. }
            | Self::DividendReinvestment { name, .. }
            | Self::TaxDrag { name, .. } => name,
        }
    }

    /// Returns the canonical execution phase for this strategy.
    #[must_use]
    pub const fn phase(&self) -> StrategyPhase {
        match self {
            Self::Dca { .. }
            | Self::DynamicDca { .. }
            | Self::OneTimeCashflow { .. }
            | Self::CashflowRouting { .. }
            | Self::DividendReinvestment { .. }
            | Self::TaxDrag { .. } => StrategyPhase::CashFlow,
            Self::RiskParity { .. } | Self::Glidepath { .. } => StrategyPhase::BaseAllocation,
            Self::TrendFollowing { .. } | Self::TacticalRule { .. } => StrategyPhase::SignalOverlay,
            Self::VolatilityTargeting { .. } | Self::Leverage { .. } => StrategyPhase::RiskScaling,
            Self::DriftBandRebalance { .. } | Self::TimeBasedRebalance { .. } => {
                StrategyPhase::RebalanceCheck
            }
        }
    }

    /// Validates strategy parameters and returns a normalized copy.
    ///
    /// # Errors
    ///
    /// Returns [`BacktestError::Validation`] or [`BacktestError::Ticker`] if invalid.
    pub fn validate(&self) -> Result<Self, BacktestError> {
        match self {
            Self::TrendFollowing {
                name,
                fast_lookback_days,
                slow_lookback_days,
                check_frequency,
                cash_ticker,
            } => {
                let clean_name = sanitize_strategy_name(name, "Trend Following");
                if *fast_lookback_days == 0 || *slow_lookback_days == 0 {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': lookback windows must be at least 1 trading day."
                    )));
                }
                if *fast_lookback_days >= *slow_lookback_days {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': fast lookback ({fast_lookback_days}d) must be shorter than slow lookback ({slow_lookback_days}d)."
                    )));
                }
                if *slow_lookback_days > MAX_LOOKBACK_DAYS {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': slow lookback must not exceed {MAX_LOOKBACK_DAYS} trading days."
                    )));
                }
                let normalized_cash = match cash_ticker.as_deref().map(str::trim) {
                    Some(raw) if !raw.is_empty() => Some(normalize_ticker(raw)?),
                    _ => None,
                };
                Ok(Self::TrendFollowing {
                    name: clean_name,
                    fast_lookback_days: *fast_lookback_days,
                    slow_lookback_days: *slow_lookback_days,
                    check_frequency: *check_frequency,
                    cash_ticker: normalized_cash,
                })
            }
            Self::TacticalRule {
                name,
                combinator,
                conditions,
                check_frequency,
                cash_ticker,
            } => {
                let clean_name = sanitize_strategy_name(name, "Tactical Rule");
                if conditions.is_empty() || conditions.len() > MAX_TACTICAL_CONDITIONS {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': must define between 1 and {MAX_TACTICAL_CONDITIONS} conditions."
                    )));
                }
                let mut normalized_conditions = Vec::with_capacity(conditions.len());
                for cond in conditions {
                    normalized_conditions.push(cond.validate(&clean_name)?);
                }
                let normalized_cash = match cash_ticker.as_deref().map(str::trim) {
                    Some(raw) if !raw.is_empty() => Some(normalize_ticker(raw)?),
                    _ => None,
                };
                Ok(Self::TacticalRule {
                    name: clean_name,
                    combinator: *combinator,
                    conditions: normalized_conditions,
                    check_frequency: *check_frequency,
                    cash_ticker: normalized_cash,
                })
            }
            Self::Dca {
                name,
                direction,
                amount,
                frequency,
                end_date,
                annual_growth_pct,
                inflation_indexed,
            } => {
                let clean_name = sanitize_strategy_name(name, "DCA");
                if !amount.is_finite() || *amount <= 0.0 || *amount > MAX_DCA_AMOUNT {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': DCA amount must be greater than $0 and at most $1B."
                    )));
                }
                let normalized_end = match end_date.as_deref().map(str::trim) {
                    Some(raw) if !raw.is_empty() => {
                        let parsed = NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| {
                            BacktestError::InvalidDate {
                                field: "end_date",
                                value: raw.to_string(),
                            }
                        })?;
                        Some(parsed.format("%Y-%m-%d").to_string())
                    }
                    _ => None,
                };
                if !annual_growth_pct.is_finite()
                    || !(MIN_DCA_ANNUAL_GROWTH_PCT..=MAX_DCA_ANNUAL_GROWTH_PCT)
                        .contains(annual_growth_pct)
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': annual growth must be between {MIN_DCA_ANNUAL_GROWTH_PCT}% and {MAX_DCA_ANNUAL_GROWTH_PCT}%."
                    )));
                }
                Ok(Self::Dca {
                    name: clean_name,
                    direction: *direction,
                    amount: *amount,
                    frequency: *frequency,
                    end_date: normalized_end,
                    annual_growth_pct: *annual_growth_pct,
                    inflation_indexed: *inflation_indexed,
                })
            }
            Self::DynamicDca {
                name,
                amount,
                frequency,
                tiers,
                end_date,
                inflation_indexed,
            } => {
                let clean_name = sanitize_strategy_name(name, "Drawdown-Tier DCA");
                if !amount.is_finite() || *amount <= 0.0 || *amount > MAX_DCA_AMOUNT {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': base DCA amount must be greater than $0 and at most $1B."
                    )));
                }
                if tiers.is_empty() || tiers.len() > MAX_DCA_TIERS {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': must define between 1 and {MAX_DCA_TIERS} drawdown tiers."
                    )));
                }
                let mut prev_dd = 0.0_f64;
                for tier in tiers {
                    if !tier.drawdown_pct.is_finite()
                        || tier.drawdown_pct <= 0.0
                        || tier.drawdown_pct > 100.0
                    {
                        return Err(BacktestError::Validation(format!(
                            "Strategy '{clean_name}': tier drawdown threshold must be between 0% (exclusive) and 100%."
                        )));
                    }
                    if tier.drawdown_pct <= prev_dd {
                        return Err(BacktestError::Validation(format!(
                            "Strategy '{clean_name}': drawdown tiers must be strictly ascending."
                        )));
                    }
                    if !tier.multiplier.is_finite()
                        || tier.multiplier <= 0.0
                        || tier.multiplier > MAX_DCA_TIER_MULTIPLIER
                    {
                        return Err(BacktestError::Validation(format!(
                            "Strategy '{clean_name}': tier multiplier must be greater than 0 and at most {MAX_DCA_TIER_MULTIPLIER}x."
                        )));
                    }
                    prev_dd = tier.drawdown_pct;
                }
                let normalized_end = match end_date.as_deref().map(str::trim) {
                    Some(raw) if !raw.is_empty() => {
                        let parsed = NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| {
                            BacktestError::InvalidDate {
                                field: "end_date",
                                value: raw.to_string(),
                            }
                        })?;
                        Some(parsed.format("%Y-%m-%d").to_string())
                    }
                    _ => None,
                };
                Ok(Self::DynamicDca {
                    name: clean_name,
                    amount: *amount,
                    frequency: *frequency,
                    tiers: tiers.clone(),
                    end_date: normalized_end,
                    inflation_indexed: *inflation_indexed,
                })
            }
            Self::OneTimeCashflow {
                name,
                direction,
                amount,
                date,
            } => {
                let clean_name = sanitize_strategy_name(name, "One-Time Cashflow");
                if !amount.is_finite() || *amount <= 0.0 || *amount > MAX_DCA_AMOUNT {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': cashflow amount must be greater than $0 and at most $1B."
                    )));
                }
                let trimmed = date.trim();
                let parsed = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").map_err(|_| {
                    BacktestError::InvalidDate {
                        field: "date",
                        value: trimmed.to_string(),
                    }
                })?;
                Ok(Self::OneTimeCashflow {
                    name: clean_name,
                    direction: *direction,
                    amount: *amount,
                    date: parsed.format("%Y-%m-%d").to_string(),
                })
            }
            Self::CashflowRouting { name, mode } => {
                let valid_mode = match mode {
                    CashflowRoutingMode::TowardTarget => CashflowRoutingMode::TowardTarget,
                    CashflowRoutingMode::CurrentWeights => CashflowRoutingMode::CurrentWeights,
                    CashflowRoutingMode::PriorityTopDown => CashflowRoutingMode::PriorityTopDown,
                    CashflowRoutingMode::PriorityBottomUp => CashflowRoutingMode::PriorityBottomUp,
                    CashflowRoutingMode::Asset { ticker } => {
                        let clean_ticker = normalize_ticker(ticker.trim())?;
                        CashflowRoutingMode::Asset {
                            ticker: clean_ticker,
                        }
                    }
                };
                let fallback = match &valid_mode {
                    CashflowRoutingMode::TowardTarget => "Cashflow Routing (Toward Target)",
                    CashflowRoutingMode::CurrentWeights => "Cashflow Routing (Current Weights)",
                    CashflowRoutingMode::Asset { ticker } => {
                        return Ok(Self::CashflowRouting {
                            name: sanitize_strategy_name(
                                name,
                                &format!("Cashflow Routing ({ticker})"),
                            ),
                            mode: valid_mode,
                        });
                    }
                    CashflowRoutingMode::PriorityTopDown => "Cashflow Routing (Top-Down)",
                    CashflowRoutingMode::PriorityBottomUp => "Cashflow Routing (Bottom-Up)",
                };
                Ok(Self::CashflowRouting {
                    name: sanitize_strategy_name(name, fallback),
                    mode: valid_mode,
                })
            }
            Self::DriftBandRebalance {
                name,
                threshold_pct,
            } => {
                let clean_name = sanitize_strategy_name(name, "Drift Band Rebalance");
                if !threshold_pct.is_finite()
                    || *threshold_pct < MIN_REBALANCE_THRESHOLD_PCT
                    || *threshold_pct >= 100.0
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': drift threshold must be between {MIN_REBALANCE_THRESHOLD_PCT}% and 100%."
                    )));
                }
                Ok(Self::DriftBandRebalance {
                    name: clean_name,
                    threshold_pct: *threshold_pct,
                })
            }
            Self::TimeBasedRebalance { name, schedule } => {
                let clean_name = sanitize_strategy_name(name, "Time-Based Rebalance");
                let validated_schedule = match schedule {
                    RebalanceSchedule::Calendar { cadence } => {
                        RebalanceSchedule::Calendar { cadence: *cadence }
                    }
                    RebalanceSchedule::Interval {
                        start_date,
                        interval_days,
                    } => {
                        let trimmed_date = start_date.trim();
                        let parsed =
                            NaiveDate::parse_from_str(trimmed_date, "%Y-%m-%d").map_err(|_| {
                                BacktestError::InvalidDate {
                                    field: "start_date",
                                    value: trimmed_date.to_string(),
                                }
                            })?;
                        if *interval_days == 0 || *interval_days > MAX_REBALANCE_INTERVAL_DAYS {
                            return Err(BacktestError::Validation(format!(
                                "Strategy '{clean_name}': interval must be between 1 and {MAX_REBALANCE_INTERVAL_DAYS} days."
                            )));
                        }
                        RebalanceSchedule::Interval {
                            start_date: parsed.format("%Y-%m-%d").to_string(),
                            interval_days: *interval_days,
                        }
                    }
                };
                Ok(Self::TimeBasedRebalance {
                    name: clean_name,
                    schedule: validated_schedule,
                })
            }
            Self::RiskParity {
                name,
                vol_lookback_days,
                check_frequency,
            } => {
                let clean_name = sanitize_strategy_name(name, "Risk Parity");
                if *vol_lookback_days < MIN_VOL_LOOKBACK_DAYS
                    || *vol_lookback_days > MAX_VOL_LOOKBACK_DAYS
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': volatility lookback must be between {MIN_VOL_LOOKBACK_DAYS} and {MAX_VOL_LOOKBACK_DAYS} trading days."
                    )));
                }
                Ok(Self::RiskParity {
                    name: clean_name,
                    vol_lookback_days: *vol_lookback_days,
                    check_frequency: *check_frequency,
                })
            }
            Self::Glidepath {
                name,
                anchors,
                check_frequency,
            } => {
                let clean_name = sanitize_strategy_name(name, "Glidepath");
                let clean_anchors = glidepath::validate_glidepath_anchors(&clean_name, anchors)?;
                Ok(Self::Glidepath {
                    name: clean_name,
                    anchors: clean_anchors,
                    check_frequency: *check_frequency,
                })
            }
            Self::VolatilityTargeting {
                name,
                target_vol_pct,
                vol_lookback_days,
                target_mode,
                check_frequency,
            } => {
                let clean_name = sanitize_strategy_name(name, "Volatility Targeting");
                if !target_vol_pct.is_finite() || *target_vol_pct <= 0.0 || *target_vol_pct > 100.0
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': target volatility must be between 0% and 100%."
                    )));
                }
                if *vol_lookback_days < MIN_VOL_LOOKBACK_DAYS
                    || *vol_lookback_days > MAX_VOL_LOOKBACK_DAYS
                {
                    return Err(BacktestError::Validation(format!(
                        "Strategy '{clean_name}': volatility lookback must be between {MIN_VOL_LOOKBACK_DAYS} and {MAX_VOL_LOOKBACK_DAYS} trading days."
                    )));
                }
                Ok(Self::VolatilityTargeting {
                    name: clean_name,
                    target_vol_pct: *target_vol_pct,
                    vol_lookback_days: *vol_lookback_days,
                    target_mode: *target_mode,
                    check_frequency: *check_frequency,
                })
            }
            Self::Leverage {
                name,
                mode,
                borrow_rate,
            } => {
                let fallback = match mode {
                    LeverageMode::FixedRatio { .. } => "Fixed Leverage",
                    LeverageMode::FixedDebt { .. } => "Fixed Debt",
                    LeverageMode::MaxLeverage { .. } => "Max Leverage",
                };
                let clean_name = sanitize_strategy_name(name, fallback);
                let valid_borrow = borrow_rate.validate(&clean_name)?;
                let valid_mode = match mode {
                    LeverageMode::FixedRatio {
                        target_leverage,
                        check_frequency,
                    } => {
                        if !target_leverage.is_finite()
                            || !(MIN_LEVERAGE_RATIO..=MAX_LEVERAGE_RATIO).contains(target_leverage)
                        {
                            return Err(BacktestError::Validation(format!(
                                "Strategy '{clean_name}': target leverage must be between {MIN_LEVERAGE_RATIO}x and {MAX_LEVERAGE_RATIO}x."
                            )));
                        }
                        LeverageMode::FixedRatio {
                            target_leverage: *target_leverage,
                            check_frequency: *check_frequency,
                        }
                    }
                    LeverageMode::FixedDebt {
                        debt_amount,
                        check_frequency,
                    } => {
                        if !debt_amount.is_finite()
                            || *debt_amount <= 0.0
                            || *debt_amount > MAX_DEBT_AMOUNT
                        {
                            return Err(BacktestError::Validation(format!(
                                "Strategy '{clean_name}': debt amount must be greater than $0 and at most $1B."
                            )));
                        }
                        LeverageMode::FixedDebt {
                            debt_amount: *debt_amount,
                            check_frequency: *check_frequency,
                        }
                    }
                    LeverageMode::MaxLeverage { max_leverage } => {
                        if !max_leverage.is_finite()
                            || !(MIN_LEVERAGE_RATIO..=MAX_LEVERAGE_RATIO).contains(max_leverage)
                        {
                            return Err(BacktestError::Validation(format!(
                                "Strategy '{clean_name}': max leverage must be between {MIN_LEVERAGE_RATIO}x and {MAX_LEVERAGE_RATIO}x."
                            )));
                        }
                        LeverageMode::MaxLeverage {
                            max_leverage: *max_leverage,
                        }
                    }
                };
                Ok(Self::Leverage {
                    name: clean_name,
                    mode: valid_mode,
                    borrow_rate: valid_borrow,
                })
            }
            Self::DividendReinvestment { name, policy } => {
                let fallback = match policy {
                    DividendPolicy::WaterFill => "Dividend Reinvestment (Water-Fill)",
                    DividendPolicy::Drip => "Dividend Reinvestment (DRIP)",
                };
                let clean_name = sanitize_strategy_name(name, fallback);
                Ok(Self::DividendReinvestment {
                    name: clean_name,
                    policy: *policy,
                })
            }
            Self::TaxDrag {
                name,
                lot_method,
                short_term_rate_pct,
                long_term_rate_pct,
                dividend_rate_pct,
            } => {
                let method_label = match lot_method {
                    LotMethod::Fifo => "FIFO",
                    LotMethod::Hifo => "HIFO",
                };
                let fallback = format!(
                    "Tax Drag ({method_label} {short_term_rate_pct}/{long_term_rate_pct}/{dividend_rate_pct}%)"
                );
                let clean_name = sanitize_strategy_name(name, &fallback);
                for (label, rate) in [
                    ("short-term tax rate", *short_term_rate_pct),
                    ("long-term tax rate", *long_term_rate_pct),
                    ("dividend tax rate", *dividend_rate_pct),
                ] {
                    if !rate.is_finite() || !(MIN_TAX_RATE_PCT..=MAX_TAX_RATE_PCT).contains(&rate) {
                        return Err(BacktestError::Validation(format!(
                            "Strategy '{clean_name}': {label} must be between {MIN_TAX_RATE_PCT}% and {MAX_TAX_RATE_PCT}%."
                        )));
                    }
                }
                Ok(Self::TaxDrag {
                    name: clean_name,
                    lot_method: *lot_method,
                    short_term_rate_pct: *short_term_rate_pct,
                    long_term_rate_pct: *long_term_rate_pct,
                    dividend_rate_pct: *dividend_rate_pct,
                })
            }
        }
    }

    /// Returns the defensive cash-parking ticker symbol used by this strategy, if any.
    #[must_use]
    pub fn cash_ticker(&self) -> Option<&str> {
        match self {
            Self::TrendFollowing { cash_ticker, .. } | Self::TacticalRule { cash_ticker, .. } => {
                cash_ticker.as_deref()
            }
            _ => None,
        }
    }

    /// Returns signal-only market tickers read by this strategy (excluding `cash_ticker`).
    #[must_use]
    pub fn signal_tickers(&self) -> Vec<&str> {
        match self {
            Self::TacticalRule { conditions, .. } => {
                conditions.iter().map(TacticalCondition::ticker).collect()
            }
            _ => Vec::new(),
        }
    }

    /// Returns all extra market tickers referenced by this strategy (cash-parking ETFs plus
    /// signal-only tickers for [`Strategy::TacticalRule`]).
    #[must_use]
    pub fn extra_tickers(&self) -> Vec<&str> {
        let mut out = Vec::new();
        if let Some(cash) = self.cash_ticker() {
            out.push(cash);
        }
        out.extend(self.signal_tickers());
        out
    }

    /// Compiles and applies a single wire [`Strategy`] directly (convenience helper for tests;
    /// production simulations execute pre-compiled [`ActiveStrategy`] slices).
    pub fn apply(
        &self,
        account: Account,
        plan: DayTradePlan,
        ctx: &MarketContext<'_>,
    ) -> (Account, DayTradePlan) {
        let (_, active) = partition_strategies(std::slice::from_ref(self), Some(ctx.prices));
        active
            .into_iter()
            .fold((account, plan), |(acc, p), strat| strat.apply(acc, p, ctx))
    }
}

fn sanitize_strategy_name(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(48).collect()
    }
}

/// Applies attached [`ActiveStrategy`] rules recursively across an [`Account`] tree (children
/// first, then parent), returning the updated [`Account`] paired with its ephemeral daily
/// [`DayTradePlan`].
pub fn apply_strategies_recursive(
    mut account: Account,
    ctx: &MarketContext<'_>,
) -> (Account, DayTradePlan) {
    let mut child_plans = Vec::with_capacity(account.holdings.len());
    let mut revived_triggers: Vec<RebalanceTrigger> = Vec::new();
    for holding in &mut account.holdings {
        if let Position::SubAccount(sub) = &mut holding.position {
            let owned_sub = mem::take(sub.as_mut());
            let (child_account, child_plan) = apply_strategies_recursive(owned_sub, ctx);
            **sub = child_account;

            if holding.active_target_weight <= WEIGHT_EPSILON
                && holding.base_target_weight > 0.0
                && holding.exposure_scale > 0.0
                && sub.effective_exposure() > WEIGHT_EPSILON
            {
                holding.active_target_weight = holding.base_target_weight * holding.exposure_scale;
                let trigger = match &child_plan.action {
                    Some(crate::portfolio::Action::Rebalance(triggers)) => triggers
                        .first()
                        .cloned()
                        .unwrap_or_else(|| RebalanceTrigger::Signal {
                            strategy: sub.name.clone(),
                        }),
                    _ => RebalanceTrigger::Signal {
                        strategy: sub.name.clone(),
                    },
                };
                revived_triggers.push(trigger);
            }

            child_plans.push(Some(child_plan));
        } else {
            child_plans.push(None);
        }
    }

    if !revived_triggers.is_empty() {
        let gross_active: f64 = account
            .holdings
            .iter()
            .filter(|h| h.base_target_weight > 0.0)
            .map(|h| h.active_target_weight)
            .sum();
        risk::assign_residual_cash(&mut account, gross_active);
    }

    let strategies = mem::take(&mut account.strategies);
    let mut plan = DayTradePlan {
        action: None,
        cash_flow: 0.0,
        child_plans,
    };
    for trigger in revived_triggers {
        plan.request_rebalance(trigger);
    }
    for strategy in &strategies {
        (account, plan) = strategy.apply(account, plan, ctx);
    }
    account.strategies = strategies;
    (account, plan)
}
