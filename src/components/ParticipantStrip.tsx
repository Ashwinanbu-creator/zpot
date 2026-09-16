import { useMemo } from 'react'
import type { Track } from 'livekit-client'
import type { PersonView } from '../types'
import { Avatar, VideoTile } from './VideoTile'
import { MicIcon, MicOffIcon } from './Icons'

type Props = {
  people: PersonView[]
  cameraTracks: Record<string, Track>
  onSelect?: (person: PersonView) => void
  /** Opens the People tab, for the ones who did not fit. */
  onShowAll?: () => void
}

/**
 * How many participants get a live video tile at once.
 *
 * Not a cosmetic limit. Every live tile is a decoded video stream on the host's
 * Mac, and a 90-person class would otherwise mean ninety of them — enough to
 * flatten the machine that is also compositing and encoding the workspace. The
 * rest get an avatar, which costs nothing, and LiveKit's adaptive streaming
 * stops pulling video for them at all.
 *
 * Raise it if hosts run on machines with headroom; nine fills a 1440-wide strip.
 */
const MAX_LIVE_TILES = 9

/**
 * The host's filmstrip: everyone in the class, speakers ringed.
 *
 * Horizontal rather than a grid so a big class never steals height from the
 * workspace — the workspace is the point of the meeting.
 */
export function ParticipantStrip({ people, cameraTracks, onSelect, onShowAll }: Props) {
  const others = useMemo(() => people.filter((p) => p.role !== 'host'), [people])

  /**
   * Who is worth a live tile: whoever is talking, then whoever talked most
   * recently, then the rest alphabetically. In a big class the people who have
   * actually participated stay on screen instead of whoever's name starts with A.
   */
  const ranked = useMemo(() => {
    return [...others].sort((a, b) => {
      if (a.speaking !== b.speaking) return a.speaking ? -1 : 1
      if (a.lastSpokeAt !== b.lastSpokeAt) return b.lastSpokeAt - a.lastSpokeAt
      return a.name.localeCompare(b.name)
    })
  }, [others])

  const liveIds = useMemo(
    () => new Set(ranked.slice(0, MAX_LIVE_TILES).map((p) => p.identity)),
    [ranked],
  )

  const hidden = Math.max(0, others.length - MAX_LIVE_TILES)

  return (
    <div className="strip">
      <div className="strip-head">
        <b>{people.length}</b>
        in the class
      </div>

      {others.length === 0 && <p className="strip-empty">Nobody else has joined yet.</p>}

      {ranked.map((p) => {
        const live = liveIds.has(p.identity) && p.camOn && cameraTracks[p.identity]
        return (
          <button
            key={p.identity}
            className={`p${p.speaking ? ' speaking' : ''}`}
            onClick={() => onSelect?.(p)}
            title={p.name}
          >
            {live ? (
              <VideoTile track={cameraTracks[p.identity]} name={p.name} mirror={p.isLocal} />
            ) : (
              <Avatar name={p.name} small />
            )}
            <span className="nm">{p.isLocal ? 'You' : p.name}</span>
            <span className="mic" aria-label={p.micOn ? 'Unmuted' : 'Muted'}>
              {p.micOn ? <MicIcon className="ico xs" /> : <MicOffIcon className="ico xs muted" />}
            </span>
          </button>
        )
      })}

      {hidden > 0 && onShowAll && (
        <button className="strip-more" onClick={onShowAll} title="Open the full list">
          <b>+{hidden}</b>
          <span>video off to keep the class smooth</span>
        </button>
      )}
    </div>
  )
}
