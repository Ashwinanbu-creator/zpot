import { useEffect, useRef } from 'react'
import type { Track } from 'livekit-client'

/** Stable, readable colour per person — same name always gets the same tile. */
export function hueFor(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return [210, 260, 330, 20, 160, 45, 190, 290][hash % 8]
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

export function Avatar({ name, small }: { name: string; small?: boolean }) {
  const hue = hueFor(name)
  return (
    <div
      className={small ? 'avatar sm' : 'avatar'}
      style={{
        background: `linear-gradient(150deg, hsl(${hue} 42% 32%), hsl(${hue} 46% 22%))`,
        color: `hsl(${hue} 70% 86%)`,
      }}
    >
      {initials(name)}
    </div>
  )
}

type Props = {
  track?: Track | null
  stream?: MediaStream | null
  name: string
  mirror?: boolean
  muted?: boolean
  className?: string
}

/**
 * Attaches a LiveKit track (or a plain MediaStream) to a <video>, falling back
 * to an initials tile when there is no video — a black rectangle tells you
 * nothing about who is there.
 */
export function VideoTile({ track, stream, name, mirror, muted = true, className }: Props) {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    if (track) {
      track.attach(el)
      return () => {
        track.detach(el)
      }
    }
    if (stream) {
      el.srcObject = stream
      el.play().catch(() => undefined)
      return () => {
        el.srcObject = null
      }
    }
    el.srcObject = null
    return undefined
  }, [track, stream])

  const hasVideo = Boolean(track || stream)

  return (
    <div className={`tile ${className ?? ''}`}>
      <video
        ref={ref}
        autoPlay
        playsInline
        muted={muted}
        style={{
          display: hasVideo ? 'block' : 'none',
          transform: mirror ? 'scaleX(-1)' : undefined,
        }}
      />
      {!hasVideo && <Avatar name={name} />}
    </div>
  )
}
