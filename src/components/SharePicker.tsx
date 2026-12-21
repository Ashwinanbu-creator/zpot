import { useCallback, useEffect, useRef, useState } from 'react'
import type { ShareSource } from '../types'
import { CloseIcon, ScreenShareIcon } from './Icons'

/**
 * Share a whole screen or any app's window — Zpot 3.
 *
 * The desktop build lists sources itself (with thumbnails) and tells the main
 * process which one the next getDisplayMedia should resolve to; a browser
 * shows its own picker, so there `pick()` goes straight to getDisplayMedia.
 *
 * Returns the stream, or null if the person backed out.
 */
export function useSharePicker() {
  const [open, setOpen] = useState(false)
  const resolveRef = useRef<((s: MediaStream | null) => void) | null>(null)

  const capture = useCallback(async (audio: boolean): Promise<MediaStream | null> => {
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio,
      })
    } catch (err) {
      const name = err instanceof DOMException ? err.name : ''
      if (name !== 'NotAllowedError' && name !== 'AbortError') console.error('[bell] screen share failed:', err)
      return null
    }
  }, [])

  const pick = useCallback((): Promise<MediaStream | null> => {
    if (!window.bell.shareSources) return capture(true)
    return new Promise((resolve) => {
      resolveRef.current = resolve
      setOpen(true)
    })
  }, [capture])

  const finish = useCallback(
    async (source: ShareSource | null, audio: boolean) => {
      setOpen(false)
      const resolve = resolveRef.current
      resolveRef.current = null
      if (!resolve) return
      if (!source) return resolve(null)
      await window.bell.chooseShareSource?.(source.id, audio)
      resolve(await capture(audio && source.kind === 'screen'))
    },
    [capture],
  )

  const element = open ? <SharePickerDialog onDone={finish} /> : null
  return { pick, element }
}

function SharePickerDialog({ onDone }: { onDone: (source: ShareSource | null, audio: boolean) => void }) {
  const [sources, setSources] = useState<ShareSource[] | null>(null)
  const [tab, setTab] = useState<'screen' | 'window'>('screen')
  const [selected, setSelected] = useState<string>('')
  const [audio, setAudio] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    window.bell
      .shareSources?.()
      .then((list) => {
        if (!alive) return
        setSources(list)
        const firstScreen = list.find((s) => s.kind === 'screen')
        if (firstScreen) setSelected(firstScreen.id)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onDone(null, false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDone])

  const shown = (sources ?? []).filter((s) => s.kind === tab)
  const chosen = sources?.find((s) => s.id === selected) ?? null

  return (
    <div className="sp-back" role="dialog" aria-label="Choose what to share" onMouseDown={() => onDone(null, false)}>
      <div className="sp-card" onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <strong>
            <ScreenShareIcon className="ico" /> Share your screen
          </strong>
          <button className="sp-x" onClick={() => onDone(null, false)} aria-label="Cancel">
            <CloseIcon className="ico" />
          </button>
        </header>
        <div className="sp-tabs">
          <button className={tab === 'screen' ? 'on' : ''} onClick={() => setTab('screen')}>
            Entire screen
          </button>
          <button className={tab === 'window' ? 'on' : ''} onClick={() => setTab('window')}>
            Window
          </button>
        </div>
        <div className="sp-grid">
          {failed ? (
            <p className="sp-msg">
              Zpot could not list your screens. On a Mac, switch on Screen Recording for Zpot in System Settings ›
              Privacy &amp; Security, then restart Zpot.
            </p>
          ) : sources === null ? (
            <p className="sp-msg">Looking for screens and windows…</p>
          ) : shown.length === 0 ? (
            <p className="sp-msg">
              {tab === 'window'
                ? 'No other windows are open — or Screen Recording permission is off.'
                : 'No screens found. Check Screen Recording permission.'}
            </p>
          ) : (
            shown.map((s) => (
              <button
                key={s.id}
                className={`sp-item${selected === s.id ? ' on' : ''}`}
                onClick={() => setSelected(s.id)}
                onDoubleClick={() => onDone(s, audio)}
              >
                <span className="sp-thumb">{s.thumbnail ? <img src={s.thumbnail} alt="" /> : null}</span>
                <span className="sp-name">
                  {s.icon && <img src={s.icon} alt="" />}
                  {s.name}
                </span>
              </button>
            ))
          )}
        </div>
        <footer>
          {window.bell.platform === 'win32' && tab === 'screen' ? (
            <label className="sp-audio">
              <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
              Share computer sound
            </label>
          ) : (
            <span className="sp-note">Everyone in the meeting will see what you pick.</span>
          )}
          <div className="sp-actions">
            <button className="btn" onClick={() => onDone(null, false)}>
              Cancel
            </button>
            <button className="btn accent" disabled={!chosen} onClick={() => onDone(chosen, audio)}>
              Share
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
