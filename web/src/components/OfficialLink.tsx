/* The official venue page for an event or market, in the identity header of research panels. Opens in a new tab so
   the research context stays put. A venue-level link is labelled as the venue's home page, never as this market. */
import { Icon } from './Icon'
import type { OfficialLinkState } from '../lib/officialLink'

export function OfficialLinkAction({ state, quiet }: { state: OfficialLinkState | null; /** Hide the venue-level note (shown once elsewhere). */ quiet?: boolean }) {
  if (!state) return <span className="official-link t3" aria-busy="true">Checking the official page…</span>
  if (state.status !== 'available') return <span className="official-link t3">{state.reason}</span>
  const { link } = state
  return (
    <span className="official-link">
      <a className="btn btn-sm btn-ghost" href={link.url} target="_blank" rel="noopener noreferrer external"
        aria-label={`${link.label} (opens in a new tab)`}>
        <Icon name="link" size={13} />{link.label}
      </a>
      {link.kind === 'venue' && !quiet && <small className="t3">The venue’s home page. {link.note ?? 'No verified direct link to this item yet.'}</small>}
    </span>
  )
}
