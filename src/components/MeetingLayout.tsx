import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { PersonView } from '../types'
import { CheckIcon, LayoutIcon, PinIcon } from './Icons'

/**
 * How the people in a meeting are arranged.
 *
 * grid      everyone, equal boxes, every row centred
 * speaker   whoever is talking large, everyone else small underneath
 * spotlight only whoever is talking, filling the screen
 * pin       the person you pinned large, everyone else small underneath
 * pair      two people you chose, side by side
 */
export type MeetingLayout = 'grid' | 'speaker' | 'spotlight' | 'pin' | 'pair'

export const LAYOUTS: { id: MeetingLayout; label: string; hint: string }[] = [
  { id: 'grid', label: 'Grid', hint: 'Everyone in equal boxes' },
  { id: 'speaker', label: 'Speaker', hint: 'Whoever talks is large, others small' },
  { id: 'spotlight', label: 'Speaker only', hint: 'Only whoever talks, full screen' },
  { id: 'pin', label: 'Pin', hint: 'Keep one person large' },
  { id: 'pair', label: 'Two people', hint: 'Watch two people side by side' },
]

const KEY = 'zpot.meetingLayout'
export function useMeetingLayout() {
  const [layout, setLayoutState] = useState<MeetingLayout>(() => {
    const v = localStorage.getItem(KEY)
    return LAYOUTS.some((l) => l.id === v) ? (v as MeetingLayout) : 'grid'
  })
  const setLayout = (l: MeetingLayout) => {
    setLayoutState(l)
    localStorage.setItem(KEY, l)
  }
  const [pinned, setPinned] = useState<string | null>(null)
  const [pair, setPair] = useState<string[]>([])
  return { layout, setLayout, pinned, setPinned, pair, setPair }
}

/**
 * The person the "speaker" layouts show: whoever is talking now, else whoever
 * talked last — so the big tile does not flick back the moment they pause.
 * Prefers someone other than you; you only take the stage when alone.
 */
export function useFocusSpeaker(people: PersonView[], activeId: string | undefined) {
  const last = useRef<string | null>(null)
  const active = people.find((p) => p.identity === activeId)
  if (active && !active.isLocal) last.current = active.identity
  const held = people.find((p) => p.identity === last.current)
  return held ?? people.find((p) => !p.isLocal) ?? people[0] ?? null
}

/** Largest box size that fits `n` boxes of a fixed aspect into the container. */
export function useFit(n: number, aspect = 16 / 10, gap = 12) {
  const ref = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const W = el.clientWidth
      const H = el.clientHeight
      let best = { w: 0, h: 0 }
      for (let cols = 1; cols <= Math.max(1, n); cols++) {
        const rows = Math.ceil(n / cols)
        let w = (W - gap * (cols - 1)) / cols
        let h = w / aspect
        if (h * rows + gap * (rows - 1) > H) {
          h = (H - gap * (rows - 1)) / rows
          w = h * aspect
        }
        if (w > best.w) best = { w: Math.floor(w), h: Math.floor(h) }
      }
      setBox(best)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [n, aspect, gap])
  return { ref, box }
}

/** Equal boxes, sized to fill the space, every row (the last one too) centred. */
export function FitGrid({ count, children, className = '' }: { count: number; children: (style: { width: number; height: number }) => ReactNode; className?: string }) {
  const { ref, box } = useFit(count)
  return (
    <div ref={ref} className={`call-fit ${className}`}>
      {box.w > 0 && children({ width: box.w, height: box.h })}
    </div>
  )
}

/** The Layout button and its menu, for the meeting's top bar. */
export function LayoutMenu({
  layout,
  onLayout,
  people,
  pinned,
  onPin,
  pair,
  onPair,
}: {
  layout: MeetingLayout
  onLayout: (l: MeetingLayout) => void
  people: PersonView[]
  pinned: string | null
  onPin: (id: string | null) => void
  pair: string[]
  onPair: (ids: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', off)
    return () => window.removeEventListener('pointerdown', off)
  }, [open])
  const current = LAYOUTS.find((l) => l.id === layout)
  return (
    <div className="call-layout-anchor" ref={wrap}>
      <button className={`call-chip call-layout-btn${open ? ' on' : ''}`} onClick={() => setOpen((v) => !v)} aria-label="Layout" aria-expanded={open}>
        <LayoutIcon className="ico" />
        {current?.label ?? 'Layout'}
      </button>
      {open && (
        <div className="call-layout-pop" role="menu">
          <strong className="call-layout-title">Layout</strong>
          <div className="call-layout-options">
            {LAYOUTS.map((l) => (
              <button key={l.id} role="menuitemradio" aria-checked={layout === l.id} className={`call-layout-opt${layout === l.id ? ' on' : ''}`} onClick={() => onLayout(l.id)} title={l.hint}>
                <LayoutPicture id={l.id} />
                <span>{l.label}</span>
              </button>
            ))}
          </div>
          {layout === 'pin' && (
            <div className="call-layout-people">
              <small>Pin someone</small>
              {people.map((p) => (
                <button key={p.identity} className={pinned === p.identity ? 'on' : ''} onClick={() => onPin(pinned === p.identity ? null : p.identity)}>
                  <PinIcon className="ico xs" />
                  <span>{p.isLocal ? `${p.name} (you)` : p.name}</span>
                  {pinned === p.identity && <CheckIcon className="ico xs" />}
                </button>
              ))}
            </div>
          )}
          {layout === 'pair' && (
            <div className="call-layout-people">
              <small>Choose two people</small>
              {people.map((p) => {
                const on = pair.includes(p.identity)
                return (
                  <button
                    key={p.identity}
                    className={on ? 'on' : ''}
                    onClick={() => onPair(on ? pair.filter((x) => x !== p.identity) : [...pair, p.identity].slice(-2))}
                  >
                    <span className={`call-layout-check${on ? ' on' : ''}`}>{on && <CheckIcon className="ico xs" />}</span>
                    <span>{p.isLocal ? `${p.name} (you)` : p.name}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** A small drawing of each layout, so the choice reads at a glance. */
function LayoutPicture({ id }: { id: MeetingLayout }) {
  const r = (x: number, y: number, w: number, h: number, hi = false) => <rect x={x} y={y} width={w} height={h} rx={1.6} className={hi ? 'hi' : ''} />
  return (
    <svg viewBox="0 0 40 26" className="call-layout-pic" aria-hidden>
      {id === 'grid' && [r(2, 2, 17, 10), r(21, 2, 17, 10), r(2, 14, 17, 10), r(21, 14, 17, 10)]}
      {id === 'speaker' && [r(6, 2, 28, 15, true), r(6, 19, 8, 5), r(16, 19, 8, 5), r(26, 19, 8, 5)]}
      {id === 'spotlight' && [r(2, 2, 36, 22, true)]}
      {id === 'pin' && [r(6, 2, 28, 15, true), r(6, 19, 8, 5), r(16, 19, 8, 5), r(26, 19, 8, 5)]}
      {id === 'pair' && [r(2, 6, 17, 14, true), r(21, 6, 17, 14, true)]}
      {id === 'pin' && <path d="M30 4.5v3.2M28.4 7.7h3.2" className="pin" />}
    </svg>
  )
}
