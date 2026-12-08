# Onboarding integration

This change stacks on PR #1. It reuses the live portfolio pages, manual opening-position form, Paper funding dialog, Scenario Lab and Historical Replay. The portfolio selector, the Overview/Analytics/Risk route boundary, and the independent builders are the primary overlap points with PR #1.

## Local demonstration

Run the authorized backend with its existing Sample dataset and persisted evidence. Start the frontend with `VITE_SCEVIA_NATIVE=1`, `SCEVIA_LOCAL_BACKEND_PORT` set to the backend port (default `3087`), and `SCEVIA_LOCAL_BACKEND_TOKEN` in the Vite server environment. The development proxy is loopback-only. Keep credentials out of browser storage, client environment variables and Git.

- Open `/overview?workspace=sample` in the authorized local session to open the complete Live Sample directly. It remains a separate read-only financial workspace. Use the selector to return to a personal portfolio or choose **Leave Sample** to return to setup.
- Open `/overview` in a fresh tab for the normal first-run experience. An existing personal portfolio opens automatically when the tab has no saved selection. An explicit tab choice survives reloads.
- **Add holdings manually** opens the existing Actual creation and holding-review forms. **Create a Paper Portfolio** uses existing virtual funding. **Connect a portfolio** is offered only when configured read-only public-wallet tracking is advertised by the API and has a matching setup route. Source registration does not imply that historical positions are available or reconciled.
- Scenario Lab and Historical Replay can start without a portfolio. A fresh independent draft loads compatible canonical outcomes from the authorized Sample first, with a bounded catalog fallback. Replay checks stored history and uses exact observation times for its original entry assumptions. Capital, positions, fees and dates remain editable. Reset and Clear require confirmation before replacing a draft. Draft configuration stays in this tab across navigation and reload; saved and frozen results keep their existing backend ownership. If eligible evidence is unavailable, choose another market in the builder. Evaluation, saved results and Scenario-to-Paper use the existing authenticated API.

## Public beta boundary

The production build exposes signed-out introductions and editable local research setup. PR #1's hosted authentication transport still needs to establish an owner session and connect the existing API client. Guest evaluation, anonymous Sample workspaces, and self-service registration require separate authorized identity and session work. The fixture remains available for local design QA.
