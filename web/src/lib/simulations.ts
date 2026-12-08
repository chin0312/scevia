/* Simulation service boundary for Scenario Lab and Historical Replay at integration.

   Scenarios and replays are saved in a simulation collection, independent of any connected portfolio:
   - scenarios: `/v1/simulations/:collectionId/scenarios` (baseline, evaluate, save, update, duplicate, delete,
     refresh-references, rebase, compare), using the baseline token, evaluate and save flow;
   - replays: `/v1/simulations/:collectionId/replays` (evaluate → frozen preview, save from the preview, read, update,
     duplicate, delete with the revision, compare).
   This module only builds paths and reads error codes. It makes no requests and holds no credentials; the local
   scenario and replay engines stay in place until the integration task replaces them. Saved replays are read from
   their frozen preview, never recalculated here. */

export type SimulationKind = 'scenarios' | 'replays'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const SCENARIO_ACTIONS = ['', '/baseline', '/baseline/instruments', '/evaluate', '/evaluate-denominations', '/compare'] as const
export const SCENARIO_ITEM_ACTIONS = ['', '/duplicate', '/delete', '/instruments', '/refresh-references', '/rebase'] as const
export const REPLAY_ACTIONS = ['', '/evaluate', '/compare'] as const
export const REPLAY_ITEM_ACTIONS = ['', '/duplicate'] as const

/** The path for a collection action, or null when an id isn't a UUID or the action isn't part of the contract. */
export function simulationPath(kind: SimulationKind, collectionId: string, action = '', itemId?: string): string | null {
  if (!UUID.test(collectionId) || (itemId !== undefined && !UUID.test(itemId))) return null
  const allowed: readonly string[] = itemId ? (kind === 'scenarios' ? SCENARIO_ITEM_ACTIONS : REPLAY_ITEM_ACTIONS) : kind === 'scenarios' ? SCENARIO_ACTIONS : REPLAY_ACTIONS
  if (!allowed.includes(action)) return null
  return `/v1/simulations/${collectionId}/${kind}${itemId ? `/${itemId}` : ''}${action}`
}

/** What a rejected simulation request means for the user, by backend error code. Unknown codes are a generic failure. */
export function simulationError(code: string | undefined): { message: string; reload: boolean } {
  switch (code) {
    case 'scenario_revision_changed': case 'stale_replay_revision': return { message: 'This was changed elsewhere. Reload it before saving.', reload: true }
    case 'replay_preview_unavailable': return { message: 'The preview expired. Analyze the replay again before saving.', reload: false }
    case 'scenario_count_limit': case 'replay_storage_limit': return { message: 'The saved limit has been reached. Delete one before saving another.', reload: false }
    case 'replay_output_work_limit': case 'replay_analytics_work_limit': return { message: 'This replay is too large to analyze. Shorten the period or remove markets.', reload: false }
    case 'invalid_scenario_input': case 'invalid_replay_configuration': case 'invalid_replay_save': case 'invalid_replay_update': return { message: 'Some inputs weren’t accepted. Check them and try again.', reload: false }
    case 'not_found': return { message: 'This no longer exists.', reload: true }
    default: return { message: 'This couldn’t be completed. Try again.', reload: false }
  }
}
