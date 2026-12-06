# Phase 9 delivery audit

The baseline for this audit is PR #11 at `c8fbb12`. Status applies to the internal development workflow. Phase 10 frontend integration and Phase 11 external release have separate acceptance criteria.

| Requirement | Evidence and status |
| --- | --- |
| A / §§7–8 markets and supporting sources | The operator-authorized four-venue capture includes genuine Polymarket, Kalshi, Jupiter and Hyperliquid identities and references. Normal isolated Demo initialization and live refresh have been exercised. Multiple independent categories per provider, full historic coverage, and every native/aggregator fallback combination remain open. |
| A / account and alternate evidence | Jupiter has an approved wallet and a live history pass. Hyperliquid account normalization, Polymarket and Kalshi account adapters, and DFlow wrapper identity remain separate capabilities. Independent account statements, signed private Kalshi scope, and a genuine separately attributable DFlow wrapper book are pending. |
| B / §§9–12 exact financial integrity | Verified Solana fill notional is stored independently of the analytical price and feeds canonical buy/sell cash and basis. A new isolated re-run of the approved Jupiter account completed with 277 final fills and zero replay discrepancies. This is chain-backed history verification and canonical replay, with independent complete opening cash and reference statements still needed for full balance/P&L reconciliation. |
| C / §§13–14 tracking, recovery and identity | Jupiter Demo refresh joins the shared acquisition path. Wallet backfill retains the upstream cursor and includes the frontier slot. Instruction-level verification qualifies chain fills before projection. A sustained four-venue worker/Solana interruption and quota soak, all conflict variants, and broader identity/archive coverage remain open. |
| D / §§15–19 Demo, Overview, Analytics and Risk | The isolated live run used the existing authorized capture with 500 units per venue. An explicit zero hypothetical Jupiter fee completed native availability. The four markets span USD, USDC and JUPUSD. A complete live performance/reconciliation report with historical cash flows, all allocation and Risk views, fees and consolidated reporting across multiple dates remains outstanding. |
| D / §20 underlying intelligence | Scenario assumptions carry an explicit market-scoped opening price or touch duration and past-touch state. A spot excursion cannot establish the native reference condition. Independently verified oracle opening values and verified past-window evidence are pending. |
| D / §§21–22 Scenario Lab and Historical Replay | Existing portfolio-based and scratch evaluations, comparisons and immutability remain covered by tests. Verified Jupiter executions are eligible execution references in Replay and excluded from current marks. Complete genuine multi-venue Replay and frozen comparisons still require acceptance runs with suitable eligible archives. |
| E / §§23–26 capability and runtime contracts | Existing provider/coverage contracts remain available. The fill API exposes nullable verified notional. Clean migration, build and integration are validated separately from live permissions. The upgrade from the reviewed schema was rehearsed in an isolated PGlite database. Complete nine-journey acceptance remains open. |
| §§27–32 final acceptance | This audit records the evidence available for review. Four-venue product handoff and full account reconciliation have not passed. Phase 9 remains open. |

### Financial evidence

The December 7 Singapore re-run used the configured local Jupiter/Helius access and an already approved tracked account in a fresh isolated database. The ordinary history route resumed a 25-second partial response and completed on the next call. The accounting endpoint returned `executed`. Historical baseline reported 200 final and 77 provider-reported fills, 39 insufficient-inventory discrepancies and 18 redemption mismatches. The rerun stored 277 final fills, zero provider-reported fills and zero total replay discrepancies. Helius finalized transfer checks include the Jupiter instruction, order identity, escrow or recipient, SPL token program, JUPUSD mint, vault authority, direction, amount and full fee. The account identifier and raw financial payloads are kept out of the repository.

### Four-venue runtime observations

On December 7 at 00:03:00 Singapore time the ordinary Demo refresh reported `observed` for the four curated markets. The same workspace kept its hypothetical trades.

| Venue and outcome | Current mark | Cash | Position value | Native total |
| --- | ---: | ---: | ---: | ---: |
| Polymarket YES, condition `0x1e5564c1a2a6839cc2780a889437c63786a2c2ec5e95569b710ee659a3e8baa2` | 0.4665 | 403.5 | 93.3 | 496.8 USDC |
| Kalshi NO, `OAIAGI-27` | 0.6005 | 407.405 | 90.075 | 497.48 USD |
| Jupiter NO, `POLY-1339768` | 0.534 | 363.05 | 160.2 | 523.25 JUPUSD |
| Hyperliquid YES, `58379` | 0.400895 | 337.242 | 160.358 | 497.6 USDC |

Exposure and reporting-performance requests returned HTTP 200. The CoinGecko-backed stress endpoint ran and its saved result returned HTTP 200. These checks leave consolidated value, multi-venue Replay, and the complete analytical coverage matrix separate from the independently checked native balances.


At 00:04 Singapore time, ordinary historical readback returned 7 Polymarket observations (November 30–December 7), 6 Kalshi observations (November 30–December 6 UTC), 41 Hyperliquid observations in the newest bounded window with another window available, and zero observations for the curated Jupiter instrument. The coverage is sampled. The CoinGecko BTC/USD observation was 46,434. A spot-only scenario remained undetermined and an explicit three-second native-mark touch assumption picked YES. The saved revision matched on readback. Settlement payoff remained unavailable for the tested portfolio.

### Live discovery

At 00:06 Singapore time the normal `GET /v1/market-evidence/jupiter-prediction` crypto live query returned nine events and 18 open, quoted JUPUSD markets. Canonical registration independently observed quotes for `POLY-7609059-0` and `POLY-7609059-1`. The legacy Kalshi search returned one event without price-bearing market rows. The ordinary Predexon-backed active discovery route returned 30 market candidates each for Polymarket and Kalshi. Selection and price coverage beyond the four Demo markets and the two Jupiter registrations remain unverified.
