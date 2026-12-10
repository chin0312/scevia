# Native onboarding and personal portfolio workflow

Scevia's first use happens inside the existing shell. There's no landing page, wizard, forced tutorial or forced wallet connection. There are two independent journeys:

- **A. Track and analyze a portfolio.** Create an Actual portfolio, then add its records. **Paper** is the virtual-capital alternative.
- **B. Research without a portfolio.** Use Scenario Lab: an example, building from scratch, analyzing, comparing, or Historical Replay.

The **Sample** stays optional and labelled. It opens only when chosen.

## Workspace states

`lib/workspaceContext.tsx` resolves the selection once the backend's portfolio list arrives.

| State | How it's reached | What the portfolio pages show |
|---|---|---|
| Loading | Before the list arrives, or while a selection loads | Skeleton; the selector chip reads *Loading…* |
| No selection / no personal portfolio | No valid remembered selection and no active Actual or Paper portfolio (`NO_WORKSPACE`) | **PortfolioStart** |
| List failed | `GET /portfolios` fails | *Your portfolios couldn't be loaded*, with a retry. This is never the start state |
| Empty Actual portfolio | Actual, valuation with no holdings and no cash | **EmptyPortfolio** (first-records actions) on Overview, Analytics and Risk |
| Populated Actual / Paper | Valuation with holdings or cash | The normal pages |
| Sample | Chosen in the start state or selector, or deep-linked with `?workspace=sample` | The Sample, labelled |
| Load failed / Sample unavailable | Backend error | The existing error or unavailable card with a retry. Nothing is substituted |
| Development fixture | Without the backend, or `?devWorkspaces=1` | The bundled fixture, labelled |

The selection is chosen in this order:

1. A remembered selection that is still listed for this owner, or the explicitly chosen Sample or start state.
2. Otherwise, the first active Actual portfolio.
3. Otherwise, the first active Paper portfolio.
4. Otherwise, the start state.

Archived portfolios are never opened automatically. A remembered id that this owner no longer has (deleted, or another owner's) falls back silently.

The Sample is never initialized just because an owner has no portfolio. Opening the start state makes no `/sample` request.

## Access

`WorkspaceService.access()` reads `product-capabilities.readOnlyDemo`.

- **`owner`** may create (Actual, Paper), rename, archive and connect.
- **`public`** (the hosted read-only demo) gets evaluation only. The start state offers the Sample and Scenario Lab. The selector has no create items. The read-only notice shows above every page.
- **`fixture`** (no backend) offers no create action. Disabled "needs an account" items have been removed.

If capabilities can't be read but the list can, the visitor is treated as `owner`; the backend still refuses any write it doesn't allow.

## Adding records

Each method uses the existing backend flows. There's no frontend ledger.

- **Read-only public wallet** (**ConnectWallet**). A wallet is offered only when the environment reports it as implemented and authorized, per `data/live/sources.ts → connectableWallets`:
  - Polymarket: `providers.items[].liveAccess === 'enabled'` with `public_wallet`.
  - Hyperliquid: `marketData[].actualAccountTracking`.
  - Jupiter: `jupiterPrediction.walletTracking`.
  - All of them also need `runtime.continuousAccountTrackingConfigured`, and none is offered in the public demo.

  The flow:
  1. `POST /portfolios/:id/sources/:venue` registers the wallet.
  2. `POST /provider-accounts/:id/sync` runs a bounded sync.
  3. A failed sync is stated as "added, but no records until a sync succeeds", with *Try sync again*. Retrying re-runs the sync only, never the registration.

  Scevia never asks for a private key, seed phrase or trading credential. The address must match the venue's public format.
- **CSV.** *Import CSV* opens Portfolio › Imports (preview, then confirm).
- **Manual.** *Add holding* or *record a transaction* opens `AddTransaction` (review, then save).
- **Paper.** *Create paper portfolio*. Scenario-to-Paper is unchanged.

The local development proxy (`web/vite.config.ts`) forwards wallet registration and sync for these three venues. It doesn't forward authenticated (credential) connections.

## Independent research

- Scenario Lab Home offers *Historical Replay* with or without a portfolio. Without one, Replay starts from market search only.
- `POST /v1/simulations` now creates a first-time owner's user row on demand, as `POST /portfolios` and Paper creation already did. A new owner can therefore open the research example before having any portfolio.
- The public demo still refuses that write. Its collection is pre-provisioned.
- Lab financial logic is unchanged.

## Account and Settings

- The Account menu shows identity only: *Private workspace* (owner), *Guest · Public demo* or *Guest*. The disabled *Sign in* placeholder was removed.
- *Data & privacy* states that an owner's portfolios and records are kept by the Scevia service.
- Settings is unchanged (workspace preferences only).

## Acceptance (2026-12-10)

**Automated (mocked contracts).** `e2e/onboarding.spec.ts` has 8 cases:

- first-time owner on every page, with no Sample request;
- Lab and Replay without a portfolio;
- list failure and retry;
- public read-only mode;
- empty Actual portfolio with wallet registration, a failed sync, retry, and the private-key / seed-phrase rejection;
- no-wallet environment;
- returning user, invalid remembered id and the `?workspace=sample` deep link;
- mobile.

`src/lib/onboarding.test.ts` covers selection order and wallet gating.

**Real backend.** A development backend from this branch ran on a disposable copy of the staged release database, with a newly generated owner id:

- **First visit:** the start state appeared. No user row, portfolio or Sample was created.
- **Lab:** the research example (9 positions, four venues) and Historical Replay worked without a portfolio.
- **Create portfolio:** created an empty Actual portfolio, which showed *Add the first records*.
- **Wallet:** a Polymarket public wallet registered, and its first sync completed as partial with 0 records, reported as such.
- **Manual deposit:** recorded. See the limitation below.
- **CSV import:** previewed and confirmed. The imported account shows a known balance of 100 USD.
- **Paper:** a $1,000 Paper portfolio showed its value.
- **Sample:** `?workspace=sample` initialized it only then (32 holdings).
- **Reload:** resumed the selection.
- **Second new owner:** saw an empty list, got 404 for the first owner's valuation and for connecting a source to it, and had no simulation collection.

**Public read-only mode.** A production build of this branch ran in `public_demo` mode on a disposable TLS copy:

- *Explore Scevia* offered only the Sample and Scenario Lab.
- The Sample showed $4,043.87 (32 holdings), unchanged.
- `POST /portfolios`, `/portfolios/paper` and `/simulations` returned 403.

Screenshots (desktop 1440 px and mobile 375 px) are in `docs/onboarding/`.

## Remaining dependencies and limitations

- **Authentication.** The hosted product has only the public read-only demo. Owner journeys need an authenticated environment:
  - development auth on loopback;
  - or `AUTH_MODE=external` for a private alpha.

  No public signup was added, and there's no identity endpoint. The Account menu can't show who is signed in.
- **Providers.**
  - Wallet tracking needs continuous account tracking, which is off in hosted environments by design. Hosted owners can't connect wallets until that's authorized.
  - Hyperliquid needs `hyperliquidAccountEvaluationAuthorized`.
  - Kalshi and other credential connections aren't offered.
- **Opening state.** A deposit recorded into a new manual account with no declared opening state leaves that account's cash balance unknown. This is a backend accounting rule, and the figure is shown as unavailable, never zero. Adding a holding, or a CSV with `opening_cash` and `opening_inventory`, declares the opening state.
- **Selection storage.** The selection is kept in `sessionStorage`. A new tab picks the owner's first portfolio rather than the last one used.
