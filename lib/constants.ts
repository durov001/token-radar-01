// constants.ts — the radar's documented constants.
//
// Every constant here is stated, dated and sourced where it comes from.
// Nothing in this file is fitted to the snapshot; the fitted numbers live
// in the model modules and are recomputed on every run.
//
// Farm economics (deposit rule, per-chain gas, schedule) live in
// lib/farm.ts, which owns them; this file holds only the radar-wide
// constants the board and the farm context share.

export const MODEL_NAME = "tickerless-radar";
export const MODEL_VERSION = "1.0.0";

/** Depositors' share of a launch's value: 20% of implied value. */
export const DEPOSITORS_SHARE = 0.2;

/** An hour of the farmer's work is valued at $30. */
export const WAGE_USD_PER_HOUR = 30;

/**
 * Risk-free comparison rate: the U.S. Treasury Daily Par Yield Curve
 * 1-month (4-week) bill yield, 4.28%, observed 2026-12-04, published by
 * the U.S. Department of the Treasury at
 * home.treasury.gov/resource-center/data-chart-center/interest-rates
 * (Daily Treasury Par Yield Curve Rates, December 2026).
 * A 4-week bill is the shortest dated Treasury rate and the closest
 * match to a farm plan that holds capital for weeks, not years.
 */
export const TBILL_RATE = 0.0428;
export const TBILL_DATE = "2026-12-04";
export const TBILL_INSTRUMENT = "4-week (1-month) U.S. Treasury bill, Daily Treasury Par Yield Curve Rates";
export const TBILL_SOURCE =
  "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates, December 2026 — home.treasury.gov/resource-center/data-chart-center/interest-rates";
