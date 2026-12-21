import { useEffect, useRef, useState } from 'react'

import type { FilmCueWire } from '../lib/protocol'
import { maskProfanity } from '../lib/profanity'
import { baseLang, prepare, translateLine, translationSupported } from '../lib/translate'

/**
 * Film subtitles shown on the film's own clock, in the reader's language.
 *
 * Lines arrive ahead of time (see filmReader.ts), so translation is done
 * before a line is due — nearest first — and the line appears exactly when it
 * is spoken instead of a translation-delay later.
 */
export function useFilmSubtitles(
  cues: FilmCueWire[],
  now: () => number | null,
  target: string,
): string {
  const wanted = baseLang(target)
  const [, tick] = useState(0)
  const done = useRef(new Map<string, string>())
  const busy = useRef(false)
  const cuesRef = useRef(cues)
  cuesRef.current = cues
  const nowRef = useRef(now)
  nowRef.current = now

  // A new language: forget the old translations and warm the model.
  useEffect(() => {
    done.current = new Map()
    if (!wanted || !translationSupported()) return
    const from = cuesRef.current.find((c) => baseLang(c.lang) !== wanted)?.lang || (wanted === 'en' ? 'ta' : 'en')
    void prepare(from, wanted)
  }, [wanted])

  useEffect(() => {
    let alive = true
    const id = window.setInterval(() => {
      tick((n) => (n + 1) % 1_000_000)
      if (!wanted || busy.current || !translationSupported()) return
      const t = nowRef.current() ?? 0
      // The next line that is still to come (or on screen) and not yet done.
      const next = cuesRef.current.find(
        (c) => c.end > t - 0.5 && c.start < t + 120 && !done.current.has(c.id) && baseLang(c.lang) !== wanted,
      )
      if (!next) return
      busy.current = true
      void translateLine(next.text, next.lang || 'en', wanted)
        .then((text) => {
          if (alive) done.current.set(next.id, text)
        })
        .finally(() => {
          busy.current = false
        })
    }, 100)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [wanted])

  const t = now()
  if (t === null) return ''
  let current: FilmCueWire | null = null
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]
    if (c.start > t) break
    const next = cues[i + 1]
    // Linger a little after the voice stops, but never over the next line.
    const until = Math.min(Math.max(c.end + 0.7, c.start + 1.6), next ? next.start : Infinity)
    if (t < until) current = c
  }
  if (!current) return ''
  const text = wanted && baseLang(current.lang) !== wanted ? done.current.get(current.id) ?? current.text : current.text
  return maskProfanity(text)
}
