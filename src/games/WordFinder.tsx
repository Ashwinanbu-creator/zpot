import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Mascot } from '../components/Mascot'
import { CloseIcon } from '../components/Icons'
import { persisted, useStore } from '../lib/workspaceStore'
import { LEVELS, makePuzzle, type Puzzle } from './wordFinderLevels'
import './wordfinder.css'

/** Your progress, on this computer only. */
const progress = persisted<{ level: number; best: number }>('bell3.wordfinder', { level: 0, best: 0 }, (v): v is { level: number; best: number } => !!v && typeof v === 'object')

type Phase = 'play' | 'won' | 'lost' | 'finished'
const COLORS = ['#f97316', '#22c55e', '#8b5cf6', '#3b82f6', '#ec4899', '#eab308', '#14b8a6', '#ef4444', '#06b6d4', '#a855f7', '#84cc16', '#f43f5e']

const key = (r: number, c: number) => `${r},${c}`

/** The straight line from a to b, if it is horizontal, vertical or diagonal. */
function lineCells(a: [number, number], b: [number, number]): [number, number][] {
  const dr = b[0] - a[0]
  const dc = b[1] - a[1]
  if (dr !== 0 && dc !== 0 && Math.abs(dr) !== Math.abs(dc)) {
    // Snap to the nearest of the eight directions.
    const ang = Math.atan2(dr, dc)
    const step = Math.round(ang / (Math.PI / 4))
    const sr = Math.round(Math.sin((step * Math.PI) / 4))
    const sc = Math.round(Math.cos((step * Math.PI) / 4))
    const len = Math.max(Math.abs(dr), Math.abs(dc))
    return Array.from({ length: len + 1 }, (_, i) => [a[0] + sr * i, a[1] + sc * i] as [number, number])
  }
  const len = Math.max(Math.abs(dr), Math.abs(dc))
  const sr = Math.sign(dr)
  const sc = Math.sign(dc)
  return Array.from({ length: len + 1 }, (_, i) => [a[0] + sr * i, a[1] + sc * i] as [number, number])
}

export function WordFinder({ onClose, context = 'dashboard' }: { onClose: () => void; context?: 'dashboard' | 'waiting' }) {
  const saved = useStore(progress)
  const [level, setLevel] = useState(() => Math.min(saved.level, LEVELS.length - 1))
  const [puzzle, setPuzzle] = useState<Puzzle>(() => makePuzzle(LEVELS[Math.min(saved.level, LEVELS.length - 1)]))
  const [foundAt, setFoundAt] = useState<Record<string, [number, number][]>>({})
  const found = Object.keys(foundAt)
  const [phase, setPhase] = useState<Phase>('play')
  const [left, setLeft] = useState(LEVELS[level].seconds)
  const [drag, setDrag] = useState<{ from: [number, number]; to: [number, number] } | null>(null)
  const [flash, setFlash] = useState('')
  const gridRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ from: [number, number]; to: [number, number] } | null>(null)
  const setDragBoth = (d: { from: [number, number]; to: [number, number] } | null) => {
    dragRef.current = d
    setDrag(d)
  }
  const L = LEVELS[level]

  const start = useCallback((n: number) => {
    setLevel(n)
    setPuzzle(makePuzzle(LEVELS[n])) // reshuffled every time
    setFoundAt({})
    setLeft(LEVELS[n].seconds)
    setPhase('play')
  }, [])

  // Timer.
  useEffect(() => {
    if (phase !== 'play') return
    const id = window.setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000)
    return () => window.clearInterval(id)
  }, [phase, level, puzzle])
  useEffect(() => {
    if (phase === 'play' && left === 0) setPhase('lost')
  }, [left, phase])

  // Esc closes.
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const colorOf = useMemo(() => new Map(puzzle.placed.map((p, i) => [p.word, COLORS[i % COLORS.length]])), [puzzle])
  const foundCells = useMemo(() => {
    const m = new Map<string, string>()
    for (const [w, cells] of Object.entries(foundAt)) for (const [r, c] of cells) m.set(key(r, c), colorOf.get(w)!)
    return m
  }, [foundAt, colorOf])
  const dragCells = useMemo(() => new Set(drag ? lineCells(drag.from, drag.to).map(([r, c]) => key(r, c)) : []), [drag])

  const cellAt = (x: number, y: number): [number, number] | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null
    const cell = el?.closest('[data-rc]') as HTMLElement | null
    if (!cell || !gridRef.current?.contains(cell)) return null
    const [r, c] = cell.dataset.rc!.split(',').map(Number)
    return [r, c]
  }

  function release(e?: React.PointerEvent) {
    const d = dragRef.current
    if (!d) return
    const end = e ? cellAt(e.clientX, e.clientY) : null
    const to = end ?? d.to
    const cells = lineCells(d.from, to).filter(([r, c]) => r >= 0 && c >= 0 && r < L.size && c < L.size)
    setDragBoth(null)
    if (cells.length < 2) return
    // Any straight line that spells a word counts, even if the filler made a second copy.
    const letters = cells.map(([r, c]) => puzzle.grid[r][c]).join('')
    const back = [...letters].reverse().join('')
    const hit = puzzle.placed.find((p) => !found.includes(p.word) && (p.word === letters || p.word === back))
    if (!hit) return
    const next = [...found, hit.word]
    setFoundAt((f) => ({ ...f, [hit.word]: cells }))
    setFlash(`Found ${hit.word}!`)
    window.setTimeout(() => setFlash(''), 1100)
    if (next.length === puzzle.placed.length) {
      setPhase(level === LEVELS.length - 1 ? 'finished' : 'won')
      progress.set((p) => ({ level: level === LEVELS.length - 1 ? 0 : Math.max(p.level, level + 1), best: Math.max(p.best, level + 1) }))
    }
  }

  const mm = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
  const mood = phase === 'won' || phase === 'finished' ? 'happy' : phase === 'lost' ? 'sad' : 'normal'

  return (
    <div className="wf-back" role="dialog" aria-label="Word Finder">
      <div className="wf">
        <header className="wf-head">
          <div>
            <small>{context === 'waiting' ? 'While you wait for the host' : 'Word Finder'}</small>
            <h2>
              Level {level + 1} <span>· {L.title}</span>
            </h2>
          </div>
          <div className="wf-stats">
            <span className={`wf-time${left <= 20 && phase === 'play' ? ' low' : ''}`}>{mm}</span>
            <span>
              {found.length}/{puzzle.placed.length}
            </span>
            <button className="wf-x" onClick={onClose} aria-label="Close the game">
              <CloseIcon className="ico" />
            </button>
          </div>
        </header>

        <div className="wf-body">
          <div
            ref={gridRef}
            className="wf-grid"
            style={{ gridTemplateColumns: `repeat(${L.size}, 1fr)` }}
            onPointerDown={(e) => {
              if (phase !== 'play') return
              const rc = cellAt(e.clientX, e.clientY)
              if (!rc) return
              try {
                ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
              } catch {
                /* capture is a nicety */
              }
              setDragBoth({ from: rc, to: rc })
            }}
            onPointerMove={(e) => {
              const d = dragRef.current
              if (!d) return
              const rc = cellAt(e.clientX, e.clientY)
              if (rc) setDragBoth({ ...d, to: rc })
            }}
            onPointerUp={release}
            onPointerCancel={() => setDragBoth(null)}
          >
            {puzzle.grid.map((row, r) =>
              row.map((ch, c) => {
                const k = key(r, c)
                const fc = foundCells.get(k)
                return (
                  <span key={k} data-rc={k} className={`wf-cell${dragCells.has(k) ? ' sel' : ''}${fc ? ' found' : ''}`} style={fc ? { background: fc } : undefined}>
                    {ch}
                  </span>
                )
              }),
            )}
          </div>

          <aside className="wf-side">
            <p className="wf-how">Drag across a word — across, down or slanting{L.dirs.length > 4 ? ', forwards or backwards' : ''}.</p>
            <ul className="wf-words">
              {puzzle.placed
                .map((p) => p.word)
                .sort()
                .map((w) => (
                  <li key={w} className={found.includes(w) ? 'done' : ''} style={found.includes(w) ? { color: colorOf.get(w) } : undefined}>
                    {w}
                  </li>
                ))}
            </ul>
            <div className="wf-levels" aria-label="Levels">
              {LEVELS.map((_, i) => (
                <i key={i} className={i < level ? 'past' : i === level ? 'now' : ''} />
              ))}
            </div>
          </aside>
        </div>

        {flash && <div className="wf-flash">{flash}</div>}

        {phase !== 'play' && (
          <div className="wf-result">
            <Mascot className={`wf-mascot ${mood}`} mood={mood} />
            {phase === 'won' && (
              <>
                <h3>You won level {level + 1}!</h3>
                <p>All {puzzle.placed.length} words found with {mm} to spare.</p>
                <div className="wf-actions">
                  <button className="s-btn" onClick={onClose}>
                    Stop here
                  </button>
                  <button className="s-btn primary" onClick={() => start(level + 1)}>
                    Next level →
                  </button>
                </div>
              </>
            )}
            {phase === 'lost' && (
              <>
                <h3>Time's up</h3>
                <p>
                  You found {found.length} of {puzzle.placed.length}. The letters move every try — have another go.
                </p>
                <div className="wf-actions">
                  <button className="s-btn" onClick={onClose}>
                    Close
                  </button>
                  <button className="s-btn primary" onClick={() => start(level)}>
                    Try again
                  </button>
                </div>
              </>
            )}
            {phase === 'finished' && (
              <>
                <h3>You completed all 10 levels!</h3>
                <p>Every word, every level. Play again and the grids are shuffled all over.</p>
                <div className="wf-actions">
                  <button className="s-btn" onClick={() => start(0)}>
                    Play again
                  </button>
                  <button className="s-btn primary" onClick={onClose}>
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
