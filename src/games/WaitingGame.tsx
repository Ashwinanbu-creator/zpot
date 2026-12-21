import { lazy, Suspense, useEffect, useState } from 'react'
import { WordFinderIcon } from '../components/Icons'
import './wordfinder.css'

const WordFinder = lazy(() => import('./WordFinder').then((m) => ({ default: m.WordFinder })))

/**
 * "Play while you wait": shown to guests until the host arrives. The moment
 * the host joins, the game closes by itself and the meeting is in front.
 */
export function WaitingGame({ waiting, floating = false }: { waiting: boolean; floating?: boolean }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!waiting) setOpen(false)
  }, [waiting])
  if (!waiting) return null
  return (
    <>
      <button className={`wf-wait-btn${floating ? ' wf-wait-float' : ''}`} onClick={() => setOpen(true)} title="Play Word Finder while you wait">
        <span className="wf-wait-ico" aria-hidden>
          <WordFinderIcon className="ico" />
        </span>
        <span className="wf-wait-text">
          <strong>Word Finder</strong>
          <small>Play while you wait</small>
        </span>
        <span className="wf-wait-go" aria-hidden>Play</span>
      </button>
      {open && (
        <Suspense fallback={null}>
          <WordFinder context="waiting" onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  )
}
