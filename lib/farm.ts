// farm.ts — 7-step farm-plan generator for the token-radar board.
//
// Every plan is derived from the protocol's own snapshot record (category,
// chains, TVL, no-token age). No protocol name is hardcoded anywhere in
// this file: the same code prices a lending market on Stacks and a DEX on
// Solana. All money figures are ESTIMATES for comparison against a
// Treasury bill, never a promise that a token, airdrop, or any reward
// will ever exist.
//
// Economics (all formulas are also printed on the dashboard):
//   deposit    = sqrt(TVL)  [uncapped; $250 floor, see below]
//   payout     = share * impliedValue * (deposit / TVL)   [pro-rata share]
//   tbill      = deposit * ((1 + r) ^ (days / 365) - 1)
//   wage       = $30 * hours
//   net        = payout - tbill - wage - fees
//   $/hour     = net / hours
//   verdict    = FARM if net > 0; THIN if net > -0.5 * (wage + tbill);
//                else SKIP.

export interface FarmProtocol {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  ageDays: number;
}

export interface FarmContext {
  tbillRate: number; // annualised, e.g. 0.0428 for 4.28%
  tbillDate: string; // observation date, ISO, e.g. "2026-12-04"
  share: number; // depositors' share of a launch, e.g. 0.20
  wageUsdPerHour: number; // value of the farmer's time, e.g. 30
  impliedValueUsd: number; // launch value x token odds, in USD
  odds: number; // token-odds probability, 0..1 (shown in the plan text)
}

export interface FarmPlan {
  steps: string[]; // exactly 7 strings, each 20-600 chars
  depositUsd: number;
  feesUsd: number;
  minutes: number;
  weeks: number;
  expectedPayoutUsd: number;
  tbillReturnUsd: number;
  wageCostUsd: number;
  netUsd: number;
  perHourUsd: number;
  verdict: "FARM" | "THIN" | "SKIP";
}

// ---------------------------------------------------------------------------
// Deposit sizing: deposit = sqrt(TVL), uncapped, with a $250 floor.
//
// Why the square root: a farmer's pro-rata share is deposit / TVL, so a
// deposit that grows with sqrt(TVL) keeps the farmer's share meaningful
// in small protocols (where a small farmer can still matter) while still
// growing with protocol size. This is the protocol-size scaling the
// reference board itself states: its printed plan deposits equal sqrt(TVL)
// (Steakhouse $52,500 = sqrt($2.75B), Veda $39,500 = sqrt($1.56B)).
//
// Why uncapped: the earlier rule (0.5 * sqrt(TVL), capped at $5,000)
// halved small-protocol payouts and crushed the pro-rata share of large
// protocols to nothing, so the pipeline's board degenerated to 0 FARM /
// 5 THIN / 193 SKIP with no biggest-value-that-pays. The $5,000 cap was
// the defect, not the wage or the T-bill. Uncapped, the largest deposit
// this snapshot produces is sqrt($13.8B) ≈ $117,577 for the largest
// tokenless protocol — a large plan, but the T-bill comparison scales
// with the same deposit, so the comparison stays apples-to-apples.
// The $250 floor never binds on this snapshot (smallest tokenless TVL
// is ~$5.0M, sqrt ≈ $2,238); it is only a guard for degenerate records.
// ---------------------------------------------------------------------------
export const DEPOSIT_MIN_USD = 250;

export function depositForTvl(tvlUsd: number): number {
  if (!Number.isFinite(tvlUsd) || tvlUsd <= 0) return DEPOSIT_MIN_USD;
  const raw = Math.sqrt(tvlUsd);
  return Math.round(Math.max(DEPOSIT_MIN_USD, raw) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Gas assumptions (USD per transaction, one-way, at calm-network prices
// observed in late 2026; gas moves with congestion, so these are planning
// figures, not quotes). A plan makes 6 on-chain transactions: approve,
// deposit, two core-product actions, one eligibility/monitoring action,
// and exit/withdraw. Each extra chain beyond the first adds $1.00 for a
// cross-chain position check. Chains not listed fall back to $0.50/tx.
//   Ethereum (L1)  $3.50   — expensive L1 block space
//   Binance (BSC)  $0.15   — cheap L1
//   Arbitrum       $0.10   — L2
//   Optimism       $0.10   — L2
//   Base           $0.05   — L2
//   Polygon        $0.05   — cheap L1 / L2-class fees
//   Solana         $0.02   — near-zero fees
//   Avalanche      $0.30   — mid-price L1
//   default        $0.50   — any other chain
// ---------------------------------------------------------------------------
export const TX_COUNT = 6;
export const EXTRA_CHAIN_CHECK_USD = 1.0;

export const GAS_PER_TX_USD: Record<string, number> = {
  Ethereum: 3.5,
  Binance: 0.15,
  Arbitrum: 0.1,
  Optimism: 0.1,
  Base: 0.05,
  Polygon: 0.05,
  Solana: 0.02,
  Avalanche: 0.3,
};

export function gasPerTxUsd(chain: string): number {
  return GAS_PER_TX_USD[chain] ?? 0.5;
}

export function feesForChains(chains: string[]): number {
  const list = chains.length > 0 ? chains : ["Ethereum"];
  const perTx = gasPerTxUsd(list[0]);
  const extra = Math.max(0, list.length - 1) * EXTRA_CHAIN_CHECK_USD;
  return Math.round((TX_COUNT * perTx + extra) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Schedule. Hold = one week per ~month the protocol has gone without a
// token, clamped to 4-26 weeks: at least a month of activity is the
// minimum credible history, and beyond six months the T-bill drag on the
// deposit dominates, so the plan should be re-costed rather than extended.
// Time budget: 45 research + 20 wallet prep + 25 first participation +
// 60 core usage + 15 schedule setup + 15 exit = 180 minutes, plus
// 10 minutes of monitoring per week of the hold.
// ---------------------------------------------------------------------------
export const MIN_WEEKS = 4;
export const MAX_WEEKS = 26;
export const BASE_MINUTES = 180;
export const MONITOR_MINUTES_PER_WEEK = 10;

export function weeksForAge(ageDays: number): number {
  const age = Number.isFinite(ageDays) && ageDays > 0 ? ageDays : 0;
  return Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, Math.ceil(age / 28)));
}

// Category-specific core action (step 4). The wording is generated from
// the category string, so a new category falls back to a generic
// "use the core product" action instead of silently naming a protocol.
function coreAction(category: string, name: string): string {
  switch (category) {
    case "Lending":
      return `Supply collateral to ${name} and open a small borrow against it, keeping the loan-to-value well under the liquidation line so the position survives a price swing.`;
    case "Risk Curators":
      return `Allocate to a ${name} curator vault and read the vault's current strategy, caps, and curator fee before the deposit settles, so the position matches the risk you accepted.`;
    case "RWA":
      return `Mint or buy the tokenised asset position on ${name} and confirm the underlying asset, custodian, and redemption terms are published and match the position you hold.`;
    case "Dexs":
      return `Provide liquidity in a ${name} pool and make at least one swap through the pool, so the wallet shows both LP and trading activity rather than a single passive deposit.`;
    case "Yield":
      return `Deposit into a ${name} yield vault or strategy, note the strategy's source of yield and its fee, and leave the position earning for the full hold instead of hopping in and out.`;
    case "Derivatives":
      return `Open a small, hedged position on ${name} with a defined stop, keeping notional low enough that a liquidation cannot take the rest of the plan's deposit.`;
    case "Yield Aggregator":
      return `Route a deposit through a ${name} aggregated strategy and record which underlying vaults it touches, so the exposure is traceable if any one vault changes.`;
    case "Liquid Staking":
    case "Liquid Restaking":
      return `Stake through ${name}, hold the receipt token for the full hold, and check the validator set and unstaking delay before committing the deposit.`;
    case "Bridge":
    case "Canonical Bridge":
      return `Bridge a small amount through ${name} in both directions if the route supports it, keeping the test transfer small until the first crossing confirms.`;
    case "CDP":
      return `Mint the stable asset against collateral on ${name} at a conservative collateral ratio, and set a reminder to top up collateral if the ratio drifts toward liquidation.`;
    case "Perpetuals":
      return `Open a small perpetual position on ${name} with isolated margin and a stop, sized so a single adverse move costs minutes of work, not the deposit.`;
    case "Options":
      return `Buy or write one small, defined-risk option position on ${name} and write down the expiry and strike, so the position cannot be forgotten into expiry.`;
    case "NFT Marketplace":
    case "NFT Lending":
      return `List or bid on one item through ${name} and complete a real transaction, keeping the ticket small enough that the marketplace fee stays below the plan's gas budget.`;
    case "Prediction Market":
      return `Take a small, researched position on a ${name} market with a clear resolution date inside the hold, and record the market's resolution rule before betting.`;
    case "Leveraged Farming":
      return `Open one leveraged farming position on ${name} at the lowest leverage the product allows, and check the funding and liquidation price daily during the first week.`;
    case "Algo-Stables":
      return `Hold the ${name} stable asset through at least one peg check and one redemption or mint cycle, so the wallet shows use of the mechanism, not just a balance.`;
    case "Services":
      return `Pay for one real service through ${name} and keep the receipt on-chain, so the wallet shows a completed service transaction rather than a idle balance.`;
    case "Onchain Capital Allocator":
      return `Allocate to a ${name} capital pool, read the allocation mandate and fee schedule first, and confirm the pool's reporting cadence covers the hold.`;
    default:
      return `Use the ${name} core product once with a real transaction, and keep a note of what the product did, what it cost, and what the exit path is.`;
  }
}

function money(n: number): string {
  const sign = n < 0 ? "-" : "";
  return sign + "$" + Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
}

// Display a chain list capped at a few names, so a protocol on 40 chains
// does not blow the 600-character step limit: "Base, Ethereum + 37 more".
function displayChains(chains: string[], maxShown: number = 3): string {
  if (chains.length <= maxShown) return chains.join(", ");
  return `${chains.slice(0, maxShown).join(", ")} + ${chains.length - maxShown} more`;
}

// "a" vs "an" before a number word ("an 18-week hold", "a 4-week hold").
function an(n: number): string {
  return /^[8]|^1[18]/.test(String(n)) ? "an" : "a";
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function farmPlan(protocol: FarmProtocol, ctx: FarmContext): FarmPlan {
  const chains = protocol.chains.length > 0 ? protocol.chains : ["Ethereum"];
  const primaryChain = chains[0];
  const extraChains = chains.slice(1);
  const depositUsd = depositForTvl(protocol.tvl_usd);
  const feesUsd = feesForChains(chains);
  const weeks = weeksForAge(protocol.ageDays);
  const minutes = BASE_MINUTES + MONITOR_MINUTES_PER_WEEK * weeks;
  const hours = minutes / 60;
  const days = weeks * 7;

  // Expected payout: the farmer's pro-rata share of the depositors'
  // allocation. This is an ESTIMATE: it assumes the protocol launches a
  // token, that 20% (ctx.share) goes to depositors, and that the
  // farmer's share of that allocation equals deposit / TVL. None of
  // those is guaranteed.
  const expectedPayoutUsd = round2(
    ctx.share * ctx.impliedValueUsd * (depositUsd / protocol.tvl_usd),
  );
  const tbillReturnUsd = round2(depositUsd * (Math.pow(1 + ctx.tbillRate, days / 365) - 1));
  const wageCostUsd = round2(ctx.wageUsdPerHour * hours);
  const netUsd = round2(expectedPayoutUsd - tbillReturnUsd - wageCostUsd - feesUsd);
  const perHourUsd = round2(netUsd / hours);

  // Verdict rule (exact): FARM if net > 0. Otherwise THIN if the loss is
  // within half of the combined wage + T-bill cost of break-even, i.e.
  // net > -0.5 * (wage + tbill). Anything worse is SKIP.
  const thinFloor = -0.5 * (wageCostUsd + tbillReturnUsd);
  const verdict: FarmPlan["verdict"] =
    netUsd > 0 ? "FARM" : netUsd > thinFloor ? "THIN" : "SKIP";

  const ageYears = (protocol.ageDays / 365).toFixed(1);
  const growth =
    protocol.change_7d === null
      ? "no 7-day change published"
      : `7-day TVL change ${protocol.change_7d >= 0 ? "+" : ""}${protocol.change_7d.toFixed(1)}%`;
  const chainList = displayChains(chains);
  const extraNote =
    extraChains.length > 0
      ? ` Also watch the ${displayChains(extraChains)} deployment${extraChains.length > 1 ? "s" : ""} once a week; each extra chain adds $1.00 of check cost.`
      : "";
  const oddsPct = (ctx.odds * 100).toFixed(0);

  const steps: string[] = [
    // 1 — research
    `Research ${protocol.name} (${protocol.category}, ${money(protocol.tvl_usd)} TVL on ${chainList}) for about 45 minutes: read its docs, check the team and audits, confirm it records no token yet, and note ${growth} and ${ageYears} years with no token. Cost: $0, time: ~45 min.`,
    // 2 — wallet / network prep
    `Set up a fresh wallet funded on ${primaryChain} with ${money(depositUsd)} plus about ${money(feesUsd)} for gas (${TX_COUNT} transactions at roughly ${money(gasPerTxUsd(primaryChain))} each on ${primaryChain}); add the ${primaryChain} network, save the seed offline, and do a tiny test transfer first. Cost: ~${money(feesUsd)} gas, time: ~20 min.`,
    // 3 — initial participation
    `Deposit ${money(depositUsd)} into ${protocol.name} on ${primaryChain} in one transaction, keep the receipt, and confirm the position shows in the protocol's own interface before doing anything else. Cost: ${money(depositUsd)} deposit + ~${money(gasPerTxUsd(primaryChain))} gas, time: ~25 min.`,
    // 4 — core product usage (category-specific)
    `${coreAction(protocol.category, protocol.name)} Cost: gas only, about ${money(gasPerTxUsd(primaryChain) * 2)} for two transactions, time: ~60 min.`,
    // 5 — activity / duration schedule
    `Stay active for ${weeks} weeks (${days} days): repeat the core action at least once every two weeks and log each activity with its date, so the wallet shows ${an(weeks)} ${weeks}-week history rather than a single-day visit. Cost: ~${money(gasPerTxUsd(primaryChain) * 2)} gas per repeat, time: ~15 min to set up the schedule.`,
    // 6 — monitoring / eligibility
    `Check the position for 10 minutes each week (${weeks} weeks, ~${weeks * 10} min total): confirm the deposit is still earning or staked, watch for any eligibility post, snapshot, or token announcement, and keep screenshots of the dashboard. Cost: $0 plus ${money(feesUsd)} of the plan's gas already counted, time: ~${weeks * 10} min.${extraNote}`,
    // 7 — cost review and exit
    `At the end of ${weeks} weeks, review the plan: expected payout is an estimate of ${money(expectedPayoutUsd)} (token odds ~${oddsPct}%, depositors' share ${(ctx.share * 100).toFixed(0)}%), versus ${money(tbillReturnUsd)} from a ${(
      ctx.tbillRate * 100
    ).toFixed(2)}% T-bill, ${money(wageCostUsd)} of time, and ${money(feesUsd)} gas — net ${money(netUsd)} (${verdict}). Withdraw the deposit, count the exit gas, and only keep farming if a token is actually announced; no airdrop is promised. Cost: exit gas ~${money(gasPerTxUsd(primaryChain))}, time: ~15 min.`,
  ];

  return {
    steps,
    depositUsd,
    feesUsd,
    minutes,
    weeks,
    expectedPayoutUsd,
    tbillReturnUsd,
    wageCostUsd,
    netUsd,
    perHourUsd,
    verdict,
  };
}
