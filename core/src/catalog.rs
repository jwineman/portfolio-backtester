//! Injectable [`AssetCatalog`] decoupling built-in ticker proxies, pre-inception backfills,
//! benchmark definitions, and ETF expense ratios from the pure backtesting engine.
//!
//! Callers can construct [`AssetCatalog::empty()`] for completely unopinionated market data,
//! customize rules declaratively via builder methods or [`AssetCatalog::with_overrides`], or use
//! [`AssetCatalog::default()`] for the standard open-source ETF/benchmark catalog.

use crate::benchmarks::{BENCHMARKS, BenchmarkDef};
use crate::error::BacktestError;
use crate::fees::resolve_expense_ratio_with_map;
use crate::market_data::{
    Backfill, BackfillSource, DateSwitchRule, InceptionMode, PriceFeedRule, PriceSource,
    SpliceBoundary, TreasurySimRule, dbmf_backfill_portfolio, gde_backfill_portfolio,
    rsbt_backfill_portfolio, rsst_backfill_portfolio,
};
use crate::portfolio::Portfolio;
use crate::yahoo_parse::normalize_ticker;
use chrono::NaiveDate;
use std::collections::{BTreeMap, BTreeSet};

/// Maximum number of per-request price feed overrides accepted from user input.
pub const MAX_PRICE_FEED_OVERRIDES: usize = 32;
/// Maximum number of user-supplied synthetic portfolio backfills accepted per request.
pub const MAX_USER_PORTFOLIO_BACKFILLS: usize = 8;
/// Maximum annual fee drag (25% / yr) allowed on a pre-inception stitch.
pub const MAX_PRICE_FEED_FEE_DRAG_BPS: f64 = 2_500.0;
/// Maximum allowed transitive resolution depth across chained proxy/stitch rules.
pub const MAX_PRICE_FEED_CHAIN_DEPTH: usize = 4;
const MAX_ERROR_PREVIEW_BYTES: usize = 48;

fn truncate_error_preview(raw: &str) -> String {
    if raw.len() <= MAX_ERROR_PREVIEW_BYTES {
        return raw.to_string();
    }
    let mut end = MAX_ERROR_PREVIEW_BYTES;
    while end > 0 && !raw.is_char_boundary(end) {
        end -= 1;
    }
    raw[..end].to_string()
}

/// Full-history proxy substitution rule (e.g. `GLDM -> GLD`).
#[derive(Debug, Clone, PartialEq)]
pub struct ProxyRule {
    pub source_symbol: String,
    pub label: String,
    pub fee_drag_bps: f64,
}

/// Validates a store-only index identifier (`IDX-*`, 5..=32 ASCII `[A-Z0-9_-]`).
#[must_use]
pub fn is_valid_stored_index_symbol(raw: &str) -> bool {
    let trimmed = raw.trim();
    (5..=32).contains(&trimmed.len())
        && trimmed.starts_with("IDX-")
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

fn sanitize_rule_label(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(80)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn validate_fee_drag_bps(target: &str, fee_drag_bps: f64) -> Result<(), BacktestError> {
    if !fee_drag_bps.is_finite()
        || !(-MAX_PRICE_FEED_FEE_DRAG_BPS..=MAX_PRICE_FEED_FEE_DRAG_BPS).contains(&fee_drag_bps)
    {
        return Err(BacktestError::Validation(format!(
            "Price feed fee_drag_bps for '{target}' must be between -{MAX_PRICE_FEED_FEE_DRAG_BPS} and {MAX_PRICE_FEED_FEE_DRAG_BPS}."
        )));
    }
    Ok(())
}

fn validate_iso_cutoff_date(date: &str, field: &'static str) -> Result<String, BacktestError> {
    let trimmed = date.trim();
    if trimmed.len() != 10 || NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
        return Err(BacktestError::InvalidDate {
            field,
            value: truncate_error_preview(trimmed),
        });
    }
    Ok(trimmed.to_string())
}

fn validate_backfill_source(
    target: &str,
    source: &BackfillSource,
    rule_kind: &str,
    user_portfolio_backfills: &mut usize,
) -> Result<(BackfillSource, String), BacktestError> {
    match source {
        BackfillSource::Ticker { symbol } => {
            let norm_sym = normalize_ticker(symbol)?;
            if norm_sym == target {
                return Err(BacktestError::Validation(format!(
                    "Price feed {rule_kind} for '{target}' cannot reference itself."
                )));
            }
            Ok((
                BackfillSource::Ticker {
                    symbol: norm_sym.clone(),
                },
                norm_sym,
            ))
        }
        BackfillSource::StoredIndex { symbol } => {
            let norm_idx = symbol.trim().to_ascii_uppercase();
            if !is_valid_stored_index_symbol(&norm_idx) {
                return Err(BacktestError::Validation(format!(
                    "Invalid stored index symbol '{}' for '{target}' (expected IDX-*).",
                    truncate_error_preview(symbol.trim())
                )));
            }
            Ok((
                BackfillSource::StoredIndex {
                    symbol: norm_idx.clone(),
                },
                norm_idx,
            ))
        }
        BackfillSource::Portfolio {
            portfolio,
            inception_mode,
        } => {
            *user_portfolio_backfills += 1;
            if *user_portfolio_backfills > MAX_USER_PORTFOLIO_BACKFILLS {
                return Err(BacktestError::Validation(format!(
                    "At most {MAX_USER_PORTFOLIO_BACKFILLS} custom synthetic portfolio backfills are allowed per request."
                )));
            }
            let validated = portfolio.validate()?;
            if validated.leaf_tickers().iter().any(|leaf| leaf == target) {
                return Err(BacktestError::Validation(format!(
                    "Synthetic portfolio backfill for '{target}' cannot reference '{target}'."
                )));
            }
            let fallback = validated.name.clone();
            Ok((
                BackfillSource::Portfolio {
                    portfolio: Box::new(validated),
                    inception_mode: *inception_mode,
                },
                fallback,
            ))
        }
    }
}

/// Immutable, injectable registry of ticker proxies, pre-inception backfills, date switches,
/// benchmarks, and known ETF expense ratios.
#[derive(Debug, Clone, PartialEq)]
pub struct AssetCatalog {
    proxies: BTreeMap<String, ProxyRule>,
    backfills: BTreeMap<String, Backfill>,
    date_switches: BTreeMap<String, DateSwitchRule>,
    treasury_sims: BTreeMap<String, TreasurySimRule>,
    direct_overrides: BTreeSet<String>,
    benchmarks: Vec<BenchmarkDef>,
    expense_ratios: BTreeMap<String, f64>,
}

impl AssetCatalog {
    /// Creates an empty catalog with no proxies, no backfills, no benchmarks, and no static ERs.
    #[must_use]
    pub fn empty() -> Self {
        Self {
            proxies: BTreeMap::new(),
            backfills: BTreeMap::new(),
            date_switches: BTreeMap::new(),
            treasury_sims: BTreeMap::new(),
            direct_overrides: BTreeSet::new(),
            benchmarks: Vec::new(),
            expense_ratios: BTreeMap::new(),
        }
    }

    /// Forces `logical_symbol` to load strictly from its raw live market feed (removing any
    /// proxy/backfill/date-switch/treasury-sim and suppressing automatic on-chain DefiLlama stitching).
    #[must_use]
    pub fn with_direct(mut self, logical_symbol: impl Into<String>) -> Self {
        let sym = logical_symbol.into();
        self.proxies.remove(&sym);
        self.backfills.remove(&sym);
        self.date_switches.remove(&sym);
        self.treasury_sims.remove(&sym);
        self.direct_overrides.insert(sym);
        self
    }

    /// Registers a constant-maturity Treasury bond simulator rule for `logical_symbol`.
    #[must_use]
    pub fn with_treasury_sim(
        mut self,
        logical_symbol: impl Into<String>,
        rule: TreasurySimRule,
    ) -> Self {
        let sym = logical_symbol.into();
        self.proxies.remove(&sym);
        self.backfills.remove(&sym);
        self.date_switches.remove(&sym);
        self.direct_overrides.remove(&sym);
        self.treasury_sims.insert(sym, rule);
        self
    }

    /// Registers a full-history proxy substitution (`logical_symbol -> source_symbol`).
    #[must_use]
    pub fn with_proxy(
        self,
        logical_symbol: impl Into<String>,
        source_symbol: impl Into<String>,
        label: impl Into<String>,
    ) -> Self {
        self.with_proxy_fee_drag(logical_symbol, source_symbol, label, 0.0)
    }

    /// Registers a full-history proxy substitution with signed annualized `fee_drag_bps`.
    #[must_use]
    pub fn with_proxy_fee_drag(
        mut self,
        logical_symbol: impl Into<String>,
        source_symbol: impl Into<String>,
        label: impl Into<String>,
        fee_drag_bps: f64,
    ) -> Self {
        let sym = logical_symbol.into();
        self.backfills.remove(&sym);
        self.date_switches.remove(&sym);
        self.treasury_sims.remove(&sym);
        self.direct_overrides.remove(&sym);
        self.proxies.insert(
            sym,
            ProxyRule {
                source_symbol: source_symbol.into(),
                label: label.into(),
                fee_drag_bps,
            },
        );
        self
    }

    /// Registers a ratio-adjusted date-switch feed rule for `logical_symbol`.
    #[must_use]
    pub fn with_date_switch(
        mut self,
        logical_symbol: impl Into<String>,
        rule: DateSwitchRule,
    ) -> Self {
        let sym = logical_symbol.into();
        self.proxies.remove(&sym);
        self.backfills.remove(&sym);
        self.treasury_sims.remove(&sym);
        self.direct_overrides.remove(&sym);
        self.date_switches.insert(sym, rule);
        self
    }

    /// Registers a live-ticker pre-inception stitch (Yahoo, on-chain, or `dl:coingecko:<id>`) for
    /// `logical_symbol`.
    #[must_use]
    pub fn with_ticker_backfill(
        mut self,
        logical_symbol: impl Into<String>,
        ticker_symbol: impl Into<String>,
        label: impl Into<String>,
        fee_drag_bps: f64,
        boundary: SpliceBoundary,
    ) -> Self {
        let sym = logical_symbol.into();
        self.proxies.remove(&sym);
        self.date_switches.remove(&sym);
        self.direct_overrides.remove(&sym);
        self.backfills.insert(
            sym,
            Backfill {
                source: BackfillSource::Ticker {
                    symbol: ticker_symbol.into(),
                },
                label: label.into(),
                fee_drag_bps,
                boundary,
            },
        );
        self
    }

    /// Registers a store-only pre-inception index backfill (`bars:IDX-*`) for `logical_symbol`.
    #[must_use]
    pub fn with_index_backfill(
        mut self,
        logical_symbol: impl Into<String>,
        index_symbol: impl Into<String>,
        label: impl Into<String>,
        fee_drag_bps: f64,
    ) -> Self {
        let sym = logical_symbol.into();
        self.proxies.remove(&sym);
        self.date_switches.remove(&sym);
        self.direct_overrides.remove(&sym);
        self.backfills.insert(
            sym,
            Backfill {
                source: BackfillSource::StoredIndex {
                    symbol: index_symbol.into(),
                },
                label: label.into(),
                fee_drag_bps,
                boundary: SpliceBoundary::LiveInception,
            },
        );
        self
    }

    /// Registers a synthetic [`Portfolio`] pre-inception backfill using [`InceptionMode::CommonStart`].
    #[must_use]
    pub fn with_portfolio_backfill(
        self,
        logical_symbol: impl Into<String>,
        portfolio: Portfolio,
        label: impl Into<String>,
        fee_drag_bps: f64,
    ) -> Self {
        self.with_portfolio_backfill_mode(
            logical_symbol,
            portfolio,
            label,
            fee_drag_bps,
            InceptionMode::CommonStart,
        )
    }

    /// Registers a synthetic [`Portfolio`] pre-inception backfill with an explicit [`InceptionMode`].
    #[must_use]
    pub fn with_portfolio_backfill_mode(
        mut self,
        logical_symbol: impl Into<String>,
        portfolio: Portfolio,
        label: impl Into<String>,
        fee_drag_bps: f64,
        inception_mode: InceptionMode,
    ) -> Self {
        let sym = logical_symbol.into();
        self.proxies.remove(&sym);
        self.date_switches.remove(&sym);
        self.direct_overrides.remove(&sym);
        self.backfills.insert(
            sym,
            Backfill {
                source: BackfillSource::Portfolio {
                    portfolio: Box::new(portfolio),
                    inception_mode,
                },
                label: label.into(),
                fee_drag_bps,
                boundary: SpliceBoundary::LiveInception,
            },
        );
        self
    }

    /// Replaces the benchmark list used by this catalog.
    #[must_use]
    pub fn with_benchmarks(mut self, benchmarks: Vec<BenchmarkDef>) -> Self {
        self.benchmarks = benchmarks;
        self
    }

    /// Registers a known annual net expense ratio (in percentage points, e.g. `0.06` = 0.06%/yr).
    #[must_use]
    pub fn with_expense_ratio(mut self, symbol: impl Into<String>, er_pct: f64) -> Self {
        self.expense_ratios.insert(symbol.into(), er_pct);
        self
    }

    /// Returns all active price feed rules in this catalog as declarative [`PriceFeedRule`] entries.
    #[must_use]
    pub fn price_feeds(&self) -> BTreeMap<String, PriceFeedRule> {
        let mut out = BTreeMap::new();
        for (sym, proxy) in &self.proxies {
            out.insert(
                sym.clone(),
                PriceFeedRule::Proxy {
                    source_symbol: proxy.source_symbol.clone(),
                    label: (proxy.label != proxy.source_symbol).then(|| proxy.label.clone()),
                    fee_drag_bps: proxy.fee_drag_bps,
                },
            );
        }
        for (sym, backfill) in &self.backfills {
            out.insert(
                sym.clone(),
                PriceFeedRule::Stitch {
                    source: backfill.source.clone(),
                    label: backfill.label.clone(),
                    fee_drag_bps: backfill.fee_drag_bps,
                    boundary: backfill.boundary.clone(),
                },
            );
        }
        for (sym, rule) in &self.date_switches {
            out.insert(
                sym.clone(),
                PriceFeedRule::DateSwitch {
                    prior: rule.prior.clone(),
                    after: rule.after.clone(),
                    switch_date: rule.switch_date.clone(),
                    label: Some(rule.label.clone()),
                    fee_drag_bps: rule.fee_drag_bps,
                },
            );
        }
        for (sym, rule) in &self.treasury_sims {
            out.insert(
                sym.clone(),
                PriceFeedRule::TreasurySim {
                    maturity: rule.maturity,
                    fee_drag_bps: rule.fee_drag_bps,
                    label: Some(rule.label.clone()),
                },
            );
        }
        for sym in &self.direct_overrides {
            out.insert(sym.clone(), PriceFeedRule::Direct);
        }
        out
    }

    /// Applies validated user-supplied [`PriceFeedRule`] overrides on top of this catalog,
    /// rejecting malformed inputs, invalid dates/fee drags, self-references, and cycles.
    ///
    /// # Errors
    /// Returns [`BacktestError`] when any override rule fails validation or creates a dependency cycle.
    pub fn with_overrides(
        mut self,
        overrides: &BTreeMap<String, PriceFeedRule>,
    ) -> Result<Self, BacktestError> {
        if overrides.is_empty() {
            return Ok(self);
        }
        if overrides.len() > MAX_PRICE_FEED_OVERRIDES {
            return Err(BacktestError::Validation(format!(
                "At most {MAX_PRICE_FEED_OVERRIDES} custom price feed overrides are allowed per request."
            )));
        }

        let mut user_portfolio_backfills: usize = 0;

        for (raw_target, rule) in overrides {
            let target = normalize_ticker(raw_target)?;
            if target == crate::backtest::RISK_FREE_RATE_TICKER {
                return Err(BacktestError::Validation(format!(
                    "Price feed override target '{}' is reserved for the risk-free rate benchmark.",
                    crate::backtest::RISK_FREE_RATE_TICKER
                )));
            }
            match rule {
                PriceFeedRule::Direct => {
                    self = self.with_direct(target);
                }
                PriceFeedRule::Proxy {
                    source_symbol,
                    label,
                    fee_drag_bps,
                } => {
                    validate_fee_drag_bps(&target, *fee_drag_bps)?;
                    let source = normalize_ticker(source_symbol)?;
                    if source == target {
                        return Err(BacktestError::Validation(format!(
                            "Price feed proxy for '{target}' cannot reference itself."
                        )));
                    }
                    let resolved_label = label
                        .as_deref()
                        .map(|l| sanitize_rule_label(l, &source))
                        .unwrap_or_else(|| source.clone());
                    self = self.with_proxy_fee_drag(target, source, resolved_label, *fee_drag_bps);
                }
                PriceFeedRule::Stitch {
                    source,
                    label,
                    fee_drag_bps,
                    boundary,
                } => {
                    validate_fee_drag_bps(&target, *fee_drag_bps)?;
                    let clean_boundary = match boundary {
                        SpliceBoundary::LiveInception => SpliceBoundary::LiveInception,
                        SpliceBoundary::BeforeDate { date } => SpliceBoundary::BeforeDate {
                            date: validate_iso_cutoff_date(date, "price_feeds.boundary.date")?,
                        },
                    };
                    let (clean_source, default_label) = validate_backfill_source(
                        &target,
                        source,
                        "stitch",
                        &mut user_portfolio_backfills,
                    )?;
                    let clean_label = sanitize_rule_label(label, &default_label);
                    self.proxies.remove(&target);
                    self.date_switches.remove(&target);
                    self.direct_overrides.remove(&target);
                    self.backfills.insert(
                        target,
                        Backfill {
                            source: clean_source,
                            label: clean_label,
                            fee_drag_bps: *fee_drag_bps,
                            boundary: clean_boundary,
                        },
                    );
                }
                PriceFeedRule::DateSwitch {
                    prior,
                    after,
                    switch_date,
                    label,
                    fee_drag_bps,
                } => {
                    validate_fee_drag_bps(&target, *fee_drag_bps)?;
                    let clean_date =
                        validate_iso_cutoff_date(switch_date, "price_feeds.switch_date")?;
                    let (clean_prior, prior_label) = validate_backfill_source(
                        &target,
                        prior,
                        "date_switch.prior",
                        &mut user_portfolio_backfills,
                    )?;
                    let (clean_after, after_label) = validate_backfill_source(
                        &target,
                        after,
                        "date_switch.after",
                        &mut user_portfolio_backfills,
                    )?;
                    let default_label = format!("{prior_label} → {after_label} ({clean_date})");
                    let clean_label = label
                        .as_deref()
                        .map(|l| sanitize_rule_label(l, &default_label))
                        .unwrap_or(default_label);
                    self = self.with_date_switch(
                        target,
                        DateSwitchRule {
                            prior: clean_prior,
                            after: clean_after,
                            switch_date: clean_date,
                            label: clean_label,
                            fee_drag_bps: *fee_drag_bps,
                        },
                    );
                }
                PriceFeedRule::TreasurySim {
                    maturity,
                    fee_drag_bps,
                    label,
                } => {
                    validate_fee_drag_bps(&target, *fee_drag_bps)?;
                    let default_label = maturity.label().to_string();
                    let clean_label = label
                        .as_deref()
                        .map(|l| sanitize_rule_label(l, &default_label))
                        .unwrap_or(default_label);
                    self = self.with_treasury_sim(
                        target,
                        TreasurySimRule {
                            maturity: *maturity,
                            fee_drag_bps: *fee_drag_bps,
                            label: clean_label,
                        },
                    );
                }
            }
        }

        self.validate_acyclic()?;
        Ok(self)
    }

    fn rule_dependencies(&self, symbol: &str) -> Vec<String> {
        if let Some(proxy) = self.proxies.get(symbol) {
            return vec![proxy.source_symbol.clone()];
        }
        if let Some(backfill) = self.backfills.get(symbol) {
            return match &backfill.source {
                BackfillSource::Ticker { symbol } => vec![symbol.clone()],
                BackfillSource::StoredIndex { .. } => Vec::new(),
                BackfillSource::Portfolio { portfolio, .. } => portfolio.leaf_tickers(),
            };
        }
        if let Some(switch) = self.date_switches.get(symbol) {
            let mut deps = Vec::new();
            for src in [&switch.prior, &switch.after] {
                match src {
                    BackfillSource::Ticker { symbol } => deps.push(symbol.clone()),
                    BackfillSource::StoredIndex { .. } => {}
                    BackfillSource::Portfolio { portfolio, .. } => {
                        deps.extend(portfolio.leaf_tickers());
                    }
                }
            }
            return deps;
        }
        Vec::new()
    }

    fn validate_acyclic(&self) -> Result<(), BacktestError> {
        // 3-color memoized DFS computes the exact longest dependency chain height in O(V + E),
        // preventing exponential blowup on diamond/fan-out DAGs.
        fn dfs(
            catalog: &AssetCatalog,
            node: &str,
            visiting: &mut std::collections::HashSet<String>,
            memo_height: &mut std::collections::HashMap<String, usize>,
        ) -> Result<usize, BacktestError> {
            if let Some(&height) = memo_height.get(node) {
                return Ok(height);
            }
            if !visiting.insert(node.to_string()) {
                return Err(BacktestError::Validation(format!(
                    "Cyclic price feed rule detected involving '{node}'."
                )));
            }
            let mut max_child_height: Option<usize> = None;
            for dep in catalog.rule_dependencies(node) {
                let child_height = dfs(catalog, &dep, visiting, memo_height)?;
                max_child_height =
                    Some(max_child_height.map_or(child_height, |m| m.max(child_height)));
            }
            visiting.remove(node);

            let height = max_child_height.map_or(0, |h| h + 1);
            if height > MAX_PRICE_FEED_CHAIN_DEPTH {
                return Err(BacktestError::Validation(format!(
                    "Price feed resolution chain for '{node}' exceeds maximum depth of {MAX_PRICE_FEED_CHAIN_DEPTH}."
                )));
            }
            memo_height.insert(node.to_string(), height);
            Ok(height)
        }

        let mut visiting = std::collections::HashSet::new();
        let mut memo_height = std::collections::HashMap::new();
        for key in self
            .proxies
            .keys()
            .chain(self.backfills.keys())
            .chain(self.date_switches.keys())
        {
            dfs(self, key, &mut visiting, &mut memo_height)?;
        }
        Ok(())
    }

    /// Returns the catalog's configured market benchmarks.
    #[must_use]
    pub fn benchmarks(&self) -> &[BenchmarkDef] {
        &self.benchmarks
    }

    /// Resolves `symbol` into its declarative [`PriceSource`] using this catalog's proxy and
    /// backfill rules.
    #[must_use]
    pub fn resolve_price_source(&self, symbol: &str) -> PriceSource {
        if let Some(proxy) = self.proxies.get(symbol) {
            return PriceSource::Proxy {
                source_symbol: proxy.source_symbol.clone(),
                label: proxy.label.clone(),
                fee_drag_bps: proxy.fee_drag_bps,
            };
        }
        if let Some(sim) = self.treasury_sims.get(symbol) {
            return PriceSource::TreasurySim(sim.clone());
        }
        if let Some(switch) = self.date_switches.get(symbol) {
            return PriceSource::DateSwitch(switch.clone());
        }
        if let Some(backfill) = self.backfills.get(symbol) {
            return PriceSource::Live {
                symbol: symbol.to_string(),
                backfill: Some(backfill.clone()),
                disable_auto_backfill: false,
            };
        }
        if self.direct_overrides.contains(symbol) {
            return PriceSource::direct(symbol);
        }
        PriceSource::live(symbol)
    }

    /// Resolves a known ETF expense ratio from this catalog, falling back to name heuristics for
    /// individual equities vs unrecognized funds.
    #[must_use]
    pub fn resolve_expense_ratio(&self, symbol: &str, name: Option<&str>) -> Option<f64> {
        resolve_expense_ratio_with_map(symbol, name, &self.expense_ratios)
    }

    /// Aggregates weighted annual expense ratio (in %) across `(ticker, weight_pct, name)` items.
    #[must_use]
    pub fn aggregate_weighted_expense_ratio<'a, I>(&self, items: I) -> Option<f64>
    where
        I: IntoIterator<Item = (&'a str, f64, Option<&'a str>)>,
    {
        let mut total_w = 0.0;
        let mut weighted_er = 0.0;
        for (ticker, weight, name) in items {
            let er = self.resolve_expense_ratio(ticker, name)?;
            weighted_er += weight * er;
            total_w += weight;
        }
        if total_w > 0.0 {
            Some(weighted_er / total_w)
        } else {
            None
        }
    }
}

impl Default for AssetCatalog {
    fn default() -> Self {
        let mut catalog = Self::empty()
            // Full-history proxy swaps
            .with_proxy("GLDM", "GLD", "GLD")
            .with_proxy("IBIT", "BTC-USD", "BTC-USD")
            .with_proxy("ETHB", "ETH-USD", "ETH-USD")
            // Pre-inception store-only index stitches
            .with_index_backfill("CAOS", "IDX-AVOLX", "AVOLX", 0.0)
            .with_index_backfill("CLSE", "IDX-MARNX", "MARNX", 0.0)
            .with_index_backfill("AVUV", "IDX-KF-USSV", "Ken French US Small Value", 25.0)
            .with_index_backfill("AVDV", "IDX-KF-INTLSV", "Ken French Intl Small Value", 36.0)
            .with_index_backfill("SPMO", "IDX-KF-USMOM", "Ken French US Momentum", 13.0)
            // Pre-inception synthetic portfolio stitches
            .with_portfolio_backfill_mode(
                "DBMF",
                dbmf_backfill_portfolio(),
                "CTA Mutual Fund Basket (1.35x)",
                -75.0,
                InceptionMode::AvailableSlices,
            )
            .with_portfolio_backfill("GDE", gde_backfill_portfolio(), "90% SPY + 90% GLD", 0.0)
            .with_portfolio_backfill(
                "RSBT",
                rsbt_backfill_portfolio(),
                "100% BND + 100% DBMF",
                0.0,
            )
            .with_portfolio_backfill(
                "RSST",
                rsst_backfill_portfolio(),
                "100% SPY + 100% DBMF",
                0.0,
            )
            .with_benchmarks(BENCHMARKS.to_vec());

        for &(sym, er) in crate::fees::DEFAULT_ETF_EXPENSE_RATIOS {
            catalog.expense_ratios.insert(sym.to_string(), er);
        }
        catalog
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_catalog_resolves_all_symbols_as_direct_live_feeds() {
        let catalog = AssetCatalog::empty();
        assert_eq!(
            catalog.resolve_price_source("GLDM"),
            PriceSource::live("GLDM")
        );
        assert_eq!(
            catalog.resolve_price_source("DBMF"),
            PriceSource::live("DBMF")
        );
        assert_eq!(
            catalog.resolve_price_source("GDE"),
            PriceSource::live("GDE")
        );
        assert!(catalog.benchmarks().is_empty());
        assert_eq!(catalog.resolve_expense_ratio("VTI", None), None);
    }

    #[test]
    fn default_catalog_resolves_proxies_backfills_benchmarks_and_expense_ratios() {
        let catalog = AssetCatalog::default();
        assert_eq!(
            catalog.resolve_price_source("IBIT"),
            PriceSource::proxy("BTC-USD")
        );
        assert_eq!(
            catalog.resolve_price_source("AVUV").stored_index_symbol(),
            Some("IDX-KF-USSV")
        );
        assert_eq!(
            catalog.resolve_price_source("CAOS").stored_index_symbol(),
            Some("IDX-AVOLX")
        );
        assert_eq!(catalog.benchmarks().len(), BENCHMARKS.len());
        assert_eq!(catalog.resolve_expense_ratio("VTI", None), Some(0.03));
        assert_eq!(catalog.resolve_expense_ratio("CAOS", None), Some(0.63));
    }

    #[test]
    fn custom_catalog_supports_declarative_overrides() {
        let catalog = AssetCatalog::empty()
            .with_proxy("MYGOLD", "GLD", "GLD")
            .with_expense_ratio("MYGOLD", 0.12);
        assert_eq!(
            catalog.resolve_price_source("MYGOLD"),
            PriceSource::proxy("GLD")
        );
        assert_eq!(catalog.resolve_expense_ratio("MYGOLD", None), Some(0.12));
    }

    #[test]
    fn with_overrides_can_disable_defaults_add_ticker_stitches_and_reject_cycles() {
        let mut overrides = BTreeMap::new();
        overrides.insert("GLDM".to_string(), PriceFeedRule::Direct);
        overrides.insert(
            "IBIT".to_string(),
            PriceFeedRule::Stitch {
                source: BackfillSource::Ticker {
                    symbol: "BTC-USD".to_string(),
                },
                label: "BTC-USD".to_string(),
                fee_drag_bps: 25.0,
                boundary: SpliceBoundary::LiveInception,
            },
        );
        overrides.insert(
            "HYPE".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "dl:coingecko:hyperliquid".to_string(),
                label: Some("Hyperliquid".to_string()),
                fee_drag_bps: 0.0,
            },
        );

        let catalog = AssetCatalog::default()
            .with_overrides(&overrides)
            .expect("valid overrides should apply");
        assert_eq!(
            catalog.resolve_price_source("GLDM"),
            PriceSource::direct("GLDM")
        );
        assert_eq!(
            catalog.resolve_price_source("IBIT"),
            PriceSource::live("IBIT").backfill_ticker("BTC-USD", "BTC-USD", 25.0)
        );
        assert_eq!(
            catalog.resolve_price_source("HYPE"),
            PriceSource::Proxy {
                source_symbol: "dl:coingecko:hyperliquid".to_string(),
                label: "Hyperliquid".to_string(),
                fee_drag_bps: 0.0,
            }
        );

        // Cyclic proxy A -> B -> A must be rejected
        let mut cyclic = BTreeMap::new();
        cyclic.insert(
            "AAA".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "BBB".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        cyclic.insert(
            "BBB".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "AAA".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        let err = AssetCatalog::empty()
            .with_overrides(&cyclic)
            .expect_err("cyclic price feed rules must be rejected");
        assert!(err.to_string().contains("Cyclic"));
    }

    #[test]
    fn with_overrides_rejects_irx_override_and_excess_portfolio_backfills_and_handles_diamond_dags()
    {
        use crate::portfolio::{AllocationTarget, PortfolioSlice};

        // 1. ^IRX cannot be overridden
        let mut irx_override = BTreeMap::new();
        irx_override.insert(
            "^IRX".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "BTC-USD".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        let irx_err = AssetCatalog::default()
            .with_overrides(&irx_override)
            .expect_err("^IRX must be rejected as an override target");
        assert!(irx_err.to_string().contains("^IRX"));

        // 2. More than MAX_USER_PORTFOLIO_BACKFILLS custom portfolio backfills must be rejected
        let make_simple_portfolio = |name: &str, sym: &str| Portfolio {
            name: name.to_string(),
            slices: vec![PortfolioSlice {
                target: AllocationTarget::Ticker {
                    symbol: sym.to_string(),
                },
                weight: 100.0,
            }],
            strategies: Vec::new(),
        };
        let mut too_many_portfolios = BTreeMap::new();
        for i in 0..=MAX_USER_PORTFOLIO_BACKFILLS {
            too_many_portfolios.insert(
                format!("SYN{i}"),
                PriceFeedRule::Stitch {
                    source: BackfillSource::Portfolio {
                        portfolio: Box::new(make_simple_portfolio("Basket", "SPY")),
                        inception_mode: InceptionMode::CommonStart,
                    },
                    label: format!("Basket {i}"),
                    fee_drag_bps: 0.0,
                    boundary: SpliceBoundary::LiveInception,
                },
            );
        }
        let cap_err = AssetCatalog::empty()
            .with_overrides(&too_many_portfolios)
            .expect_err("exceeding MAX_USER_PORTFOLIO_BACKFILLS must fail");
        assert!(cap_err.to_string().contains("synthetic portfolio"));

        // 3. Dense 4-level diamond DAG validates fast and rejects depth 5
        let mut diamond = BTreeMap::new();
        let make_fanout = |prefix: &str, count: usize| Portfolio {
            name: "Fanout".to_string(),
            slices: (0..count)
                .map(|j| PortfolioSlice {
                    target: AllocationTarget::Ticker {
                        symbol: format!("{prefix}{j}"),
                    },
                    weight: 100.0 / count as f64,
                })
                .collect(),
            strategies: Vec::new(),
        };
        diamond.insert(
            "L0".to_string(),
            PriceFeedRule::Stitch {
                source: BackfillSource::Portfolio {
                    portfolio: Box::new(make_fanout("L1X", 4)),
                    inception_mode: InceptionMode::CommonStart,
                },
                label: "L0".to_string(),
                fee_drag_bps: 0.0,
                boundary: SpliceBoundary::LiveInception,
            },
        );
        for i in 0..4 {
            diamond.insert(
                format!("L1X{i}"),
                PriceFeedRule::Stitch {
                    source: BackfillSource::Portfolio {
                        portfolio: Box::new(make_fanout("L2X", 4)),
                        inception_mode: InceptionMode::CommonStart,
                    },
                    label: format!("L1X{i}"),
                    fee_drag_bps: 0.0,
                    boundary: SpliceBoundary::LiveInception,
                },
            );
        }
        for i in 0..4 {
            diamond.insert(
                format!("L2X{i}"),
                PriceFeedRule::Proxy {
                    source_symbol: "L3".to_string(),
                    label: None,
                    fee_drag_bps: 0.0,
                },
            );
        }
        diamond.insert(
            "L3".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "SPY".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        AssetCatalog::empty()
            .with_overrides(&diamond)
            .expect("depth-4 diamond DAG must validate quickly");

        // Adding a 5th hop (SPY -> VOO) must fail max depth 4
        diamond.insert(
            "SPY".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "VOO".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        let depth_err = AssetCatalog::empty()
            .with_overrides(&diamond)
            .expect_err("depth-5 chain must fail");
        assert!(depth_err.to_string().contains("maximum depth"));
    }

    #[test]
    fn date_switch_validates_dates_detects_cycles_and_supports_proxy_fee_drag() {
        let mut overrides = BTreeMap::new();
        overrides.insert(
            "MYEQ".to_string(),
            PriceFeedRule::DateSwitch {
                prior: BackfillSource::Ticker {
                    symbol: "VFINX".to_string(),
                },
                after: BackfillSource::Ticker {
                    symbol: "VOO".to_string(),
                },
                switch_date: "2010-09-07".to_string(),
                label: None,
                fee_drag_bps: -15.0,
            },
        );
        overrides.insert(
            "CHEAPGLD".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "GLD".to_string(),
                label: Some("GLD (-30 bps)".to_string()),
                fee_drag_bps: -30.0,
            },
        );
        let catalog = AssetCatalog::empty()
            .with_overrides(&overrides)
            .expect("valid date switch and signed proxy fee drag");
        assert!(matches!(
            catalog.resolve_price_source("MYEQ"),
            PriceSource::DateSwitch(DateSwitchRule { fee_drag_bps, .. }) if (fee_drag_bps + 15.0).abs() < 1e-9
        ));
        assert!(matches!(
            catalog.resolve_price_source("CHEAPGLD"),
            PriceSource::Proxy { fee_drag_bps, .. } if (fee_drag_bps + 30.0).abs() < 1e-9
        ));

        // Cycle via date switch after leg must be rejected
        let mut cyclic = BTreeMap::new();
        cyclic.insert(
            "AAA".to_string(),
            PriceFeedRule::DateSwitch {
                prior: BackfillSource::Ticker {
                    symbol: "SPY".to_string(),
                },
                after: BackfillSource::Ticker {
                    symbol: "BBB".to_string(),
                },
                switch_date: "2020-01-01".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        cyclic.insert(
            "BBB".to_string(),
            PriceFeedRule::Proxy {
                source_symbol: "AAA".to_string(),
                label: None,
                fee_drag_bps: 0.0,
            },
        );
        assert!(
            AssetCatalog::empty()
                .with_overrides(&cyclic)
                .unwrap_err()
                .to_string()
                .contains("Cyclic")
        );

        // Apply fee drag increases return on negative bps, reduces on positive bps
        let bars = vec![
            crate::models::DailyBar {
                date: "2020-01-01".to_string(),
                close: 100.0,
                adj_close: 100.0,
            },
            crate::models::DailyBar {
                date: "2021-01-01".to_string(),
                close: 100.0,
                adj_close: 100.0,
            },
        ];
        let dragged = crate::market_data::apply_fee_drag_to_bars(bars.clone(), 100.0);
        assert!(dragged[1].adj_close < 99.1 && dragged[1].adj_close > 98.9);
        let credited = crate::market_data::apply_fee_drag_to_bars(bars, -100.0);
        assert!(credited[1].adj_close > 100.9 && credited[1].adj_close < 101.1);
    }
}
