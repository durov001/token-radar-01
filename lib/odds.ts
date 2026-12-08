// odds.ts — the token-odds model.
//
// Of the protocols that pass the visible rule and carry a listing date
// (the peers, 383 of them), about half record a token and half do not.
// We fit a logistic regression for P(records a token) on four features
// that come straight from the snapshot:
//   1. no-token age in years (as_of minus listed_at),
//   2. 7-day TVL change (as a fraction, null -> 0),
//   3. category share: the fraction of peers in the protocol's category
//      that record a token, shrunk toward the base rate,
//   4. ln(TVL).
// Features are standardised (train-set mean and sd) and the model is fit
// by plain gradient descent with a fixed iteration count and a zero
// start, so the fit is fully deterministic.
//
// Odds printed by the radar are the model's plain probability F.
// The rescaled form (F - base) / (1 - base) was tested and REJECTED:
// on the 10-fold walk-forward it scores Brier 0.3520 against 0.2313
// for the plain probability (in-sample 0.2847 vs 0.1809), so rescaling
// makes the odds worse, not better.
//
// Validation, all reported:
//   - 10-fold expanding-window walk-forward by listed_at order
//     (the first fold has no earlier data, so it predicts the base rate);
//   - category-left-out: train on every category but one, score the one;
//   - controls on the same walk-forward: base-rate-only, TVL-only, and
//     a deterministic random number (seeded, must NOT beat the full model).

import { ageYears, recordsNoToken, isVisibleProduct } from "./snapshot.ts";
import type { Protocol } from "./snapshot.ts";

export const ODDS_FEATURE_NAMES = [
  "no-token age (years)",
  "7-day TVL change (fraction)",
  "category token share (shrunk)",
  "ln(TVL)",
] as const;

/** Keys of the odds coefficients object, in feature order. */
export const ODDS_FEATURE_KEYS = ["ageYears", "change7d", "categoryShare", "lnTvl"] as const;
export type OddsFeatureKey = (typeof ODDS_FEATURE_KEYS)[number];

/**
 * Odds coefficients as a key->number object (the dashboard reads
 * model.odds.coefs.intercept / .ageYears / .change7d / .categoryShare
 * / .lnTvl). Coefficients apply to standardised features.
 */
export interface OddsCoefs {
  intercept: number;
  ageYears: number;
  change7d: number;
  categoryShare: number;
  lnTvl: number;
}

export const SHRINK_PRIOR = 10; // pseudo-count pulling a category share toward the base rate
export const GD_ITERATIONS = 2000;
export const GD_LEARNING_RATE = 0.05;
export const GD_L2 = 0.01;
export const RANDOM_SEED = 20261114;

export interface OddsFit {
  /** Coefficients on standardised features, as a key->number object. */
  coefs: OddsCoefs;
  featureMeans: number[];
  featureSds: number[];
  baseRate: number;
  /** In-sample Brier score of the full fit. */
  brier: number;
  brierBase: number;
  /** Odds printed = plain model probability (rescale rejected, see module doc). */
  oddsForm: "plain";
  rescaleRejected: { walkForwardBrierRescaled: number; inSampleBrierRescaled: number };
}

export interface OddsValidation {
  /** 10-fold expanding-window walk-forward Brier, full model. */
  walkForwardBrier: number;
  /** Same walk-forward, base-rate-only predictions. */
  walkForwardBrierBase: number;
  /** Category-left-out Brier, full model (categories with >= 5 peers). */
  categoryOutBrier: number;
  categoryOutBrierBase: number;
  categoryOutN: number;
  controls: {
    baseRate: number;
    tvlOnly: number;
    random: number;
  };
}

export interface FeatureBuilder {
  features(p: Protocol): number[];
  baseRate: number;
  medianAgeYears: number;
}

function sigmoid(z: number): number {
  const clamped = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-clamped));
}

/** Build a feature function from a peer set (train set for folds). */
export function makeFeatureBuilder(peers: Protocol[], asOf: string): FeatureBuilder {
  const baseRate =
    peers.length === 0 ? 0 : peers.filter((p) => !recordsNoToken(p)).length / peers.length;
  const byCategory = new Map<string, { n: number; k: number }>();
  for (const p of peers) {
    const key = p.category ?? "__none__";
    const entry = byCategory.get(key) ?? { n: 0, k: 0 };
    entry.n++;
    if (!recordsNoToken(p)) entry.k++;
    byCategory.set(key, entry);
  }
  const ages = peers.map((p) => ageYears(asOf, p.listedAt as string)).sort((a, b) => a - b);
  const medianAgeYears = ages.length === 0 ? 0 : ages[Math.floor(ages.length / 2)];
  const categoryShare = (category: string | null): number => {
    const entry = byCategory.get(category ?? "__none__");
    const n = entry ? entry.n : 0;
    const k = entry ? entry.k : 0;
    return (k + SHRINK_PRIOR * baseRate) / (n + SHRINK_PRIOR);
  };
  return {
    baseRate,
    medianAgeYears,
    features(p: Protocol): number[] {
      const age = p.listedAt !== null ? ageYears(asOf, p.listedAt) : medianAgeYears;
      const change = p.change7d === null ? 0 : p.change7d / 100;
      return [age, change, categoryShare(p.category), Math.log(p.tvlUsd)];
    },
  };
}

interface Standardiser {
  means: number[];
  sds: number[];
  apply(row: number[]): number[];
}

function makeStandardiser(rows: number[][]): Standardiser {
  const k = rows[0].length;
  const means: number[] = [];
  const sds: number[] = [];
  for (let j = 0; j < k; j++) {
    let mean = 0;
    for (const row of rows) mean += row[j];
    mean /= rows.length;
    let variance = 0;
    for (const row of rows) variance += (row[j] - mean) * (row[j] - mean);
    variance /= rows.length;
    means.push(mean);
    sds.push(Math.sqrt(variance) || 1);
  }
  return {
    means,
    sds,
    apply(row: number[]): number[] {
      return row.map((v, j) => (v - means[j]) / sds[j]);
    },
  };
}

function fitLogistic(
  rows: number[][],
  labels: number[],
  iterations: number = GD_ITERATIONS,
): { coefs: number[]; intercept: number } {
  const k = rows[0].length;
  const coefs = new Array<number>(k).fill(0);
  let intercept = 0;
  const n = rows.length;
  for (let step = 0; step < iterations; step++) {
    const grad = new Array<number>(k).fill(0);
    let gradB = 0;
    for (let i = 0; i < n; i++) {
      let z = intercept;
      for (let j = 0; j < k; j++) z += coefs[j] * rows[i][j];
      const err = sigmoid(z) - labels[i];
      for (let j = 0; j < k; j++) grad[j] += err * rows[i][j];
      gradB += err;
    }
    for (let j = 0; j < k; j++) {
      coefs[j] -= GD_LEARNING_RATE * (grad[j] / n + GD_L2 * coefs[j]);
    }
    intercept -= GD_LEARNING_RATE * (gradB / n);
  }
  return { coefs, intercept };
}

function brierScore(predictions: number[], labels: number[]): number {
  let total = 0;
  for (let i = 0; i < labels.length; i++) {
    total += (predictions[i] - labels[i]) * (predictions[i] - labels[i]);
  }
  return total / labels.length;
}

/** The peers: visible-rule passers with a listing date, oldest first. */
export function peerSet(protocols: Protocol[]): Protocol[] {
  return protocols
    .filter((p) => !isVisibleProduct(p) && p.listedAt !== null)
    .sort((x, y) => (x.listedAt as string).localeCompare(y.listedAt as string));
}

/** Deterministic pseudo-random numbers, one per peer, in peer order. */
export function randomFeatures(n: number, seed: number = RANDOM_SEED): number[] {
  let state = seed >>> 0;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out.push(state / 4294967296);
  }
  return out;
}

/** Fit the odds model on all peers and validate it. */
export function fitOdds(peers: Protocol[], asOf: string): { fit: OddsFit; validation: OddsValidation } {
  const builder = makeFeatureBuilder(peers, asOf);
  const labels = peers.map((p) => (recordsNoToken(p) ? 0 : 1));
  const rawRows = peers.map((p) => builder.features(p));
  const standardiser = makeStandardiser(rawRows);
  const rows = rawRows.map((r) => standardiser.apply(r));
  const { coefs, intercept } = fitLogistic(rows, labels);
  const coefsObj: OddsCoefs = {
    intercept,
    ageYears: coefs[0],
    change7d: coefs[1],
    categoryShare: coefs[2],
    lnTvl: coefs[3],
  };
  const predictions = rows.map((r) => {
    let z = intercept;
    for (let j = 0; j < coefs.length; j++) z += coefs[j] * r[j];
    return sigmoid(z);
  });
  const brier = brierScore(predictions, labels);
  const brierBase = brierScore(new Array<number>(labels.length).fill(builder.baseRate), labels);
  const rescaled = predictions.map((f) =>
    Math.max(0, Math.min(1, (f - builder.baseRate) / (1 - builder.baseRate))),
  );
  const inSampleRescaled = brierScore(rescaled, labels);

  // 10-fold expanding-window walk-forward by listed_at order.
  // Features are rebuilt from the training fold only, so category
  // shares and standardisation never see the future.
  const folds = 10;
  const foldSize = Math.floor(peers.length / folds);
  const wfPredictions = new Array<number>(peers.length).fill(builder.baseRate);
  for (let f = 0; f < folds; f++) {
    const lo = f * foldSize;
    const hi = f === folds - 1 ? peers.length : (f + 1) * foldSize;
    if (lo === 0) continue;
    const trainPeers = peers.slice(0, lo);
    const foldBuilder = makeFeatureBuilder(trainPeers, asOf);
    const trainRows = trainPeers.map((p) => foldBuilder.features(p));
    const trainLabels = trainPeers.map((p) => (recordsNoToken(p) ? 0 : 1));
    const std = makeStandardiser(trainRows);
    const fitted = fitLogistic(trainRows.map((r) => std.apply(r)), trainLabels);
    for (let i = lo; i < hi; i++) {
      const row = std.apply(foldBuilder.features(peers[i]));
      let z = fitted.intercept;
      for (let j = 0; j < fitted.coefs.length; j++) z += fitted.coefs[j] * row[j];
      wfPredictions[i] = sigmoid(z);
    }
  }
  const walkForwardBrier = brierScore(wfPredictions, labels);
  const walkForwardRescaled = brierScore(
    wfPredictions.map((f) => Math.max(0, Math.min(1, (f - builder.baseRate) / (1 - builder.baseRate)))),
    labels,
  );
  const walkForwardBrierBase = brierScore(
    new Array<number>(labels.length).fill(builder.baseRate),
    labels,
  );

  // Category-left-out: train on every category but one, score the one.
  let catOutTotal = 0;
  let catOutBaseTotal = 0;
  let catOutN = 0;
  const categories = [...new Set(peers.map((p) => p.category ?? "__none__"))];
  for (const category of categories) {
    const testIdx = peers
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => (p.category ?? "__none__") === category)
      .map(({ i }) => i);
    if (testIdx.length < 5) continue;
    const trainPeers = peers.filter((p) => (p.category ?? "__none__") !== category);
    const foldBuilder = makeFeatureBuilder(trainPeers, asOf);
    const trainRows = trainPeers.map((p) => foldBuilder.features(p));
    const trainLabels = trainPeers.map((p) => (recordsNoToken(p) ? 0 : 1));
    const std = makeStandardiser(trainRows);
    const fitted = fitLogistic(trainRows.map((r) => std.apply(r)), trainLabels);
    for (const i of testIdx) {
      const row = std.apply(foldBuilder.features(peers[i]));
      let z = fitted.intercept;
      for (let j = 0; j < fitted.coefs.length; j++) z += fitted.coefs[j] * row[j];
      const pred = sigmoid(z);
      catOutTotal += (pred - labels[i]) * (pred - labels[i]);
      catOutBaseTotal += (builder.baseRate - labels[i]) * (builder.baseRate - labels[i]);
      catOutN++;
    }
  }

  // Controls on the same walk-forward protocol.
  const tvlOnlyPredictions = new Array<number>(peers.length).fill(builder.baseRate);
  const randomValues = randomFeatures(peers.length);
  const randomPredictions = new Array<number>(peers.length).fill(builder.baseRate);
  for (let f = 1; f < folds; f++) {
    const lo = f * foldSize;
    const hi = f === folds - 1 ? peers.length : (f + 1) * foldSize;
    const trainIdx: number[] = [];
    for (let i = 0; i < lo; i++) trainIdx.push(i);
    // TVL-only: single standardised feature, ln(TVL).
    const tvlTrain = trainIdx.map((i) => [rawRows[i][3]]);
    const tvlStd = makeStandardiser(tvlTrain);
    const tvlFit = fitLogistic(tvlTrain.map((r) => tvlStd.apply(r)), trainIdx.map((i) => labels[i]));
    for (let i = lo; i < hi; i++) {
      const row = tvlStd.apply([rawRows[i][3]]);
      tvlOnlyPredictions[i] = sigmoid(tvlFit.intercept + tvlFit.coefs[0] * row[0]);
    }
    // Random-number control: single standardised random feature.
    const rndTrain = trainIdx.map((i) => [randomValues[i]]);
    const rndStd = makeStandardiser(rndTrain);
    const rndFit = fitLogistic(rndTrain.map((r) => rndStd.apply(r)), trainIdx.map((i) => labels[i]));
    for (let i = lo; i < hi; i++) {
      const row = rndStd.apply([randomValues[i]]);
      randomPredictions[i] = sigmoid(rndFit.intercept + rndFit.coefs[0] * row[0]);
    }
  }

  return {
    fit: {
      coefs: coefsObj,
      featureMeans: standardiser.means,
      featureSds: standardiser.sds,
      baseRate: builder.baseRate,
      brier,
      brierBase,
      oddsForm: "plain",
      rescaleRejected: {
        walkForwardBrierRescaled: walkForwardRescaled,
        inSampleBrierRescaled: inSampleRescaled,
      },
    },
    validation: {
      walkForwardBrier,
      walkForwardBrierBase,
      categoryOutBrier: catOutN === 0 ? NaN : catOutTotal / catOutN,
      categoryOutBrierBase: catOutN === 0 ? NaN : catOutBaseTotal / catOutN,
      categoryOutN: catOutN,
      controls: {
        baseRate: walkForwardBrierBase,
        tvlOnly: brierScore(tvlOnlyPredictions, labels),
        random: brierScore(randomPredictions, labels),
      },
    },
  };
}

/** Token odds for one protocol under the fitted model (plain probability). */
export function tokenOdds(
  p: Protocol,
  fit: OddsFit,
  builder: FeatureBuilder,
): number {
  const raw = builder.features(p);
  let z = fit.coefs.intercept;
  for (let j = 0; j < ODDS_FEATURE_KEYS.length; j++) {
    z += fit.coefs[ODDS_FEATURE_KEYS[j]] * ((raw[j] - fit.featureMeans[j]) / fit.featureSds[j]);
  }
  return sigmoid(z);
}
