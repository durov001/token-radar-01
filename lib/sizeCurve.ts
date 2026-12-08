// sizeCurve.ts — the launch-value model.
//
// A token that launches is worth, on average, what tokens of similar-size
// protocols are worth. We fit an ordinary least squares line in logs,
//   ln(market cap) = a + b * ln(TVL),
// on the priced comps (protocols whose token trades, excluding visible
// products). Launch value for a tokenless protocol is exp(a + b * ln(TVL)).
//
// The fit is validated three ways, all reported:
//   - leave-one-out: refit without each comp, score the held-out one;
//   - walk-forward: fit on the older half (by listed_at), score the newer;
//   - flat baseline: the median cap/TVL ratio, same walk-forward split.
// Miss is reported as a multiple: exp(mean |ln(pred / actual)|), so x2
// means the prediction is typically within a factor of 2 either way.

import type { Protocol } from "./snapshot.ts";

export interface SizeCurveFit {
  a: number;
  b: number;
  n: number;
  r2: number;
  /** exp(mean |residual|) on the fitted sample. */
  meanAbsMultiple: number;
  /** exp(RMSE of residuals) on the fitted sample. */
  rmseMultiple: number;
  /** Median market-cap / TVL ratio on the fitted sample. */
  medianCapTvl: number;
}

export interface SizeCurveValidation {
  /** Leave-one-out miss multiple over all comps. */
  looMiss: number;
  /** Walk-forward miss multiple (fit older half, score newer half). */
  walkForwardMiss: number;
  /** Flat median-ratio baseline on the same walk-forward split. */
  flatMiss: number;
  /** Number of comps with a listed_at date (the walk-forward sample). */
  walkForwardN: number;
  /** Share of newer-half caps inside the P25-P75 cap/TVL band set on the older half. */
  bandCoverage: number;
  /** Share of newer-half caps within a factor of 3 of the model. */
  within3x: number;
  /** The stated band coverage (50% for a P25-P75 band). */
  bandStated: number;
}

function ols(points: { x: number; y: number }[]): { a: number; b: number } {
  const n = points.length;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  for (const p of points) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) * (p.x - mx);
  }
  const b = sxx === 0 ? 0 : sxy / sxx;
  return { a: my - b * mx, b };
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const index = (sorted.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

/** Fit the log-log size curve on the given comps. */
export function fitSizeCurve(comps: Protocol[]): SizeCurveFit {
  const points = comps.map((p) => ({ x: Math.log(p.tvlUsd), y: Math.log(p.mcapUsd as number) }));
  const { a, b } = ols(points);
  const n = points.length;
  let meanY = 0;
  for (const p of points) meanY += p.y;
  meanY /= n;
  let ssRes = 0;
  let ssTot = 0;
  let absSum = 0;
  for (const p of points) {
    const resid = p.y - (a + b * p.x);
    ssRes += resid * resid;
    ssTot += (p.y - meanY) * (p.y - meanY);
    absSum += Math.abs(resid);
  }
  const r2 = ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  const ratios = comps.map((p) => (p.mcapUsd as number) / p.tvlUsd);
  return {
    a,
    b,
    n,
    r2,
    meanAbsMultiple: Math.exp(absSum / n),
    rmseMultiple: Math.exp(Math.sqrt(ssRes / n)),
    medianCapTvl: median(ratios),
  };
}

/** Launch value implied by the fitted curve for a given TVL. */
export function launchValueUsd(tvlUsd: number, fit: SizeCurveFit): number {
  return Math.exp(fit.a + fit.b * Math.log(tvlUsd));
}

function missMultiple(
  scored: Protocol[],
  predict: (p: Protocol) => number,
): number {
  let total = 0;
  for (const p of scored) {
    total += Math.abs(Math.log(predict(p) / (p.mcapUsd as number)));
  }
  return Math.exp(total / scored.length);
}

/** Leave-one-out, walk-forward and flat-baseline validation of the curve. */
export function validateSizeCurve(comps: Protocol[]): SizeCurveValidation {
  // Leave-one-out over all comps.
  let looTotal = 0;
  for (let i = 0; i < comps.length; i++) {
    const rest = comps.filter((_, j) => j !== i);
    const fit = fitSizeCurve(rest);
    looTotal += Math.abs(Math.log(launchValueUsd(comps[i].tvlUsd, fit) / (comps[i].mcapUsd as number)));
  }
  const looMiss = Math.exp(looTotal / comps.length);

  // Walk-forward: comps with a listing date, older half trains, newer half scores.
  const dated = comps
    .filter((p) => p.listedAt !== null)
    .sort((x, y) => (x.listedAt as string).localeCompare(y.listedAt as string));
  const half = Math.floor(dated.length / 2);
  const train = dated.slice(0, half);
  const test = dated.slice(half);
  const trainFit = fitSizeCurve(train);
  const walkForwardMiss = missMultiple(test, (p) => launchValueUsd(p.tvlUsd, trainFit));
  const flatRatio = median(train.map((p) => (p.mcapUsd as number) / p.tvlUsd));
  const flatMiss = missMultiple(test, (p) => flatRatio * p.tvlUsd);

  // Range honesty: P25-P75 cap/TVL band set on the older half.
  const trainRatios = train.map((p) => (p.mcapUsd as number) / p.tvlUsd).sort((x, y) => x - y);
  const p25 = percentile(trainRatios, 0.25);
  const p75 = percentile(trainRatios, 0.75);
  let inBand = 0;
  let within3 = 0;
  for (const p of test) {
    const ratio = (p.mcapUsd as number) / p.tvlUsd;
    if (ratio >= p25 && ratio <= p75) inBand++;
    if (Math.abs(Math.log(launchValueUsd(p.tvlUsd, trainFit) / (p.mcapUsd as number))) <= Math.log(3)) {
      within3++;
    }
  }
  return {
    looMiss,
    walkForwardMiss,
    flatMiss,
    walkForwardN: dated.length,
    bandCoverage: test.length === 0 ? 0 : inBand / test.length,
    within3x: test.length === 0 ? 0 : within3 / test.length,
    bandStated: 0.5,
  };
}
