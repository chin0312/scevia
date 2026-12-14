# Hyperliquid outcome markets and wallets

## Real-market Demo

The supported mainnet catalog branch recognizes exact BTC-USDC and HYPE-USDC perpetual-mark three-second touch descriptions under the native outcome namespace. Canonical YES and NO identities are formed from the exact provider outcome id and side. The contract deadline is established by that metadata. A listing-open timestamp, payout outcome and account payment remain unavailable. CoinGecko spot observations provide independent context only. Other binary-price, sports, scalar, external-price and differently configured touch templates stay outside the reviewed interpretation rule. [Outcome asset identities](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids) · [Native catalog](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot)

Run the optional internal verification from the backend checkout:

```sh
node --import tsx scripts/validate-market-sprint-live.ts \
  --confirm-internal-hyperliquid-evaluation 53902 --with-hype --check-continuous
```

On 6 December 2026 Singapore time, the isolated two-market run used ten BTC YES units from market `53902` and seven HYPE NO units from market `53892`. The catalog had 312 raw rows, including seven BTC and four HYPE members of the supported template. Neither discovery nor a planned Demo membership establishes current quote availability.

| Position | Historical execution reference | Refreshed current midpoint |
| --- | ---: | ---: |
| 10 BTC YES | 0.0661 USDC | 0.046905 USDC |
| 7 HYPE NO | 0.68366 USDC | 0.768125 USDC |

Virtual cash of 94.55338 USDC plus marked exposure of 5.845925 USDC produced **100.399305 USDC** on the unchanged runtime workspace. The initial 100 USDC value used the historical entry marks. Scratch Scenario Lab evaluated and read back 100 USDC. Frozen Replay used 20 BTC and 15 HYPE hourly closes and read back **100.21041 USDC**. Historical listing-open knowledge and verified payout were unavailable. A second run enabled the bound loopback worker and reconciled both held markets before invoking manual refresh. The background run acquired both current books and set both quote statuses to observed. It valued virtual holdings at 5.740155 USDC and the workspace at **100.293535 USDC**, using HYPE NO midpoint 0.753015 USDC. The original capture was unchanged. With the separately authorized CoinGecko option, BTC and HYPE each returned 31 recent spot observations, 29 daily returns for sampled volatility, and indicative prices of 43,165 USD and 57.55 USD respectively. Deterministic PostgreSQL-oriented account tests are separate from these live observations. Public display and production rights require their own approval.

## Continuous market evidence

With the authorized market flag and loopback continuous tracking enabled, the existing worker follows holdings and selected research markets for Hyperliquid and, separately, optional Manifold MANA. Each leased market uses the same acquisition cache and canonical quote writes as manual refresh. Hyperliquid markets normally schedule within 90 seconds plus jitter when depth is unavailable or trading remains active. Closed markets poll at a slower cadence. Transport errors retry with bounded exponential backoff. A missing catalog response records uncertain lifecycle without assuming a payout. Price eligibility still depends on the source observation clock, valid book and contract window. This is polling. Historical archive backfill remains bounded and explicitly requested by instrument and date range.

## Owner-scoped reported outcome accounts

The read-only account adapter takes a public address only (no key or signature) and calls `spotClearinghouseState` and `userFillsByTime` with aggregation disabled. In a hosted environment it also needs `HOSTED_HYPERLIQUID_ACCOUNT_DATA_AUTHORIZED=YES`.

- **History.** It starts at time 0 and is paged oldest first in whole milliseconds (at most 240 fills per normalized page). The venue keeps only an account's latest 10,000 fills; beyond that, coverage is `hyperliquid_fill_history_window`. Later passes start a day before the newest fill.
- **Checkpoint.** `v3:<newest>:<c|w>` records whether the pass saw the whole retained history. A `v1`/`v2` checkpoint starts one full pass, which updates the stored fills in place (finality and starting position).
- **Finality.** Fills returned by the info endpoint are committed L1 transactions and are recorded `confirmed`.
- **Rate limits.** One full reply (up to 2,000 fills) serves every page cut from it for 60 s, so a full pass doesn't refetch the same rows per page.
- **Execution order.** Several fills of one instrument in the same millisecond are ordered by the venue's `startPosition`: each fill must start where exactly one other ends. A group without a single chain stays `position_event_order_ambiguous`.
- **Markets.** Held and traded outcomes of a family the catalog supports register their market from `outcomeMeta`; other outcome tokens and fills make coverage `hyperliquid_outcome_market_unsupported`. `+<encoding>` balances and `#<encoding>` fills are mapped by venue identity. Ordinary spot symbols, generic USDC balances and perpetual positions are excluded.
- **Accounting.** Fills post to the ledger with their USDC fee, so cost basis and realized results follow the fills. USDC cash isn't read as account cash, so cash stays unknown and is never zero.

Populated evaluation (two third-party public accounts, 2026-12-14): 4,950 fills confirmed, no ordering ambiguities, 47 positions with tracked performance. Positions whose market has no current book stay unmarked. [Spot balances and outcome token example](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot) · [Fill endpoint and limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)
