import { useCallback, useRef, useState } from 'react'
import type { Track } from 'livekit-client'

import { VideoTile } from './VideoTile'

type Props = {
  /** Who is speaking, or null when nobody is. */
  name: string | null
  track: Track | null
  /**
   * Whether this viewer may resize the tile.
   *
   * Host screens only. A participant resizing their own copy would be adjusting
   * something nobody else sees, and the grab areas would sit over the workspace
   * they are trying to read.
   */
  resizable?: boolean
}

/** Below this the name label no longer fits; above it the tile eats the lesson. */
const MIN_W = 140
const MIN_H = 90
/** Kept clear of the window edges so the tile can always be grabbed again. */
const EDGE_GAP = 8
/** Survives a relaunch: a host who sized this once should not do it every class. */
const STORE_KEY = 'bell.speakerTile'

type Size = { width: number; height: number; right: number; top: number }

const DEFAULT: Size = { width: 220, height: 124, right: 16, top: 16 }

function load(): Size {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return DEFAULT
    const parsed = JSON.parse(raw) as Partial<Size>
    return {
      width: Number(parsed.width) || DEFAULT.width,
      height: Number(parsed.height) || DEFAULT.height,
      right: Number(parsed.right) || DEFAULT.right,
      top: Number(parsed.top) || DEFAULT.top,
    }
  } catch {
    // Private browsing, or storage switched off. A default tile is fine.
    return DEFAULT
  }
}

/**
 * Which edge is being dragged. The letters are the compass points CSS uses for
 * its resize cursors, so the handle name picks its own cursor.
 */
type Grip = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const GRIPS: Grip[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

/**
 * The tile showing whoever is speaking, over the host's workspace.
 *
 * ## Why this resizes by its edges rather than with CSS `resize`
 *
 * It used to carry `resize: both`, which costs one line and gives the browser's
 * own grip. Two things were wrong with it. The grip exists only in the
 * bottom-right corner, so there was nothing to pull on the other three sides and
 * no cursor change to tell anyone it could be done at all; and the grip is drawn
 * exactly where this tile's own rounded corner clips it, so it was both hard to
 * see and hard to hit. Dragging any edge, with the pointer turning into a resize
 * arrow as it crosses one, is what people already expect from every other window
 * on their screen.
 *
 * ## The anchoring, which is the only subtle part
 *
 * The tile is positioned from the **top-right** of the workspace, because that
 * is the corner it should stay in as the window changes size. But a person
 * dragging the right edge expects the *left* edge to stay still, and dragging
 * the top edge expects the *bottom* to stay still — so those two directions have
 * to move the anchor by exactly as much as they change the size, or the tile
 * slides away from under the pointer. `n` and `e` therefore adjust `top` and
 * `right`; `s` and `w` only change the size.
 *
 * Width and height are written as explicit pixels, which deliberately overrides
 * the 16/9 aspect ratio the tile starts with — that is what allows a tall tile
 * for someone holding a phone upright.
 */
export function SpeakerTile({ name, track, resizable }: Props) {
  const [size, setSize] = useState<Size>(load)
  const ref = useRef<HTMLDivElement | null>(null)

  const onGrab = useCallback(
    (grip: Grip) => (event: React.PointerEvent<HTMLDivElement>) => {
      // Left button only, and never let the drag reach the workspace beneath.
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()

      const handle = event.currentTarget
      // Pointer capture keeps the drag alive when the pointer outruns the
      // handle, which it always does — without it a quick pull stops the moment
      // the cursor leaves an 8px strip.
      handle.setPointerCapture(event.pointerId)

      const start = { x: event.clientX, y: event.clientY, ...size }
      /**
       * Never smaller than the minimum, however small the window is.
       *
       * These are a share of the window so the tile cannot swallow the lesson,
       * but on a very narrow window 70% is less than the floor — and since the
       * floor is applied first and the ceiling second, the ceiling won and the
       * tile collapsed to nothing. Found by running the drag in a pane that
       * reported almost no viewport at all.
       */
      const maxW = Math.max(MIN_W, Math.round(window.innerWidth * 0.7))
      const maxH = Math.max(MIN_H, Math.round(window.innerHeight * 0.7))

      const move = (e: PointerEvent) => {
        const dx = e.clientX - start.x
        const dy = e.clientY - start.y
        let { width, height, right, top } = start

        if (grip.includes('w')) width = start.width - dx
        if (grip.includes('e')) width = start.width + dx
        if (grip.includes('n')) height = start.height - dy
        if (grip.includes('s')) height = start.height + dy

        width = Math.min(maxW, Math.max(MIN_W, width))
        height = Math.min(maxH, Math.max(MIN_H, height))

        /**
         * Stop at the window edge instead of sliding along it.
         *
         * The tile is anchored top-right, so growing from the `n` or `e` side
         * pushes that anchor outward — and the anchor cannot leave the window.
         * Clamping the anchor alone is not enough: the size had already grown,
         * so the *opposite* edge moved to make up the difference, and pulling
         * the right edge outward visibly dragged the left edge leftwards.
         * Capping the size by how much room the anchor actually has means the
         * far edge stays exactly where it is and the drag simply stops, which
         * is what every window on the machine does.
         */
        if (grip.includes('e')) {
          width = Math.max(MIN_W, Math.min(width, start.width + start.right - EDGE_GAP))
        }
        if (grip.includes('n')) {
          height = Math.max(MIN_H, Math.min(height, start.height + start.top - EDGE_GAP))
        }

        // Hold the opposite edge still, using the size actually applied rather
        // than the raw pointer delta.
        if (grip.includes('e')) right = start.right - (width - start.width)
        if (grip.includes('n')) top = start.top - (height - start.height)

        right = Math.max(EDGE_GAP, right)
        top = Math.max(EDGE_GAP, top)

        setSize({ width, height, right, top })
      }

      const done = () => {
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', done)
        handle.removeEventListener('pointercancel', done)
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify(sizeRef.current))
        } catch {
          /* storage off; the size still holds for this class */
        }
      }

      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', done)
      handle.addEventListener('pointercancel', done)
    },
    [size],
  )

  // `done` runs after the last `setSize`, so it cannot read `size` from the
  // closure it was created in. This mirror is what gets written to storage.
  const sizeRef = useRef(size)
  sizeRef.current = size

  return (
    <div
      ref={ref}
      className={`float speaker-tile${name ? ' speaking' : ' gone'}${resizable ? ' resizable' : ''}`}
      style={
        resizable
          ? { width: size.width, height: size.height, right: size.right, top: size.top }
          : undefined
      }
    >
      {name && (
        <>
          <VideoTile track={track} name={name} />
          <span className="label accent">{name}</span>
        </>
      )}

      {/* Drawn last so they sit above the video, and only for the host. They
          are invisible: the only thing they do is change the cursor and accept
          a drag, which is exactly how a window edge behaves. */}
      {resizable &&
        name &&
        GRIPS.map((grip) => (
          <div
            key={grip}
            className={`tile-grip ${grip}`}
            onPointerDown={onGrab(grip)}
            role="separator"
            aria-label={`Resize the speaker tile from its ${grip} edge`}
          />
        ))}
    </div>
  )
}
