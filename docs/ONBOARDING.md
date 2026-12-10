# Onboarding, account connection and automatic tracking

Scevia's first use happens inside the existing shell. There's no landing page, wizard, forced tutorial or forced connection. There are two independent journeys:

- **A. Track a real portfolio.** *Add account* is the one primary action. The first portfolio is created when the first account is confirmed.
- **B. Research without a portfolio.** Scenario Lab: the research example, building from scratch, analyzing, comparing, or Historical Replay.

The **Sample** stays optional and labelled, and opens only when chosen. **Paper** is the virtual-capital alternative.

## Acquisition priority

1. **Automatic tracking** of a public account, for venues whose acquisition is accepted in this environment.
2. **CSV import**, for venues without automatic tracking (Kalshi) and for history that tracking can't reach.
3. **Manual entry** of holdings and transactions.

The start state shows them in that order, with one primary action. Lab research, the Sample and Paper follow as secondary choices.

## Account synchronization is not market tracking

Two separate things keep a portfolio current. This distinction is durable product behavior.

- **Account synchronization** discovers the account's own activity (positions, executions, fees, settlements, cash) from the venue. Only *connected* accounts have it. A CSV import or a manual entry is a snapshot of what the owner declared. It never discovers later executions, and Scevia never invents them.
- **Market and event tracking** follows the instruments every position refers to (prices, lifecycle, resolution), whatever the source: connected, CSV or manual. Every open holding on a trackable catalog market enrolls an automatic watch (`reconcilePortfolioDemand`), which the worker keeps current and which survives a restart.

A market that resolves is recorded as a resolution. Cash moves only on an observed redemption or payout (see `docs/METHODOLOGY.md`). A market that reaches its terminal state without verified settlement evidence leaves the holding in place, unvalued; no payout is assumed.

## Add account (`components/AddAccount.tsx`)

Select platform → identify the account → confirm → read records → view the portfolio.

| Step | What happens | What is saved |
|---|---|---|
| Platform | Venues whose account acquisition is accepted here (`connectableWallets`), then *Kalshi* (CSV), *Another venue* (CSV template) and *Enter holdings yourself* | Nothing |
| Identify | Polymarket accepts a username, a `polymarket.com` profile link or an address. Hyperliquid takes an address and Jupiter a Solana address. `POST /v1/account-lookup` resolves Polymarket and Hyperliquid; Jupiter is checked locally as an on-curve ed25519 public key. | Nothing |
| Confirm | Shows the account Scevia will track and how the entered value relates to it. The destination is an existing Actual portfolio, or a new one (default *My portfolio*). | Nothing |
| Add account | Creates the new portfolio with a client-generated id (once), registers the account (`POST /portfolios/:id/sources/:venue`), then runs one bounded read (`POST /provider-accounts/:id/sync`) | Portfolio, account, records |

### Identification (`backend/src/providers/identity.ts`)

- **Identification never picks for the person.** Several matches are listed to choose from. A fuzzy-only search result says *No exact match*.
- **Resolution.** A Polymarket login wallet resolves to its trading (proxy) account. A Hyperliquid agent (API) wallet resolves to the account it trades for. A subaccount stays the tracked account and names its master.
- **Refusals, each with its own message** (422 unless noted):

| Code | Meaning |
|---|---|
| `invalid_profile_url` | Not a Polymarket profile link, or malformed URL encoding |
| `hyperliquid_account_missing` | Hyperliquid reports the address as `missing` (no account) |
| `vault_not_supported` | A Hyperliquid vault |
| `agent_wallet_not_trading_account` | An agent wallet registered directly instead of the account it trades for |
| `polymarket_login_wallet` | A login wallet registered directly instead of its trading account |
| `identity_lookup_rate_limited` (429) | The directory is rate limiting; try again shortly |
| `identity_verification_unavailable` (503) | The directory didn't answer; nothing was added |

- **Unknown Polymarket profile.** A username with no profile is *No match*. An address with no public profile (Gamma answers 404) is listed as entered, marked as having no profile: it may still be a trading account, and tracking reports whether it has activity.
- **Enforced at registration.** `POST /portfolios/:id/sources/polymarket|hyperliquid` repeats the identity check (`verifyTrackedAccount`) and fails closed when it can't be completed. There is no "use the address as entered" bypass: a temporary failure adds nothing and offers *Try again*. Jupiter registration requires an on-curve Solana public key (`providers/solana/public-key.ts`, mirrored in `web/src/lib/solanaKey.ts`), so a program-derived or malformed address is refused before anything is created.
- Scevia never fetches a pasted URL: it parses the profile link locally. Usernames and addresses travel in request bodies, never in URLs or logs.
- **No keys, no signatures.** A key- or seed-like value is refused before any request. A lookup or a public address doesn't prove ownership, and the confirm step says so.

### Retry safety

- Nothing persists before *Add account*.
- The first portfolio is created with a client-generated id. If the response is lost, the retry sends the same id, and `POST /portfolios` returns the existing portfolio (200, `alreadyCreated: true`) instead of creating a second one. An id owned by someone else, or a non-Actual portfolio, is a 409.
- Registering an account that's already in the portfolio returns it (*Already in this portfolio*).
- *Try again* after an interrupted read re-reads; it never registers again. Re-reading stores no duplicate (records are idempotent by account-scoped external id).

### Readiness (`syncOutcome()`, from authoritative evidence)

The result is computed from two backend reads after the bounded run:

- `GET /portfolios/:id/account-sync`: per account, its stream checkpoints (each stream's last outcome, resume cursor and error), the account lock's lease, background enrollment, stored record count and execution coverage. It returns `state` (`never`, `running`, `complete`, `continuing`, `interrupted`, `needs_attention`), `currentComplete`, `historyComplete`, `historyCoverage` (`complete`, `bounded`, `partial`, `none`), `currentCoverage` (what the venue's current-position list covers) and `continuation` (`ingestion/status.ts`). A stream left `running` without a live lease is *interrupted*; *continuing* is reported only when the worker actually has the account enrolled and running, and not after five background attempts without a complete run.
- `GET /portfolios/:id/tracking/valuation`: what is usable for the account (open, priced and closed positions; cash known or unknown).

The two reads are judged separately. If either fails, the result says which couldn't be loaded and offers *Try again*; it never concludes that the account is empty.

*Valued* means at least one of: a priced open position, a closed position's result, or a known cash balance. Account synchronization and supported analysis are different things: open positions without any current price are synchronized, but nothing is valued yet.

| Title | Condition |
|---|---|
| *Portfolio ready* | Valued, and every stream complete. It adds *recent fills only* / *a limited history* when coverage is bounded and *Part of the history isn't covered* when it's partial; a history claim appears only when its coverage is recorded. |
| *Current portfolio available* | Valued; history is still being read in the background |
| *Current portfolio available, history incomplete* | Valued; history stopped and isn't continuing (*Try again*) |
| *Account synchronized* | Every stream complete, open positions read, but none has a current price yet |
| *Reading investment history* | Nothing valued yet; reading now or continuing |
| *Records read, nothing to value yet* | Complete, records stored, nothing maps to a supported market and outcome |
| *No investment activity found* | The backend reports every stream complete with no records (never inferred from the run alone) |
| *Account added* | The records were read, but the status or the figures couldn't be loaded (*Try again*) |
| *Synchronization interrupted* | Stopped, not continuing (*Try again*) |

Every valued state also says when the venue lists only some current positions (open positions then come partly from history) and when the cash balance isn't reported. Neither withholds the analysis. A fully closed account's realized results count as valued.

A stored record count is never readiness. The progress list's last step reads *Current portfolio available* until the history is read, and *Portfolio ready* only after.

Portfolio › Accounts shows the same status per account (`syncLine()`): *Reading history · N records so far*, *Synchronized · recent history only*, *Partly read*, *Interrupted*, with *Try again* / *Read records*.

### Bounded reads and continuation

- An interactive read is bounded to 7 s (`INTERACTIVE_SYNC_BUDGET_MS`), under the server's 10 s connection timeout.
  - Current streams (positions, cash) run first, so a long history can't starve them.
  - Each stream gets a rolling fair share of what remains.
  - It stops at its committed checkpoints and reports `partial` / `sync_deadline_exceeded`. The next run resumes from those checkpoints.
- Background continuation is the tracking worker's `account_tracking` loop. A run that made progress and stopped only at its own budget is rescheduled in 5 s (`CONTINUATION_DELAY_MS`) with no failure counted. Only real failures back off.
- A pass that a later page completes is recorded complete (an earlier page's in-progress coverage doesn't survive it). Jupiter's history read that hits its 20,000-row bound is `partial` (`jupiter_history_row_limit`), never complete.
- Hosted environments enroll no accounts (`continuousAccountTrackingConfigured: false`), so automatic venues aren't offered there.
- An empty portfolio rechecks its accounts every 20 s while history is being read (15 times at most), and reloads its figures when records arrive.

## Provider matrix

Automatic venues are offered only when all of these hold:

- the environment isn't the public demo;
- `continuousAccountTrackingConfigured` is true;
- the venue's own access is configured;
- the venue's **account acquisition is accepted**, i.e. listed in `product-capabilities.runtime.accountAcquisition.accepted`, or in `evaluation` for a local evaluation (`ACCOUNT_ACQUISITION_EVALUATION`, development only).

**Enforced by the backend, not the client** (`providers/acquisition.ts`). One policy covers every boundary that reads a venue's account data on an owner's behalf:

| Boundary | Unaccepted venue |
|---|---|
| `POST /account-lookup` | 422 `account_lookup_unavailable` |
| `POST /portfolios/:id/sources/:venue` (new acquisition) | 403 `account_acquisition_not_accepted` |
| `POST /provider-accounts/:id/sync` (ongoing acquisition, public wallets) | 403 `account_acquisition_not_accepted` |
| Background `account_tracking` enrollment | Not enrolled |

- Evaluation is parsed only in local development (loopback host). The policy also ignores it in a hosted environment and in the public demo. It never replaces a venue's own access configuration.
- Reading stored records is separate: an account registered earlier (for example during evaluation) keeps its records, its source entry and its status for its owner, and nothing is deleted. Other owners still get 404.
- The public demo refuses every mutation and synchronization (403 `read_only_demo`).

| Venue | Acquisition | Identification | Acquired | Status |
|---|---|---|---|---|
| Jupiter | Automatic (Solana wallet) | On-curve public key | Prediction-market positions, fills, payouts and lost positions (Jupiter Prediction and Helius history) | **Accepted** (real-backend reconciliation below) |
| Polymarket | Automatic (public wallet), gated | Username, profile link or address → canonical trading (proxy) account, via Gamma `public-search` / `public-profile` | Open and closed positions, trades, activity (including redemptions), optional pUSD balance | **Not offered.** Populated-account acceptance waits for the data-use and terms review (`backend/docs/POLYMARKET.md`). |
| Hyperliquid | Automatic (public account), gated | Address → `userRole` (agent → its account; subaccount; vault and `missing` refused) | Outcome-market positions, recent fills (bounded) | **Not offered.** No approved populated account; also needs `HYPERLIQUID_ACCOUNT_EVALUATION_AUTHORIZED`. |
| Kalshi | CSV (activity export mapped in Imports) | The account named in the file | What the export contains | Explicit column mapping. Auto-detection needs a verified native export sample. |
| Other venues | CSV (Scevia template) or manual | — | What was declared | — |

Authenticated (credential) access and hosted account tracking aren't enabled by this change.

## Workspace and access states

`lib/workspaceContext.tsx` resolves the selection once the portfolio list arrives. The selection order is:

1. a remembered selection that's still listed;
2. the first active Actual portfolio;
3. the first active Paper portfolio;
4. the start state.

Archived portfolios never open by themselves. The Sample is never initialized because an owner has none.

**Access** (`WorkspaceAccess`) is **fail-closed**:

| Access | When | Offered |
|---|---|---|
| `owner` | `product-capabilities.readOnlyDemo === false` | Create, rename, archive, add accounts |
| `public` | `readOnlyDemo === true` | Sample and Scenario Lab only; read-only notice |
| `unverified` | Capabilities failed, malformed (`readOnlyDemo` not a boolean) or absent | Same as public, plus *Couldn't confirm your access … Try again*; never owner |
| `unavailable` | The portfolio list failed | *Your portfolios couldn't be loaded* with a retry |
| `fixture` | No backend | The labelled fixture |

- The retry re-reads access only.
- A later access answer supersedes an earlier one, and a stale answer is ignored.
- The backend still refuses any write it doesn't allow.

**Empty Actual portfolio** (`useEmptyActual()` + `emptyStage()`):

- *Empty* means the ledger has no record, i.e. no holdings and no cash lines. A fully closed portfolio, one with history but no open positions, or one with a legitimate zero balance isn't empty, and keeps Overview, Analytics and Risk (backend invariant test: every financial state except "no records" leaves a valuation line).
- An empty portfolio's page says what it's waiting for, from `/sources` and `/account-sync`:

| Stage | Condition |
|---|---|
| *Add the first account* | No accounts |
| *Reading investment history* | A tracked account is running or continuing |
| *Synchronization interrupted* | A tracked account stopped and isn't continuing |
| *Records not read yet* | A tracked account has never been read |
| *Nothing to value yet* | Records were read but none is usable |
| *No investment activity yet* | Every account is tracked and complete with nothing |
| *Waiting for the first records* | Manual or imported accounts without records |

## Manual entry and the first deposit

- *Add holding* records an opening position with its known or unknown basis.
- *Record transaction* records a buy, sell, deposit, withdrawal or fee.
- Fees are never assumed to be zero: *Fee unknown* is explicit.
- **First deposit.** A deposit into a **new** manual account offers an explicit checkbox: *This is the account's first deposit: it had no cash and no positions before it*.
  - Ticked, the backend stores the zero opening and the deposit in one idempotent batch, and the balance is known.
  - Unticked, the balance stays unknown, never zero.
  - An account that already has records can't be declared empty (409).

## Public demo

- No connection controls and no account lookup: `POST /account-lookup` is refused (403 `read_only_demo`). The route also checks the mode itself.
- No private sync or portfolio mutation for anonymous visitors.
- The Sample and Scenario Lab are unchanged.

## Acceptance

**Automated.**

- `e2e/onboarding.spec.ts`: first-time owner; Add account with candidate choice, refusals (key-like, vault, login wallet, malformed link), a directory outage with *Try again* and nothing added, a failed registration retried with one portfolio, an interrupted read retried without re-registering; current-portfolio and interrupted outcomes; empty-portfolio stages including *Records not read yet* and *Nothing to value yet*; fail-closed access; Lab and Replay without a portfolio; list failure; public read-only; CSV-only environment; returning user; mobile.
- `src/lib/onboarding.test.ts`: selection, acquisition gating, Solana key validation, `emptyStage`, `syncLine`, `syncOutcome`, `accountEvidence`, `identityRefusal`.
- Backend: `test/identity.test.ts` (malformed encoding, missing Hyperliquid account, every refusal, fail-closed registration, Solana on/off-curve keys); `test/sync-status.test.ts` (authoritative status); `test/backend.test.ts` (registration refusals, lost-response first portfolio, empty/closed invariant, current-first interactive reads, multi-page completion, `account-sync`, budget-cut continuation); `test/accounting.test.ts` (terminal market without settlement evidence: no payout, no cash).

**Real backend.** A development backend from this branch, on a disposable copy of the staged release database, with newly generated owner ids. No account identifier is recorded here.

- *Jupiter (accepted).* The developer's own wallet, the only populated account authorized here.
  - The first visit created nothing; malformed and off-curve addresses were refused before anything was created; no portfolio existed before confirming.
  - *Add account*: one portfolio, one registration, one bounded read, *Current portfolio available* in 8 s, history continuing in the background.
  - The background read completed (510 records); a repeat read stored 0 new and 0 duplicates.
  - Reconciliation: 277 fills, all distinct and finalized, 2026-08-19 → 2026-12-06; 71 settlements; 0 replay discrepancies. Fills and settlements coverage complete; positions coverage partial (registered forecast mints only); cash unavailable (not provided by the venue, so the balance is unknown, never zero). Basis and realized P&L known for 163 of 163 positions.
  - One residual: a reconstructed open position (10.26 shares on a Jupiter-intermediated Polymarket market recorded as resolved without a resolution or payout record) has no mark and is shown without a value. It isn't closed or paid out by assumption.
  - **Scope of this acceptance.** Acquired fills and settlements are complete. Current positions are partial (`registered_forecast_mints_only`), so open positions also come from history. The cash balance is unknown. This isn't proof of complete account-wide inventory or cash coverage.
- *Polymarket identification* against the live public directory, without registering anything: unknown profile (404) and malformed links refused; a transient failure reported as *didn't answer* with a retry.
- *CSV market tracking.* A Kalshi-venue CSV with a real catalog instrument (`canonical_instrument_id`; 2027 Pro Basketball Finals, Oklahoma City YES): preview reconstructed 4 events with 0 discrepancies; confirm; the identical reimport returned the same confirmed batch (nothing added). Cash 96.95 USD after the buy and fee.
- *Manual holding.* An opening position of 5 San Antonio YES at a 1.25 USD basis on a new manual account: the preview matched; a repeated confirm returned the same record key.
- *Tracking.* Both markets enrolled automatic watches for the portfolio. Kalshi book midpoints valued them (0.085 and 0.255, marked within the minute), and references refreshed about every 60 s. After a backend restart, new references arrived within 70 s and the valuation was unchanged.
- *Pages.* Overview showed both positions with entry → price, value and unrealized P&L, the known subtotal (the manual account's cash is undeclared, so the complete value isn't established), and Platform allocation (100% Kalshi, 2.13 USD). Position detail showed basis, marked value, lifecycle and schedule. Risk showed 4.30 USD committed, 2.13 USD at current prices, and settlement outcomes across the event's 3 feasible combinations.
- *Settlement.* No market reached settlement during the run. The ledger test covers it: a terminal reference without settlement evidence keeps the holding unvalued and invents no payout; settlement evidence moves it to a pending entitlement, still without a redemption.

**Gate (after enforcement, same backend):**

- `product-capabilities` reported `accepted: ["jupiter"]` with no evaluation.
- With Polymarket live access configured, a direct Polymarket registration got 403 `account_acquisition_not_accepted`, and lookups for both gated venues got 422.
- The Jupiter add-account result stated the partial position list and the unknown cash.

**Not established:**

- Polymarket and Hyperliquid acquisition of a populated account (blocked as stated in the matrix).
- Kalshi native export auto-detection (needs a verified export sample from a real account: the exact header row and one row each of a trade, a fee, a settlement and a deposit).

Screenshots in `docs/onboarding/` (desktop 1440 px and mobile 375 px): `add-platform`, `add-confirm` and `add-result` (real backend; the wallet is replaced by *Your Solana wallet*), and the start, public, Lab and empty-portfolio views. Screens with the developer's positions or third parties' public profiles aren't committed.

## Follow-ups (tracked in #17)

- **Polymarket:** account-data permission review, then populated-account acceptance.
- **Hyperliquid:** authorization, then populated-account acceptance.
- **Kalshi:** native export mapping once a verified sample exists.
- **Jupiter data quality:** the outstanding settlement evidence for the retained, unvalued position, and current-inventory coverage beyond registered forecast mints.
- **Hosted release:** authentication, worker capacity, provider permissions, privacy, retention and credential lifecycle.
- **Risk event identity** (Competitive Feature Parity and Portfolio Quality workstream):
  - count distinct canonical events, not markets;
  - use the canonical event identity and title;
  - keep the Risk header, event exposure and detailed analysis consistent.

## Dependencies and limitations

- **Authentication.** Owner journeys need development auth on loopback, or `AUTH_MODE=external` for a private alpha. No public signup was added.
- **Hosted continuous account tracking** is off by design (`continuousAccountTrackingConfigured: false`). Enabling it is a maintainer decision about worker capacity, provider terms and data retention. Until then, hosted owners get CSV and manual entry only.
- **Provider acceptance.** Polymarket waits for the data-use review; Hyperliquid for an approved populated account. Kalshi credential connections aren't offered.
- **Hyperliquid history** is bounded to recent fills.
- **Selection storage** is per tab (`sessionStorage`).
- **Category allocation** needs market categories. Markets without one are counted, and the card offers the Platform grouping instead of claiming the positions have no mark.
