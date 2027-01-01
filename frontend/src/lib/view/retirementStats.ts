import type { ChartPoint, SeriesEntry } from '../../types';

export type RetirementHorizonYears = 10 | 20 | 30 | 40;

export const RETIREMENT_HORIZONS: readonly RetirementHorizonYears[] = [10, 20, 30, 40];

export const FIXED_WITHDRAWAL_RATES: readonly number[] = [0.03, 0.04, 0.05];

export interface MonthlyReturnPoint {
  /** Calendar month key (`YYYY-MM`). */
  month: string;
  /** Calendar year extracted from `month`. */
  year: number;
  /** Exact observation date (`YYYY-MM-DD`) of the month-end close. */
  date: string;
  /** Simple monthly return (decimal, e.g. `0.02` for `+2%`). */
  ret: number;
}

export interface DistributionStats {
  min: number;
  median: number;
  max: number;
}

export interface FixedRateOutcome {
  rate: number;
  /** Fraction of cohorts ending >= $0 without depletion (0..1), or null if unavailable. */
  survivalRate: number | null;
  /** Fraction of cohorts ending >= initial balance (0..1), or null if unavailable. */
  preservationRate: number | null;
}

export interface HorizonRetirementStats {
  years: RetirementHorizonYears;
  months: number;
  cohortCount: number;
  swr: DistributionStats | null;
  pwr: DistributionStats | null;
  fixedRates: FixedRateOutcome[];
}

export interface RetirementStatsSummary {
  monthCount: number;
  startMonth: string | null;
  endMonth: string | null;
  horizons: HorizonRetirementStats[];
  /** Default horizon to display (30Y when available, else longest available, else 10Y). */
  defaultHorizon: RetirementHorizonYears;
  /** Horizon shown in the collapsed header badge, or null if history < 10Y. */
  badgeHorizon: RetirementHorizonYears | null;
  /** Worst-case SWR for `badgeHorizon`, or null if unavailable. */
  badgeWorstSwr: number | null;
}

export type StartYearStatus = 'preserved' | 'survived' | 'depleted';

export interface StartYearSensitivityOptions {
  initialBalance: number;
  horizonYears: RetirementHorizonYears;
  /** Initial annual withdrawal rate as a decimal (e.g. `0.04` for 4%). */
  withdrawalRate: number;
  /** Optional recurring annual contribution in dollars (deposited monthly as `annualContribution / 12`). */
  annualContribution?: number;
  /** Optional annual percentage step-up applied to withdrawal/contribution each 12-month year. */
  annualCashflowGrowthPct?: number;
}

export interface StartYearRow {
  startYear: number;
  endYear: number;
  startMonth: string;
  endMonth: string;
  months: number;
  years: number;
  isPartial: boolean;
  endingBalance: number;
  /** Ratio `endingBalance / initialBalance`. */
  multiple: number;
  /** Annualized ending-balance growth rate; null when depleted or < 3 months elapsed. */
  cagr: number | null;
  status: StartYearStatus;
  /** 1-indexed month when portfolio reached $0, or null if never depleted. */
  depletedAfterMonths: number | null;
}

const EPS = 1e-12;

function sortedDistribution(sortedValues: readonly number[]): DistributionStats {
  const n = sortedValues.length;
  const mid = Math.floor(n / 2);
  const median =
    n % 2 === 1 ? sortedValues[mid] : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
  return {
    min: sortedValues[0],
    median,
    max: sortedValues[n - 1],
  };
}

/**
 * Resolves the active series entry for retirement analytics:
 * prefers `selectedKey` when visible, otherwise the first visible backtest entry,
 * otherwise the first visible entry of any kind.
 */
export function resolveRetirementSeriesEntry(
  entries: readonly SeriesEntry[],
  hidden: Record<string, boolean>,
  selectedKey?: string | null
): SeriesEntry | null {
  const visible = entries.filter((entry) => !hidden[entry.ticker]);
  if (visible.length === 0) return null;
  if (selectedKey) {
    const matched = visible.find((entry) => entry.ticker === selectedKey);
    if (matched) return matched;
  }
  const firstBacktest = visible.find((entry) => entry.kind === 'backtest');
  return firstBacktest ?? visible[0];
}

/**
 * Samples a daily closing-value series to end-of-month observations and computes
 * simple monthly returns. When the first valid observation falls within the first
 * 5 days of its month and precedes that month's closing observation, it anchors
 * the opening month so full calendar-year spans retain all `12 * years` returns.
 */
export function extractMonthlyReturns(
  series: readonly ChartPoint[],
  ticker: string
): MonthlyReturnPoint[] {
  let firstObs: { date: string; month: string; value: number } | null = null;
  const monthEnds: { date: string; month: string; value: number }[] = [];

  for (const pt of series) {
    const raw = pt.benchmarks[ticker];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) continue;
    const month = pt.date.slice(0, 7);
    if (!firstObs) {
      firstObs = { date: pt.date, month, value: raw };
    }
    const last = monthEnds[monthEnds.length - 1];
    if (last && last.month === month) {
      last.date = pt.date;
      last.value = raw;
    } else {
      monthEnds.push({ date: pt.date, month, value: raw });
    }
  }

  if (monthEnds.length === 0 || !firstObs) return [];

  const returns: MonthlyReturnPoint[] = [];
  const firstDay = Number(firstObs.date.slice(8, 10));
  const useOpeningAnchor =
    Number.isFinite(firstDay) &&
    firstDay <= 5 &&
    firstObs.month === monthEnds[0].month &&
    firstObs.date < monthEnds[0].date;

  if (useOpeningAnchor) {
    returns.push({
      month: monthEnds[0].month,
      year: Number(monthEnds[0].month.slice(0, 4)),
      date: monthEnds[0].date,
      ret: monthEnds[0].value / firstObs.value - 1,
    });
  }

  for (let i = 1; i < monthEnds.length; i++) {
    const prev = monthEnds[i - 1];
    const curr = monthEnds[i];
    returns.push({
      month: curr.month,
      year: Number(curr.month.slice(0, 4)),
      date: curr.date,
      ret: curr.value / prev.value - 1,
    });
  }

  return returns;
}

/**
 * Exact closed-form SWR and PWR for a constant initial annual withdrawal rate
 * withdrawn monthly at end-of-month (`B_t = B_{t-1} * (1 + r_t) - w/12`).
 *
 * Since `g_t >= 0` and `w >= 0`, `B_N >= 0` holds iff `B_t >= 0` for all `t <= N`:
 * - `SWR = 12 / sum(G_k^-1)`
 * - `PWR = max(0, 12 * (1 - G_N^-1) / sum(G_k^-1))`
 */
export function computeCohortSwrPwr(
  monthlyReturns: readonly MonthlyReturnPoint[],
  startIdx: number,
  months: number
): { swr: number; pwr: number; endDiscount: number } {
  let discount = 1.0; // G_k^-1
  let sumInvG = 0.0;

  for (let k = startIdx; k < startIdx + months; k++) {
    const g = 1 + monthlyReturns[k].ret;
    if (!Number.isFinite(g) || g <= 0) {
      return { swr: 0, pwr: 0, endDiscount: Number.POSITIVE_INFINITY };
    }
    discount /= g;
    sumInvG += discount;
  }

  if (!Number.isFinite(sumInvG) || sumInvG <= 0) {
    return { swr: 0, pwr: 0, endDiscount: Number.POSITIVE_INFINITY };
  }

  const swr = 12 / sumInvG;
  const pwr = Math.max(0, (12 * (1 - discount)) / sumInvG);
  return { swr, pwr, endDiscount: discount };
}

/**
 * Computes rolling-cohort SWR, PWR, and fixed withdrawal-rate survival / preservation
 * statistics across `[10, 20, 30, 40]` year horizons.
 */
export function computeRetirementStats(
  monthlyReturns: readonly MonthlyReturnPoint[],
  horizons: readonly RetirementHorizonYears[] = RETIREMENT_HORIZONS,
  fixedRates: readonly number[] = FIXED_WITHDRAWAL_RATES
): RetirementStatsSummary {
  const monthCount = monthlyReturns.length;
  const startMonth = monthCount > 0 ? monthlyReturns[0].month : null;
  const endMonth = monthCount > 0 ? monthlyReturns[monthCount - 1].month : null;

  const horizonRows: HorizonRetirementStats[] = horizons.map((years) => {
    const months = years * 12;
    if (monthCount < months) {
      return {
        years,
        months,
        cohortCount: 0,
        swr: null,
        pwr: null,
        fixedRates: fixedRates.map((rate) => ({
          rate,
          survivalRate: null,
          preservationRate: null,
        })),
      };
    }

    const cohortCount = monthCount - months + 1;
    const swrs: number[] = new Array(cohortCount);
    const pwrs: number[] = new Array(cohortCount);
    const survivalCounts = new Array<number>(fixedRates.length).fill(0);
    const preservationCounts = new Array<number>(fixedRates.length).fill(0);

    for (let start = 0; start < cohortCount; start++) {
      const { swr, pwr, endDiscount } = computeCohortSwrPwr(monthlyReturns, start, months);
      swrs[start] = swr;
      pwrs[start] = pwr;

      for (let rIdx = 0; rIdx < fixedRates.length; rIdx++) {
        const rate = fixedRates[rIdx];
        if (rate <= swr + EPS) {
          survivalCounts[rIdx] += 1;
        }
        if (endDiscount <= 1 + EPS && rate <= pwr + EPS) {
          preservationCounts[rIdx] += 1;
        }
      }
    }

    swrs.sort((a, b) => a - b);
    pwrs.sort((a, b) => a - b);

    return {
      years,
      months,
      cohortCount,
      swr: sortedDistribution(swrs),
      pwr: sortedDistribution(pwrs),
      fixedRates: fixedRates.map((rate, rIdx) => ({
        rate,
        survivalRate: survivalCounts[rIdx] / cohortCount,
        preservationRate: preservationCounts[rIdx] / cohortCount,
      })),
    };
  });

  const available = horizonRows.filter((row) => row.cohortCount > 0 && row.swr !== null);
  const thirty = available.find((row) => row.years === 30);
  const longest = available.length > 0 ? available[available.length - 1] : null;
  const badgeRow = thirty ?? longest;

  return {
    monthCount,
    startMonth,
    endMonth,
    horizons: horizonRows,
    defaultHorizon: badgeRow?.years ?? 10,
    badgeHorizon: badgeRow?.years ?? null,
    badgeWorstSwr: badgeRow?.swr?.min ?? null,
  };
}

/**
 * Simulates one cohort starting at each historical calendar year for the selected horizon
 * (truncating to end-of-history with `isPartial: true` when fewer years remain).
 */
export function computeStartYearSensitivity(
  monthlyReturns: readonly MonthlyReturnPoint[],
  options: StartYearSensitivityOptions
): StartYearRow[] {
  const { initialBalance, horizonYears } = options;
  if (monthlyReturns.length === 0 || !Number.isFinite(initialBalance) || initialBalance <= 0) {
    return [];
  }

  const withdrawalRate = Math.max(0, Number.isFinite(options.withdrawalRate) ? options.withdrawalRate : 0);
  const annualContribution = Math.max(
    0,
    options.annualContribution !== undefined && Number.isFinite(options.annualContribution)
      ? options.annualContribution
      : 0
  );
  const growthPct =
    options.annualCashflowGrowthPct !== undefined && Number.isFinite(options.annualCashflowGrowthPct)
      ? options.annualCashflowGrowthPct
      : 0;
  const growthFactor = 1 + growthPct / 100;

  const targetMonths = Math.round(horizonYears * 12);
  if (targetMonths <= 0) return [];

  const seenYears = new Set<number>();
  const rows: StartYearRow[] = [];

  for (let startIdx = 0; startIdx < monthlyReturns.length; startIdx++) {
    const startPt = monthlyReturns[startIdx];
    if (seenYears.has(startPt.year)) continue;
    seenYears.add(startPt.year);

    const availableMonths = monthlyReturns.length - startIdx;
    const usedMonths = Math.min(targetMonths, availableMonths);
    const isPartial = availableMonths < targetMonths;
    const endPt = monthlyReturns[startIdx + usedMonths - 1];

    const baseMonthlyWithdrawal = (initialBalance * withdrawalRate) / 12;
    const baseMonthlyContribution = annualContribution / 12;

    let balance = initialBalance;
    let depletedAfterMonths: number | null = null;

    for (let m = 0; m < usedMonths; m++) {
      const yearIdx = Math.floor(m / 12);
      const scale = growthPct === 0 ? 1 : growthFactor ** yearIdx;
      const monthlyWithdrawal = baseMonthlyWithdrawal * scale;
      const monthlyContribution = baseMonthlyContribution * scale;
      const netCashflow = monthlyContribution - monthlyWithdrawal;

      if (balance <= 0 && monthlyContribution <= 0) {
        balance = 0;
        break;
      }

      const r = monthlyReturns[startIdx + m].ret;
      balance = balance * (1 + r) + netCashflow;

      if (balance <= 0) {
        balance = 0;
        if (depletedAfterMonths === null) {
          depletedAfterMonths = m + 1;
        }
        if (monthlyContribution <= 0) {
          break;
        }
      }
    }

    const years = usedMonths / 12;
    const status: StartYearStatus =
      balance <= 0
        ? 'depleted'
        : balance >= initialBalance
          ? 'preserved'
          : 'survived';
    const cagr =
      balance > 0 && usedMonths >= 3 ? (balance / initialBalance) ** (1 / years) - 1 : null;

    rows.push({
      startYear: startPt.year,
      endYear: endPt.year,
      startMonth: startPt.month,
      endMonth: endPt.month,
      months: usedMonths,
      years,
      isPartial,
      endingBalance: balance,
      multiple: balance / initialBalance,
      cagr,
      status,
      depletedAfterMonths,
    });
  }

  return rows;
}
