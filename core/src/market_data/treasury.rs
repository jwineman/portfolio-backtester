//! Pure constant-maturity U.S. Treasury bond total-return simulator backed by FRED `DGS*` yields.
//!
//! Converts daily annualized Treasury yields (in percentage points, e.g. `4.25` = 4.25%) into a
//! daily total-return price series using coupon carry, modified duration, convexity, and optional
//! signed annualized `fee_drag_bps` (positive = fee drag, negative = fee credit).

use crate::models::DailyBar;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

/// Daily refresh cooldown for FRED `DGS*` Treasury yield series (24 hours).
pub const FRED_TREASURY_REFRESH_COOLDOWN_SECS: i64 = 24 * 60 * 60;

/// Supported constant-maturity U.S. Treasury yield series published on FRED (`DGS*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum TreasuryMaturity {
    #[serde(rename = "3m")]
    M3,
    #[serde(rename = "1y")]
    Y1,
    #[serde(rename = "2y")]
    Y2,
    #[serde(rename = "5y")]
    Y5,
    #[serde(rename = "7y")]
    Y7,
    #[serde(rename = "10y")]
    Y10,
    #[serde(rename = "20y")]
    Y20,
    #[serde(rename = "30y")]
    Y30,
}

impl TreasuryMaturity {
    /// FRED series identifier (e.g., `"DGS10"`).
    #[must_use]
    pub const fn fred_series_id(self) -> &'static str {
        match self {
            Self::M3 => "DGS3MO",
            Self::Y1 => "DGS1",
            Self::Y2 => "DGS2",
            Self::Y5 => "DGS5",
            Self::Y7 => "DGS7",
            Self::Y10 => "DGS10",
            Self::Y20 => "DGS20",
            Self::Y30 => "DGS30",
        }
    }

    /// Cache/store key using the `IDX-` prefix so KV applies static-series TTLs.
    #[must_use]
    pub const fn store_symbol(self) -> &'static str {
        match self {
            Self::M3 => "IDX-DGS3MO",
            Self::Y1 => "IDX-DGS1",
            Self::Y2 => "IDX-DGS2",
            Self::Y5 => "IDX-DGS5",
            Self::Y7 => "IDX-DGS7",
            Self::Y10 => "IDX-DGS10",
            Self::Y20 => "IDX-DGS20",
            Self::Y30 => "IDX-DGS30",
        }
    }

    /// Maturity in years.
    #[must_use]
    pub const fn years(self) -> f64 {
        match self {
            Self::M3 => 0.25,
            Self::Y1 => 1.0,
            Self::Y2 => 2.0,
            Self::Y5 => 5.0,
            Self::Y7 => 7.0,
            Self::Y10 => 10.0,
            Self::Y20 => 20.0,
            Self::Y30 => 30.0,
        }
    }

    /// Human-readable label for coverage badges and default UI titles.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::M3 => "3M T-Bill (DGS3MO)",
            Self::Y1 => "1Y Treasury (DGS1)",
            Self::Y2 => "2Y Treasury (DGS2)",
            Self::Y5 => "5Y Treasury (DGS5)",
            Self::Y7 => "7Y Treasury (DGS7)",
            Self::Y10 => "10Y Treasury (DGS10)",
            Self::Y20 => "20Y Treasury (DGS20)",
            Self::Y30 => "30Y Treasury (DGS30)",
        }
    }

    /// True for zero-coupon T-bills (`3m`).
    #[must_use]
    pub const fn is_zero_coupon(self) -> bool {
        matches!(self, Self::M3)
    }

    /// Parses an `IDX-DGS*` store symbol back into its [`TreasuryMaturity`].
    #[must_use]
    pub fn from_store_symbol(symbol: &str) -> Option<Self> {
        match symbol {
            "IDX-DGS3MO" => Some(Self::M3),
            "IDX-DGS1" => Some(Self::Y1),
            "IDX-DGS2" => Some(Self::Y2),
            "IDX-DGS5" => Some(Self::Y5),
            "IDX-DGS7" => Some(Self::Y7),
            "IDX-DGS10" => Some(Self::Y10),
            "IDX-DGS20" => Some(Self::Y20),
            "IDX-DGS30" => Some(Self::Y30),
            _ => None,
        }
    }
}

/// Returns `true` when `symbol` identifies a cached FRED constant-maturity Treasury yield series.
#[must_use]
pub fn is_fred_treasury_store_symbol(symbol: &str) -> bool {
    TreasuryMaturity::from_store_symbol(symbol).is_some()
}

/// Computes modified duration and convexity for a constant-maturity bond at annualized yield `y`.
#[must_use]
pub fn bond_duration_and_convexity(maturity: TreasuryMaturity, yield_dec: f64) -> (f64, f64) {
    let t = maturity.years();
    let y = yield_dec.max(0.0);
    if maturity.is_zero_coupon() {
        let base = 1.0 + y;
        let mod_dur = t / base;
        let conv = (t * (t + 1.0)) / (base * base);
        return (mod_dur, conv);
    }
    if y <= 1e-6 {
        return (t, t * (t + 0.5));
    }
    let half = 1.0 + y / 2.0;
    let two_t = 2.0 * t;
    let disc = half.powf(-two_t);
    let mod_dur = (1.0 - disc) / y;
    let conv = (2.0 / (y * y)) * (1.0 - disc) - two_t / (y * half.powf(two_t + 1.0));
    (mod_dur, conv.max(0.0))
}

/// Converts daily constant-maturity Treasury yields (percentage points, e.g. `4.25` = 4.25%)
/// into a synthetic daily total-return price series starting at `100.0`.
#[must_use]
pub fn simulate_constant_maturity_treasury(
    yield_bars: &[DailyBar],
    maturity: TreasuryMaturity,
    fee_drag_bps: f64,
) -> Vec<DailyBar> {
    let annual_fee = if fee_drag_bps.is_finite() {
        (fee_drag_bps / 10_000.0).clamp(-0.25, 0.25)
    } else {
        0.0
    };

    let valid: Vec<(NaiveDate, &str, f64)> = yield_bars
        .iter()
        .filter_map(|bar| {
            if !bar.close.is_finite() || bar.close < 0.0 {
                return None;
            }
            let dt = NaiveDate::parse_from_str(&bar.date, "%Y-%m-%d").ok()?;
            Some((dt, bar.date.as_str(), bar.close / 100.0))
        })
        .collect();

    if valid.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::with_capacity(valid.len());
    let mut nav = 100.0_f64;
    out.push(DailyBar {
        date: valid[0].1.to_string(),
        close: nav,
        adj_close: nav,
    });

    for idx in 1..valid.len() {
        let (prev_dt, _, y0) = valid[idx - 1];
        let (curr_dt, curr_date_str, y1) = valid[idx];
        let dt_days = (curr_dt - prev_dt).num_days().max(1) as f64;
        let dt_years = dt_days / 365.25;
        let dy = y1 - y0;
        let (mod_dur, conv) = bond_duration_and_convexity(maturity, y0);
        let carry = y0 * dt_years;
        let price_chg = -mod_dur * dy + 0.5 * conv * dy * dy;
        let fee = annual_fee * dt_years;
        let ret = (carry + price_chg - fee).max(-0.99);
        nav *= 1.0 + ret;
        if nav.is_finite() && nav > 0.0 {
            out.push(DailyBar {
                date: curr_date_str.to_string(),
                close: nav,
                adj_close: nav,
            });
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ybar(date: &str, yield_pct: f64) -> DailyBar {
        DailyBar {
            date: date.to_string(),
            close: yield_pct,
            adj_close: yield_pct,
        }
    }

    #[test]
    fn constant_yield_compounds_near_coupon_minus_fee_drag() {
        let bars = vec![ybar("2020-01-01", 5.0), ybar("2021-01-01", 5.0)];
        let gross = simulate_constant_maturity_treasury(&bars, TreasuryMaturity::Y10, 0.0);
        assert!((gross[1].adj_close - 105.01).abs() < 0.05);

        let net = simulate_constant_maturity_treasury(&bars, TreasuryMaturity::Y10, 50.0);
        assert!((net[1].adj_close - 104.51).abs() < 0.05);
    }

    #[test]
    fn yield_spike_drops_10y_bond_price_via_duration_and_convexity() {
        let bars = vec![ybar("2022-01-03", 2.0), ybar("2022-01-04", 3.0)];
        let sim = simulate_constant_maturity_treasury(&bars, TreasuryMaturity::Y10, 0.0);
        let ret = sim[1].adj_close / sim[0].adj_close - 1.0;
        let (dur, conv) = bond_duration_and_convexity(TreasuryMaturity::Y10, 0.02);
        assert!(dur > 8.5 && dur < 9.5);
        assert!(conv > 80.0);
        // +100 bps jump on 10Y at 2% loses roughly -8.5% (buffered by positive convexity)
        assert!(ret < -0.075 && ret > -0.095, "unexpected return: {ret}");
    }

    #[test]
    fn three_month_bill_tracks_yield_with_tiny_duration() {
        let bars = vec![ybar("2022-01-03", 4.0), ybar("2022-01-04", 5.0)];
        let sim = simulate_constant_maturity_treasury(&bars, TreasuryMaturity::M3, 0.0);
        let ret = sim[1].adj_close / sim[0].adj_close - 1.0;
        assert!(ret < 0.0 && ret > -0.005, "unexpected bill return: {ret}");
    }

    #[test]
    fn parses_store_symbols_and_handles_missing_gaps() {
        assert_eq!(
            TreasuryMaturity::from_store_symbol("IDX-DGS10"),
            Some(TreasuryMaturity::Y10)
        );
        assert_eq!(TreasuryMaturity::from_store_symbol("IDX-CPIAUCSL"), None);
        let bars = vec![ybar("1986-12-31", 7.0), ybar("1993-10-01", 6.0)];
        let sim = simulate_constant_maturity_treasury(&bars, TreasuryMaturity::Y20, 15.0);
        assert_eq!(sim.len(), 2);
        assert!(sim[1].adj_close.is_finite() && sim[1].adj_close > 100.0);
    }
}
