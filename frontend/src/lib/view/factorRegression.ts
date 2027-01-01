import type { ReturnFrequency } from './quantMetrics';

export interface RegressionPricePoint {
  readonly date: string;
  readonly value: number;
  readonly rf_pct?: number;
}

export interface RegressionSeriesInput {
  readonly id: string;
  readonly label: string;
  readonly points: readonly RegressionPricePoint[];
}

export interface FactorRegressionOptions {
  readonly frequency: ReturnFrequency;
  readonly includeIntercept?: boolean;
  /**
   * When true, subtracts per-period risk-free rate from dependent and factor returns
   * (using point `rf_pct` or `fallbackRiskFreeRatePct`). Defaults to `false`.
   */
  readonly excessReturns?: boolean;
  /** Annualized fallback risk-free rate in percent (e.g. `4.0` for 4%). */
  readonly fallbackRiskFreeRatePct?: number;
  /** Fixed annualized risk-free rate in percent that overrides point `rf_pct` when set. */
  readonly fixedRiskFreeRatePct?: number | null;
  /** Optional map of ISO date -> annualized risk-free rate in percent. */
  readonly dailyRfByDate?: Readonly<Record<string, number | undefined>>;
}

export type FactorRegressionErrorCode =
  | 'no_factors'
  | 'insufficient_data'
  | 'constant_factor'
  | 'collinear'
  | 'numerical_error';

export interface FactorRegressionError {
  readonly code: FactorRegressionErrorCode;
  readonly message: string;
}

export type SignificanceLevel = 'p < 0.01' | 'p < 0.05' | 'p < 0.10' | 'n.s.';

export interface FactorCoefficient {
  readonly id: string;
  readonly label: string;
  readonly beta: number;
  readonly stdError: number;
  readonly tStat: number | null;
  readonly pValue: number | null;
  readonly significance: SignificanceLevel;
  /** Marginal covariance share of dependent return variance: `beta_j * Cov(x_j, y) / Var(y)`. */
  readonly varianceShare: number | null;
}

export interface AlphaEstimate {
  readonly periodAlpha: number;
  readonly annualizedAlpha: number;
  readonly stdError: number;
  readonly annualizedStdError: number;
  readonly tStat: number | null;
  readonly pValue: number | null;
  readonly significance: SignificanceLevel;
}

export interface RegressionResidualPoint {
  readonly date: string;
  readonly actual: number;
  readonly fitted: number;
  readonly residual: number;
}

export interface FactorRegressionOutput {
  readonly frequency: ReturnFrequency;
  readonly periodsPerYear: number;
  readonly includeIntercept: boolean;
  readonly excessReturns: boolean;
  readonly avgRiskFreeRatePct: number | null;
  readonly sampleCount: number;
  readonly degreesOfFreedom: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly dependentId: string;
  readonly dependentLabel: string;
  readonly alpha: AlphaEstimate | null;
  readonly factors: FactorCoefficient[];
  readonly rSquared: number | null;
  readonly adjustedRSquared: number | null;
  readonly periodResidualStd: number;
  readonly residualVolatility: number;
  readonly appraisalRatio: number | null;
  readonly points: RegressionResidualPoint[];
}

export type FactorRegressionResult =
  | { readonly ok: true; readonly data: FactorRegressionOutput }
  | { readonly ok: false; readonly error: FactorRegressionError };

const SINGULAR_PIVOT_EPS = 1e-10;
const ZERO_NORM_EPS = 1e-12;
const ZERO_VAR_EPS = 1e-18;
const ZERO_SE_EPS = 1e-15;
const MIN_RESIDUAL_VOL_EPS = 1e-10;

export function periodsPerYearForFrequency(frequency: ReturnFrequency): number {
  return frequency === 'monthly' ? 12 : 252;
}

export function significanceBadge(pValue: number | null): SignificanceLevel {
  if (pValue === null || !Number.isFinite(pValue)) return 'n.s.';
  if (pValue < 0.01) return 'p < 0.01';
  if (pValue < 0.05) return 'p < 0.05';
  if (pValue < 0.1) return 'p < 0.10';
  return 'n.s.';
}

/** Lanczos approximation of `ln(Gamma(z))` for `z > 0`. */
function logGamma(z: number): number {
  const coeffs = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < coeffs.length; i++) {
    x += coeffs[i] / (shifted + i + 1);
  }
  const t = shifted + coeffs.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Continued fraction evaluation for the regularized incomplete beta function (Numerical Recipes). */
function betaContinuedFraction(x: number, a: number, b: number): number {
  const maxIter = 200;
  const eps = 3e-12;
  const fpMin = 1e-30;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

/** Regularized incomplete beta function `I_x(a, b)` for `0 <= x <= 1`, `a > 0`, `b > 0`. */
function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(x, a, b)) / a;
  }
  return 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b;
}

/** Two-sided p-value for a Student's t-statistic with `dof` degrees of freedom. */
export function twoSidedTTestPValue(tStat: number, dof: number): number | null {
  if (!Number.isFinite(tStat) || !Number.isFinite(dof) || dof <= 0) return null;
  const absT = Math.abs(tStat);
  if (absT === 0) return 1;
  const x = dof / (dof + absT * absT);
  const p = regularizedIncompleteBeta(x, dof / 2, 0.5);
  if (!Number.isFinite(p)) return null;
  return Math.max(0, Math.min(1, p));
}

function collapseToMonthEnds(dates: readonly string[]): string[] {
  const monthEnds: string[] = [];
  for (const date of dates) {
    const ym = date.slice(0, 7);
    const prev = monthEnds[monthEnds.length - 1];
    if (prev && prev.slice(0, 7) === ym) {
      monthEnds[monthEnds.length - 1] = date;
    } else {
      monthEnds.push(date);
    }
  }
  return monthEnds;
}

function buildPositivePriceMap(points: readonly RegressionPricePoint[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const pt of points) {
    if (typeof pt.value === 'number' && Number.isFinite(pt.value) && pt.value > 0) {
      map.set(pt.date, pt.value);
    }
  }
  return map;
}

/**
 * Solves `R * u = g` and computes `R^{-1}` simultaneously via Gauss-Jordan elimination
 * with partial pivoting on the augmented matrix `[R | I | g]`.
 *
 * Returns `null` if a pivot magnitude falls below `SINGULAR_PIVOT_EPS` or a non-finite
 * entry is produced.
 */
function invertAndSolve(
  matrix: readonly (readonly number[])[],
  rhs: readonly number[]
): { solution: number[]; inverse: number[][] } | null {
  const p = rhs.length;
  const width = 2 * p + 1;
  const aug: number[][] = Array.from({ length: p }, (_, i) => {
    const row = new Array<number>(width).fill(0);
    for (let j = 0; j < p; j++) row[j] = matrix[i][j];
    row[p + i] = 1;
    row[2 * p] = rhs[i];
    return row;
  });

  for (let col = 0; col < p; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col][col]);
    for (let r = col + 1; r < p; r++) {
      const cand = Math.abs(aug[r][col]);
      if (cand > pivotAbs) {
        pivotAbs = cand;
        pivotRow = r;
      }
    }

    if (!Number.isFinite(pivotAbs) || pivotAbs < SINGULAR_PIVOT_EPS) {
      return null;
    }

    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }

    const pivot = aug[col][col];
    for (let c = col; c < width; c++) {
      aug[col][c] /= pivot;
    }

    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const factor = aug[r][col];
      if (factor === 0) continue;
      for (let c = col; c < width; c++) {
        aug[r][c] -= factor * aug[col][c];
      }
    }
  }

  const solution = new Array<number>(p);
  const inverse: number[][] = Array.from({ length: p }, () => new Array<number>(p));
  for (let i = 0; i < p; i++) {
    const val = aug[i][2 * p];
    if (!Number.isFinite(val)) return null;
    solution[i] = val;
    for (let j = 0; j < p; j++) {
      const invVal = aug[i][p + j];
      if (!Number.isFinite(invVal)) return null;
      inverse[i][j] = invVal;
    }
  }

  return { solution, inverse };
}

/**
 * Runs multi-factor OLS regression of `dependent` returns on `factors` returns over exact
 * overlapping dates using column-normalized normal equations `(XᵀX) β = Xᵀy` solved via
 * Gauss-Jordan elimination with partial pivoting.
 */
export function computeFactorRegression(
  dependent: RegressionSeriesInput,
  factors: readonly RegressionSeriesInput[],
  options: FactorRegressionOptions
): FactorRegressionResult {
  const { frequency } = options;
  const includeIntercept = options.includeIntercept ?? true;
  const excessReturns = options.excessReturns ?? false;
  const periodsPerYear = periodsPerYearForFrequency(frequency);

  if (factors.length === 0) {
    return {
      ok: false,
      error: {
        code: 'no_factors',
        message: 'Select at least one independent factor series to run regression.',
      },
    };
  }

  const depMap = buildPositivePriceMap(dependent.points);
  const depRfByDate = new Map<string, number>();
  for (const pt of dependent.points) {
    if (typeof pt.rf_pct === 'number' && Number.isFinite(pt.rf_pct)) {
      depRfByDate.set(pt.date, pt.rf_pct);
    }
  }
  const factorMaps = factors.map((f) => buildPositivePriceMap(f.points));

  const overlapDates: string[] = [];
  for (const date of depMap.keys()) {
    if (factorMaps.every((m) => m.has(date))) {
      overlapDates.push(date);
    }
  }
  overlapDates.sort();

  const sampledDates =
    frequency === 'monthly' ? collapseToMonthEnds(overlapDates) : overlapDates;
  const n = Math.max(0, sampledDates.length - 1);
  const k = factors.length;
  const p = k + (includeIntercept ? 1 : 0);

  if (n <= k + 1) {
    const unit = frequency === 'monthly' ? 'months' : 'days';
    return {
      ok: false,
      error: {
        code: 'insufficient_data',
        message: `Need more than ${k + 1} overlapping return ${unit} for ${k} factor${
          k === 1 ? '' : 's'
        } (found ${n}). Try switching to Daily frequency, removing a factor, or widening the date range.`,
      },
    };
  }

  const returnDates = new Array<string>(n);
  const y = new Float64Array(n);
  const factorReturns: Float64Array[] = factors.map(() => new Float64Array(n));
  let rfSumPct = 0;

  for (let i = 1; i < sampledDates.length; i++) {
    const prevDate = sampledDates[i - 1];
    const currDate = sampledDates[i];
    const idx = i - 1;
    returnDates[idx] = currDate;

    let rfPeriod = 0;
    if (excessReturns) {
      let rfPct: number;
      if (
        typeof options.fixedRiskFreeRatePct === 'number' &&
        Number.isFinite(options.fixedRiskFreeRatePct)
      ) {
        rfPct = options.fixedRiskFreeRatePct;
      } else {
        const fromLookup = options.dailyRfByDate?.[prevDate];
        const fromDep = depRfByDate.get(prevDate);
        rfPct =
          typeof fromLookup === 'number' && Number.isFinite(fromLookup)
            ? fromLookup
            : typeof fromDep === 'number' && Number.isFinite(fromDep)
              ? fromDep
              : (options.fallbackRiskFreeRatePct ?? 0);
      }
      rfSumPct += rfPct;
      rfPeriod = rfPct / 100 / periodsPerYear;
    }

    const y0 = depMap.get(prevDate)!;
    const y1 = depMap.get(currDate)!;
    y[idx] = y1 / y0 - 1 - rfPeriod;

    for (let f = 0; f < k; f++) {
      const fMap = factorMaps[f];
      const f0 = fMap.get(prevDate)!;
      const f1 = fMap.get(currDate)!;
      factorReturns[f][idx] = f1 / f0 - 1 - rfPeriod;
    }
  }

  const colOffset = includeIntercept ? 1 : 0;

  // Build column L2 norms so normal equations are correlation-scaled for numerical stability.
  const norms = new Float64Array(p);
  if (includeIntercept) {
    norms[0] = Math.sqrt(n);
  }
  for (let f = 0; f < k; f++) {
    let sumSq = 0;
    const col = factorReturns[f];
    for (let i = 0; i < n; i++) sumSq += col[i] * col[i];
    const norm = Math.sqrt(sumSq);
    if (!Number.isFinite(norm) || norm < ZERO_NORM_EPS) {
      return {
        ok: false,
        error: {
          code: 'constant_factor',
          message: `Factor "${factors[f].label}" has zero variance over the overlapping window.`,
        },
      };
    }
    norms[colOffset + f] = norm;
  }

  // Also check centered variance of each factor when an intercept is included.
  if (includeIntercept) {
    for (let f = 0; f < k; f++) {
      const col = factorReturns[f];
      let sum = 0;
      for (let i = 0; i < n; i++) sum += col[i];
      const mean = sum / n;
      let ss = 0;
      for (let i = 0; i < n; i++) {
        const d = col[i] - mean;
        ss += d * d;
      }
      if (ss < ZERO_VAR_EPS) {
        return {
          ok: false,
          error: {
            code: 'constant_factor',
            message: `Factor "${factors[f].label}" is constant over the overlapping window and cannot be used with an intercept.`,
          },
        };
      }
    }
  }

  const xtx: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty = new Array<number>(p).fill(0);

  for (let a = 0; a < p; a++) {
    for (let b = a; b < p; b++) {
      let sum = 0;
      if (includeIntercept && a === 0 && b === 0) {
        sum = n;
      } else if (includeIntercept && a === 0) {
        const colB = factorReturns[b - 1];
        for (let i = 0; i < n; i++) sum += colB[i];
      } else {
        const colA = factorReturns[a - colOffset];
        const colB = factorReturns[b - colOffset];
        for (let i = 0; i < n; i++) sum += colA[i] * colB[i];
      }
      const scaled = sum / (norms[a] * norms[b]);
      xtx[a][b] = scaled;
      xtx[b][a] = scaled;
    }

    let rhsSum = 0;
    if (includeIntercept && a === 0) {
      for (let i = 0; i < n; i++) rhsSum += y[i];
    } else {
      const colA = factorReturns[a - colOffset];
      for (let i = 0; i < n; i++) rhsSum += colA[i] * y[i];
    }
    xty[a] = rhsSum / norms[a];
  }

  const solved = invertAndSolve(xtx, xty);
  if (!solved) {
    return {
      ok: false,
      error: {
        code: 'collinear',
        message:
          'Selected factors are collinear or linearly dependent (singular matrix). Remove duplicate or closely offsetting factors and try again.',
      },
    };
  }

  const coeffs = solved.solution.map((u, j) => u / norms[j]);
  const invDiag = solved.inverse.map((row, j) => row[j] / (norms[j] * norms[j]));

  let sumY = 0;
  for (let i = 0; i < n; i++) sumY += y[i];
  const meanY = sumY / n;

  let sse = 0;
  let sst = 0;
  const points: RegressionResidualPoint[] = new Array(n);

  for (let i = 0; i < n; i++) {
    let fitted = includeIntercept ? coeffs[0] : 0;
    for (let f = 0; f < k; f++) {
      fitted += coeffs[colOffset + f] * factorReturns[f][i];
    }
    const actual = y[i];
    const residual = actual - fitted;
    sse += residual * residual;
    const diff = includeIntercept ? actual - meanY : actual;
    sst += diff * diff;
    points[i] = {
      date: returnDates[i],
      actual,
      fitted,
      residual,
    };
  }

  const dof = n - p;
  if (dof <= 0 || !Number.isFinite(sse) || !Number.isFinite(sst)) {
    return {
      ok: false,
      error: {
        code: 'numerical_error',
        message: 'Unable to compute regression statistics due to numerical instability.',
      },
    };
  }

  const s2 = Math.max(0, sse / dof);
  const periodResidualStd = Math.sqrt(s2);
  const residualVolatility = periodResidualStd * Math.sqrt(periodsPerYear);

  let rSquared: number | null = null;
  let adjustedRSquared: number | null = null;
  if (sst > ZERO_VAR_EPS) {
    const rawR2 = 1 - sse / sst;
    rSquared = Math.abs(rawR2) < 1e-12 ? 0 : Math.min(1, rawR2);
    const totalDof = includeIntercept ? n - 1 : n;
    const adj = 1 - (1 - rSquared) * (totalDof / dof);
    adjustedRSquared = Math.abs(adj) < 1e-12 ? 0 : Math.min(1, adj);
  }

  let alpha: AlphaEstimate | null = null;
  let appraisalRatio: number | null = null;
  if (includeIntercept) {
    const periodAlpha = coeffs[0];
    const annualizedAlpha = periodAlpha * periodsPerYear;
    const stdError = Math.sqrt(Math.max(0, s2 * invDiag[0]));
    const annualizedStdError = stdError * periodsPerYear;
    const tStat =
      stdError > ZERO_SE_EPS ? periodAlpha / stdError : Math.abs(periodAlpha) < ZERO_SE_EPS ? 0 : null;
    const pValue = tStat !== null ? twoSidedTTestPValue(tStat, dof) : null;
    alpha = {
      periodAlpha,
      annualizedAlpha,
      stdError,
      annualizedStdError,
      tStat,
      pValue,
      significance: significanceBadge(pValue),
    };
    appraisalRatio =
      residualVolatility > MIN_RESIDUAL_VOL_EPS ? annualizedAlpha / residualVolatility : null;
  }

  const factorCoefficients: FactorCoefficient[] = factors.map((factor, f) => {
    const j = colOffset + f;
    const beta = coeffs[j];
    const stdError = Math.sqrt(Math.max(0, s2 * invDiag[j]));
    const tStat =
      stdError > ZERO_SE_EPS ? beta / stdError : Math.abs(beta) < ZERO_SE_EPS ? 0 : null;
    const pValue = tStat !== null ? twoSidedTTestPValue(tStat, dof) : null;

    let varianceShare: number | null = null;
    if (includeIntercept && sst > ZERO_VAR_EPS) {
      const col = factorReturns[f];
      let sumX = 0;
      for (let i = 0; i < n; i++) sumX += col[i];
      const meanX = sumX / n;
      let sxy = 0;
      for (let i = 0; i < n; i++) {
        sxy += (col[i] - meanX) * (y[i] - meanY);
      }
      const share = (beta * sxy) / sst;
      varianceShare = Number.isFinite(share) ? share : null;
    }

    return {
      id: factor.id,
      label: factor.label,
      beta,
      stdError,
      tStat,
      pValue,
      significance: significanceBadge(pValue),
      varianceShare,
    };
  });

  if (
    !Number.isFinite(residualVolatility) ||
    factorCoefficients.some((fc) => !Number.isFinite(fc.beta) || !Number.isFinite(fc.stdError))
  ) {
    return {
      ok: false,
      error: {
        code: 'numerical_error',
        message: 'Regression produced non-finite estimates. Check input series for extreme values.',
      },
    };
  }

  return {
    ok: true,
    data: {
      frequency,
      periodsPerYear,
      includeIntercept,
      excessReturns,
      avgRiskFreeRatePct: excessReturns ? rfSumPct / n : null,
      sampleCount: n,
      degreesOfFreedom: dof,
      startDate: sampledDates[0],
      endDate: sampledDates[sampledDates.length - 1],
      dependentId: dependent.id,
      dependentLabel: dependent.label,
      alpha,
      factors: factorCoefficients,
      rSquared,
      adjustedRSquared,
      periodResidualStd,
      residualVolatility,
      appraisalRatio,
      points,
    },
  };
}
