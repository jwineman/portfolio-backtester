use super::*;
use crate::portfolio::{AllocationTarget, Portfolio, PortfolioSlice, TradeSide};
use crate::price_table::{PriceTable, parse_dates_lossy};
use crate::test_support::{sub_slice, ticker_slice};
use chrono::Datelike;
use std::collections::BTreeMap;

fn make_price_table(
    dates: &[String],
    prices: &BTreeMap<String, &[f64]>,
    val_prices: &BTreeMap<String, &[f64]>,
) -> PriceTable {
    let entries = prices.iter().map(|(sym, tr)| {
        let val = val_prices.get(sym).copied().unwrap_or(*tr);
        (sym.clone(), tr.to_vec(), val.to_vec())
    });
    PriceTable::new(parse_dates_lossy(dates), entries)
}

fn day_prices(prices_by_ticker: &BTreeMap<String, &[f64]>, idx: usize) -> BTreeMap<String, f64> {
    prices_by_ticker
        .iter()
        .map(|(k, v)| (k.clone(), v[idx]))
        .collect()
}

#[test]
fn validate_rejects_invalid_trend_and_dca_configs() {
    let bad_trend = Strategy::TrendFollowing {
        name: "Bad".to_string(),
        fast_lookback_days: 50,
        slow_lookback_days: 20,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    assert!(bad_trend.validate().is_err());

    let bad_dca = Strategy::Dca {
        name: "Zero".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 0.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    };
    assert!(bad_dca.validate().is_err());

    let bad_ratio = Strategy::Leverage {
        name: "Too High".to_string(),
        mode: LeverageMode::FixedRatio {
            target_leverage: 6.0,
            check_frequency: LeverageCheckFreq::Monthly,
        },
        borrow_rate: BorrowRate::default(),
    };
    assert!(bad_ratio.validate().is_err());

    let bad_debt = Strategy::Leverage {
        name: "Zero Debt".to_string(),
        mode: LeverageMode::FixedDebt {
            debt_amount: 0.0,
            check_frequency: LeverageCheckFreq::Monthly,
        },
        borrow_rate: BorrowRate::default(),
    };
    assert!(bad_debt.validate().is_err());

    let bad_spread = Strategy::Leverage {
        name: "Neg Spread".to_string(),
        mode: LeverageMode::MaxLeverage { max_leverage: 2.0 },
        borrow_rate: BorrowRate::RiskFreePlusSpread { spread_pct: -0.5 },
    };
    assert!(bad_spread.validate().is_err());

    let default_borrow = BorrowRate::default();
    assert_eq!(
        default_borrow,
        BorrowRate::RiskFreePlusSpread {
            spread_pct: DEFAULT_BORROW_SPREAD_PCT
        }
    );
}

#[test]
fn trend_following_is_stateless_and_moves_downtrend_to_cash() {
    let trend = Strategy::TrendFollowing {
        name: "Trend 2/4".to_string(),
        fast_lookback_days: 2,
        slow_lookback_days: 4,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    }
    .validate()
    .expect("valid trend");

    let spec = Portfolio {
        name: "SPY Only".to_string(),
        slices: vec![ticker_slice("SPY", 100.0)],
        strategies: vec![trend.clone()],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec![
        "2024-01-02",
        "2024-01-03",
        "2024-01-04",
        "2024-01-05",
        "2024-01-08",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    let spy_prices = [100.0, 98.0, 95.0, 92.0, 90.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");

    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 4,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let (out_a, plan_a) = trend.apply(live.clone(), DayTradePlan::default(), &ctx);
    let (out_b, plan_b) = trend.apply(live.clone(), DayTradePlan::default(), &ctx);
    assert_eq!((&out_a, &plan_a), (&out_b, &plan_b));
    assert!((out_a.cash_target_weight - 1.0).abs() < 1e-9);

    let p4 = day_prices(&map, 4);
    let after = plan_a.execute(&out_a, &p4, &dates[4]).expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p4, &dates[4]).expect("diff");
    assert_eq!(trades.len(), 1);
    assert_eq!(trades[0].ticker, "SPY");
    assert_eq!(trades[0].side, TradeSide::Sell);
    assert!((after.cash - 9_000.0).abs() < 1e-6);
}

#[test]
fn trend_following_with_cash_ticker_routes_to_defensive_etf() {
    let trend = Strategy::TrendFollowing {
        name: "Trend to USFR".to_string(),
        fast_lookback_days: 1,
        slow_lookback_days: 2,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: Some("USFR".to_string()),
    }
    .validate()
    .expect("valid trend");

    let spec = Portfolio {
        name: "SPY Trend".to_string(),
        slices: vec![ticker_slice("SPY", 100.0)],
        strategies: vec![trend],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec!["2024-01-02", "2024-01-03", "2024-01-04"]
        .into_iter()
        .map(String::from)
        .collect();
    let spy_prices = [100.0, 95.0, 90.0];
    let usfr_prices = [50.0, 50.0, 50.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("USFR".to_string(), &usfr_prices);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 2,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (planned, plan) = apply_strategies_recursive(live.clone(), &ctx);
    let p2 = day_prices(&map, 2);
    let after = plan.execute(&planned, &p2, &dates[2]).expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p2, &dates[2]).expect("diff");

    assert!(after.cash.abs() < 1e-6);
    let buy_usfr = trades
        .iter()
        .find(|t| t.ticker == "USFR")
        .expect("USFR trade");
    assert_eq!(buy_usfr.side, TradeSide::Buy);
    assert!((buy_usfr.dollar_amount - 9_000.0).abs() < 1e-6);
}

#[test]
fn dca_contribute_and_withdraw_inject_cash_on_monthly_boundary() {
    let dca_in = Strategy::Dca {
        name: "Monthly +$1k".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 1_000.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    }
    .validate()
    .expect("valid dca");

    let spec = Portfolio {
        name: "DCA BuyHold".to_string(),
        slices: vec![ticker_slice("SPY", 60.0), ticker_slice("GLDM", 40.0)],
        strategies: vec![dca_in],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec!["2024-01-30", "2024-01-31", "2024-02-01"]
        .into_iter()
        .map(String::from)
        .collect();
    let spy_prices = [100.0, 110.0, 110.0];
    let gldm_prices = [100.0, 100.0, 100.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("GLDM".to_string(), &gldm_prices);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");

    let _pt_ctx_same = make_price_table(&dates, &map, &map);
    let ctx_same = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: _pt_ctx_same.dates(),
        prices: &_pt_ctx_same,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let (_acct_same, plan_same) = apply_strategies_recursive(live.clone(), &ctx_same);
    assert_eq!(plan_same.cash_flow(), 0.0);

    let _pt_ctx_new = make_price_table(&dates, &map, &map);
    let ctx_new = MarketContext {
        day_index: 2,
        sim_start_index: 0,
        dates: _pt_ctx_new.dates(),
        prices: &_pt_ctx_new,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let (acct_new, plan_new) = apply_strategies_recursive(live.clone(), &ctx_new);
    assert!((plan_new.cash_flow() - 1_000.0).abs() < 1e-9);
    let p2 = day_prices(&map, 2);
    let after = plan_new
        .execute(&acct_new, &p2, &dates[2])
        .expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p2, &dates[2]).expect("diff");
    assert!(trades.iter().all(|t| t.side == TradeSide::Buy));
    let total_bought: f64 = trades.iter().map(|t| t.dollar_amount).sum();
    assert!((total_bought - 1_000.0).abs() < 1e-6);
}

#[test]
fn dca_withdrawal_raises_cash_via_sells_and_clamps_at_zero() {
    let dca_out = Strategy::Dca {
        name: "Monthly -$2k".to_string(),
        direction: CashFlowDirection::Withdraw,
        amount: 2_000.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    }
    .validate()
    .expect("valid dca");

    let spec = Portfolio {
        name: "Withdraw".to_string(),
        slices: vec![ticker_slice("SPY", 50.0), ticker_slice("GLDM", 50.0)],
        strategies: vec![dca_out],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec!["2024-01-31", "2024-02-01"]
        .into_iter()
        .map(String::from)
        .collect();
    let spy_prices = [100.0, 100.0];
    let gldm_prices = [100.0, 100.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("GLDM".to_string(), &gldm_prices);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (planned, plan) = apply_strategies_recursive(live.clone(), &ctx);
    assert!((plan.cash_flow() + 2_000.0).abs() < 1e-9);
    let p1 = day_prices(&map, 1);
    let after = plan.execute(&planned, &p1, &dates[1]).expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p1, &dates[1]).expect("diff");
    assert!(trades.iter().all(|t| t.side == TradeSide::Sell));
    let total_sold: f64 = trades.iter().map(|t| t.dollar_amount).sum();
    assert!((total_sold - 2_000.0).abs() < 1e-6);
    assert!((after.total_value(&p1, &dates[1]).expect("val") - 8_000.0).abs() < 1e-6);
}

#[test]
fn nested_subportfolio_strategy_only_affects_its_own_sleeve() {
    let trend = Strategy::TrendFollowing {
        name: "Sub Trend".to_string(),
        fast_lookback_days: 1,
        slow_lookback_days: 2,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    let port_b = Portfolio {
        name: "Static B".to_string(),
        slices: vec![ticker_slice("SPY", 100.0)],
        strategies: vec![],
    };
    let port_c = Portfolio {
        name: "Trend C".to_string(),
        slices: vec![ticker_slice("QQQ", 100.0)],
        strategies: vec![trend],
    };
    let root = Portfolio {
        name: "Blend A".to_string(),
        slices: vec![sub_slice(port_b, 50.0), sub_slice(port_c, 50.0)],
        strategies: vec![],
    }
    .validate()
    .expect("valid");

    let dates: Vec<String> = vec!["2024-01-02", "2024-01-03", "2024-01-04"]
        .into_iter()
        .map(String::from)
        .collect();
    let spy_prices = [100.0, 95.0, 90.0];
    let qqq_prices = [100.0, 95.0, 90.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("QQQ".to_string(), &qqq_prices);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&root, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 2,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (planned, plan) = apply_strategies_recursive(live.clone(), &ctx);
    let p2 = day_prices(&map, 2);
    let after = plan.execute(&planned, &p2, &dates[2]).expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p2, &dates[2]).expect("diff");

    assert_eq!(trades.len(), 1);
    assert_eq!(trades[0].ticker, "QQQ");
    assert_eq!(trades[0].side, TradeSide::Sell);
}

#[test]
fn validate_rejects_invalid_drift_and_time_rebalance_configs() {
    let bad_drift = Strategy::DriftBandRebalance {
        name: "Too small".to_string(),
        threshold_pct: 0.0,
    };
    assert!(bad_drift.validate().is_err());

    let bad_time_date = Strategy::TimeBasedRebalance {
        name: "Bad date".to_string(),
        schedule: RebalanceSchedule::Interval {
            start_date: "not-a-date".to_string(),
            interval_days: 30,
        },
    };
    assert!(bad_time_date.validate().is_err());

    let bad_time_interval = Strategy::TimeBasedRebalance {
        name: "Zero interval".to_string(),
        schedule: RebalanceSchedule::Interval {
            start_date: "2024-01-01".to_string(),
            interval_days: 0,
        },
    };
    assert!(bad_time_interval.validate().is_err());
}

#[test]
fn drift_band_rebalance_strategy_triggers_only_when_band_breached() {
    let drift_strat = Strategy::DriftBandRebalance {
        name: "Drift ±3%".to_string(),
        threshold_pct: 3.0,
    }
    .validate()
    .expect("valid drift strategy");

    let spec = Portfolio {
        name: "50/50".to_string(),
        slices: vec![ticker_slice("SPY", 50.0), ticker_slice("GLDM", 50.0)],
        strategies: vec![drift_strat],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec!["2024-01-02", "2024-01-03", "2024-01-04"]
        .into_iter()
        .map(String::from)
        .collect();
    let spy_prices = [100.0, 108.0, 115.0];
    let gldm_prices = [100.0, 100.0, 100.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("GLDM".to_string(), &gldm_prices);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");

    // Day 1: SPY=108 -> +1.92% drift (< 3%) -> no trades
    let _pt_ctx1 = make_price_table(&dates, &map, &map);
    let ctx1 = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: _pt_ctx1.dates(),
        prices: &_pt_ctx1,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let p1 = day_prices(&map, 1);
    let (planned1, plan1) = apply_strategies_recursive(live.clone(), &ctx1);
    let after1 = plan1.execute(&planned1, &p1, &dates[1]).expect("rebal1");
    let trades1 = Account::diff_trades(&live, &after1, &p1, &dates[1]).expect("diff1");
    assert!(trades1.is_empty());

    // Day 2: SPY=115 -> +3.49% drift (>= 3%) -> triggers netted Sell SPY / Buy GLDM
    let _pt_ctx2 = make_price_table(&dates, &map, &map);
    let ctx2 = MarketContext {
        day_index: 2,
        sim_start_index: 0,
        dates: _pt_ctx2.dates(),
        prices: &_pt_ctx2,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let p2 = day_prices(&map, 2);
    let (planned2, plan2) = apply_strategies_recursive(after1.clone(), &ctx2);
    let triggers2 = plan2.rebalance_triggers();
    let after2 = plan2.execute(&planned2, &p2, &dates[2]).expect("rebal2");
    let trades2 = Account::diff_trades(&after1, &after2, &p2, &dates[2]).expect("diff2");
    assert_eq!(trades2.len(), 2);
    let trigger = triggers2.first().expect("trigger metadata");
    assert_eq!(trigger.label(), "SPY");
    assert!(trigger.drift_pct().expect("drift pct") > 3.0);
}

#[test]
fn time_based_rebalance_strategy_triggers_on_interval_from_start_date() {
    let time_strat = Strategy::TimeBasedRebalance {
        name: "Every 30d".to_string(),
        schedule: RebalanceSchedule::Interval {
            start_date: "2024-01-10".to_string(),
            interval_days: 30,
        },
    }
    .validate()
    .expect("valid time strategy");

    let spec = Portfolio {
        name: "50/50".to_string(),
        slices: vec![ticker_slice("SPY", 50.0), ticker_slice("GLDM", 50.0)],
        strategies: vec![time_strat],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec![
        "2024-01-02",
        "2024-01-05", // before start_date -> no rebalance despite big drift
        "2024-01-10", // reaches start_date -> rebalance #1
        "2024-01-25", // only 15 days after start_date -> no rebalance
        "2024-02-12", // crosses 2024-01-10 + 30d (2024-02-09) -> rebalance #2
    ]
    .into_iter()
    .map(String::from)
    .collect();
    let spy_prices = [100.0, 150.0, 150.0, 200.0, 200.0];
    let gldm_prices = [100.0, 100.0, 100.0, 100.0, 100.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("GLDM".to_string(), &gldm_prices);

    let p0 = day_prices(&map, 0);
    let mut live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let mut triggered_dates = Vec::new();

    let pt = make_price_table(&dates, &map, &map);
    for day_index in 1..dates.len() {
        let ctx = MarketContext {
            day_index,
            sim_start_index: 0,
            dates: pt.dates(),
            prices: &pt,
            cpi_scale: None,
            twr_drawdown_pct: 0.0,
        };
        let p = day_prices(&map, day_index);
        let (planned, plan) = apply_strategies_recursive(live, &ctx);
        let after = plan
            .execute(&planned, &p, &dates[day_index])
            .expect("rebal");
        let trades = Account::diff_trades(&planned, &after, &p, &dates[day_index]).expect("diff");
        if !trades.is_empty() {
            triggered_dates.push(dates[day_index].clone());
        }
        live = after;
    }

    assert_eq!(triggered_dates, vec!["2024-01-10", "2024-02-12"]);
}

#[test]
fn time_based_rebalance_cadences_trigger_on_calendar_boundaries() {
    let dates: Vec<String> = vec![
        "2024-01-31",
        "2024-02-01", // new month
        "2024-02-15", // same month
        "2024-04-01", // new month + new quarter
        "2024-04-15", // same month + same quarter
        "2025-01-02", // new month + new quarter + new year
    ]
    .into_iter()
    .map(String::from)
    .collect();

    let triggered_for = |cadence: RebalanceCadence| -> Vec<String> {
        (0..dates.len())
            .filter(|&i| should_trigger_cadence_rebalance(cadence, i, &dates))
            .map(|i| dates[i].clone())
            .collect()
    };

    assert_eq!(triggered_for(RebalanceCadence::Daily), dates[1..].to_vec());
    assert_eq!(
        triggered_for(RebalanceCadence::Monthly),
        vec!["2024-02-01", "2024-04-01", "2025-01-02"]
    );
    assert_eq!(
        triggered_for(RebalanceCadence::Quarterly),
        vec!["2024-04-01", "2025-01-02"]
    );
    assert_eq!(triggered_for(RebalanceCadence::Yearly), vec!["2025-01-02"]);
}

#[test]
fn validate_rejects_invalid_risk_parity_and_vol_targeting_configs() {
    let bad_rp = Strategy::RiskParity {
        name: "Short".to_string(),
        vol_lookback_days: 3,
        check_frequency: TrendRebalanceFreq::Weekly,
    };
    assert!(bad_rp.validate().is_err());

    let bad_vt_vol = Strategy::VolatilityTargeting {
        name: "Zero Vol".to_string(),
        target_vol_pct: 0.0,
        vol_lookback_days: 20,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Weekly,
    };
    assert!(bad_vt_vol.validate().is_err());

    let bad_vt_lookback = Strategy::VolatilityTargeting {
        name: "Too Short".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 2,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Weekly,
    };
    assert!(bad_vt_lookback.validate().is_err());
}

#[test]
fn risk_parity_weights_inversely_to_realized_volatility() {
    let rp = Strategy::RiskParity {
        name: "Risk Parity 10d".to_string(),
        vol_lookback_days: 10,
        check_frequency: TrendRebalanceFreq::Daily,
    }
    .validate()
    .expect("valid risk parity");

    let spec = Portfolio {
        name: "Equal Start".to_string(),
        slices: vec![ticker_slice("LOWV", 50.0), ticker_slice("HIV", 50.0)],
        strategies: vec![rp],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = (1..=12).map(|d| format!("2024-01-{d:02}")).collect();
    // LOWV oscillates ±0.5%, HIV oscillates ±3.0% (~6x higher vol)
    let mut lowv = vec![100.0];
    let mut hiv = vec![100.0];
    for i in 1..dates.len() {
        let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
        lowv.push(lowv[i - 1] * (1.0 + sign * 0.005));
        hiv.push(hiv[i - 1] * (1.0 + sign * 0.03));
    }

    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("LOWV".to_string(), &lowv);
    map.insert("HIV".to_string(), &hiv);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 11,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (out_a, plan_a) = apply_strategies_recursive(live.clone(), &ctx);
    let (out_b, plan_b) = apply_strategies_recursive(live, &ctx);
    assert_eq!((&out_a, &plan_a), (&out_b, &plan_b));

    let w_low = out_a.holdings[0].active_target_weight;
    let w_hi = out_a.holdings[1].active_target_weight;
    assert!((w_low + w_hi - 1.0).abs() < 1e-9);
    // ~6x lower vol -> ~6/(6+1) ≈ 85.7% weight in LOWV
    assert!(w_low > 0.80 && w_low < 0.90, "expected ~0.857, got {w_low}");
    assert!(w_hi > 0.10 && w_hi < 0.20, "expected ~0.143, got {w_hi}");
}

#[test]
fn vol_targeting_scales_with_margin_leverage_and_does_not_feedback_decay() {
    let vt_lever = Strategy::VolatilityTargeting {
        name: "Vol Target 15%".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Daily,
    }
    .validate()
    .expect("valid vt");
    let max_lev = Strategy::Leverage {
        name: "Max Leverage 2x".to_string(),
        mode: LeverageMode::MaxLeverage { max_leverage: 2.0 },
        borrow_rate: BorrowRate::RiskFreePlusSpread { spread_pct: 0.0 },
    }
    .validate()
    .expect("valid max lev");

    let spec = Portfolio {
        name: "Calm Bond".to_string(),
        slices: vec![ticker_slice("BOND", 100.0)],
        strategies: vec![vt_lever, max_lev],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = (1..=12).map(|d| format!("2024-01-{d:02}")).collect();
    // ~0.2% daily std -> ~3.2% annualized vol -> 15% / 3.2% > 2.0x -> capped at 2.0x leverage
    let mut bond = vec![100.0];
    for i in 1..dates.len() {
        let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
        bond.push(bond[i - 1] * (1.0 + sign * 0.002));
    }

    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("BOND".to_string(), &bond);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 11,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (planned, plan) = apply_strategies_recursive(live, &ctx);
    assert!((planned.holdings[0].active_target_weight - 2.0).abs() < 1e-6);
    assert!((planned.cash_target_weight + 1.0).abs() < 1e-6);

    let p11 = day_prices(&map, 11);
    let after = plan.execute(&planned, &p11, &dates[11]).expect("rebal");
    let equity_before = after.total_value(&p11, &dates[11]).expect("val");
    assert!(after.cash < -9_000.0, "margin loan should be negative cash");
    let cash_before = after.cash;
    let after = after.accrue_cash(0.05 / 252.0);
    assert!(
        after.cash < cash_before,
        "margin loan should accrue financing cost"
    );
    assert!(after.total_value(&p11, &dates[11]).expect("val") < equity_before);

    // Now verify high-vol de-levering does NOT compound-decay across consecutive check days
    let vt_delever = Strategy::VolatilityTargeting {
        name: "Vol Target 10%".to_string(),
        target_vol_pct: 10.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Daily,
    }
    .validate()
    .expect("valid vt");
    let hi_spec = Portfolio {
        name: "Wild Stock".to_string(),
        slices: vec![ticker_slice("WILD", 100.0)],
        strategies: vec![vt_delever],
    }
    .validate()
    .expect("valid");
    let mut wild = vec![100.0];
    for i in 1..dates.len() {
        let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
        wild.push(wild[i - 1] * (1.0 + sign * 0.02)); // ~31.7% ann vol -> ~0.31x weight
    }
    let mut wild_map: BTreeMap<String, &[f64]> = BTreeMap::new();
    wild_map.insert("WILD".to_string(), &wild);
    let wp0 = day_prices(&wild_map, 0);
    let wlive = Account::from_portfolio(&hi_spec, 10_000.0, &wp0, &dates[0]).expect("init");
    let _pt_wctx = make_price_table(&dates, &wild_map, &wild_map);
    let wctx = MarketContext {
        day_index: 11,
        sim_start_index: 0,
        dates: _pt_wctx.dates(),
        prices: &_pt_wctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let (pass1, _) = apply_strategies_recursive(wlive, &wctx);
    let w1 = pass1.holdings[0].active_target_weight;
    let (pass2, _) = apply_strategies_recursive(pass1, &wctx);
    let w2 = pass2.holdings[0].active_target_weight;
    assert!(w1 > 0.20 && w1 < 0.45, "expected ~0.31, got {w1}");
    assert!(
        (w1 - w2).abs() < 1e-9,
        "second pass must not feedback-decay: w1={w1}, w2={w2}"
    );
}

#[test]
fn prometheus_pipeline_risk_parity_trend_and_breadth_vol_target_composes() {
    let rp = Strategy::RiskParity {
        name: "RP".to_string(),
        vol_lookback_days: 10,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let trend = Strategy::TrendFollowing {
        name: "Trend".to_string(),
        fast_lookback_days: 2,
        slow_lookback_days: 6,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    let vt_breadth = Strategy::VolatilityTargeting {
        name: "VT Breadth".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let vt_fixed = Strategy::VolatilityTargeting {
        name: "VT Fixed".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::Fixed,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let max_lev = Strategy::Leverage {
        name: "Max Leverage 3x".to_string(),
        mode: LeverageMode::MaxLeverage { max_leverage: 3.0 },
        borrow_rate: BorrowRate::default(),
    };

    let spec_breadth = Portfolio {
        name: "Prometheus".to_string(),
        slices: vec![ticker_slice("UP", 50.0), ticker_slice("DOWN", 50.0)],
        strategies: vec![rp.clone(), trend.clone(), vt_breadth, max_lev.clone()],
    }
    .validate()
    .expect("valid");
    let spec_fixed = Portfolio {
        name: "Prometheus Fixed".to_string(),
        slices: vec![ticker_slice("UP", 50.0), ticker_slice("DOWN", 50.0)],
        strategies: vec![rp, trend, vt_fixed, max_lev],
    }
    .validate()
    .expect("valid");

    let dates: Vec<String> = (1..=12).map(|d| format!("2024-01-{d:02}")).collect();
    // UP climbs with modest volatility (~15% ann vol); DOWN steadily falls
    let up = [
        100.0, 101.5, 100.8, 102.3, 101.6, 103.2, 102.5, 104.1, 103.4, 105.0, 104.3, 106.0,
    ];
    let down = [
        100.0, 99.0, 98.5, 97.0, 96.2, 95.0, 94.1, 93.0, 92.2, 91.0, 90.2, 89.0,
    ];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("UP".to_string(), &up);
    map.insert("DOWN".to_string(), &down);

    let p0 = day_prices(&map, 0);
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 11,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (out_breadth, _) = apply_strategies_recursive(
        Account::from_portfolio(&spec_breadth, 10_000.0, &p0, &dates[0]).expect("init"),
        &ctx,
    );
    let (out_fixed, _) = apply_strategies_recursive(
        Account::from_portfolio(&spec_fixed, 10_000.0, &p0, &dates[0]).expect("init"),
        &ctx,
    );

    // DOWN is flat (0%) in both; UP gets exactly half the weight under breadth scaling (breadth = 0.5)
    assert!(out_breadth.holdings[1].active_target_weight.abs() < 1e-9);
    assert!(out_fixed.holdings[1].active_target_weight.abs() < 1e-9);
    let up_breadth = out_breadth.holdings[0].active_target_weight;
    let up_fixed = out_fixed.holdings[0].active_target_weight;
    assert!(up_breadth > 0.1);
    assert!(
        ((up_fixed / up_breadth) - 2.0).abs() < 1e-6,
        "expected fixed/breadth ratio 2.0, got {} ({up_fixed} vs {up_breadth})",
        up_fixed / up_breadth
    );
}

#[test]
fn prometheus_multi_day_regime_cycle_preserves_base_weights_and_avoids_leverage_compounding() {
    let rp = Strategy::RiskParity {
        name: "RP 10d".to_string(),
        vol_lookback_days: 10,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let trend = Strategy::TrendFollowing {
        name: "Trend 2d/6d".to_string(),
        fast_lookback_days: 2,
        slow_lookback_days: 6,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    let vt = Strategy::VolatilityTargeting {
        name: "VT 15%".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let max_lev = Strategy::Leverage {
        name: "Max Leverage 3x".to_string(),
        mode: LeverageMode::MaxLeverage { max_leverage: 3.0 },
        borrow_rate: BorrowRate::default(),
    };

    let spec = Portfolio {
        name: "Prometheus Multi-Day".to_string(),
        slices: vec![ticker_slice("CALM", 50.0), ticker_slice("CYCLICAL", 50.0)],
        strategies: vec![rp, trend, vt, max_lev],
    }
    .validate()
    .expect("valid prometheus spec");

    // 30 consecutive trading days across 3 market regimes:
    //   Days  0..=14 (Phase 1): Both CALM (low vol) and CYCLICAL (higher vol) trend up
    //   Days 15..=21 (Phase 2): CYCLICAL enters a sharp downtrend while CALM keeps rising
    //   Days 22..=29 (Phase 3): CYCLICAL recovers into a sustained uptrend
    let dates: Vec<String> = (1..=30).map(|d| format!("2024-01-{d:02}")).collect();
    let mut calm = vec![100.0];
    let mut cyclical = vec![100.0];
    for i in 1..dates.len() {
        let calm_ret = if i % 2 == 0 { 0.005 } else { -0.001 };
        calm.push(calm[i - 1] * (1.0 + calm_ret));

        let cyc_ret = if i <= 14 {
            if i % 2 == 0 { 0.018 } else { -0.010 }
        } else if i <= 21 {
            if i % 2 == 0 { -0.020 } else { -0.008 }
        } else if i % 2 == 0 {
            0.025
        } else {
            0.005
        };
        cyclical.push(cyclical[i - 1] * (1.0 + cyc_ret));
    }

    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("CALM".to_string(), &calm);
    map.insert("CYCLICAL".to_string(), &cyclical);

    let p0 = day_prices(&map, 0);
    let mut live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");

    let mut phase1_day14 = None;
    let mut phase1_day14_reapplied = None;
    let mut phase2_day21 = None;

    let pt = make_price_table(&dates, &map, &map);
    for day_index in 1..dates.len() {
        let ctx = MarketContext {
            day_index,
            sim_start_index: 0,
            dates: pt.dates(),
            prices: &pt,
            cpi_scale: None,
            twr_drawdown_pct: 0.0,
        };
        let (planned, plan) = apply_strategies_recursive(live, &ctx);

        if day_index == 14 {
            phase1_day14 = Some(planned.clone());
            // Re-running the full pipeline on the same day must be idempotent (no leverage compounding)
            phase1_day14_reapplied = Some(apply_strategies_recursive(planned.clone(), &ctx).0);
        }
        if day_index == 21 {
            phase2_day21 = Some(planned.clone());
        }

        let prices = day_prices(&map, day_index);
        live = plan
            .execute(&planned, &prices, &dates[day_index])
            .expect("rebal");
    }

    // Phase 1 (Day 14): Both trending up -> Risk Parity favors CALM, Vol Target levers > 100%
    let p1 = phase1_day14.expect("phase 1 snapshot");
    let p1_again = phase1_day14_reapplied.expect("phase 1 reapplied snapshot");
    assert!((p1.holdings[0].exposure_scale - 1.0).abs() < 1e-9);
    assert!((p1.holdings[1].exposure_scale - 1.0).abs() < 1e-9);
    assert!(
        p1.holdings[0].base_target_weight > p1.holdings[1].base_target_weight,
        "risk parity should give lower-vol CALM a larger base weight"
    );
    let p1_gross = p1.holdings[0].active_target_weight + p1.holdings[1].active_target_weight;
    assert!(
        p1_gross > 1.2,
        "vol targeting should lever diversified low-vol portfolio > 1.2x, got {p1_gross}"
    );
    assert!(
        p1.cash_target_weight < -0.2,
        "leverage above 100% should be funded by negative cash target (margin)"
    );
    assert!(
        (p1.holdings[0].active_target_weight - p1_again.holdings[0].active_target_weight).abs()
            < 1e-9
            && (p1.holdings[1].active_target_weight - p1_again.holdings[1].active_target_weight)
                .abs()
                < 1e-9,
        "repeated vol-target application must not compound leverage from previous active_target_weight"
    );

    // Phase 2 (Day 21): CYCLICAL is flat (signal = 0, active = 0), yet base_target_weight stays intact
    let p2 = phase2_day21.expect("phase 2 snapshot");
    assert!((p2.holdings[0].exposure_scale - 1.0).abs() < 1e-9);
    assert!(p2.holdings[1].exposure_scale.abs() < 1e-9);
    assert!(
        p2.holdings[1].active_target_weight.abs() < 1e-9,
        "downtrending CYCLICAL should have 0% active weight"
    );
    assert!(
        p2.holdings[1].base_target_weight > 0.05,
        "3-weight separation must preserve CYCLICAL's base_target_weight ({}) while flat so it can re-enter",
        p2.holdings[1].base_target_weight
    );
    assert!(
        (p2.holdings[0].base_target_weight + p2.holdings[1].base_target_weight - 1.0).abs() < 1e-9
    );

    // Phase 3 (Day 29): CYCLICAL recovers into an uptrend and re-enters cleanly
    assert!((live.holdings[0].exposure_scale - 1.0).abs() < 1e-9);
    assert!((live.holdings[1].exposure_scale - 1.0).abs() < 1e-9);
    assert!(
        live.holdings[1].active_target_weight > 0.15,
        "CYCLICAL should re-enter once its trend turns positive again, got {}",
        live.holdings[1].active_target_weight
    );
    assert!(
        live.holdings[0].base_target_weight > live.holdings[1].base_target_weight,
        "risk parity ordering should still hold after recovery"
    );
}

#[test]
fn strategies_execute_in_canonical_phase_order_regardless_of_attachment_order() {
    let dca = Strategy::Dca {
        name: "DCA".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 100.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    };
    let rp = Strategy::RiskParity {
        name: "RP".to_string(),
        vol_lookback_days: 10,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let trend = Strategy::TrendFollowing {
        name: "Trend".to_string(),
        fast_lookback_days: 2,
        slow_lookback_days: 6,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    let vt = Strategy::VolatilityTargeting {
        name: "VT".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Daily,
    };
    let drift = Strategy::DriftBandRebalance {
        name: "Drift 3%".to_string(),
        threshold_pct: 3.0,
    };

    // 1. Scrambled order in Portfolio::validate() normalizes into canonical phase order:
    //    CashFlow -> BaseAllocation -> SignalOverlay -> RiskScaling -> RebalanceCheck
    let scrambled = Portfolio {
        name: "Scrambled".to_string(),
        slices: vec![ticker_slice("UP", 50.0), ticker_slice("DOWN", 50.0)],
        strategies: vec![
            drift.clone(),
            vt.clone(),
            trend.clone(),
            rp.clone(),
            dca.clone(),
        ],
    }
    .validate()
    .expect("valid scrambled spec");

    let names: Vec<&str> = scrambled.strategies.iter().map(Strategy::name).collect();
    assert_eq!(names, vec!["DCA", "RP", "Trend", "VT", "Drift 3%"]);

    // 2. Reversed Prometheus [VT, Trend, RP] produces the exact same target weights as [RP, Trend, VT]
    let canonical_prom = Portfolio {
        name: "Prometheus".to_string(),
        slices: vec![ticker_slice("UP", 50.0), ticker_slice("DOWN", 50.0)],
        strategies: vec![rp.clone(), trend.clone(), vt.clone()],
    }
    .validate()
    .expect("valid canonical");

    let reversed_prom = Portfolio {
        name: "Prometheus".to_string(),
        slices: vec![ticker_slice("UP", 50.0), ticker_slice("DOWN", 50.0)],
        strategies: vec![vt, trend, rp],
    }
    .validate()
    .expect("valid reversed");

    let dates: Vec<String> = (1..=12).map(|d| format!("2024-01-{d:02}")).collect();
    let up = [
        100.0, 101.5, 100.8, 102.3, 101.6, 103.2, 102.5, 104.1, 103.4, 105.0, 104.3, 106.0,
    ];
    let down = [
        100.0, 99.0, 98.5, 97.0, 96.2, 95.0, 94.1, 93.0, 92.2, 91.0, 90.2, 89.0,
    ];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("UP".to_string(), &up);
    map.insert("DOWN".to_string(), &down);

    let p0 = day_prices(&map, 0);
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 11,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let out_canonical = apply_strategies_recursive(
        Account::from_portfolio(&canonical_prom, 10_000.0, &p0, &dates[0]).expect("init"),
        &ctx,
    );
    let out_reversed = apply_strategies_recursive(
        Account::from_portfolio(&reversed_prom, 10_000.0, &p0, &dates[0]).expect("init"),
        &ctx,
    );

    assert_eq!(out_canonical, out_reversed);
}

#[test]
fn dca_water_fills_most_underweight_slice_first_then_equalized_slices_then_all_at_target() {
    let dates: Vec<String> = vec!["2024-01-31", "2024-02-01"]
        .into_iter()
        .map(String::from)
        .collect();
    // Initial $10,000 at 50/40/10 -> A=$5000, B=$4000, C=$1000.
    // On 2024-02-01: A=$4800 (r=9600), B=$4400 (r=11000), C=$900 (r=9000, most underweight).
    let a_prices = [100.0, 96.0];
    let b_prices = [100.0, 110.0];
    let c_prices = [100.0, 90.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("A".to_string(), &a_prices);
    map.insert("B".to_string(), &b_prices);
    map.insert("C".to_string(), &c_prices);
    let p0 = day_prices(&map, 0);
    let p1 = day_prices(&map, 1);
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let run_case = |amount: f64| {
        let dca = Strategy::Dca {
            name: format!("Monthly +${amount}"),
            direction: CashFlowDirection::Contribute,
            amount,
            frequency: DcaFrequency::Monthly,
            end_date: None,
            annual_growth_pct: 0.0,
            inflation_indexed: false,
        }
        .validate()
        .expect("valid dca");
        let spec = Portfolio {
            name: "WaterFill".to_string(),
            slices: vec![
                ticker_slice("A", 50.0),
                ticker_slice("B", 40.0),
                ticker_slice("C", 10.0),
            ],
            strategies: vec![dca],
        }
        .validate()
        .expect("valid spec");
        let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
        let (planned, plan) = apply_strategies_recursive(live.clone(), &ctx);
        let triggers = plan.rebalance_triggers();
        let after = plan.execute(&planned, &p1, &dates[1]).expect("rebalance");
        let trades = Account::diff_trades(&live, &after, &p1, &dates[1]).expect("diff");
        (after, trades, triggers)
    };

    // 1) Small deposit ($40): goes 100% into most-underweight C (r=9000 < r_A=9600)
    let (_small_p, small_trades, small_triggers) = run_case(40.0);
    assert!(small_triggers.is_empty());
    assert_eq!(small_trades.len(), 1);
    assert_eq!(small_trades[0].ticker, "C");
    assert_eq!(small_trades[0].side, TradeSide::Buy);
    assert!((small_trades[0].dollar_amount - 40.0).abs() < 1e-6);

    // 2) Medium deposit ($360): $60 lifts C to r=9600 (matching A), then $300 splits 50:10
    //    ($250 to A, $50 to C -> total A=+$250, B=$0, C=+$110).
    let (_med_p, medium_trades, medium_triggers) = run_case(360.0);
    assert!(medium_triggers.is_empty());
    assert!(medium_trades.iter().all(|t| t.side == TradeSide::Buy));
    let buy_of = |trades: &[crate::portfolio::Trade], sym: &str| {
        trades
            .iter()
            .find(|t| t.ticker == sym)
            .map_or(0.0, |t| t.dollar_amount)
    };
    assert!((buy_of(&medium_trades, "A") - 250.0).abs() < 1e-6);
    assert!((buy_of(&medium_trades, "B") - 0.0).abs() < 1e-6);
    assert!((buy_of(&medium_trades, "C") - 110.0).abs() < 1e-6);

    // 3) Large deposit ($1,900): $900 brings A (+$700) & C (+$200) up to B's level (r=11000),
    //    then remaining $1,000 deploys at exact 50/40/10 -> final values $6000 / $4800 / $1200.
    let (large_p, large_trades, large_triggers) = run_case(1_900.0);
    assert!(large_triggers.is_empty());
    assert!(large_trades.iter().all(|t| t.side == TradeSide::Buy));
    assert!((buy_of(&large_trades, "A") - 1_200.0).abs() < 1e-6);
    assert!((buy_of(&large_trades, "B") - 400.0).abs() < 1e-6);
    assert!((buy_of(&large_trades, "C") - 300.0).abs() < 1e-6);
    let weights = large_p.leaf_weights_pct(&p1, &dates[1]).expect("weights");
    assert!((weights["A"] - 50.0).abs() < 1e-6);
    assert!((weights["B"] - 40.0).abs() < 1e-6);
    assert!((weights["C"] - 10.0).abs() < 1e-6);
}

#[test]
fn dca_withdrawal_drains_most_overweight_slice_first_before_selling_others() {
    let dca_out = Strategy::Dca {
        name: "Monthly -$1.5k".to_string(),
        direction: CashFlowDirection::Withdraw,
        amount: 1_500.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    }
    .validate()
    .expect("valid dca");

    let spec = Portfolio {
        name: "Smart Withdraw".to_string(),
        slices: vec![ticker_slice("SPY", 50.0), ticker_slice("GLDM", 50.0)],
        strategies: vec![dca_out],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec!["2024-01-31", "2024-02-01"]
        .into_iter()
        .map(String::from)
        .collect();
    // SPY rises to $6,000 (overweight), GLDM stays $4,000 -> -$1,500 should sell SPY only.
    let spy_prices = [100.0, 120.0];
    let gldm_prices = [100.0, 80.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("GLDM".to_string(), &gldm_prices);

    let p0 = day_prices(&map, 0);
    let p1 = day_prices(&map, 1);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (planned, plan) = apply_strategies_recursive(live.clone(), &ctx);
    let triggers = plan.rebalance_triggers();
    let after = plan.execute(&planned, &p1, &dates[1]).expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p1, &dates[1]).expect("diff");
    assert!(triggers.is_empty());
    assert_eq!(trades.len(), 1);
    assert_eq!(trades[0].ticker, "SPY");
    assert_eq!(trades[0].side, TradeSide::Sell);
    assert!((trades[0].dollar_amount - 1_500.0).abs() < 1e-6);
}

#[test]
fn dca_water_filling_heals_drift_and_prevents_unnecessary_drift_band_rebalance() {
    let dca_in = Strategy::Dca {
        name: "Monthly +$600".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 600.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    }
    .validate()
    .expect("valid dca");
    let drift = Strategy::DriftBandRebalance {
        name: "Drift ±3%".to_string(),
        threshold_pct: 3.0,
    }
    .validate()
    .expect("valid drift");

    let spec = Portfolio {
        name: "DCA Heals Drift".to_string(),
        slices: vec![ticker_slice("SPY", 60.0), ticker_slice("GLDM", 40.0)],
        strategies: vec![dca_in, drift],
    }
    .validate()
    .expect("valid spec");

    let dates: Vec<String> = vec!["2024-01-31", "2024-02-01"]
        .into_iter()
        .map(String::from)
        .collect();
    // Pre-DCA: SPY=$6,960 (63.5%), GLDM=$4,000 (36.5%) -> ±3.5% drift (would breach ±3% band!).
    // After +$600 water-filled into GLDM: SPY=$6,960 (60.2%), GLDM=$4,600 (39.8%) -> ±0.2% drift!
    let spy_prices = [100.0, 116.0];
    let gldm_prices = [100.0, 100.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy_prices);
    map.insert("GLDM".to_string(), &gldm_prices);

    let p0 = day_prices(&map, 0);
    let p1 = day_prices(&map, 1);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");
    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    let (planned, plan) = apply_strategies_recursive(live.clone(), &ctx);
    let triggers = plan.rebalance_triggers();
    let after = plan.execute(&planned, &p1, &dates[1]).expect("rebalance");
    let trades = Account::diff_trades(&live, &after, &p1, &dates[1]).expect("diff");

    // No drift-band rebalance triggered and zero taxable SPY sells!
    assert!(
        triggers.is_empty(),
        "DCA water-filling should have healed drift below ±3%, got {:?}",
        triggers
    );
    assert_eq!(trades.len(), 1);
    assert_eq!(trades[0].ticker, "GLDM");
    assert_eq!(trades[0].side, TradeSide::Buy);
    assert!((trades[0].dollar_amount - 600.0).abs() < 1e-6);
}

#[test]
fn per_slice_trend_strategies_run_independently_and_propagate_exposure_to_parent_vol_target() {
    let vt_sleeve = Portfolio {
        name: "VT".to_string(),
        slices: vec![ticker_slice("VT", 100.0)],
        strategies: vec![
            Strategy::TrendFollowing {
                name: "Trend 5/20d Monthly".to_string(),
                fast_lookback_days: 5,
                slow_lookback_days: 20,
                check_frequency: TrendRebalanceFreq::Monthly,
                cash_ticker: None,
            }
            .validate()
            .expect("valid vt trend"),
        ],
    };
    let gldm_sleeve = Portfolio {
        name: "GLDM".to_string(),
        slices: vec![ticker_slice("GLDM", 100.0)],
        strategies: vec![
            Strategy::TrendFollowing {
                name: "Trend 3/10d Weekly".to_string(),
                fast_lookback_days: 3,
                slow_lookback_days: 10,
                check_frequency: TrendRebalanceFreq::Weekly,
                cash_ticker: None,
            }
            .validate()
            .expect("valid gldm trend"),
        ],
    };
    let ibit_sleeve = Portfolio {
        name: "IBIT".to_string(),
        slices: vec![ticker_slice("IBIT", 100.0)],
        strategies: vec![
            Strategy::TrendFollowing {
                name: "Trend 2/5d Daily".to_string(),
                fast_lookback_days: 2,
                slow_lookback_days: 5,
                check_frequency: TrendRebalanceFreq::Daily,
                cash_ticker: None,
            }
            .validate()
            .expect("valid ibit trend"),
        ],
    };
    let parent_vol = Strategy::VolatilityTargeting {
        name: "Vol Target 15%".to_string(),
        target_vol_pct: 15.0,
        vol_lookback_days: 10,
        target_mode: VolTargetMode::BreadthScaled,
        check_frequency: TrendRebalanceFreq::Weekly,
    }
    .validate()
    .expect("valid vol target");

    let spec = Portfolio {
        name: "Multi-Timeframe Trend".to_string(),
        slices: vec![
            PortfolioSlice {
                target: AllocationTarget::Portfolio {
                    portfolio: Box::new(vt_sleeve),
                },
                weight: 60.0,
            },
            PortfolioSlice {
                target: AllocationTarget::Portfolio {
                    portfolio: Box::new(gldm_sleeve),
                },
                weight: 30.0,
            },
            PortfolioSlice {
                target: AllocationTarget::Portfolio {
                    portfolio: Box::new(ibit_sleeve),
                },
                weight: 10.0,
            },
        ],
        strategies: vec![
            parent_vol,
            Strategy::Leverage {
                name: "Max Leverage 2x".to_string(),
                mode: LeverageMode::MaxLeverage { max_leverage: 2.0 },
                borrow_rate: BorrowRate::default(),
            },
        ],
    }
    .validate()
    .expect("valid spec");

    // 30 weekday dates spanning multiple weeks (Mon..Fri)
    let mut dates = Vec::new();
    let mut d = NaiveDate::from_ymd_opt(2024, 1, 1).expect("date");
    while dates.len() < 30 {
        if d.weekday().num_days_from_monday() < 5 {
            dates.push(d.format("%Y-%m-%d").to_string());
        }
        d = d.succ_opt().expect("next date");
    }

    // VT and GLDM trend smoothly upward (with tiny oscillation so volatility is positive);
    // IBIT trends up until day 18, crashes through day 23 (risk-off on Mon day 20), then rebounds sharply on day 26 (mid-week, non-VolTarget day).
    let mut vt = Vec::with_capacity(30);
    let mut gldm = Vec::with_capacity(30);
    let mut ibit = Vec::with_capacity(30);
    for i in 0..30 {
        let wiggle = if i % 2 == 0 { 1.005 } else { 0.998 };
        vt.push(100.0 * (1.004_f64).powi(i) * wiggle);
        gldm.push(100.0 * (1.003_f64).powi(i) * (if i % 2 == 0 { 0.997 } else { 1.006 }));
        let ibit_val = if i <= 16 {
            100.0 * (1.01_f64).powi(i)
        } else if i <= 23 {
            100.0 * (1.01_f64).powi(16) * (0.93_f64).powi(i - 16)
        } else {
            100.0 * (1.01_f64).powi(16) * (0.93_f64).powi(7) * (1.20_f64).powi(i - 23)
        };
        ibit.push(ibit_val);
    }

    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("VT".to_string(), &vt);
    map.insert("GLDM".to_string(), &gldm);
    map.insert("IBIT".to_string(), &ibit);

    let p0 = day_prices(&map, 0);
    let mut live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");

    // Advance through day 20 (Monday: Weekly VolTarget runs while IBIT 2/5d Daily is risk-off)
    for day_idx in 1..=20 {
        let _pt_ctx = make_price_table(&dates, &map, &map);
        let ctx = MarketContext {
            day_index: day_idx,
            sim_start_index: 0,
            dates: _pt_ctx.dates(),
            prices: &_pt_ctx,
            cpi_scale: None,
            twr_drawdown_pct: 0.0,
        };
        let (planned, plan) = apply_strategies_recursive(live, &ctx);
        let dp = day_prices(&map, day_idx);
        live = if plan.needs_rebalance() {
            plan.execute(&planned, &dp, &dates[day_idx])
                .expect("execute")
        } else {
            planned
        };
    }

    // On day 20, IBIT is risk-off -> parent VolTarget must set IBIT active_target_weight to 0
    // and reflect 2/3 breadth (not 3/3) so IBIT has 0 shares.
    assert!(
        live.holdings[2].active_target_weight.abs() < 1e-9,
        "parent VolTarget should exclude risk-off IBIT sub-portfolio, got active_target_weight={}",
        live.holdings[2].active_target_weight
    );
    let weights_day20 = live
        .leaf_weights_pct(&day_prices(&map, 20), &dates[20])
        .expect("weights");
    assert!(
        weights_day20.get("IBIT").copied().unwrap_or(0.0) < 0.01,
        "IBIT should be 0% when its slice trend is risk-off, got {:?}",
        weights_day20
    );
    assert!(weights_day20["VT"] > 20.0 && weights_day20["GLDM"] > 10.0);

    // Advance through day 27 (mid-week Wednesday/Thursday after IBIT rebounds sharply):
    // IBIT's daily trend turns back ON even though Weekly VolTarget didn't fire on that mid-week day,
    // so IBIT must re-enter rather than staying stranded at $0.
    for day_idx in 21..=27 {
        let _pt_ctx = make_price_table(&dates, &map, &map);
        let ctx = MarketContext {
            day_index: day_idx,
            sim_start_index: 0,
            dates: _pt_ctx.dates(),
            prices: &_pt_ctx,
            cpi_scale: None,
            twr_drawdown_pct: 0.0,
        };
        let (planned, plan) = apply_strategies_recursive(live, &ctx);
        let dp = day_prices(&map, day_idx);
        live = if plan.needs_rebalance() {
            plan.execute(&planned, &dp, &dates[day_idx])
                .expect("execute")
        } else {
            planned
        };
    }

    let weights_day27 = live
        .leaf_weights_pct(&day_prices(&map, 27), &dates[27])
        .expect("weights");
    assert!(
        weights_day27.get("IBIT").copied().unwrap_or(0.0) > 5.0,
        "IBIT should re-enter on mid-week trend recovery, got {:?}",
        weights_day27
    );
}

#[test]
fn parent_trend_following_respects_per_slice_trend_override() {
    let ibit_override = Portfolio {
        name: "IBIT".to_string(),
        slices: vec![ticker_slice("IBIT", 100.0)],
        strategies: vec![
            Strategy::TrendFollowing {
                name: "Trend 2/4d Daily".to_string(),
                fast_lookback_days: 2,
                slow_lookback_days: 4,
                check_frequency: TrendRebalanceFreq::Daily,
                cash_ticker: None,
            }
            .validate()
            .expect("valid ibit trend"),
        ],
    };
    let parent_trend = Strategy::TrendFollowing {
        name: "Trend 5/15d Daily".to_string(),
        fast_lookback_days: 5,
        slow_lookback_days: 15,
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    }
    .validate()
    .expect("valid parent trend");

    let spec = Portfolio {
        name: "Parent + Slice Override".to_string(),
        slices: vec![
            ticker_slice("VT", 70.0),
            PortfolioSlice {
                target: AllocationTarget::Portfolio {
                    portfolio: Box::new(ibit_override),
                },
                weight: 30.0,
            },
        ],
        strategies: vec![parent_trend],
    }
    .validate()
    .expect("valid spec");

    let mut dates = Vec::new();
    let mut d = NaiveDate::from_ymd_opt(2024, 1, 2).expect("date");
    while dates.len() < 20 {
        if d.weekday().num_days_from_monday() < 5 {
            dates.push(d.format("%Y-%m-%d").to_string());
        }
        d = d.succ_opt().expect("next date");
    }

    // Both VT and IBIT fall from 100 -> 60 over days 0..=15.
    // On days 16..=19: VT keeps falling (58..52 -> risk-off on parent 5/15d),
    // while IBIT rebounds 60 -> 70 (UP over 2d & 4d, still DOWN vs day 4 (90) on parent 15d).
    let mut vt = Vec::with_capacity(20);
    let mut ibit = Vec::with_capacity(20);
    for i in 0..20 {
        if i <= 15 {
            let v = 100.0 - (i as f64) * 2.5;
            vt.push(v);
            ibit.push(v);
        } else {
            vt.push(60.0 - ((i - 15) as f64) * 2.0);
            ibit.push(60.0 + ((i - 15) as f64) * 2.5);
        }
    }

    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("VT".to_string(), &vt);
    map.insert("IBIT".to_string(), &ibit);

    let p0 = day_prices(&map, 0);
    let live = Account::from_portfolio(&spec, 10_000.0, &p0, &dates[0]).expect("init");

    let _pt_ctx = make_price_table(&dates, &map, &map);
    let ctx = MarketContext {
        day_index: 19,
        sim_start_index: 0,
        dates: _pt_ctx.dates(),
        prices: &_pt_ctx,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };
    let (planned, plan) = apply_strategies_recursive(live, &ctx);
    let dp = day_prices(&map, 19);
    let after = plan.execute(&planned, &dp, &dates[19]).expect("execute");
    let weights = after.leaf_weights_pct(&dp, &dates[19]).expect("weights");

    // VT follows parent 5/15d trend -> risk-off (0%)
    assert!(
        weights.get("VT").copied().unwrap_or(0.0) < 0.01,
        "VT should be 0% under parent trend, got {:?}",
        weights
    );
    // IBIT overrides with 2/4d trend -> fully invested (~30% of total portfolio, NOT halved by parent 15d)
    assert!(
        (weights.get("IBIT").copied().unwrap_or(0.0) - 30.0).abs() < 2.0,
        "IBIT slice override (2/4d UP) must not be clobbered by parent 5/15d trend, got {:?}",
        weights
    );
}

#[test]
fn invariant_value_conservation_and_netted_trade_accounting_across_all_strategies() {
    use crate::test_support::{
        TestMarket, calendar_rebalance, dca_contribute, dca_withdraw, drift_band, portfolio,
        risk_parity, trend_following, vol_targeting,
    };
    use std::collections::HashSet;

    // 30-day multi-regime market: uptrend -> crash -> sharp rebound across 4 distinct assets
    let mut vt = Vec::with_capacity(30);
    let mut gldm = Vec::with_capacity(30);
    let mut ibit = Vec::with_capacity(30);
    let mut dbmf = Vec::with_capacity(30);
    for i in 0..30 {
        let wiggle = if i % 2 == 0 { 1.007 } else { 0.996 };
        vt.push(100.0 * (1.003_f64).powi(i) * wiggle);
        gldm.push(100.0 * (1.002_f64).powi(i) * (if i % 2 == 0 { 0.995 } else { 1.008 }));
        let ibit_val = if i <= 12 {
            100.0 * (1.015_f64).powi(i)
        } else if i <= 21 {
            100.0 * (1.015_f64).powi(12) * (0.92_f64).powi(i - 12)
        } else {
            100.0 * (1.015_f64).powi(12) * (0.92_f64).powi(9) * (1.14_f64).powi(i - 21)
        };
        ibit.push(ibit_val);
        dbmf.push(50.0 * (if i % 3 == 0 { 1.012 } else { 0.996_f64 }).powi(i));
    }

    let market = TestMarket::weekdays("2024-01-01", 30)
        .with_prices("VT", vt)
        .with_prices("GLDM", gldm)
        .with_prices("IBIT", ibit)
        .with_prices("DBMF", dbmf);

    let sleeve_a = portfolio("Sleeve A")
        .ticker("VT", 50.0)
        .ticker("GLDM", 50.0)
        .strategy(drift_band(3.0))
        .build();
    let sleeve_b = portfolio("Sleeve B")
        .ticker("GLDM", 50.0)
        .ticker("DBMF", 50.0)
        .strategy(drift_band(3.0))
        .build();

    let scenarios = vec![
        portfolio("Flat Drift")
            .ticker("VT", 60.0)
            .ticker("GLDM", 40.0)
            .strategy(drift_band(3.0))
            .build(),
        portfolio("Overlapping Sleeves")
            .sub(sleeve_a, 50.0)
            .sub(sleeve_b, 50.0)
            .strategy(drift_band(3.0))
            .build(),
        portfolio("Prometheus Full")
            .ticker("VT", 50.0)
            .ticker("GLDM", 30.0)
            .ticker("IBIT", 20.0)
            .strategies([
                risk_parity(10, TrendRebalanceFreq::Weekly),
                trend_following(3, 8, TrendRebalanceFreq::Weekly),
                vol_targeting(
                    15.0,
                    10,
                    VolTargetMode::BreadthScaled,
                    TrendRebalanceFreq::Weekly,
                ),
                Strategy::Leverage {
                    name: "Max Leverage 2x".to_string(),
                    mode: LeverageMode::MaxLeverage { max_leverage: 2.0 },
                    borrow_rate: BorrowRate::default(),
                },
                drift_band(3.0),
            ])
            .build(),
        portfolio("Per-Slice Multi-TF + VolTarget")
            .ticker_with_strategies(
                "VT",
                60.0,
                vec![trend_following(5, 15, TrendRebalanceFreq::Monthly)],
            )
            .ticker_with_strategies(
                "GLDM",
                30.0,
                vec![trend_following(3, 10, TrendRebalanceFreq::Weekly)],
            )
            .ticker_with_strategies(
                "IBIT",
                10.0,
                vec![trend_following(2, 5, TrendRebalanceFreq::Daily)],
            )
            .strategy(vol_targeting(
                15.0,
                10,
                VolTargetMode::BreadthScaled,
                TrendRebalanceFreq::Weekly,
            ))
            .strategy(Strategy::Leverage {
                name: "Max Leverage 2x".to_string(),
                mode: LeverageMode::MaxLeverage { max_leverage: 2.0 },
                borrow_rate: BorrowRate::default(),
            })
            .build(),
        portfolio("DCA In + Drift")
            .ticker("VT", 60.0)
            .ticker("IBIT", 40.0)
            .strategies([dca_contribute(500.0, DcaFrequency::Weekly), drift_band(3.0)])
            .build(),
        portfolio("DCA Out + Calendar")
            .ticker("VT", 50.0)
            .ticker("GLDM", 50.0)
            .strategies([
                dca_withdraw(400.0, DcaFrequency::Weekly),
                calendar_rebalance(RebalanceCadence::Monthly),
            ])
            .build(),
    ];

    for spec in &scenarios {
        let mut account = market.init_account(spec, 10_000.0);
        for day_idx in 1..market.dates.len() {
            let pre_day_val = account
                .total_value(&market.prices_on(day_idx), &market.dates[day_idx])
                .expect("pre_day_val");
            let out = market.step_day(account, day_idx);

            let planned_val = out
                .planned
                .total_value(&out.prices, &out.date)
                .expect("planned_val");
            let after_val = out
                .after
                .total_value(&out.prices, &out.date)
                .expect("after_val");

            // Invariant 1: Planning only changes total value by external cash_flow.
            assert!(
                (planned_val - (pre_day_val + out.cash_flow)).abs() < 1e-6,
                "[{}] day {} value mismatch after planning: pre={pre_day_val}, flow={}, planned={planned_val}",
                spec.name,
                out.date,
                out.cash_flow
            );

            // Invariant 2: Executing DayTradePlan strictly conserves total account value.
            assert!(
                (after_val - planned_val).abs() < 1e-6,
                "[{}] day {} execution violated conservation of value: planned={planned_val}, after={after_val}",
                spec.name,
                out.date
            );

            // Invariant 3: Netted trades contain at most one entry per ticker (zero crossing trades).
            let mut seen_tickers = HashSet::new();
            let mut net_trade_spend = 0.0_f64;
            for trade in &out.trades {
                assert!(
                    seen_tickers.insert(trade.ticker.as_str()),
                    "[{}] day {} emitted duplicate trade for {}",
                    spec.name,
                    out.date,
                    trade.ticker
                );
                match trade.side {
                    TradeSide::Buy => net_trade_spend += trade.dollar_amount,
                    TradeSide::Sell => net_trade_spend -= trade.dollar_amount,
                }
            }

            // Invariant 4: Net cash spent on trades equals exact cash decrease across the tree.
            let cash_delta = out.after.total_cash() - out.planned.total_cash();
            assert!(
                (net_trade_spend + cash_delta).abs() < 1e-5,
                "[{}] day {} trade/cash imbalance: net_spend={net_trade_spend}, cash_delta={cash_delta}",
                spec.name,
                out.date
            );

            // Invariant 5: Every rebalance trigger carries a non-empty label.
            for trigger in &out.triggers {
                assert!(
                    !trigger.label().is_empty(),
                    "[{}] day {} emitted empty trigger label",
                    spec.name,
                    out.date
                );
            }

            account = out.after;
        }
    }
}

#[test]
fn invariant_strategy_evaluation_is_idempotent_and_attachment_order_independent() {
    use crate::test_support::{
        TestMarket, drift_band, portfolio, risk_parity, trend_following, vol_targeting,
    };

    let mut vt = Vec::with_capacity(20);
    let mut ibit = Vec::with_capacity(20);
    for i in 0..20 {
        vt.push(100.0 * (1.005_f64).powi(i) * (if i % 2 == 0 { 1.004 } else { 0.997 }));
        let ibit_p = if i < 12 {
            100.0 * (1.01_f64).powi(i)
        } else {
            100.0 * (1.01_f64).powi(12) * (0.94_f64).powi(i - 12)
        };
        ibit.push(ibit_p);
    }
    let market = TestMarket::weekdays("2024-01-01", 20)
        .with_prices("VT", vt)
        .with_prices("IBIT", ibit);

    let canonical_strats = vec![
        risk_parity(10, TrendRebalanceFreq::Daily),
        trend_following(2, 6, TrendRebalanceFreq::Daily),
        vol_targeting(
            15.0,
            10,
            VolTargetMode::BreadthScaled,
            TrendRebalanceFreq::Daily,
        ),
        drift_band(3.0),
    ];
    let mut reversed_strats = canonical_strats.clone();
    reversed_strats.reverse();

    let spec_a = portfolio("Canonical")
        .ticker("VT", 60.0)
        .ticker("IBIT", 40.0)
        .strategies(canonical_strats)
        .build();
    let spec_b = portfolio("Canonical")
        .ticker("VT", 60.0)
        .ticker("IBIT", 40.0)
        .strategies(reversed_strats)
        .build();

    let mut acct_a = market.init_account(&spec_a, 10_000.0);
    let mut acct_b = market.init_account(&spec_b, 10_000.0);

    for day_idx in 1..market.dates.len() {
        let (planned_a, plan_a) = market.plan_day(acct_a, day_idx);
        let (planned_b, plan_b) = market.plan_day(acct_b, day_idx);

        // Order independence: attaching strategies in reverse order yields bit-for-bit identical Account & DayTradePlan
        assert_eq!(
            planned_a, planned_b,
            "day {day_idx} account diverged by strategy order"
        );
        assert_eq!(
            plan_a, plan_b,
            "day {day_idx} trade plan diverged by strategy order"
        );

        // Idempotence: re-running strategy evaluation on the same day produces the exact same Account
        let (reapplied_a, _) = market.plan_day(planned_a.clone(), day_idx);
        assert_eq!(
            planned_a, reapplied_a,
            "day {day_idx} re-evaluation was not idempotent (feedback drift)"
        );

        let prices = market.prices_on(day_idx);
        let date = &market.dates[day_idx];
        acct_a = plan_a.execute(&planned_a, &prices, date).expect("exec a");
        acct_b = plan_b.execute(&planned_b, &prices, date).expect("exec b");
    }
}

#[test]
fn dca_modifiers_respect_end_date_annual_growth_and_cpi_scaling() {
    let start = NaiveDate::from_ymd_opt(2020, 1, 2).expect("date");
    let one_year = NaiveDate::from_ymd_opt(2021, 1, 4).expect("date");
    let past_end = NaiveDate::from_ymd_opt(2021, 6, 1).expect("date");
    let dates = vec![start, one_year, past_end];
    let table = PriceTable::new(
        dates.clone(),
        [("AAA".to_string(), vec![100.0; 3], vec![100.0; 3])],
    );
    let cpi_scale = [1.0, 1.1, 1.2];

    let dca = Strategy::Dca {
        name: "Growing CPI DCA".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 100.0,
        frequency: DcaFrequency::Monthly,
        end_date: Some("2021-03-01".to_string()),
        annual_growth_pct: 10.0,
        inflation_indexed: true,
    }
    .validate()
    .expect("valid dca");

    let spec = Portfolio {
        name: "DCA".to_string(),
        slices: vec![ticker_slice("AAA", 100.0)],
        strategies: vec![dca],
    };
    let day0 = table.day_valuation(0);
    let base_acct =
        Account::from_portfolio_indexed(&spec, 1000.0, &table, 0, "2020-01-02").expect("init");

    // Day 1 (~1.0075 yrs later): 100 * 1.1^(elapsed/365.25) * 1.1 (CPI)
    let ctx_cpi = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: &dates,
        prices: &table,
        cpi_scale: Some(&cpi_scale),
        twr_drawdown_pct: 0.0,
    };
    let (_, plan_cpi) = apply_strategies_recursive(base_acct.clone(), &ctx_cpi);
    let expected_days = (one_year - start).num_days() as f64;
    let expected_flow = 100.0 * 1.1_f64.powf(expected_days / 365.25) * 1.1;
    assert!((plan_cpi.cash_flow() - expected_flow).abs() < 1e-6);

    // Without CPI scale, inflation_indexed gracefully falls back to 1.0x
    let ctx_no_cpi = MarketContext {
        cpi_scale: None,
        ..ctx_cpi
    };
    let (_, plan_no_cpi) = apply_strategies_recursive(base_acct.clone(), &ctx_no_cpi);
    let expected_no_cpi = 100.0 * 1.1_f64.powf(expected_days / 365.25);
    assert!((plan_no_cpi.cash_flow() - expected_no_cpi).abs() < 1e-6);

    // Day 2 (after end_date): no-op
    let ctx_after_end = MarketContext {
        day_index: 2,
        sim_start_index: 0,
        dates: &dates,
        prices: &table,
        cpi_scale: Some(&cpi_scale),
        twr_drawdown_pct: 0.0,
    };
    let (_, plan_end) = apply_strategies_recursive(base_acct, &ctx_after_end);
    assert!(plan_end.cash_flow().abs() < 1e-9);
    let _ = day0;

    // Validation rejects bad end_date and out-of-bounds annual_growth_pct
    let bad_end = Strategy::Dca {
        name: "Bad".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 100.0,
        frequency: DcaFrequency::Monthly,
        end_date: Some("2020/01/01".to_string()),
        annual_growth_pct: 0.0,
        inflation_indexed: false,
    };
    assert!(bad_end.validate().is_err());

    let bad_growth = Strategy::Dca {
        name: "Bad".to_string(),
        direction: CashFlowDirection::Contribute,
        amount: 100.0,
        frequency: DcaFrequency::Monthly,
        end_date: None,
        annual_growth_pct: 150.0,
        inflation_indexed: false,
    };
    assert!(bad_growth.validate().is_err());
}

#[test]
fn one_time_cashflow_fires_once_on_first_trading_day_on_or_after_target_date() {
    let dates = vec![
        NaiveDate::from_ymd_opt(2024, 1, 5).expect("date"), // Friday
        NaiveDate::from_ymd_opt(2024, 1, 8).expect("date"), // Monday (target is Sat Jan 6)
        NaiveDate::from_ymd_opt(2024, 1, 9).expect("date"), // Tuesday
    ];
    let table = PriceTable::new(
        dates.clone(),
        [("AAA".to_string(), vec![100.0; 3], vec![100.0; 3])],
    );
    let spec = Portfolio {
        name: "LumpSum".to_string(),
        slices: vec![ticker_slice("AAA", 100.0)],
        strategies: vec![Strategy::OneTimeCashflow {
            name: "Bonus".to_string(),
            direction: CashFlowDirection::Contribute,
            amount: 250.0,
            date: "2024-01-06".to_string(),
        }],
    };
    let acct =
        Account::from_portfolio_indexed(&spec, 1000.0, &table, 0, "2024-01-05").expect("init");

    let flow_at = |day_index: usize| {
        let ctx = MarketContext {
            day_index,
            sim_start_index: 0,
            dates: &dates,
            prices: &table,
            cpi_scale: None,
            twr_drawdown_pct: 0.0,
        };
        apply_strategies_recursive(acct.clone(), &ctx).1.cash_flow()
    };

    assert!((flow_at(0) - 0.0).abs() < 1e-9);
    assert!((flow_at(1) - 250.0).abs() < 1e-9);
    assert!((flow_at(2) - 0.0).abs() < 1e-9);
}

#[test]
fn cashflow_routing_supports_current_weights_asset_and_priority_modes() {
    let dates = vec![NaiveDate::from_ymd_opt(2024, 1, 2).expect("date")];
    let table = PriceTable::new(
        dates.clone(),
        [
            ("AAA".to_string(), vec![100.0], vec![100.0]),
            ("BBB".to_string(), vec![100.0], vec![100.0]),
        ],
    );

    let run_routing = |mode: CashflowRoutingMode, direction: CashFlowDirection, amount: f64| {
        let spec = Portfolio {
            name: "Routed".to_string(),
            slices: vec![ticker_slice("AAA", 75.0), ticker_slice("BBB", 25.0)],
            strategies: vec![
                Strategy::OneTimeCashflow {
                    name: "Flow".to_string(),
                    direction,
                    amount,
                    date: "2024-01-02".to_string(),
                },
                Strategy::CashflowRouting {
                    name: String::new(),
                    mode,
                }
                .validate()
                .expect("valid routing"),
            ],
        };
        let acct =
            Account::from_portfolio_indexed(&spec, 1000.0, &table, 0, "2024-01-02").expect("init");
        let ctx = MarketContext {
            day_index: 0,
            sim_start_index: 0,
            dates: &dates,
            prices: &table,
            cpi_scale: None,
            twr_drawdown_pct: 0.0,
        };
        let (_, plan) = apply_strategies_recursive(acct, &ctx);
        plan.slice_adjustments().to_vec()
    };

    // CurrentWeights: 75/25 split of +$200 -> +$150 / +$50
    let cw = run_routing(
        CashflowRoutingMode::CurrentWeights,
        CashFlowDirection::Contribute,
        200.0,
    );
    assert!((cw[0] - 150.0).abs() < 1e-6);
    assert!((cw[1] - 50.0).abs() < 1e-6);

    // Asset deposit: 100% into BBB
    let asset_in = run_routing(
        CashflowRoutingMode::Asset {
            ticker: "bbb".to_string(),
        },
        CashFlowDirection::Contribute,
        200.0,
    );
    assert!((asset_in[0] - 0.0).abs() < 1e-6);
    assert!((asset_in[1] - 200.0).abs() < 1e-6);

    // Asset withdrawal exceeding BBB ($250) spills leftover -$150 to AAA
    let asset_out = run_routing(
        CashflowRoutingMode::Asset {
            ticker: "BBB".to_string(),
        },
        CashFlowDirection::Withdraw,
        400.0,
    );
    assert!((asset_out[0] - (-150.0)).abs() < 1e-6);
    assert!((asset_out[1] - (-250.0)).abs() < 1e-6);

    // PriorityTopDown deposit -> AAA; PriorityBottomUp withdrawal drains BBB then AAA
    let td = run_routing(
        CashflowRoutingMode::PriorityTopDown,
        CashFlowDirection::Contribute,
        200.0,
    );
    assert!((td[0] - 200.0).abs() < 1e-6);
    assert!((td[1] - 0.0).abs() < 1e-6);

    let bu_out = run_routing(
        CashflowRoutingMode::PriorityBottomUp,
        CashFlowDirection::Withdraw,
        300.0,
    );
    assert!((bu_out[0] - (-50.0)).abs() < 1e-6);
    assert!((bu_out[1] - (-250.0)).abs() < 1e-6);
}

#[test]
fn tactical_rule_validation_and_max_one_per_node() {
    // Empty conditions rejected
    let empty = Strategy::TacticalRule {
        name: "Empty".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![],
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    assert!(empty.validate().is_err());

    // More than 4 conditions rejected
    let too_many = Strategy::TacticalRule {
        name: "Too Many".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![
            TacticalCondition::TickerLevel {
                ticker: "^vix".to_string(),
                op: ComparisonOp::Lt,
                threshold: 30.0,
            };
            MAX_TACTICAL_CONDITIONS + 1
        ],
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    assert!(too_many.validate().is_err());

    // Fast >= Slow SMA crossover rejected
    let bad_cross = Strategy::TacticalRule {
        name: "Bad Cross".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![TacticalCondition::SmaCrossover {
            ticker: "SPY".to_string(),
            fast_lookback_days: 50,
            slow_lookback_days: 50,
            op: ComparisonOp::Gt,
        }],
        check_frequency: TrendRebalanceFreq::Weekly,
        cash_ticker: None,
    };
    assert!(bad_cross.validate().is_err());

    // RSI out of bounds rejected
    let bad_rsi = Strategy::TacticalRule {
        name: "Bad RSI".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![TacticalCondition::RsiThreshold {
            ticker: "SPY".to_string(),
            lookback_days: 14,
            op: ComparisonOp::Lt,
            threshold: 120.0,
        }],
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    assert!(bad_rsi.validate().is_err());

    // Drawdown out of bounds rejected
    let bad_dd = Strategy::TacticalRule {
        name: "Bad DD".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![TacticalCondition::DrawdownThreshold {
            ticker: "SPY".to_string(),
            op: ComparisonOp::Lt,
            threshold_pct: -5.0,
        }],
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    assert!(bad_dd.validate().is_err());

    // Non-finite TickerLevel rejected
    let bad_level = Strategy::TacticalRule {
        name: "Bad Level".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![TacticalCondition::TickerLevel {
            ticker: "^VIX".to_string(),
            op: ComparisonOp::Lt,
            threshold: f64::NAN,
        }],
        check_frequency: TrendRebalanceFreq::Daily,
        cash_ticker: None,
    };
    assert!(bad_level.validate().is_err());

    // Valid rule normalizes tickers & splits cash_ticker vs signal_tickers
    let valid = Strategy::TacticalRule {
        name: "".to_string(),
        combinator: TacticalCombinator::All,
        conditions: vec![
            TacticalCondition::PriceVsSma {
                ticker: "spy".to_string(),
                lookback_days: 200,
                op: ComparisonOp::Gt,
            },
            TacticalCondition::TickerLevel {
                ticker: "^vix".to_string(),
                op: ComparisonOp::Lt,
                threshold: 30.0,
            },
        ],
        check_frequency: TrendRebalanceFreq::Monthly,
        cash_ticker: Some(" bil ".to_string()),
    }
    .validate()
    .expect("valid tactical rule");

    assert_eq!(valid.name(), "Tactical Rule");
    assert_eq!(valid.cash_ticker(), Some("BIL"));
    assert_eq!(valid.signal_tickers(), vec!["SPY", "^VIX"]);
    assert_eq!(valid.extra_tickers(), vec!["BIL", "SPY", "^VIX"]);

    // Max 1 TacticalRule per node
    let dup_node = Portfolio {
        name: "Dup".to_string(),
        slices: vec![PortfolioSlice {
            target: AllocationTarget::Ticker {
                symbol: "SPY".to_string(),
            },
            weight: 100.0,
        }],
        strategies: vec![valid.clone(), valid.clone()],
    };
    assert!(dup_node.validate().is_err());

    // Nested sub-portfolio may attach its own TacticalRule and signal tickers stay out of leaf_tickers
    let nested = Portfolio {
        name: "Parent".to_string(),
        slices: vec![PortfolioSlice {
            target: AllocationTarget::Portfolio {
                portfolio: Box::new(Portfolio {
                    name: "Child".to_string(),
                    slices: vec![PortfolioSlice {
                        target: AllocationTarget::Ticker {
                            symbol: "QQQ".to_string(),
                        },
                        weight: 100.0,
                    }],
                    strategies: vec![valid.clone()],
                }),
            },
            weight: 100.0,
        }],
        strategies: vec![valid],
    }
    .validate()
    .expect("nested tactical rule allowed");

    assert_eq!(nested.leaf_tickers(), vec!["BIL", "QQQ"]);
    assert_eq!(nested.signal_tickers(), vec!["SPY", "^VIX"]);
    assert!(nested.has_telemetry_strategy());
}

#[test]
fn tactical_rule_evaluates_all_condition_types_and_warmup_neutrality() {
    let mut dates = Vec::new();
    let mut d = NaiveDate::from_ymd_opt(2024, 1, 2).expect("date");
    while dates.len() < 30 {
        if d.weekday().num_days_from_monday() < 5 {
            dates.push(d.format("%Y-%m-%d").to_string());
        }
        d = d.succ_opt().expect("next");
    }

    // SPY climbs 100 -> 120 (0..=19), then drops sharply to 90 (20..=29)
    let mut spy = Vec::with_capacity(30);
    let mut vix = Vec::with_capacity(30);
    let mut bil = Vec::with_capacity(30);
    for i in 0..30 {
        if i <= 19 {
            spy.push(100.0 + i as f64);
            vix.push(18.0);
        } else {
            spy.push(119.0 - ((i - 19) as f64) * 3.0);
            vix.push(35.0);
        }
        bil.push(100.0);
    }

    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("SPY".to_string(), &spy);
    map.insert("^VIX".to_string(), &vix);
    map.insert("BIL".to_string(), &bil);
    let pt = make_price_table(&dates, &map, &map);

    let make_ctx = |day_index: usize| MarketContext {
        day_index,
        sim_start_index: 0,
        dates: pt.dates(),
        prices: &pt,
        cpi_scale: None,
        twr_drawdown_pct: 0.0,
    };

    // 1. PriceVsSma: warmup (day 1 with 5d SMA) -> true (risk-on)
    let p_sma = vec![
        TacticalCondition::PriceVsSma {
            ticker: "SPY".to_string(),
            lookback_days: 5,
            op: ComparisonOp::Gt,
        }
        .compile(Some(&pt)),
    ];
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &p_sma,
        &make_ctx(1)
    ));
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &p_sma,
        &make_ctx(19)
    ));
    assert!(!tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &p_sma,
        &make_ctx(29)
    ));

    // 2. SmaCrossover: fast 3 > slow 8
    let cross = vec![
        TacticalCondition::SmaCrossover {
            ticker: "SPY".to_string(),
            fast_lookback_days: 3,
            slow_lookback_days: 8,
            op: ComparisonOp::Gt,
        }
        .compile(Some(&pt)),
    ];
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &cross,
        &make_ctx(19)
    ));
    assert!(!tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &cross,
        &make_ctx(29)
    ));

    // 3. RsiThreshold: pure uptrend at day 19 has RSI 100, pure downtrend at day 29 has low RSI
    let rsi_high = vec![
        TacticalCondition::RsiThreshold {
            ticker: "SPY".to_string(),
            lookback_days: 5,
            op: ComparisonOp::Gt,
            threshold: 70.0,
        }
        .compile(Some(&pt)),
    ];
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &rsi_high,
        &make_ctx(19)
    ));
    assert!(!tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &rsi_high,
        &make_ctx(29)
    ));
    // Warmup day 2 with RSI(5) -> neutral true even for an impossible threshold
    let rsi_impossible = vec![
        TacticalCondition::RsiThreshold {
            ticker: "SPY".to_string(),
            lookback_days: 5,
            op: ComparisonOp::Lt,
            threshold: 1.0,
        }
        .compile(Some(&pt)),
    ];
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &rsi_impossible,
        &make_ctx(2)
    ));

    // 4. DrawdownThreshold: at day 19 peak=119 dd=0%; at day 29 price=89 dd~25.2%
    let dd = vec![
        TacticalCondition::DrawdownThreshold {
            ticker: "SPY".to_string(),
            op: ComparisonOp::Lt,
            threshold_pct: 10.0,
        }
        .compile(Some(&pt)),
    ];
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &dd,
        &make_ctx(19)
    ));
    assert!(!tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &dd,
        &make_ctx(29)
    ));

    // 5. TickerLevel + Missing ticker returns neutral true
    let level_missing = vec![
        TacticalCondition::TickerLevel {
            ticker: "MISSING".to_string(),
            op: ComparisonOp::Lt,
            threshold: 0.0,
        }
        .compile(Some(&pt)),
    ];
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &level_missing,
        &make_ctx(29)
    ));

    // 6. Combinator All vs Any on day 29 (SPY < SMA5 is false, missing is true)
    let mixed = vec![p_sma[0].clone(), level_missing[0].clone()];
    assert!(!tactical::evaluate_tactical_signal(
        TacticalCombinator::All,
        &mixed,
        &make_ctx(29)
    ));
    assert!(tactical::evaluate_tactical_signal(
        TacticalCombinator::Any,
        &mixed,
        &make_ctx(29)
    ));

    // 7. Full apply_tactical_rule parks 100% into defensive cash_ticker BIL when risk-off
    let spec = Portfolio {
        name: "Tactical".to_string(),
        slices: vec![PortfolioSlice {
            target: AllocationTarget::Ticker {
                symbol: "SPY".to_string(),
            },
            weight: 100.0,
        }],
        strategies: vec![Strategy::TacticalRule {
            name: "VIX Guard".to_string(),
            combinator: TacticalCombinator::All,
            conditions: vec![TacticalCondition::TickerLevel {
                ticker: "^VIX".to_string(),
                op: ComparisonOp::Lt,
                threshold: 30.0,
            }],
            check_frequency: TrendRebalanceFreq::Daily,
            cash_ticker: Some("BIL".to_string()),
        }],
    }
    .validate()
    .expect("valid spec");

    let live = Account::from_portfolio_indexed(&spec, 10_000.0, &pt, 0, &dates[0]).expect("init");
    let (planned, plan) = apply_strategies_recursive(live, &make_ctx(29));
    assert!(matches!(
        &plan.action,
        Some(crate::portfolio::Action::Rebalance(triggers))
            if triggers.iter().any(|t| matches!(t, RebalanceTrigger::Signal { strategy } if strategy == "VIX Guard"))
    ));
    let dp = day_prices(&map, 29);
    let after = plan.execute(&planned, &dp, &dates[29]).expect("execute");
    let weights = after.leaf_weights_pct(&dp, &dates[29]).expect("weights");
    assert!(weights.get("SPY").copied().unwrap_or(0.0) < 0.01);
    assert!((weights.get("BIL").copied().unwrap_or(0.0) - 100.0).abs() < 0.01);
}

#[test]
fn dynamic_dca_validation_and_tier_matching() {
    let base_tiers = vec![
        DrawdownDcaTier {
            drawdown_pct: 10.0,
            multiplier: 1.5,
        },
        DrawdownDcaTier {
            drawdown_pct: 20.0,
            multiplier: 2.0,
        },
    ];

    // Valid
    let valid = Strategy::DynamicDca {
        name: "".to_string(),
        amount: 500.0,
        frequency: DcaFrequency::Monthly,
        tiers: base_tiers.clone(),
        end_date: Some("2025-12-31".to_string()),
        inflation_indexed: true,
    }
    .validate()
    .expect("valid dynamic dca");
    assert_eq!(valid.name(), "Drawdown-Tier DCA");

    // Empty tiers rejected
    assert!(
        Strategy::DynamicDca {
            name: "Empty".to_string(),
            amount: 500.0,
            frequency: DcaFrequency::Monthly,
            tiers: vec![],
            end_date: None,
            inflation_indexed: false,
        }
        .validate()
        .is_err()
    );

    // >3 tiers rejected
    assert!(
        Strategy::DynamicDca {
            name: "TooMany".to_string(),
            amount: 500.0,
            frequency: DcaFrequency::Monthly,
            tiers: (1..=4)
                .map(|i| DrawdownDcaTier {
                    drawdown_pct: (i * 5) as f64,
                    multiplier: 1.0 + i as f64 * 0.5,
                })
                .collect(),
            end_date: None,
            inflation_indexed: false,
        }
        .validate()
        .is_err()
    );

    // Non-ascending tiers rejected
    assert!(
        Strategy::DynamicDca {
            name: "Unordered".to_string(),
            amount: 500.0,
            frequency: DcaFrequency::Monthly,
            tiers: vec![
                DrawdownDcaTier {
                    drawdown_pct: 20.0,
                    multiplier: 2.0,
                },
                DrawdownDcaTier {
                    drawdown_pct: 10.0,
                    multiplier: 1.5,
                },
            ],
            end_date: None,
            inflation_indexed: false,
        }
        .validate()
        .is_err()
    );

    // Multiplier > 5x rejected
    assert!(
        Strategy::DynamicDca {
            name: "TooHighMult".to_string(),
            amount: 500.0,
            frequency: DcaFrequency::Monthly,
            tiers: vec![DrawdownDcaTier {
                drawdown_pct: 10.0,
                multiplier: 5.1,
            }],
            end_date: None,
            inflation_indexed: false,
        }
        .validate()
        .is_err()
    );

    // DD <= 0 or > 100 rejected
    assert!(
        Strategy::DynamicDca {
            name: "BadDD".to_string(),
            amount: 500.0,
            frequency: DcaFrequency::Monthly,
            tiers: vec![DrawdownDcaTier {
                drawdown_pct: 0.0,
                multiplier: 1.5,
            }],
            end_date: None,
            inflation_indexed: false,
        }
        .validate()
        .is_err()
    );

    // Tier matching checks
    assert!((rebalance::matched_dca_multiplier(&base_tiers, 0.0) - 1.0).abs() < 1e-12);
    assert!((rebalance::matched_dca_multiplier(&base_tiers, 9.9) - 1.0).abs() < 1e-12);
    assert!((rebalance::matched_dca_multiplier(&base_tiers, 10.0) - 1.5).abs() < 1e-12);
    assert!((rebalance::matched_dca_multiplier(&base_tiers, 19.5) - 1.5).abs() < 1e-12);
    assert!((rebalance::matched_dca_multiplier(&base_tiers, 20.0) - 2.0).abs() < 1e-12);
    assert!((rebalance::matched_dca_multiplier(&base_tiers, 45.0) - 2.0).abs() < 1e-12);

    // Portfolio detects inflation_indexed DynamicDca
    let port = Portfolio {
        name: "Indexed".to_string(),
        slices: vec![PortfolioSlice {
            target: AllocationTarget::Ticker {
                symbol: "SPY".to_string(),
            },
            weight: 100.0,
        }],
        strategies: vec![valid],
    };
    assert!(port.has_inflation_indexed_dca());
}

#[test]
fn dynamic_dca_scales_by_twr_drawdown_cpi_end_date_and_routing() {
    let dates = vec!["2024-01-31".to_string(), "2024-02-01".to_string()];
    let aaa = vec![100.0, 100.0];
    let bbb = vec![100.0, 100.0];
    let mut map: BTreeMap<String, &[f64]> = BTreeMap::new();
    map.insert("AAA".to_string(), &aaa);
    map.insert("BBB".to_string(), &bbb);
    let pt = make_price_table(&dates, &map, &map);
    let cpi = vec![1.0, 1.1];

    let spec = Portfolio {
        name: "DynRoute".to_string(),
        slices: vec![
            PortfolioSlice {
                target: AllocationTarget::Ticker {
                    symbol: "AAA".to_string(),
                },
                weight: 50.0,
            },
            PortfolioSlice {
                target: AllocationTarget::Ticker {
                    symbol: "BBB".to_string(),
                },
                weight: 50.0,
            },
        ],
        strategies: vec![
            Strategy::CashflowRouting {
                name: "Route BBB".to_string(),
                mode: CashflowRoutingMode::Asset {
                    ticker: "BBB".to_string(),
                },
            },
            Strategy::DynamicDca {
                name: "DD-DCA".to_string(),
                amount: 100.0,
                frequency: DcaFrequency::Monthly,
                tiers: vec![
                    DrawdownDcaTier {
                        drawdown_pct: 10.0,
                        multiplier: 1.5,
                    },
                    DrawdownDcaTier {
                        drawdown_pct: 20.0,
                        multiplier: 2.0,
                    },
                ],
                end_date: Some("2024-02-15".to_string()),
                inflation_indexed: true,
            },
        ],
    }
    .validate()
    .expect("valid");

    let live = Account::from_portfolio_indexed(&spec, 10_000.0, &pt, 0, &dates[0]).expect("init");
    let ctx_dd20 = MarketContext {
        day_index: 1,
        sim_start_index: 0,
        dates: pt.dates(),
        prices: &pt,
        cpi_scale: Some(&cpi),
        twr_drawdown_pct: 22.0,
    };
    let (_acc, plan) = apply_strategies_recursive(live.clone(), &ctx_dd20);
    // 100 base * 2.0 (20% DD tier) * 1.1 (CPI) = $220 routed into BBB (index 1)
    assert!((plan.cash_flow() - 220.0).abs() < 1e-6);
    assert!((plan.slice_adjustments()[0] - 0.0).abs() < 1e-6);
    assert!((plan.slice_adjustments()[1] - 220.0).abs() < 1e-6);

    // Past end_date: no cashflow
    let spec_ended = Portfolio {
        strategies: vec![Strategy::DynamicDca {
            name: "Ended".to_string(),
            amount: 100.0,
            frequency: DcaFrequency::Monthly,
            tiers: vec![DrawdownDcaTier {
                drawdown_pct: 10.0,
                multiplier: 2.0,
            }],
            end_date: Some("2024-01-31".to_string()),
            inflation_indexed: false,
        }],
        ..spec
    }
    .validate()
    .expect("valid");
    let live_ended =
        Account::from_portfolio_indexed(&spec_ended, 10_000.0, &pt, 0, &dates[0]).expect("init");
    let (_acc2, plan2) = apply_strategies_recursive(live_ended, &ctx_dd20);
    assert!(plan2.cash_flow().abs() < 1e-9);
}
