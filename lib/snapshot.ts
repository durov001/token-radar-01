// snapshot.ts — read, validate and classify the sealed DefiLlama snapshot.
//
// The snapshot is the only data source. Every number the radar prints is
// derived from these records plus the documented constants in constants.ts.
// No protocol name is ever hardcoded: lanes, fits and ranks all come from
// the snapshot's own fields.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvlUsd: number;
  change7d: number | null; // percent points, as DefiLlama reports them (12.5 = +12.5%)
  mcapUsd: number | null;
  listedAt: string | null; // YYYY-MM-DD
  geckoId: string | null;
  symbol: string | null;
}

export interface Snapshot {
  asOf: string; // YYYY-MM-DD
  source: string;
  floorUsd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export type Lane =
  | "watchlist"
  | "early"
  | "off-list"
  | "comp"
  | "no-cap"
  | "product";

export interface LaneCounts {
  watchlist: number;
  early: number;
  offList: number;
  comps: number;
  noCap: number;
  products: number;
  ranked: number;
  peers: number;
  tokenlessTotal: number;
  withMcapTotal: number;
}

// --- Visible exclusion rule -------------------------------------------------
// A protocol is a "product" (wrapped / staked / bridged / exchange /
// versioned) rather than a protocol still waiting on a launch of its own
// when any of these holds. The rule uses only fields the snapshot carries.

const EXCLUDED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);

const EXCHANGE_PREFIXES = [
  "Binance",
  "Coinbase",
  "Bybit",
  "Kraken",
  "Bitget",
  "OKX",
  "Bitfinex",
  "Gemini",
];

// A trailing version marker: a space followed by V2, v2, 2.0 or the like.
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
// A whole word wrapped / staked / staking, any case.
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

export function isVisibleProduct(p: Protocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (VERSION_TAIL.test(p.name)) return true;
  if (PRODUCT_WORD.test(p.name)) return true;
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return true;
  }
  return false;
}

/** True when DefiLlama records no token for the protocol. */
export function recordsNoToken(p: Protocol): boolean {
  return p.geckoId === null && p.symbol === null;
}

/**
 * Assign every protocol to exactly one lane.
 *  - watchlist / early / off-list: tokenless and not a visible product.
 *    watchlist = on the house list; early = below the $50M floor;
 *    off-list = at/above the floor but off the house list.
 *  - comp: a token trades (mcap > 0) and not a visible product.
 *  - no-cap: a token is recorded but no market cap (null or <= 0).
 *  - product: fails the visible rule, whatever its token status.
 */
export function classifyLane(p: Protocol, watchlist: Set<string>, floorUsd: number): Lane {
  if (isVisibleProduct(p)) return "product";
  if (recordsNoToken(p)) {
    if (watchlist.has(p.slug)) return "watchlist";
    if (p.tvlUsd < floorUsd) return "early";
    return "off-list";
  }
  if (p.mcapUsd !== null && p.mcapUsd > 0) return "comp";
  return "no-cap";
}

export function countLanes(protocols: Protocol[], watchlist: Set<string>, floorUsd: number): LaneCounts {
  const counts: LaneCounts = {
    watchlist: 0,
    early: 0,
    offList: 0,
    comps: 0,
    noCap: 0,
    products: 0,
    ranked: 0,
    peers: 0,
    tokenlessTotal: 0,
    withMcapTotal: 0,
  };
  for (const p of protocols) {
    const lane = classifyLane(p, watchlist, floorUsd);
    if (lane === "watchlist") counts.watchlist++;
    else if (lane === "early") counts.early++;
    else if (lane === "off-list") counts.offList++;
    else if (lane === "comp") counts.comps++;
    else if (lane === "no-cap") counts.noCap++;
    else counts.products++;
    if (recordsNoToken(p)) counts.tokenlessTotal++;
    if (p.mcapUsd !== null && p.mcapUsd > 0) counts.withMcapTotal++;
    if (!isVisibleProduct(p) && p.listedAt !== null) counts.peers++;
  }
  counts.ranked = counts.watchlist + counts.early + counts.offList;
  return counts;
}

// --- Parsing and validation -------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROTOCOL_FIELDS = [
  "slug",
  "name",
  "category",
  "chains",
  "tvl_usd",
  "change_7d",
  "mcap_usd",
  "listed_at",
  "gecko_id",
  "symbol",
] as const;

function fail(message: string): never {
  throw new Error(`snapshot: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asFiniteNumber(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${where} must be a finite number`);
  return value;
}

function asNullableNumber(value: unknown, where: string): number | null {
  if (value === null) return null;
  return asFiniteNumber(value, where);
}

function asNullableString(value: unknown, where: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") fail(`${where} must be a string or null`);
  return value;
}

function parseProtocol(raw: unknown, index: number): Protocol {
  const where = `protocols[${index}]`;
  if (!isRecord(raw)) fail(`${where} must be an object`);
  for (const key of Object.keys(raw)) {
    if (!(PROTOCOL_FIELDS as readonly string[]).includes(key)) {
      fail(`${where} carries unexpected field ${JSON.stringify(key)}`);
    }
  }
  for (const field of PROTOCOL_FIELDS) {
    if (!(field in raw)) fail(`${where} is missing field ${field}`);
  }
  const slug = raw.slug;
  if (typeof slug !== "string" || slug.length === 0) fail(`${where}.slug must be a non-empty string`);
  const name = raw.name;
  if (typeof name !== "string" || name.length === 0) fail(`${where}.name must be a non-empty string`);
  const category = asNullableString(raw.category, `${where}.category`);
  if (!Array.isArray(raw.chains) || raw.chains.some((c) => typeof c !== "string")) {
    fail(`${where}.chains must be an array of strings`);
  }
  const chains = raw.chains as string[];
  const tvlUsd = asFiniteNumber(raw.tvl_usd, `${where}.tvl_usd`);
  if (tvlUsd <= 0) fail(`${where}.tvl_usd must be positive`);
  const change7d = asNullableNumber(raw.change_7d, `${where}.change_7d`);
  const mcapUsd = asNullableNumber(raw.mcap_usd, `${where}.mcap_usd`);
  const listedAt = asNullableString(raw.listed_at, `${where}.listed_at`);
  if (listedAt !== null && !DATE_RE.test(listedAt)) fail(`${where}.listed_at must be YYYY-MM-DD or null`);
  const geckoId = asNullableString(raw.gecko_id, `${where}.gecko_id`);
  const symbol = asNullableString(raw.symbol, `${where}.symbol`);
  return { slug, name, category, chains, tvlUsd, change7d, mcapUsd, listedAt, geckoId, symbol };
}

/** Parse and validate a snapshot object. Throws with a clear message on bad input. */
export function parseSnapshot(raw: unknown): Snapshot {
  if (!isRecord(raw)) fail("top level must be an object");
  if (typeof raw.as_of !== "string" || !DATE_RE.test(raw.as_of)) {
    fail("as_of must be a YYYY-MM-DD string");
  }
  if (typeof raw.source !== "string" || raw.source.length === 0) {
    fail("source must be a non-empty string");
  }
  const floorUsd = asFiniteNumber(raw.floor_usd, "floor_usd");
  if (floorUsd <= 0) fail("floor_usd must be positive");
  if (!Array.isArray(raw.protocols)) fail("protocols must be an array");
  if (!Array.isArray(raw.watchlist) || raw.watchlist.some((s) => typeof s !== "string")) {
    fail("watchlist must be an array of strings");
  }
  const protocols = raw.protocols.map((p, i) => parseProtocol(p, i));
  const seen = new Set<string>();
  for (const p of protocols) {
    if (seen.has(p.slug)) fail(`duplicate slug ${JSON.stringify(p.slug)}`);
    seen.add(p.slug);
  }
  const watchlist = raw.watchlist as string[];
  for (const slug of watchlist) {
    if (!seen.has(slug)) fail(`watchlist names unknown slug ${JSON.stringify(slug)}`);
  }
  return { asOf: raw.as_of, source: raw.source, floorUsd, protocols, watchlist };
}

// --- Date helpers -----------------------------------------------------------

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseDateUtc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Whole days between listedAt and asOf (asOf minus listedAt). */
export function ageDays(asOf: string, listedAt: string): number {
  return Math.round((parseDateUtc(asOf) - parseDateUtc(listedAt)) / MS_PER_DAY);
}

/** Age in years, using a 365.25-day year. */
export function ageYears(asOf: string, listedAt: string): number {
  return ageDays(asOf, listedAt) / 365.25;
}
