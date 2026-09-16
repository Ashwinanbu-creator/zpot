import { useMemo, useState } from 'react'
import type { PersonView } from '../types'
import { Avatar } from './VideoTile'
import { MicIcon, MicOffIcon } from './Icons'

type Props = {
  people: PersonView[]
  /** Emails are only fetched, and only shown, when the viewer is the host. */
  showEmails: boolean
}

export function PeopleList({ people, showEmails }: Props) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return people
    return people.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q),
    )
  }, [people, query])

  return (
    <div className="people">
      <div className="panel-search">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={showEmails ? 'Find by name or email' : 'Find a person'}
          aria-label="Find a person"
        />
      </div>

      <div className="plist">
        {filtered.map((p) => (
          <div key={p.identity} className={`prow${p.speaking ? ' speaking' : ''}`}>
            <div className="dot">
              <Avatar name={p.name} small />
            </div>
            <div className="prow-text">
              <div className="prow-name">
                {p.isLocal ? `${p.name} (you)` : p.name}
                {p.role === 'host' && <span className="host-tag"> · Host</span>}
              </div>
              {showEmails && p.email && <div className="prow-email">{p.email}</div>}
              <div className="meta">{p.speaking ? 'Speaking' : p.micOn ? 'Listening' : 'Muted'}</div>
            </div>
            <span className="rowmic">
              {p.micOn ? <MicIcon className="ico xs" /> : <MicOffIcon className="ico xs muted" />}
            </span>
          </div>
        ))}
        {filtered.length === 0 && <p className="strip-empty">Nobody matches “{query}”.</p>}
      </div>
    </div>
  )
}
