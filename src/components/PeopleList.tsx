import { useMemo, useState } from 'react'
import type { PersonView } from '../types'
import type { Track } from 'livekit-client'
import { VideoTile, Avatar } from './VideoTile'
import { MicIcon, MicOffIcon, RemoveIcon, ShieldIcon } from './Icons'

type Props = {
  people: PersonView[]
  /** Emails are only fetched, and only shown, when the viewer is the host. */
  showEmails: boolean
  cameraTracks?: Record<string, Track>
  /**
   * Our own camera.
   *
   * It has to be passed separately because `cameraTracks` is built from
   * RoomEvent.TrackSubscribed, which only ever fires for *other* people — so
   * without this your own row is the one row in the register that never shows
   * a picture, which is exactly backwards.
   */
  localCameraTrack?: Track | null
  /**
   * Moderation, offered only to somebody who can actually do it — the host, or
   * an admin they appointed. The buttons are not merely hidden from everybody
   * else: the token service refuses the call without the right secret, so this
   * is the affordance, not the enforcement.
   */
  canModerate?: boolean
  /** Only the host may appoint admins, so this is separate from canModerate. */
  canAppointAdmins?: boolean
  onSetAdmin?: (identity: string, admin: boolean) => void
  onSetMuted?: (identity: string, muted: boolean) => void
  onRemove?: (identity: string, name: string) => void
  /** Host/admin: mute, or un-mute, everybody at once. */
  onMuteAll?: (muted: boolean) => void
}

// Cap the attendee text register; the host camera grid includes everyone.
const MAX_ROWS = 120

export function PeopleList({
  people,
  showEmails,
  cameraTracks,
  localCameraTrack,
  canModerate,
  canAppointAdmins,
  onMuteAll,
  onSetAdmin,
  onSetMuted,
  onRemove,
}: Props) {
  const [query, setQuery] = useState('')
  /** Identity awaiting a "really remove them?" answer. */
  const [confirming, setConfirming] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return people
    return people.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q),
    )
  }, [people, query])

  const rows = cameraTracks ? filtered : filtered.slice(0, MAX_ROWS)
  const beyond = filtered.length - rows.length
  /**
   * How many people a moderator could actually silence right now.
   *
   * Over everybody, not the filtered rows: a search typed into the box must not
   * change what "Mute all" does. The host and yourself are excluded for the same
   * reason the per-row buttons exclude them — a moderator who muted themselves
   * would have no way back.
   *
   * Counted from micAllowed, not micOn: muting somebody who already muted
   * themselves is a no-op, and a button reading "Mute 40" when 38 are quiet
   * teaches the host to ignore the number.
   */
  const others = people.filter((p) => p.role !== 'host' && !p.isLocal)
  const mutable = others.filter((p) => p.micAllowed).length
  const silencedCount = others.length - mutable
  /**
   * Which way the button should point.
   *
   * "Everyone a moderator could silence is already silenced" — so the offer
   * becomes giving it back. With nobody else in the class it reads as Mute all,
   * which is the harmless direction for a button nobody can press usefully yet.
   */
  const silenced = others.length > 0 && mutable === 0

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

      <div className={`plist${cameraTracks ? ' people-grid' : ''}`}>
        {rows.map((p) => (
          <div
            key={p.identity}
            className={`prow${p.speaking ? ' speaking' : ''}${p.handRaisedAt > 0 ? ' hand-up' : ''}`}
          >
            {/*
              A raised hand, over the person's own tile.

              On the tile rather than only in the text beneath it, because a
              teacher scanning a grid of forty faces is looking at faces, not
              reading rows — and because everybody sees this, not just the host,
              so a student can tell somebody already asked.
            */}
            {p.handRaisedAt > 0 && (
              <span className="hand-badge" title={`${p.name} has their hand up`}>
                <span aria-hidden="true">🖐️</span>
                <span className="sr-only">{p.name} has their hand up</span>
              </span>
            )}
            {/*
              Cameras for participants; initials for the host.

              Not a style preference — the host publishes no camera track at
              all. Their face is keyed into the shared workspace by the
              compositor, so a tile here would be either a black rectangle or a
              second copy of the same face. Initials say who they are and cost
              nothing. Everyone else gets their camera, their own row included.
            */}
            {cameraTracks ? (
              <VideoTile
                track={
                  p.role === 'host' || !p.camOn
                    ? undefined
                    : p.isLocal
                      ? localCameraTrack ?? undefined
                      : cameraTracks[p.identity]
                }
                name={p.name}
                mirror={p.isLocal}
              />
            ) : (
              <div className="dot"><Avatar name={p.name} small /></div>
            )}
            <div className="prow-text">
              <div className="prow-name">
                {p.isLocal ? `${p.name} (you)` : p.name}
                {p.role === 'host' && <span className="host-tag"> · Host</span>}
              </div>
              {showEmails && p.email && <div className="prow-email">{p.email}</div>}
              <div className="meta">
                {p.speaking ? 'Speaking' : p.micOn ? 'Listening' : 'Muted'}
                {/* Shown to everyone, not just the host: it is why there is no
                    picture, and a student wondering is owed the answer. */}
                {p.selfHidden && <span> · Camera hidden</span>}
                {!p.micAllowed && <span> · Mic off by host</span>}
                {p.admin && <span className="admin-tag"> · Admin</span>}
              </div>

              {/* Never for the host, and never for yourself: a moderator who
                  muted or removed themselves would have no way back. */}
              {canModerate && p.role !== 'host' && !p.isLocal && (
                <div className="prow-mod">
                  {confirming === p.identity ? (
                    <>
                      <span className="prow-ask">Remove?</span>
                      <button
                        className="prow-act wordy danger"
                        onClick={() => {
                          onRemove?.(p.identity, p.name)
                          setConfirming(null)
                        }}
                      >
                        Yes
                      </button>
                      <button
                        className="prow-act wordy"
                        onClick={() => setConfirming(null)}
                      >
                        No
                      </button>
                    </>
                  ) : (
                    <>
                      {/*
                        Keyed off micAllowed, not micOn.
                        
                        Somebody who muted themselves still has permission, so
                        offering the host "Unmute" for them was a button that
                        restored a permission they already had and changed
                        nothing anybody could hear. This says what it does:
                        take the microphone away, or give it back.
                      */}
                      <button
                        className={`prow-act${p.micAllowed ? '' : ' on'}`}
                        onClick={() => onSetMuted?.(p.identity, p.micAllowed)}
                        aria-label={
                          p.micAllowed
                            ? `Mute ${p.name}`
                            : `Give ${p.name} their microphone back`
                        }
                        title={
                          p.micAllowed
                            ? `Mute ${p.name} — they cannot unmute until you allow it`
                            : `Give ${p.name} their microphone back. They unmute themselves: ` +
                              'nobody can switch on somebody else\'s microphone.'
                        }
                      >
                        {p.micAllowed ? <MicOffIcon className="ico xs" /> : <MicIcon className="ico xs" />}
                      </button>
                      {canAppointAdmins && (
                        <button
                          className={`prow-act${p.admin ? ' on' : ''}`}
                          onClick={() => onSetAdmin?.(p.identity, !p.admin)}
                          aria-label={p.admin ? `Dismiss ${p.name} as admin` : `Make ${p.name} an admin`}
                          title={
                            p.admin
                              ? `${p.name} will no longer be able to mute or remove people`
                              : `Let ${p.name} mute and remove people`
                          }
                        >
                          <ShieldIcon className="ico xs" />
                        </button>
                      )}
                      <button
                        className="prow-act danger"
                        onClick={() => setConfirming(p.identity)}
                        aria-label={`Remove ${p.name} from the class`}
                        title={`Remove ${p.name} from the class`}
                      >
                        <RemoveIcon className="ico xs" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            <span className="rowmic">
              {p.micOn ? (
                <MicIcon className="ico xs" />
              ) : (
                <MicOffIcon className="ico xs muted" />
              )}
            </span>
          </div>
        ))}

        {filtered.length === 0 && <p className="strip-empty">Nobody matches “{query}”.</p>}
        {beyond > 0 && (
          <p className="strip-empty">
            {beyond} more {beyond === 1 ? 'person' : 'people'} — search by name to find someone.
          </p>
        )}
      </div>

      {/*
        Quiet the room, or give it back.

        Always here rather than appearing and vanishing with the count: a
        control that moves or disappears is one a teacher has to look for
        mid-lesson, and the moment they need it is the worst moment to hunt.

        "Unmute all" restores permission; it does not switch anybody's
        microphone on for them. Nobody is made to broadcast their room without
        touching anything — they simply get their own Unmute button back.
      */}
      {canModerate && onMuteAll && (
        <button
          className={`mute-all${silenced ? ' unmute' : ''}`}
          onClick={() => onMuteAll(!silenced)}
          title={
            silenced
              ? 'Give everyone their microphone back'
              : 'Take the microphone from everyone except you'
          }
        >
          {silenced ? `Unmute all (${silencedCount})` : `Mute all (${mutable})`}
        </button>
      )}
    </div>
  )
}
