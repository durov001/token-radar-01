[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/durov001/token-radar-01/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/durov001/token-radar-01/reward.svg)](https://make.fun/c/token-radar-01)

# TICKERLESS — token launch radar

A radar for protocols that record no token yet, priced from the ones that
trade. It reads a sealed DefiLlama snapshot (758 protocols, 2026-11-14),
ranks the 198 tokenless protocols by implied value, and costs a concrete
7-step farm plan for each one.

Competition: [token-radar-01 on make.fun](https://make.fun/c/token-radar-01)

## What it answers

Which pre-token protocol is worth farming next, and what do I do about it?
Every row carries its valuation, its token odds, its implied value, and a
farm plan with deposit, fees, time, hold, expected payout, T-bill
comparison, wage cost, net value, $/hour, and a FARM / THIN / SKIP verdict.

## Method (all fitted from the snapshot, nothing hardcoded by name)

- **Lanes.** A protocol is a *product* (wrapped / staked / bridged /
  exchange / versioned) when its category is Bridge, Canonical Bridge,
  Liquid Staking, Liquid Restaking, Restaked BTC or CEX, its name ends in
  a version marker, carries a whole word wrapped / staked / staking, or
  starts with an exchange name. The rest split into ranked tokenless
  (watchlist 40 / early 138 / off-list 20), priced comps (92), and
  token-recorded with no market cap (152). Lanes sum to 758.
- **Launch value.** OLS log-log `ln(market cap) = a + b * ln(TVL)` on the
  92 priced comps. Validated by leave-one-out, walk-forward (fit older
  half by listing date, score newer half), and a flat median cap/TVL
  baseline. See `data.js` (`model.sizeCurve`) for the fitted numbers.
- **Token odds.** Logistic regression on the 383 peers (visible-rule
  passers with a listing date): features are no-token age in years, 7-day
  TVL change, category token share shrunk toward the base rate, and
  ln(TVL). Fit by deterministic gradient descent. Validated by 10-fold
  expanding-window walk-forward, category-left-out, and three controls
  (base-rate-only, TVL-only, random-number — the random control must not
  beat the full model). Odds are the model's plain probability: the
  rescaled form `(F - base) / (1 - base)` was tested and rejected because
  it scores worse on the walk-forward (see `model.odds.rescaleRejected`).
- **Implied value.** Launch value x token odds, in whole dollars.
- **Farm economics.** Expected payout = 20% depositors' share x implied
  value x (deposit / TVL). Deposit = `sqrt(TVL)`, uncapped, with a $250
  floor. T-bill return uses the dated 4-week U.S. Treasury par yield
  (4.28%, observed 2026-12-04, U.S. Department of the Treasury, Daily
  Treasury Par Yield Curve Rates). Wage = $30/hour. Net = payout -
  T-bill - wage - fees. FARM if net > 0; THIN if net > -0.5 x (wage +
  T-bill); else SKIP. No token, airdrop, or reward is promised anywhere.

## Run it

```sh
node main.ts --input /path/to/snapshot.json --output /path/to/output
```

`--input` defaults to `/input` (a file or a directory holding
`snapshot.json`); `--output` defaults to `MAKEFUN_OUTPUT_DIR` or
`/output`. Node 22, standard library only. Two runs write identical
bytes: stable sorts, no timestamps in the outputs.

Outputs: `board.json` (`{"rows": [...]}`), `data.js`
(`window.RADAR=...;`), `dashboard/`, `screenshots/`, `dossier.json`.
The program self-checks the board against the gate (watchlist coverage,
ranks 1..N, implied values non-increasing, farm steps 3–12 strings of
20–600 chars, implied values positive integers) and exits non-zero on
any failure.

## Layout

- `main.ts` — entrypoint: read, validate, build, check, write.
- `lib/snapshot.ts` — snapshot parsing, validation, lane rule.
- `lib/sizeCurve.ts` — log-log size curve + validation.
- `lib/odds.ts` — logistic token-odds model + validation + controls.
- `lib/farm.ts` — 7-step farm plans + farm economics.
- `lib/board.ts` — board assembly, start-here callouts, rank-1 hand-check.
- `lib/constants.ts` — documented constants (T-bill rate, share, wage).
- `vendor/makefun-board.ts` — the kit's dossier builder, unchanged.
- `dashboard/` — the page (index.html + app.css + app.js), offline from `data.js`.
- `screenshots/` — 3 screenshots of the running dashboard.

## License

MIT — see `LICENSE`.
