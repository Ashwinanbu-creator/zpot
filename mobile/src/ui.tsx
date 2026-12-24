import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Track } from 'livekit-client'

import { onBack } from './native'
import { IconClose } from './icons'

/** Same colour per name as the desktop app, so people look the same everywhere. */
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

export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const hue = hueFor(name)
  return (
    <span className="zm-avatar" style={{
      width: size, height: size, fontSize: Math.round(size * 0.38),
      background: `linear-gradient(150deg, hsl(${hue} 48% 42%), hsl(${hue} 52% 30%))`,
    }}>{initials(name)}</span>
  )
}

/**
 * A bottom sheet. Slides up, closes on the backdrop, the X, a downward drag of
 * the handle, or Android's back button.
 */
export function Sheet({ title, onClose, children, tall, actions }: {
  title: string
  onClose: () => void
  children: ReactNode
  tall?: boolean
  actions?: ReactNode
}) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => onBack(() => close.current()), [])
  const [drag, setDrag] = useState(0)
  const start = useRef<number | null>(null)

  return (
    <div className="zm-sheet-back" onClick={onClose}>
      <div className={tall ? 'zm-sheet tall' : 'zm-sheet'} role="dialog" aria-modal="true" aria-label={title}
        style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
        onClick={(e) => e.stopPropagation()}>
        <div className="zm-sheet-grip"
          onTouchStart={(e) => { start.current = e.touches[0].clientY }}
          onTouchMove={(e) => { if (start.current !== null) setDrag(Math.max(0, e.touches[0].clientY - start.current)) }}
          onTouchEnd={() => { if (drag > 90) onClose(); setDrag(0); start.current = null }}>
          <span />
        </div>
        <header className="zm-sheet-head">
          <h2>{title}</h2>
          {actions}
          <button className="zm-icon-btn" onClick={onClose} aria-label="Close"><IconClose /></button>
        </header>
        <div className="zm-sheet-body">{children}</div>
      </div>
    </div>
  )
}

/** A LiveKit track in a <video>, or initials when there is no picture. */
export function Video({ track, name, mirror, fit = 'cover', label, muted: micMuted, speaking }: {
  track: Track | null | undefined
  name: string
  mirror?: boolean
  fit?: 'cover' | 'contain'
  label?: boolean
  muted?: boolean
  speaking?: boolean
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !track) return
    track.attach(el)
    return () => { track.detach(el) }
  }, [track])
  return (
    <div className={`zm-video${speaking ? ' speaking' : ''}`}>
      {track ? (
        <video ref={ref} autoPlay playsInline muted
          style={{ objectFit: fit, transform: mirror ? 'scaleX(-1)' : undefined }} />
      ) : (
        <div className="zm-video-empty"><Avatar name={name} size={72} /></div>
      )}
      {label && (
        <span className="zm-video-name">
          {micMuted && <span className="zm-dot-muted" aria-label="Muted" />}
          {name}
        </span>
      )}
    </div>
  )
}

/** A short message at the bottom of the screen that goes away by itself. */
export function useToast(): [ReactNode, (text: string) => void] {
  const [text, setText] = useState('')
  const timer = useRef<number>()
  const show = (t: string) => {
    setText(t)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setText(''), 2400)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return [text ? <div className="zm-toast" role="status">{text}</div> : null, show]
}

export function Empty({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="zm-empty">
      <span className="zm-empty-icon">{icon}</span>
      <strong>{title}</strong>
      <p>{body}</p>
    </div>
  )
}
