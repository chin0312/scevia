# AGENTS.md

Scevia: read-only prediction-market portfolio intelligence. Product rules and terminology: `PRODUCT.md`.
App: `web/` (Vite + React + TS). Run `npm run dev` in `web/`. Current state, limitations and integration plan: `docs/DEVELOPMENT.md` (read only when relevant).

## UI rules (hard)
1. Before any UI work, read `DESIGN.md`, then `design-system/components.md` for the components you'll touch.
2. Use only semantic tokens from `design-system/tokens/tokens.css`. Never write raw hex/rgb, font sizes, or font families.
3. Reuse a listed component before creating one. A new component must be added to `components.md` in the same change.
4. Every interactive element needs hover, focus-visible, disabled, and (for data) loading/empty/error states.
5. Never present an outcome probability as Scevia's forecast. Never add trade-execution controls.
6. To change a value, edit `tokens.json`, then run `node design-system/tokens/build.mjs`.

## Interaction invariants
- Inspecting (detail panels, search, notifications) never navigates or changes a scenario. Scenario hand-offs go through `handoffPath()` and the Lab's confirmation.
- Detail panels start in the scope they were opened from (`scope`), and wider views are explicit.
- Overlays use the shared layer stack in `overlays.tsx`. Don't add page-level Esc or scroll-lock handlers.
- Browser storage goes through `lib/storage.ts` (`scevia-` keys only).
- Hypothetical positions live only in scenarios (`simulate()` results). Never add them to `PortfolioData`, and never let them change Overview, Analytics or Risk.
- Market lookup goes through the `MarketCatalog` interface (`data/markets.ts`). Never fetch user-supplied URLs, and always label sample market data as such.
- A missing number (no price, no fee parameters, too many events, invalid input) is unavailable, not zero. Use `diff()` / `judge()` for changes.
- Relationships are settlement logic with provenance. Only `verified` (facts) and a scenario's own `hypothetical` constraints remove outcomes; Risk never sees hypothetical ones. Never add event-specific relationship controls.
- Hypothetical fees go through `estimateFee()` (lib/fees.ts) only. Never hard-code a provider-wide rate, and never recalculate historical fees.
- Scenario targets go through `targetShares()`: shares, $ amount and % of start are views of one position. Never convert silently when the view changes.
- Identity is account + instrument. Use `holdingsOfInstrument()`; never map an instrument to "the first" holding.
- Portfolio management lives at `/portfolio/:section` (accounts, sources, transactions, imports, coverage). Its records (`lib/records.ts`, `lib/useWorkspace.ts`) are a labelled sample: they never feed `PortfolioData` or any portfolio figure, never read user files, and never delete source records. Record decisions keep separate dimensions (membership, identity, duplicate, correction) with separate resets.
- One authoritative destination per task. Top-bar utilities: Search · Portfolio · Help · Notifications · Settings (workspace preferences only) · Account (identity and personal data). Don't duplicate an item across them.
- Actual accounting belongs to the backend replay. Don't build a second actual ledger in the frontend.

## Numbers
- Every figure comes from `web/src/lib/finance.ts`, which reads data only via `web/src/data/portfolio.ts`. Never hard-code a metric, summary sentence or insight in a page, and never import `data/sample.ts` directly.
- Changing a calculation means updating `docs/METHODOLOGY.md` and the tests in the same change.
- If evidence does not support a metric, omit it or narrow it to a meaningful covered scope. Keep material gaps and the next useful action visible.

## Copy
- No development-stage wording in the UI. Sample data is labelled "Sample portfolio". Unavailable actions are disabled or removed, never simulated (see `PRODUCT.md`).

## Before finishing UI work
- In `web/`: `npm run check` (lint, design checks, unit tests, build) and `npm run test:e2e` must pass.
- `node design-system/lint/design-lint.mjs <changed paths>` must report 0 errors.
- `node design-system/lint/design-lint.mjs --contrast` must pass if tokens changed.
- Render the page in a browser and look at it. Don't trust code alone.

## Product quality gate (Fix it or remove it)
Never show placeholder states (Unavailable, Unclassified, Unverified, Unknown, Unsupported, N/A, Not implemented, or synonyms) as a product result. Fix incomplete capabilities at the source, narrow them to a trustworthy scope, or remove the UI and corresponding controls and section links. Preserve provenance, evidence limits and actionable recovery. Never fill absent financial values with zero or present incomplete totals as complete. Use Fixture for design and the backend for live calculations. See [the product roadmap](docs/PRODUCT_ROADMAP.md).

## Data acquisition (development first)
- Build and verify integrations with accessible public APIs and existing credentials. Commercial licensing doesn't block technical development, and technical access isn't evidence of licensing approval.
- Never bypass access controls, geographic restrictions, authentication requirements or restrictions on the intended use.
- A venue becomes user-facing only through the acquisition policy (`backend/src/providers/acquisition.ts`), after populated-account verification end to end (acquisition, ledger, valuation, settlement, presentation). Local evaluation flags never stand in for provider permission or hosted approval.
- Never request seed phrases, private keys, or trading- or withdrawal-enabled credentials. Store no unencrypted credential material.
- Paid providers, subscriptions and infrastructure need maintainer approval.

## Git and release workflow

Fetch and verify current main and review active PRs before changing shared files. Use a separate branch and PR for each independent implementation. Continue the existing PR for revisions to its scope. Coordinate overlapping edits with their owners. Never push feature work straight to main or force-push a shared branch without explicit approval. Merge and deploy only with explicit maintainer authorization. Integrate current main, rerun the required checks and reconcile the PR, roadmap and issue status before requesting review. Record remaining limitations. Mocked tests and screenshots alone do not establish end-to-end financial or release acceptance.
