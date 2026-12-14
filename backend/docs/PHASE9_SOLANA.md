# Phase 9A Solana Forecast validation

Validation on 5 December 2026 used disposable PGlite and the normal authenticated Scevia HTTP handlers. Credentials were loaded from the operator's existing ignored local env. The public repo contains normalized code and synthetic regression inputs. No live provider payloads or keys were committed.

## Capability and authorization record

| Source | Documented capability | Actual observation and applied limit |
| --- | --- | --- |
| Jupiter Prediction v1 | `api.jup.ag`, `x-api-key`, event list/search/detail, encoded market IDs, book, public-wallet positions/orders/history and P&L. Forecast native `bisonfi` is distinct from upstream Kalshi and Polymarket. | Bounded crypto list returned three closed BTC rounds and exact paired Token-2022 mints. Live and new returned empty successful pages. Individual market lookup returned closed / resolving with null result. Book probe was unavailable. The canonical event-detail read identified two outcomes with an explicit trading window but no eligible mark or payout. The tested pair was native Solana USDC collateral. No approved wallet was supplied. |
| Helius Solana mainnet JSON-RPC | Key on the fixed mainnet RPC gateway. Finalized commitment and parsed SPL mint accounts. Standard reads generally cost one credit, and some archival calls cost ten. | Mainnet genesis and finalized slot verified. The native USDC mint is initialized SPL Token with six decimals, and both exact Forecast outcome mints are initialized Token-2022 mints with six decimals. Program instruction, fill, fees, owner inventory, entitlement and redemption attribution remain unverified. |
| CoinGecko Analyst | Pro host and `x-cg-pro-api-key`. Current USD references, contract-specific prices and history. | Current SOL, BTC and ETH and exact Polygon pUSD / native USDC plus Solana native USDC returned HTTP 200. Thirty-day daily requests for SOL, BTC, ETH and exact Polygon pUSD each returned 31 points. Backend current and BTC history normalizers passed live validation. These are indicative USD references. Forecast BTC uses Chainlink, so CoinGecko is a separate analytical reference. No SOL-linked contract or conditional asset-risk calculation was validated. |
| Predexon | Keyed market and archive API, plus documented DFlow wallet P&L. | Existing local key alias `PREDEXON_API_KEY` found. Upstream evaluation scope for Kalshi / Polymarket not established. No provider call or production adapter. DFlow history and any wallet-specific research require an approved sample and applicable upstream rights. |
| Prediction.com | Keyed quotes, market search and candles under API terms §§6–7. | No matching credential in the inspected local file. Upstream venue rules apply. No call. Prioritize a single licensed source before adding alternatives. |

[Jupiter OpenAPI](https://developers.jup.ag/docs/openapi-spec/prediction/prediction.yaml) · [Native Forecast mechanics](https://developers.jup.ag/docs/prediction/forecast.md) · [Jupiter API license §2](https://developers.jup.ag/docs/legal/sdk-api-license-agreement.md) · [Helius terms](https://www.helius.dev/terms) · [Helius credits](https://www.helius.dev/pricing) · [CoinGecko licensing and attribution](https://www.coingecko.com/en/api/pricing) · [Predexon DFlow](https://docs.predexon.com/api-reference/dflow/pnl) · [Prediction.com terms](https://prediction.com/terms-of-service)

Jupiter's internal-development grant was used only for native Forecast. Confirm external demo display, caching and regional requirements. No upstream native venue data was acquired via Jupiter. Use CoinGecko attribution where the applicable plan permits display. The hackathon listing advertises complimentary Analyst access through 31 December. Actual remaining quota, account billing state and production costs were not available in the tested responses. The first trace observed Jupiter list response sizes of 60–5,726 bytes and 291–412 ms for successful requests. The first Helius calls were 43–510 bytes and 17–50 ms. CoinGecko current calls were 126–245 bytes and 301–312 ms. These timings are single-run observations. Requests were bounded with no paid add-ons or trade calls.

## Validated vertical slice

- The Forecast adapter accepts only a matched native pair with the exact event PDA, two distinct mints, complementary directions and matching trading windows. A closed round stops exposing any current quote after its documented close. Null, stale and unsupported observations retain their qualifications.
- Authenticated `GET /v1/market-evidence/jupiter?start=0` lists bounded normalized native rounds. `POST /v1/market-evidence` accepts `{ provider: "jupiter", market: "<Forecast event ID returned by discovery>" }` and writes the normal canonical event, market, instruments and lifecycle evidence. Repeated selection returned the same instrument IDs. No cross-venue equivalence is inferred. The v1 native scope is Forecast only.
- The real catalog sample feeds the independent scratch scenario end to end. Virtual 100 USDC, 10 contracts at an expressly assumed 0.40 and zero assumed fees left 96 USDC. An expressly assumed 0.50 mark added 5 USDC for a total of 101 USDC. Saved baseline and inputs matched readback and reproducing the frozen evaluation gave the same 101. This is an abstract scenario on a closed real market. The execution and mark were assumptions.
- The real-market Demo and market-price Historical Replay are **not validated**. The sampled Forecast round had no authentic current or historical price or verified resolution result. `/forecast` is documented as forecast data, not a verified executable-price archive. No actual portfolio position, cash, cost basis, entitlement, fee or redemption was posted. No Jupiter wallet registration, continuous synchronization or automatic settlement path is enabled.

Run locally from `backend` with the actual ignored env file, after confirming the evaluation scope:

```sh
node --env-file=/absolute/path/to/backend/.env --import tsx scripts/validate-jupiter-live.ts --confirm-internal-forecast-evaluation --confirm-coingecko-evaluation
```

Set `JUPITER_FORECAST_DATA_AUTHORIZED=YES` and `JUPITER_API_KEY` for loopback backend use. Helius is opt-in through the live validator. CoinGecko Pro accepts `COINGECKO_PRO_API_KEY`, `COINGECKO_ANALYST_API_KEY` or the existing local alias `COINGEKCO_API_KEY`. The existing Demo key continues to use the Demo host and header. Keep keys backend-only. The CoinGecko market-price readers expose source timestamps and never act as settlement proof.

## Phase 10 and submission sequence

1. **Solana milestone, 8 December.** Obtain a live usable native market or an approved historical snapshot and confirm external display rights. Connect the canonical discovery route and independent frozen scratch path in the frontend. Keep closed and missing-price states explicit and label assumptions. Obtain real quote and lifecycle evidence before configuring a real-market Demo. An approved wallet and independent reference records are a separate prerequisite for actual reconciliation.
2. **CoinGecko milestone, 15 December target.** Use the new reference readers to validate a contract with independently reviewed underlying asset, threshold and oracle window. Show indicative CoinGecko price context separately from authoritative settlement and implement conditional payoff only after contract mapping passes. Use the established Risk and Scenario models. CoinGecko quote and archive clients are implemented, while this analytical view and frontend integration remain pending.
3. **Release.** Require venue display/retention scope, production auth, provider budgets, freshness operations and account reconciliation as described in the roadmap.

### Contribution record

The accounting and reconciliation engine, analytics, event risk, frozen Scenario Lab and Replay, shared observations, FX and demo infrastructure predate this hackathon iteration. New work in this iteration includes native Jupiter Forecast normalization and registration, a public finalized Helius mint verifier, CoinGecko Pro and underlying price readers, and an isolated live scenario check. No trading, frontend merge or public deployment was performed.

[Solana Hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) · [CoinGecko Long Tail challenge](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)

## Follow-up market and wallet acceptance

The bounded live search used native `bisonfi` with `15m` live, newest 15-minute and five-minute crypto rounds, newest SPCX rounds and a second 15-minute page. The live query returned zero records before normalization. Only the first newest 15-minute page returned records: three closed BTC rounds. The exact closed market was resolving with null result and no pricing object. Its orderbook returned 404 and its forecast-series endpoint returned 502. No eligible current or historical prediction-market price or verified payout was observed. A forecast series is a separate documented contract from historical executable prices. The validator exposes independent active and closed modes, including an unavailable result with counts when the upstream page is empty.

DFlow's general developer endpoints are documented as keyless and rate limited. The Metadata route provided for review was unavailable in the current docs and the tracked market family is Kalshi-derived. Obtain written scope covering internal application use, storage and derived analytics for the licensed DFlow feed before requesting it. No live DFlow market data was acquired. Predexon still has a local key and unresolved upstream use rights. No Prediction.com key was found among the supported aliases in the ignored files or shell environment examined. No authentication or plan failure was inferred for either provider. [DFlow API key policy](https://pond.dflow.net/get-started/api-key) · [Kalshi data terms](https://kalshi-public-docs.s3.amazonaws.com/kalshi-data-terms-of-service.pdf) · [Prediction.com upstream terms](https://prediction.com/terms-of-service)

Forecast registration now independently verifies the paired native and collateral mints at runtime. Database locking serializes overlapping registrations, rejects changed pairs and prevents one mint from being assigned to two Forecast events. Provider retrieval clocks stay separate from observation clocks. A scheduled trading-window close ends eligibility for indicative marks without establishing settlement or destroying earlier observations.

Wallet registration is owner-scoped. A normal current sync checks bounded finalized Token-2022 token accounts, verifies owner and program, matches previously registered Forecast mints and aggregates exact six-decimal quantities. It retains partial coverage for unknown markets and excludes arbitrary balances and all wallet cash. Cost basis, execution records, complete NAV and settlement remain unavailable. Provide an approved populated Solana public wallet holding a registered outcome, plus an independent reference export if financial reconciliation is required. Fixture tests exercise known and unknown balances through canonical persistence. No actual user wallet was queried.

The CoinGecko BTC context endpoint passed live on an actual June 11 BTC round. It returned 31 historical entries and 29 contiguous daily returns, giving 72.22% annualized sample volatility. The published contract compares the Chainlink BTC/USD closing reference with its opening reference. CoinGecko provides indicative USD context, with no authoritative opening level, fixed distance to threshold or implied probability. The contract reports the hypothetical payout vector when each condition holds. No actual payout was independently verified.

The real-price Demo and real-price Replay are still gated on permission and eligible price observations. A real closed event with assumed prices remains an abstract Scenario Lab check. Preserve separate labels when integrating the working subset.

Use the same opt-in runner with one of `--active`, `--history`, `--payout` or `--wallet`. Active validation exercises canonical market references and frozen Scenario Lab if an eligible price is present. History and payout report their independent evidence status and exit with status 2 when the evidence is insufficient. Wallet mode requires `JUPITER_VALIDATION_WALLET_AUTHORIZED=YES`, an approved public wallet in `JUPITER_VALIDATION_WALLET` and its exact Forecast event ID in `JUPITER_VALIDATION_EVENT`, all in local configuration. Wallet output reports counts and coverage without printing the wallet.

## 6 December correctness and access check

All five credentials were present in the ignored primary-checkout backend file and successfully loaded into the validation process. This worktree has no copy of the file. The previous Prediction.com report missed the literal dot. Both Node's tested file loader and dotenv parsed it, and the backend alias resolver now supports it directly.

| Provider | Credential precedence, highest first | Authentication and rights status |
| --- | --- | --- |
| Jupiter | `JUPITER_API_KEY` | Previously authenticated for native Forecast. No new market probe without changed availability evidence. No live eligible Forecast quote confirmed. |
| Helius | `HELIUS_API_KEY` | Previously authenticated for finalized Solana mint evidence. No approved populated wallet supplied. |
| CoinGecko Analyst | `COINGECKO_PRO_API_KEY`, `COINGECKO_ANALYST_API_KEY`, `COINGECKO_API_KEY`, `COINGEKCO_API_KEY` | Pro calls succeeded again. Current BTC returned a quote and 31 history entries. The actual June round's historical cutoff returned zero eligible entries from the trailing archive. Demo still uses the separate Demo key/header/host. |
| Predexon | `PREDEXON_DATA_API_KEY`, `PREDEXON_API_KEY` | Loaded; authentication and entitlement untested. Official Data API uses `x-api-key`, and Free documents 1 request/sec and 1,000 premium requests/month. Core pricing and history are listed as free. Confirm that the specific upstream venue data may be used by Scevia for internal evaluation, storage and derived valuation. Free quotas and marketing do not establish that grant. |
| Prediction.com | `PREDICTION_COM_API_KEY`, `PREDICTION.COM_API_KEY`, `PREDICTION_HUNT_API_KEY`, `PREDICTION_API_KEY` | Loaded; authentication and entitlement untested. The Data API uses `X-API-Key`. Section 7 allows internal use and end-user application display within its scope, and section 6 binds use to upstream rules. The quickstart's mixed-venue discovery is not a permission-neutral token check. |
| DFlow | None configured | Keyless developer access does not settle the upstream Kalshi data rights question. No market request was made. |

Matching aliases are accepted. Conflicting nonempty aliases fail with a provider-only error. The isolated runner accepts the explicit ignored file via `node --env-file=/path/to/backend/.env --import tsx ...`. No provider purchase, credential rotation or new account is needed. Ask the chosen aggregator to identify the precise upstream grant covering internal application evaluation, caching, derived valuations, and demo display for one authorized market family. Headers and key presence are distinct from successful authentication and plan entitlement. [Predexon authentication](https://docs.predexon.com/authentication) · [Prediction.com quickstart](https://prediction.com/api/docs/quickstart) · [Prediction.com API terms §§6–7](https://prediction.com/terms-of-service)

Forecast inventory uses the canonical account and stream checkpoint as a finalized-slot watermark. A valid empty snapshot advances the slot. Zero balances only clear previously matched registered mints. Older-slot data and failed acquisition preserve the previous snapshot. Existing rows with explicit finalized-slot provenance supply a baseline before the first checkpoint. Live validation requires the exact registered mint and a positive independently established expected quantity, both provided locally with the approved wallet and event. The validator checks a second finalized inventory read. Generic mint verification proves mint state and token program. Jupiter supplies the market-to-mint relationship. No independent full Forecast program or payout verification is claimed.

The BTC reader supports `?asOf=<UTC ISO timestamp>` for retrospective cutoff filtering against the available trailing CoinGecko archive. It excludes future observations, nonpositive prices and conflicting duplicate observations. It counts only consecutive daily pairs for volatility. A past cutoff outside the supplied archive yields empty coverage, null quote and null volatility. Current data uses a separate mode and does not become historical knowledge-time evidence. The Chainlink label and conditional payout vectors describe the contract. They do not establish actual results or portfolio stress testing.

## Multi-platform Solana continuation

The current Jupiter OpenAPI exposes three event providers. The native Forecast adapter explicitly requests `bisonfi`. The other two are upstream Polymarket and legacy Kalshi, with their own usage scope and native identities. The generic `/trades` feed has no native-provider selector documented, so the bounded validation did not call it. The `/forecast` series remains a forecast series. Executable historical prices and settlement evidence require their own clocked and independently verified source. [Jupiter Prediction API](https://developers.jup.ag/docs/openapi-spec/prediction/prediction.yaml)

On 6 December (Singapore), the existing Jupiter credential made eight bounded native Forecast discovery requests. All-category volume-sorted discovery and the corrected `tags=15m` query returned three native BTC rounds. The Bitcoin search returned the same three candidates without nested market legs. Upcoming, trending, native Solana and stock searches, and the finance SPCX page yielded no markets. No genuine current Solana prediction contract price was obtained. The search contract deliberately keeps those candidates separate from exact identity and price evidence.

The native product routes accept the OpenAPI category filters and normal search, use the correct upstream plural `tags` parameter, and expose exact-market current depth on open rounds. The book route returns decimal USD depth and a retrieval timestamp. The provider response lacks an observation timestamp. Independently verified outcome mints and the closing boundary gate depth. `GET /v1/provider-accounts/:accountId/jupiter-activity?start=0` reads bounded, owner-scoped samples of documented native history for a registered Jupiter wallet. Upstream venue rows are excluded. The response preserves provider-reported micro amounts and transaction references for review. It distinguishes reported records from finalized Helius inventory and from any independently reconciled fill, fee or payout. Live wallet validation still requires an approved populated address and independent reference records.

### DFlow evaluation and activation

The read-only DFlow adapter uses the development Metadata host, implements active and historical market status filters, exact batch ticker lookup, and bounded hourly archive windows. It recognizes only the native Solana USDC collateral entry and verifies the two distinct Token-2022 mints before registering the wrapper. The wrapper carries its exact ledger and upstream Kalshi ticker. When the exact Kalshi USD market and event already exist, registration records the relationship and places eligible upstream quote observations on the Kalshi USD instruments. DFlow's relayed YES candle archive also targets the exact registered Kalshi USD instrument. These observations never become USDC wrapper marks. Reported result and redemption status are insufficient to post entitlement, redemption or cash. The DFlow wallet connector can report balances for previously verified registered wrapper mints using the existing finalized Helius watermark, with exact per-mint precision and no inferred cost basis, fees or cash. [DFlow platform announcement](https://dflow.net/blog/prediction-markets-api) · [Helius DFlow Metadata reference](https://github.com/helius-labs/core-ai/blob/main/helius-plugin/skills/dflow/references/dflow-prediction-markets.md)

- `DFLOW_KALSHI_METADATA_EVALUATION_AUTHORIZED=YES` enables bounded internal acquisition on loopback development only, after confirming applicable upstream Kalshi software-use rights. `GET /v1/market-evidence/dflow` is paginated and defaults to active markets.
- `DFLOW_KALSHI_METADATA_STORAGE_AUTHORIZED=YES` adds registration and persistence under the applicable storage scope. `POST /v1/market-evidence/dflow` takes an exact `market` ticker. `POST /v1/market-evidence/dflow/:ticker/history` accepts `from` and `through` in Unix seconds and caps one request at 31 days of hourly data.
- `DFLOW_SOLANA_WALLET_INVENTORY_AUTHORIZED=YES` with storage and the existing Helius credential permits owner-scoped `POST /v1/portfolios/:portfolioId/sources/dflow` registration. Sync uses the normal provider account API. No upstream private account records, representation of entire wallet cash, or DFlow execution permissions are required.
- The current DFlow documentation index no longer lists the older prediction Metadata pages. The development Metadata endpoint and prediction-specific methods are documented in DFlow's original materials and the Helius integration reference. Its current API key page offers keyless, rate-limited development access and an application for production capacity, without publishing numeric prediction Metadata quotas or price. Confirm current prediction product operation and the applicable Kalshi evaluation/storage grant with DFlow before enabling. A production key affects support and quota and does not establish the upstream grant. Predexon's publicly documented DFlow route concerns wallet P&L rather than a Solana current or historical quote source. No DFlow market or Predexon DFlow wallet request was made in this continuation. No additional key was requested. [DFlow current docs index](https://pond.dflow.net/llms.txt) · [Official key application](https://pond.dflow.net/get-started/api-key.md) · [Predexon DFlow wallet history](https://docs.predexon.com/api-reference/dflow/pnl)

### Finalized Forecast archive evidence

`GET /v1/market-evidence/jupiter/:eventId/chain-history?from=…&through=…` reads
one bounded page of finalized transaction candidates for an exact registered
native Forecast market PDA. Use the returned cursor with the same market and
time interval. Responses label candidates separately from unavailable execution
prices and carry the source, slot, block time and retrieval time.
`GET /v1/market-evidence/jupiter/trading-status` reports exchange-wide status
independently from eligible quotes for an individual market.

On December 6 the isolated runner registered
`BISON-DtrKKWUSnyVGWVNJs9GEyxwncnHMCKJLyazrA9dSityH` and verified its two
outcome mints. The normal route saw one candidate within the round at slot
`425643483`; the follow-up page returned no candidates. Finalized
`getTransaction` matched Jupiter's documented Forecast issuer program and
showed no post-transaction token balances. Enhanced Transactions returned
`UNKNOWN` with zero token transfers. Exact-mint history queries returned zero
in-window transactions for both mints. No execution price was established.
A separate bounded Helius WebSocket probe accepted finalized issuer log
subscription and unsubscription. This verifies endpoint access and leaves
continuous ingestion and webhook delivery open. The configured key also
successfully accessed the indexed archive. Account plan name, credit balance
and contract-specific rate limits were not established by these calls.

Run locally with the ignored credential file and an exact Forecast ID:

```sh
JUPITER_VALIDATION_EVENT=BISON-DtrKKWUSnyVGWVNJs9GEyxwncnHMCKJLyazrA9dSityH \
  node --env-file=/absolute/path/to/backend/.env --import tsx scripts/validate-jupiter-live.ts \
  --confirm-internal-forecast-evaluation --chain-archive
```

## General Jupiter Prediction wallets and finalized Solana ingestion

Jupiter Prediction also intermediates Polymarket and legacy Kalshi markets. A Jupiter position is a distinct
Solana position account held through program `3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp` and settled from
Jupiter's JUPUSD vault, so each market is registered once as a canonical `jupiter` market with `:yes` and `:no`
JUPUSD instruments. The upstream condition and CLOB tokens, or the Kalshi ticker, are stored in
`instrument_upstream_references` as a relationship only. No duplicate native Polymarket or Kalshi market is created.

**Wallet tracking.** A `jupiter` public-wallet account has two streams.
- `positions`: up to ten pages of `/positions`. A complete listing sets JUPUSD instruments that are no longer listed to zero, and a truncated listing proves nothing.
- `history`: one `/history` page per sync call, newest first. The cursor is `s<start>:t<top>:c<cap>`, and the checkpoint is the newest history id of the last completed pass.

Each history row registers its market from the row's own metadata. Order creation, closure and failure rows are not financial facts.

**Chain verification.** For every fill, payout and lost-position row, the backend reads the finalized transaction through
Helius (`HeliusTransactions`, budgeted) and decodes the program's own settlement logs (`decodeJupiterPredictionTransaction`).
The decoder supports:
- v1 and v2 `FillBuyOrder` and `FillSellOrder`. v1 fills carry an extra leading account, so owner and position anchor on the vault authority `2y9Ad2…rBuJ`.
- `ClaimPayout` and `ClaimPayout2`.
- `CloseLostPosition`.

Program invocation alone is never a trade. A fill becomes `final` only when all of these hold in the same instruction:
- The order id, owner, position and contracts match.
- quantity × price equals the settled notional exactly.
- The reported fee equals the whole on-chain friction: vault inflow − notional for a buy, notional − proceeds for a sell.
- The JUPUSD amount moved in an exact SPL transfer.

Jupiter rounds its average price to micro-dollars. A finalized, instruction-verified fill retains exact execution notional for accounting and the separately rounded notional-to-contracts ratio for analysis. The original December 6 baseline below predates this fix. See the [delivery audit](PHASE9_DELIVERY_AUDIT.md) for the isolated rerun.

A verified payout posts settlement plus redemption. A verified lost position posts a zero settlement. A transaction that is not finalized yet caps the checkpoint below its row, so the next pass verifies it again. Decoded instructions are stored idempotently in `solana_execution_evidence`.

**Continuous ingestion.** `SolanaWalletIngestion` keeps one finalized-slot checkpoint per tracked Jupiter wallet.
- A Helius WebSocket `logsSubscribe` (finalized, wallet mention) marks the account due. It sends a 30 s heartbeat and reconnects with backoff.
- Backfill pages `getTransactionsForAddress` strictly after the checkpoint (up to five pages, ten credits each). It deduplicates by signature and holds the checkpoint on any failure.
- Failures are retained with backoff and retried every minute.

`/v1/providers` reports the stream state, per-wallet slot and failures under `solanaIngestion`.

**Executions are not marks.** Verified, market-attributed fills are projected as `historical_execution` observations
(`jupiter_chain_fill`). Jupiter's exchange-wide `/trades` rows for registered markets become `jupiter_trade_feed`. Both
appear only in the market-history route. Every current-reference, accounting, analytics, Risk and Scenario mark path
excludes that method.

**Negative case.** The Phase 9A native Forecast issuer transaction (slot `425643483`) decodes to no Jupiter Prediction
instruction. It is a test fixture.

### 6 December live validation (approved wallet, local only)

- **Decoder sweep:** decoded 60 recent finalized program transactions with no parse errors. Every fill was transfer-verified.
- **History:** 818 events read. 200 fills verified `final` and 77 remain `provider_reported`. Their prices do not terminate, for example 4.664798 / 6.86. 71 payout or lost-position settlements verified, and 164 markets registered. The incremental pass read one page.
- **Replay:** posted 121 buys, 79 sells, 71 settlements and 64 redemptions. The reported discrepancies all trace back to the 77 unverified fills: 77 `finality_unverified`, 39 `insufficient_inventory` and 18 redemption mismatches. They are not silently booked.
- **Executions:** 277 chain executions projected. The trade feed matched 0 of 20 recent exchange-wide rows to registered markets.
- **Stream:** subscribed at finalized commitment with heartbeat. A rewound checkpoint backfilled to slot `478170860` with deduplication and zero failures.
- **Credits:** Helius used about 1,700 credits that day, against the configured 60,000-per-day budget.

The wallet address is kept only in local configuration. Repository fixtures from that wallet are pseudonymized.

### Onboarding acceptance (PR #24, local only)

- Registration accepts only an on-curve ed25519 public key (`providers/solana/public-key.ts`). Program-derived and malformed addresses are refused with 422.
- The history pass that reaches its 20,000-row bound is recorded `partial` (`jupiter_history_row_limit`), never complete.
- Through *Add account*, a fresh owner reached *Current portfolio available* in 8 s. Background continuation completed the history (510 stored records). A repeat read stored 0 new and 0 duplicates.
- Reconciliation at the common valuation cutoff:
  - 277 fills, all distinct and `final`, 2026-08-19 → 2026-12-06;
  - 71 settlements;
  - 0 replay discrepancies;
  - basis and realized P&L known for 163 of 163 positions.
- Coverage:
  - fills and settlements are complete;
  - positions are partial (`registered_forecast_mints_only`);
  - cash is unavailable (unsupported by the provider), so the balance is unknown.
- One quantity residual: a reconstructed open position on a Jupiter-intermediated Polymarket market has no mark. The market's lifecycle is resolved but there's no resolution or payout record, so the position stays open and unvalued. It isn't closed or paid out by assumption.

## Upgrade compatibility (v3 checkpoints, migration 0029)

- **Checkpoints:** wallet history checkpoints are written as `v3:<id>`. A stored `v2:<id>` or bare id is legacy, and the next history sync re-verifies the whole history once before writing a v3 checkpoint.
- **Lost positions:** when a history row for `position_lost` omits `isYes`, the side is resolved from the recorded `jupiter_position_markets` row for the same market and owner. Without that row the instruction stays unresolved.
- **Foreign owners:** `verifyAndRecord` demotes `jupiter_history_attributed` instructions in the same signature that belong to another owner to `unattributed`. Migration `0029_foreign_legacy_attribution` applies the same rule to existing rows.
- **Fault recovery:** `test/backend.test.ts` covers RPC failure with backoff and due retry, the duplicate fast path, a socket that closes and reconnects, a repeated notification processed once, and a disabled wallet. The acceptance runner's step 20 restarts the built server and checks that the stream resubscribes and tracking resumes.

Upgrading the populated pre-0026 dump into a scratch database applied all 30 migrations, with no duplicate fills or evidence. It left 280 fills, 115 attributed instructions and 263 demoted to `unattributed`; its legacy checkpoints force one full re-verification on the next sync. On the development database: 348 verified instructions, 30 foreign rows demoted to `unattributed`, 0 legacy rows, and 277 final fills, all with verified notional.
