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
 * Not a cosmetic limit. Every live tile is a decoded video stream on the
 * viewer's machine, and the host's is also compositing and encoding the
 * workspace. The rest get an avatar, which costs nothing, and LiveKit's adaptive
 * streaming stops pulling video for them at all.
 */
const MAX_LIVE_TILES = 9

/**
 * How many tiles are put in the DOM at all.
 *
 * Distinct from the limit above, and the one that matters at scale. A class of a
 * thousand would otherwise mean a thousand buttons in a scroller, rebuilt every
 * time the participant list is refreshed — several times a second. Nobody can
 * read past the first dozen in a horizontal strip anyway; the People tab is
 * where a big class is actually browsed, and it has a search box.
 */
const MAX_TILES = 12

/**
 * The filmstrip along the bottom bar: who is here, speakers ringed, raised
 * hands flagged.
 *
 * Horizontal rather than a grid so a big class never steals height from the
 * workspace — the workspace is the point of the meeting.
 */
export function ParticipantStrip({ people, cameraTracks, onSelect, onShowAll }: Props) {
  const others = useMemo(() => people.filter((p) => p.role !== 'host'), [people])

  /**
   * Who is worth a tile: whoever is talking, then whoever talked most recently,
   * then the rest alphabetically. In a big class the people who have actually
   * taken part stay on screen instead of whoever's name starts with A.
   */
  const ranked = useMemo(() => {
    return [...others].sort((a, b) => {
      if (a.speaking !== b.speaking) return a.speaking ? -1 : 1
      if (a.lastSpokeAt !== b.lastSpokeAt) return b.lastSpokeAt - a.lastSpokeAt
      return a.name.localeCompare(b.name)
    })
  }, [others])

  const shown = useMemo(() => ranked.slice(0, MAX_TILES), [ranked])
  const liveIds = useMemo(
    () => new Set(ranked.slice(0, MAX_LIVE_TILES).map((p) => p.identity)),
    [ranked],
  )

  const hidden = Math.max(0, others.length - shown.length)


  return (
    <div className="strip">
      <div className="strip-head">
        <b>{people.length}</b>
        in the class
      </div>

      {others.length === 0 && <p className="strip-empty">Nobody else has joined yet.</p>}

      {shown.map((p) => {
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
          <span>more in the class — open People to find anyone</span>
        </button>
      )}
    </div>
  )
}
