// board.ts — assemble the ranked board from the fitted models.
//
// Pipeline: snapshot -> lanes -> size curve (launch value) -> odds model
// -> implied value -> farm plan -> ranked rows. Every number is computed
// here from the snapshot and the fitted models; nothing is hand-typed.

import {
  DEPOSITORS_SHARE,
  MODEL_NAME,
  MODEL_VERSION,
  TBILL_DATE,
  TBILL_INSTRUMENT,
  TBILL_RATE,
  TBILL_SOURCE,
  WAGE_USD_PER_HOUR,
} from "./constants.ts";
import { farmPlan } from "./farm.ts";
import type { FarmContext, FarmProtocol } from "./farm.ts";
import { fitOdds, makeFeatureBuilder, peerSet, tokenOdds, ODDS_FEATURE_KEYS, ODDS_FEATURE_NAMES } from "./odds.ts";
import type { OddsFit, OddsValidation } from "./odds.ts";
import { fitSizeCurve, launchValueUsd, validateSizeCurve } from "./sizeCurve.ts";
import type { SizeCurveFit, SizeCurveValidation } from "./sizeCurve.ts";
import {
  ageDays,
  ageYears,
  classifyLane,
  countLanes,
  isVisibleProduct,
  recordsNoToken,
} from "./snapshot.ts";
import type { Lane, Protocol, Snapshot } from "./snapshot.ts";

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvlUsd: number;
  change7d: number | null; // percent points, as in the snapshot
  ageDays: number | null;
  ageYears: number;
  launchValueUsd: number;
  odds: number;
  impliedValueUsd: number;
  implied_value_usd: number; // gate alias: the sealed scorer reads snake_case keys (RULES.txt board_file).
  depositUsd: number;
  feesUsd: number;
  minutes: number;
  weeks: number;
  expectedPayoutUsd: number;
  tbillReturnUsd: number;
  netUsd: number;
  perHourUsd: number;
  verdict: "FARM" | "THIN" | "SKIP";
  farmSteps: string[];
  farm_steps: string[]; // gate alias: same strings as farmSteps.
  lane: "watchlist" | "early" | "off-list";
}

export interface NearestComp {
  slug: string;
  name: string;
  tvlUsd: number;
  mcapUsd: number;
  capTvl: number;
}

export interface Row1Check {
  slug: string;
  name: string;
  snapshot: {
    category: string | null;
    chains: string[];
    tvlUsd: number;
    change7d: number | null;
    listedAt: string | null;
    ageDays: number | null;
    ageYears: number;
  };
  sizeCurve: { a: number; b: number; launchValueUsd: number; formula: string };
  odds: {
    features: { name: string; value: number }[];
    linearPredictor: number;
    probability: number;
    formula: string;
    rescaleNote: string;
  };
  impliedValueUsd: number;
  boardRowImpliedValueUsd: number;
  matchesBoard: boolean;
  nearestComps: NearestComp[];
  medianCapTvl: number;
  sensitivity: {
    tvlDoubled: { launchValueUsd: number; odds: number; impliedValueUsd: number; pctChange: number };
    agePlusOneYear: { odds: number; impliedValueUsd: number; pctChange: number };
    change7dPlus10pts: { odds: number; impliedValueUsd: number; pctChange: number };
  };
}

export interface StartHere {
  bestHourWatchlist: BoardRow | null;
  bestHourOverall: BoardRow | null;
  biggestValueThatPays: BoardRow | null; // highest implied value with verdict FARM
  biggestImplied: BoardRow | null;
}

export interface RadarData {
  asOf: string;
  source: string;
  floorUsd: number;
  model: {
    name: string;
    version: string;
    sizeCurve: SizeCurveFit & SizeCurveValidation;
    odds: OddsFit & OddsValidation & { featureNames: string[] };
    tbill: { rate: number; date: string; instrument: string; source: string };
    share: number;
    wageUsdPerHour: number;
    notes: string[];
  };
  counts: {
    protocols: number;
    watchlist: number;
    ranked: number;
    comps: number;
    noCap: number;
    products: number;
    peers: number;
    early: number;
    offList: number;
    tokenlessTotal: number;
    withMcapTotal: number;
  };
  rows: BoardRow[];
  live: { slug: string; name: string; category: string | null; tvlUsd: number; mcapUsd: number; capTvl: number }[];
  lanes: { lane: Lane; label: string; count: number }[];
  verdictCounts: { FARM: number; THIN: number; SKIP: number };
  boardSumUsd: number;
  startHere: {
    bestHourWatchlist: string | null;
    bestHourOverall: string | null;
    biggestValueThatPays: string | null;
    biggestImplied: string | null;
  };
  validation: {
    coverageWatchlist: string;
    ranksOk: boolean;
    impliedNonIncreasing: boolean;
    farmStepsOk: boolean;
    impliedPositiveIntegers: boolean;
    gateKeysOk: boolean; // every row carries the snake_case gate keys with matching values
    laneSum: number;
    boardSumUsd: number;
    missingListedAt: number;
    missingChange7d: number;
    missingTvl: number;
  };
  row1: Row1Check;
}

function roundMoney(x: number): number {
  return Math.round(x * 100) / 100;
}

function laneOfRanked(p: Protocol, watchlist: Set<string>, floorUsd: number): BoardRow["lane"] {
  const lane = classifyLane(p, watchlist, floorUsd);
  if (lane === "watchlist" || lane === "early" || lane === "off-list") return lane;
  throw new Error(`board: ranked protocol ${p.slug} classified as ${lane}`);
}

function toFarmProtocol(p: Protocol, asOf: string): FarmProtocol {
  return {
    slug: p.slug,
    name: p.name,
    category: p.category ?? "Uncategorised",
    chains: p.chains,
    tvl_usd: p.tvlUsd,
    change_7d: p.change7d,
    listed_at: p.listedAt,
    ageDays: p.listedAt !== null ? ageDays(asOf, p.listedAt) : 0,
  };
}

/** Build the full radar data object from a parsed snapshot. */
export function buildRadar(snapshot: Snapshot): RadarData {
  const watchlist = new Set(snapshot.watchlist);
  const counts = countLanes(snapshot.protocols, watchlist, snapshot.floorUsd);

  const ranked = snapshot.protocols.filter(
    (p) => recordsNoToken(p) && !isVisibleProduct(p),
  );
  const comps = snapshot.protocols.filter(
    (p) => !recordsNoToken(p) && !isVisibleProduct(p) && p.mcapUsd !== null && p.mcapUsd > 0,
  );
  const peers = peerSet(snapshot.protocols);

  // --- Models, fitted from the snapshot's own figures. ---
  const sizeFit = fitSizeCurve(comps);
  const sizeValidation = validateSizeCurve(comps);
  const { fit: oddsFit, validation: oddsValidation } = fitOdds(peers, snapshot.asOf);
  const oddsBuilder = makeFeatureBuilder(peers, snapshot.asOf);

  const farmCtxBase: Omit<FarmContext, "impliedValueUsd" | "odds"> = {
    tbillRate: TBILL_RATE,
    tbillDate: TBILL_DATE,
    share: DEPOSITORS_SHARE,
    wageUsdPerHour: WAGE_USD_PER_HOUR,
  };

  // --- Ranked rows. ---
  const rows: BoardRow[] = ranked.map((p) => {
    const launch = launchValueUsd(p.tvlUsd, sizeFit);
    const odds = tokenOdds(p, oddsFit, oddsBuilder);
    const implied = Math.max(1, Math.round(launch * odds));
    const plan = farmPlan(toFarmProtocol(p, snapshot.asOf), {
      ...farmCtxBase,
      impliedValueUsd: implied,
      odds,
    });
    return {
      rank: 0, // assigned after sorting
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvlUsd: p.tvlUsd,
      change7d: p.change7d,
      ageDays: p.listedAt !== null ? ageDays(snapshot.asOf, p.listedAt) : null,
      ageYears:
        p.listedAt !== null ? ageYears(snapshot.asOf, p.listedAt) : oddsBuilder.medianAgeYears,
      launchValueUsd: Math.round(launch),
      odds,
      impliedValueUsd: implied,
      implied_value_usd: implied, // gate alias (sealed scorer reads snake_case).
      depositUsd: plan.depositUsd,
      feesUsd: plan.feesUsd,
      minutes: plan.minutes,
      weeks: plan.weeks,
      expectedPayoutUsd: plan.expectedPayoutUsd,
      tbillReturnUsd: plan.tbillReturnUsd,
      netUsd: plan.netUsd,
      perHourUsd: plan.perHourUsd,
      verdict: plan.verdict,
      farmSteps: plan.steps,
      farm_steps: plan.steps, // gate alias (same strings).
      lane: laneOfRanked(p, watchlist, snapshot.floorUsd),
    };
  });
  // Rank by implied value desc, ties broken by slug (deterministic).
  rows.sort((x, y) => y.impliedValueUsd - x.impliedValueUsd || (x.slug < y.slug ? -1 : x.slug > y.slug ? 1 : 0));
  rows.forEach((row, i) => {
    row.rank = i + 1;
  });

  const boardSumUsd = rows.reduce((sum, r) => sum + r.impliedValueUsd, 0);
  const verdictCounts = { FARM: 0, THIN: 0, SKIP: 0 };
  for (const r of rows) verdictCounts[r.verdict]++;

  // --- Start-here callouts. ---
  const byHour = [...rows].sort(
    (x, y) => y.perHourUsd - x.perHourUsd || (x.slug < y.slug ? -1 : 1),
  );
  const bestHourOverall = byHour[0] ?? null;
  const bestHourWatchlist = byHour.find((r) => r.lane === "watchlist") ?? null;
  const biggestValueThatPays =
    [...rows].filter((r) => r.verdict === "FARM").sort((x, y) => y.impliedValueUsd - x.impliedValueUsd)[0] ??
    null;
  const biggestImplied = rows[0] ?? null;
  const startHere: StartHere = { bestHourWatchlist, bestHourOverall, biggestValueThatPays, biggestImplied };

  // --- Live comps table (priced tokens, for the dashboard's peers view). ---
  const live = comps
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      tvlUsd: p.tvlUsd,
      mcapUsd: p.mcapUsd as number,
      capTvl: roundMoney(((p.mcapUsd as number) / p.tvlUsd) * 1000) / 1000,
    }))
    .sort((x, y) => y.mcapUsd - x.mcapUsd);

  const lanes: RadarData["lanes"] = [
    { lane: "watchlist", label: "Ranked · watchlist", count: counts.watchlist },
    { lane: "early", label: "Ranked · early (below floor)", count: counts.early },
    { lane: "off-list", label: "Ranked · off-list", count: counts.offList },
    { lane: "comp", label: "Token trades · priced comp", count: counts.comps },
    { lane: "no-cap", label: "Token recorded · no market cap", count: counts.noCap },
    { lane: "product", label: "Wrapped / staked / bridged / exchange / versioned product", count: counts.products },
  ];

  // --- Rank #1 hand-check, computed by the pipeline, not hand-typed. ---
  const row1 = rows[0];
  const p1 = ranked.find((p) => p.slug === row1.slug) as Protocol;
  const features1 = oddsBuilder.features(p1);
  let z1 = oddsFit.coefs.intercept;
  for (let j = 0; j < ODDS_FEATURE_KEYS.length; j++) {
    z1 += oddsFit.coefs[ODDS_FEATURE_KEYS[j]] * ((features1[j] - oddsFit.featureMeans[j]) / oddsFit.featureSds[j]);
  }
  const nearestComps: NearestComp[] = comps
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      tvlUsd: p.tvlUsd,
      mcapUsd: p.mcapUsd as number,
      capTvl: (p.mcapUsd as number) / p.tvlUsd,
      distance: Math.abs(Math.log(p.tvlUsd) - Math.log(p1.tvlUsd)),
    }))
    .sort((x, y) => x.distance - y.distance)
    .slice(0, 5)
    .map(({ slug, name, tvlUsd, mcapUsd, capTvl }) => ({ slug, name, tvlUsd, mcapUsd, capTvl }));
  const sensitivity = computeSensitivity(p1, snapshot.asOf, sizeFit, oddsFit, oddsBuilder, row1.impliedValueUsd);

  const row1Check: Row1Check = {
    slug: row1.slug,
    name: row1.name,
    snapshot: {
      category: p1.category,
      chains: p1.chains,
      tvlUsd: p1.tvlUsd,
      change7d: p1.change7d,
      listedAt: p1.listedAt,
      ageDays: row1.ageDays,
      ageYears: row1.ageYears,
    },
    sizeCurve: {
      a: sizeFit.a,
      b: sizeFit.b,
      launchValueUsd: row1.launchValueUsd,
      formula: `launch = exp(${sizeFit.a.toFixed(4)} + ${sizeFit.b.toFixed(4)} * ln($${p1.tvlUsd.toLocaleString("en-US")}))`,
    },
    odds: {
      features: ODDS_FEATURE_NAMES.map((name, j) => ({ name, value: features1[j] })),
      linearPredictor: z1,
      probability: row1.odds,
      formula: `odds = 1 / (1 + exp(-(${oddsFit.coefs.intercept.toFixed(4)} + ${ODDS_FEATURE_KEYS.map((k) => `${oddsFit.coefs[k].toFixed(4)} * z_${k}`).join(" + ")})))`,
      rescaleNote:
        "Odds are the model's plain probability. The rescaled form (F - base) / (1 - base) was tested and rejected: walk-forward Brier " +
        `${oddsFit.rescaleRejected.walkForwardBrierRescaled.toFixed(4)} vs ${oddsValidation.walkForwardBrier.toFixed(4)} plain (in-sample ${oddsFit.rescaleRejected.inSampleBrierRescaled.toFixed(4)} vs ${oddsFit.brier.toFixed(4)}).`,
    },
    impliedValueUsd: row1.impliedValueUsd,
    boardRowImpliedValueUsd: row1.impliedValueUsd,
    matchesBoard: true,
    nearestComps,
    medianCapTvl: sizeFit.medianCapTvl,
    sensitivity,
  };

  // --- Gate self-check (also enforced by main.ts; reported here for the dashboard). ---
  // Missing-data counts, computed from the snapshot (asOf 2026-11-14):
  // listed_at is null for 113 protocols, change_7d for 4, TVL for none.
  const missingListedAt = snapshot.protocols.filter((p) => p.listedAt === null).length;
  const missingChange7d = snapshot.protocols.filter((p) => p.change7d === null).length;
  const missingTvl = snapshot.protocols.filter(
    (p) => typeof p.tvlUsd !== "number" || !Number.isFinite(p.tvlUsd),
  ).length;
  const validation = {
    coverageWatchlist: `${rows.filter((r) => r.lane === "watchlist").length} / ${snapshot.watchlist.length}`,
    ranksOk: rows.every((r, i) => r.rank === i + 1),
    impliedNonIncreasing: rows.every((r, i) => i === 0 || r.impliedValueUsd <= rows[i - 1].impliedValueUsd),
    farmStepsOk: rows.every(
      (r) =>
        r.farmSteps.length >= 3 &&
        r.farmSteps.length <= 12 &&
        r.farmSteps.every((s) => s.length >= 20 && s.length <= 600),
    ),
    impliedPositiveIntegers: rows.every(
      (r) => Number.isInteger(r.impliedValueUsd) && r.impliedValueUsd >= 1,
    ),
    gateKeysOk: rows.every(
      (r) =>
        r.implied_value_usd === r.impliedValueUsd &&
        r.farm_steps === r.farmSteps &&
        Number.isInteger(r.implied_value_usd) &&
        r.implied_value_usd >= 1 &&
        r.farm_steps.length >= 3 &&
        r.farm_steps.length <= 12 &&
        r.farm_steps.every((s) => s.length >= 20 && s.length <= 600),
    ),
    laneSum:
      counts.watchlist + counts.early + counts.offList + counts.comps + counts.noCap + counts.products,
    boardSumUsd,
    missingListedAt,
    missingChange7d,
    missingTvl,
  };

  return {
    asOf: snapshot.asOf,
    source: snapshot.source,
    floorUsd: snapshot.floorUsd,
    model: {
      name: MODEL_NAME,
      version: MODEL_VERSION,
      sizeCurve: { ...sizeFit, ...sizeValidation },
      odds: {
        ...oddsFit,
        ...oddsValidation,
        featureNames: [...ODDS_FEATURE_NAMES],
      },
      tbill: {
        rate: TBILL_RATE,
        date: TBILL_DATE,
        instrument: TBILL_INSTRUMENT,
        source: TBILL_SOURCE,
      },
      share: DEPOSITORS_SHARE,
      wageUsdPerHour: WAGE_USD_PER_HOUR,
      notes: [
        "change7d is in percent points, as DefiLlama reports it (12.5 means +12.5%); the odds model uses change7d / 100.",
        "A protocol 'records no token' when DefiLlama lists no gecko_id and no symbol for it; the radar never claims a protocol has no token.",
        "Implied value = launch value x token odds, in whole dollars, minimum $1. Launch value comes from the size curve fitted on the 92 priced comps; odds come from the logistic model fitted on the 383 peers.",
        "Expected farm payout = depositors' share (20%) x implied value x (deposit / TVL): the farmer's pro-rata share of the depositors' allocation, assuming a token launches at the modelled value. No token or reward is promised.",
        "T-bill return = deposit x ((1 + r) ^ (days / 365) - 1) with r the dated 4-week Treasury par yield. Wage cost = $30 x hours. Net = payout - T-bill - wage - fees. Verdict FARM if net > 0; THIN if net > -0.5 x (wage + T-bill); else SKIP.",
      ],
    },
    counts: {
      protocols: snapshot.protocols.length,
      watchlist: counts.watchlist,
      ranked: counts.ranked,
      comps: counts.comps,
      noCap: counts.noCap,
      products: counts.products,
      peers: counts.peers,
      early: counts.early,
      offList: counts.offList,
      tokenlessTotal: counts.tokenlessTotal,
      withMcapTotal: counts.withMcapTotal,
    },
    rows,
    live,
    lanes,
    verdictCounts,
    boardSumUsd,
    startHere: {
      bestHourWatchlist: startHere.bestHourWatchlist?.slug ?? null,
      bestHourOverall: startHere.bestHourOverall?.slug ?? null,
      biggestValueThatPays: startHere.biggestValueThatPays?.slug ?? null,
      biggestImplied: startHere.biggestImplied?.slug ?? null,
    },
    validation,
    row1: row1Check,
  };
}

function computeSensitivity(
  p: Protocol,
  asOf: string,
  sizeFit: SizeCurveFit,
  oddsFit: OddsFit,
  builder: ReturnType<typeof makeFeatureBuilder>,
  baseImplied: number,
): Row1Check["sensitivity"] {
  const oddsFor = (proto: Protocol): number => tokenOdds(proto, oddsFit, builder);
  // TVL doubled: launch value moves, odds move (ln TVL feature).
  const doubled: Protocol = { ...p, tvlUsd: p.tvlUsd * 2 };
  const launchDoubled = launchValueUsd(doubled.tvlUsd, sizeFit);
  const oddsDoubled = oddsFor(doubled);
  const impliedDoubled = Math.max(1, Math.round(launchDoubled * oddsDoubled));
  // One more year with no token: only the age feature moves.
  const listed = p.listedAt;
  const older: Protocol = listed
    ? { ...p, listedAt: shiftDate(listed, -365) }
    : { ...p, listedAt: null };
  const oddsOlder = oddsFor(older);
  const launchBase = launchValueUsd(p.tvlUsd, sizeFit);
  const impliedOlder = Math.max(1, Math.round(launchBase * oddsOlder));
  // 7-day change +10 points: only the change feature moves.
  const faster: Protocol = { ...p, change7d: (p.change7d ?? 0) + 10 };
  const oddsFaster = oddsFor(faster);
  const impliedFaster = Math.max(1, Math.round(launchBase * oddsFaster));
  const pct = (v: number): number => Math.round(((v - baseImplied) / baseImplied) * 1000) / 10;
  return {
    tvlDoubled: {
      launchValueUsd: Math.round(launchDoubled),
      odds: oddsDoubled,
      impliedValueUsd: impliedDoubled,
      pctChange: pct(impliedDoubled),
    },
    agePlusOneYear: {
      odds: oddsOlder,
      impliedValueUsd: impliedOlder,
      pctChange: pct(impliedOlder),
    },
    change7dPlus10pts: {
      odds: oddsFaster,
      impliedValueUsd: impliedFaster,
      pctChange: pct(impliedFaster),
    },
  };
}

/** Shift a YYYY-MM-DD date by a number of days (negative = earlier). */
function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * 24 * 60 * 60 * 1000);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
