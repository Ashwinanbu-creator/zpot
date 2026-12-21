import type { Reaction } from '../types'

/**
 * Reactions floating up the side panel.
 *
 * Deliberately rendered here and not over the workspace: Zpot publishes the
 * class by capturing the workspace rectangle, so anything drawn inside it is
 * encoded and sent. Reactions already reach everyone over the data channel and
 * each client draws its own — putting them in the captured rect would send a
 * second, baked-in copy to every participant.
 */
/**
 * Spread reactions across the panel instead of stacking them on one spot.
 * Derived from the id so a reaction keeps its lane for its whole life.
 */
function laneOf(id: string) {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  return 16 + (hash % 84)
}

export function ReactionLayer({ reactions }: { reactions: Reaction[] }) {
  if (reactions.length === 0) return null
  return (
    <div className="reaction-layer" aria-live="polite">
      {reactions.map((r) => (
        <div key={r.id} className="reaction-float" style={{ right: `${laneOf(r.id)}px` }}>
          <span className="reaction-emoji">{r.emoji}</span>
          <span className="reaction-from">{r.from}</span>
        </div>
      ))}
    </div>
  )
}
