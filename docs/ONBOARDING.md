# Onboarding, account connection and automatic tracking

Scevia's first use happens inside the existing shell. There's no landing page, wizard, forced tutorial or forced connection. There are two independent journeys:

- **A. Track a real portfolio.** *Add account* is the one primary action. The first portfolio is created when the first account is confirmed.
- **B. Research without a portfolio.** Scenario Lab: the research example, building from scratch, analyzing, comparing, or Historical Replay.

The **Sample** stays optional and labelled, and opens only when chosen. **Paper** is the virtual-capital alternative.

## Acquisition priority

1. **Automatic tracking** of a public account, where this environment authorizes it.
2. **CSV import**, for venues without automatic tracking (Kalshi) and for history that tracking can't reach.
3. **Manual entry** of holdings and transactions.

The start state shows them in that order, with one primary action. Lab research, the Sample and Paper follow as secondary choices.

## Account synchronization is not market tracking

Two separate things keep a portfolio current. This distinction is durable product behavior.

- **Account synchronization** discovers the account's own activity (positions, executions, fees, settlements, cash) from the venue. Only *connected* accounts have it. A CSV import or a manual entry is a snapshot of what the owner declared. It never discovers later executions, and Scevia never invents them.
- **Market and event tracking** follows the instruments every position refers to (prices, lifecycle, resolution), whatever the source: connected, CSV or manual.

A market that resolves is recorded as a resolution. Cash moves only on an observed redemption or payout (see `docs/METHODOLOGY.md`).

## Add account (`components/AddAccount.tsx`)

Select platform → identify the account → confirm → read records → view the portfolio.

| Step | What happens | What is saved |
|---|---|---|
| Platform | Automatic venues the environment authorizes (`connectableWallets`), then *Kalshi* (CSV), *Another venue* (CSV template) and *Enter holdings yourself* | Nothing |
| Identify | Polymarket accepts a username, a `polymarket.com` profile link or an address. Hyperliquid takes an address and Jupiter a Solana address. `POST /v1/account-lookup` resolves Polymarket and Hyperliquid; Jupiter is checked locally. | Nothing |
| Confirm | Shows the account Scevia will track and how the entered value relates to it. The destination is an existing Actual portfolio, or a new one (default *My portfolio*). | Nothing |
| Add account | Creates the new portfolio (once), registers the account (`POST /portfolios/:id/sources/:venue`), then runs one bounded read (`POST /provider-accounts/:id/sync`) | Portfolio, account, records |

- **Identification never picks for the person.**
  - Several matches are listed to choose from. A fuzzy-only search result says *No exact match*.
  - A login wallet resolves to its Polymarket trading (proxy) account. A Hyperliquid agent (API) wallet resolves to the account it trades for. A subaccount stays the tracked account and names its master.
  - A vault is refused.
  - A Polymarket address with no public profile is kept as entered, with a note.
  - Scevia never fetches a pasted URL: it parses the profile link locally.
  - Usernames and addresses travel in request bodies, never in URLs or logs.
- **No keys, no signatures.**
  - A key- or seed-like value is refused before any request.
  - A lookup or a public address doesn't prove ownership, and the confirm step says so.
- **Retry-safe.**
  - Nothing persists before *Add account*.
  - A new portfolio is created once and reused by a retry.
  - Registering an account that's already in the portfolio returns it (*Already in this portfolio*).
  - *Try again* after an interrupted read re-reads; it never registers again.
- **Outcomes** (`syncOutcome()`), stated as they are:
  - *Account synchronized*: every stream complete, with records.
  - *Initial portfolio available*: records arrived, and older history is still being read.
  - *Reading investment history*: the bounded read ran out of time before storing anything. It continues automatically, twice at most, then in the background.
  - *No investment activity found*: every stream complete with no records. For Hyperliquid this means no outcome-market positions or *recent* fills.
  - *Synchronization interrupted*: with *Try again*.
- **Close at any time.** Portfolio › Accounts shows the same status per account (*Reading history · N so far*, *Synchronized*, *Partly read*, *Interrupted*), with *Try again* / *Read records*.
- **CSV and manual.** These choose the destination the same way, then open Portfolio › Imports or the holding entry. The portfolio is created only after *Continue*.

### Bounded reads and continuation

- An interactive read is bounded to 7 s (`INTERACTIVE_SYNC_BUDGET_MS`), under the server's 10 s connection timeout.
  - It stops at its committed checkpoints and reports `partial` / `sync_deadline_exceeded`.
  - The next run resumes from those checkpoints and never starts again from the beginning.
  - Before this bound, a long history made the request drop at 10 s with no response, although records had been stored.
- Background continuation is the tracking worker's `account_tracking` loop.
  - In local development it enrolls the owner's public wallets every 5 seconds (Polymarket when live access is enabled; Hyperliquid and Jupiter when authorized).
  - Hosted environments enroll none (`continuousAccountTrackingConfigured: false`), so automatic venues aren't offered there.
- An empty portfolio rechecks its accounts every 20 s while history is being read (15 times at most), and reloads its figures when records arrive.

## Provider matrix

The automatic venues are offered only when `product-capabilities.runtime.continuousAccountTrackingConfigured` is true and the environment isn't the public demo.

| Venue | How it's added | Identification | Acquired | Continuous sync | Limits |
|---|---|---|---|---|---|
| Polymarket | Automatic (public wallet) | Username, profile link or address → canonical trading (proxy) account, via Gamma `public-search` / `public-profile` | Open positions, closed positions, trades, activity (including redemptions), optional pUSD balance; markets and events by canonical id | Yes, where `polymarketLiveEnabled` and tracking are configured | Needs live access. Wallet address only; no login wallets beyond profile resolution. |
| Hyperliquid | Automatic (public account) | Address → `userRole` (agent → its account; subaccount; vault refused) | Outcome-market positions (`spotClearinghouseState`), recent fills (`userFills`, bounded) | Yes, where `hyperliquidAccountEvaluationAuthorized` | `user` doesn't prove the account exists. Fills are recent only; no perpetuals. Not authorized in this environment. |
| Jupiter | Automatic (Solana wallet) | Address format check | Prediction-market positions, fills, payouts and lost positions (Jupiter Prediction and Helius history) | Yes, where Jupiter markets or Helius are configured | Prediction-market records only; other wallet assets are ignored |
| Kalshi | CSV (activity export mapped in Imports) | The account named in the file | What the export contains | No (a file is a snapshot) | No credential connection is offered. There's no verified native export format to auto-detect yet. |
| Other venues | CSV (Scevia template) or manual | — | What was declared | No | — |

**Capability levels:**

- market data;
- public account discovery (lookup);
- historical executions;
- current positions;
- continuous sync;
- authenticated access;
- hosted authorization.

Each is gated separately. Authenticated (credential) access and hosted account tracking aren't enabled by this change.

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

- *Empty* means the ledger has no record, i.e. no holdings and no cash lines.
- A fully closed portfolio, one with history but no open positions, or one with a legitimate zero balance isn't empty. It keeps Overview, Analytics and Risk.
- An empty portfolio's page says what it's waiting for, from two reads made only in this state (`/sources`, `/sync-runs`):

| Stage | Condition |
|---|---|
| *Add the first account* | No accounts |
| *Reading investment history* | A tracked account's latest run is running or stopped at its budget |
| *Synchronization interrupted* | A tracked account's latest run failed or stopped for another reason |
| *No investment activity yet* | Every account is tracked and its latest run completed with nothing |
| *Waiting for the first records* | Accounts without records or a run yet (manual or imported, or never read) |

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
- No private sync for anonymous visitors.
- The Sample and Scenario Lab are unchanged.

## Acceptance (2026-12-11)

**Automated.**

- `e2e/onboarding.spec.ts` has 13 cases with mocked contracts:
  - first-time owner, with one primary action and nothing created by visiting;
  - Add account with candidate choice (none preselected), a key-like refusal, no match, portfolio created only on confirm, and a failed registration retried with a single portfolio;
  - an interrupted read retried without re-registering, then *No investment activity found*;
  - fail-closed access: failure then retry, and a malformed answer;
  - Lab and Replay without a portfolio;
  - list failure;
  - public read-only;
  - empty-portfolio *Reading investment history*;
  - *Synchronization interrupted* retried from the page and shown in Accounts;
  - CSV-only environment;
  - returning user and deep link;
  - mobile.
- `src/lib/onboarding.test.ts`: selection, wallet gating, fail-closed `readAccess`, `emptyStage`, `syncOutcome`.
- Backend:
  - `test/identity.test.ts` (9 cases): input parsing without fetching; login wallet → proxy; no profile; several matches, exact first; directory failure; agent, subaccount and vault.
  - `test/backend.test.ts`: lookup gating (disabled venue, owner, invalid input, unauthenticated, public demo 403); the first deposit (preview, idempotent replay, the known balance, an undeclared account's unknown balance, a late declaration refused); an interactive run bounded by its budget and resumed from its checkpoint.

**Real backend (live acquisition).**

- *Setup:* a development backend from this branch, on a disposable copy of the staged release database, with a newly generated owner id.
- *Account:* the developer's own Jupiter wallet, the only populated account authorized in this environment. Its address isn't recorded here.
- *Results:*
  - The first visit created nothing (0 POSTs).
  - An invalid address was refused inline.
  - Confirm defaulted to *My portfolio*, and no portfolio existed before confirming.
  - *Add account* created one portfolio and one registration, then one bounded read: *Initial portfolio available*, 64 records read in 6 s, with history continuing in the background.
  - Overview, Analytics and Risk opened, and a reload kept *My portfolio*.
  - Portfolio › Accounts showed the account *Reading now…* while the tracker continued.
  - Adding the same wallet again created no portfolio and no second account (one account card).
  - Before the 7 s bound, the same read dropped at 10 s with no response while storing 126 records. That's the defect fixed here.
- *Polymarket identification* ran against the live public directory, without registering anything:
  - a non-Polymarket URL was refused locally;
  - a made-up username returned fuzzy profiles, labelled *No exact match* and with none preselected;
  - one directory call failed transiently and was reported as *didn't answer*, with a retry.
- *First deposit:* a new Kalshi manual account with a declared first deposit of 500 USD. The preview showed 500, the valuation shows balance 500 with opening 0, a replay was identical, and a later declaration was refused (409).

**Not established by this run:**

- Polymarket and Hyperliquid acquisition of a populated account, which needs an authorized account or approved captured evidence. Without one, those steps are covered by mocked contracts and the existing adapter tests only.
- Kalshi native export auto-detection.

Screenshots in `docs/onboarding/`:

- `add-platform` (desktop and mobile), `add-confirm` and `add-result` (real backend; the address is blurred);
- the earlier start, public, Lab and empty-portfolio views (desktop 1440 px and mobile 375 px).

Screens with the developer's positions or third parties' public profiles aren't committed.

## Dependencies and limitations

- **Authentication.** Owner journeys need development auth on loopback, or `AUTH_MODE=external` for a private alpha. No public signup was added.
- **Hosted continuous account tracking** is off by design (`continuousAccountTrackingConfigured: false`). Enabling it is a maintainer decision about worker capacity, provider terms and data retention. Until then, hosted owners get CSV and manual entry only.
- **Provider authorization:**
  - Polymarket needs `polymarketLiveEnabled`;
  - Hyperliquid needs `hyperliquidAccountEvaluationAuthorized`;
  - Jupiter needs its market service or Helius.
  - Kalshi credential connections aren't offered.
- **Kalshi CSV.** The import maps columns explicitly (`kalshiCsvMapping`). Auto-detection waits for a verified export sample.
- **Hyperliquid history** is bounded to recent fills.
- **Selection storage** is per tab (`sessionStorage`).
- **Analytics and Risk** of a portfolio whose history is still being read show the backend's coverage limits. Their wording belongs to those pages and isn't changed here.
