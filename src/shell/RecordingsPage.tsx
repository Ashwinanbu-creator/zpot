import { useCallback, useEffect, useMemo, useState } from 'react'
import { MAX_CLIP_MINUTES } from '../lib/preRecorder'
import { ClockIcon, CloseIcon, FolderIcon, PlayIcon, SearchIcon, TrashIcon } from '../components/Icons'
import { isBrowser } from '../lib/platform'
import type { RecordingFile } from '../types'

/**
 * Zpot 3 — recordings, inside the app.
 *
 * Lists the recordings folder (classes and clips) and plays them in place,
 * with their caption file when one was saved alongside. Deleting moves the
 * file to the Trash, so nothing is lost by a slip.
 */
export function RecordingsPage({ folder, onChangeFolder }: { folder: string; onChangeFolder: () => void }) {
  const [items, setItems] = useState<RecordingFile[] | null>(null)
  const [where, setWhere] = useState(folder)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<'class' | 'clip'>('class')
  const [playing, setPlaying] = useState<RecordingFile | null>(null)

  const load = useCallback(() => {
    if (!window.bell.recording.list) return setItems([])
    window.bell.recording
      .list()
      .then((res) => {
        setItems(res.items)
        setWhere(res.folder)
      })
      .catch(() => setItems([]))
  }, [])

  useEffect(() => {
    load()
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load, folder])

  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (r) =>
          (kind === 'clip' ? r.clip : !r.clip) &&
          r.name.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    [items, kind, query],
  )
  const total = (items ?? []).reduce((n, r) => n + r.bytes, 0)
  const counts = {
    class: (items ?? []).filter((r) => !r.clip).length,
    clip: (items ?? []).filter((r) => r.clip).length,
  }

  async function trash(r: RecordingFile) {
    if (!window.confirm(`Move “${r.name}” to the Trash?`)) return
    await window.bell.recording.trash?.(r.path)
    if (playing?.path === r.path) setPlaying(null)
    load()
  }

  return (
    <div className="s-page">
      <div className="s-head">
        <div>
          <h1>Recordings</h1>
          <p>
            {items ? `${items.length} ${items.length === 1 ? 'file' : 'files'} · ${formatBytes(total)}` : 'Loading…'}
            {where && <> · {where}</>}
          </p>
        </div>
        {!isBrowser && (
          <div className="s-head-actions">
            <button className="s-btn" onClick={() => window.bell.recording.reveal(where)}>
              <FolderIcon className="ico" /> Open folder
            </button>
            <button className="s-btn" onClick={onChangeFolder}>
              Change folder
            </button>
          </div>
        )}
      </div>

      {isBrowser ? (
        <section className="s-card">
          <div className="s-empty">
            <FolderIcon className="ico" />
            <strong>Recordings are saved by your browser</strong>
            <span>The web version saves each recording where you choose. Use the desktop app to browse them here.</span>
          </div>
        </section>
      ) : (
        <>
          <div className="s-rec-tabs" role="tablist">
            <button role="tab" aria-selected={kind === 'class'} className={kind === 'class' ? 'on' : ''} onClick={() => setKind('class')}>
              <span className="s-rec-tab-ico rec"><span /></span>
              <span className="s-rec-tab-text">
                <strong>Recorded <em>{counts.class}</em></strong>
                <small>Full meetings and classes you recorded</small>
              </span>
            </button>
            <button role="tab" aria-selected={kind === 'clip'} className={kind === 'clip' ? 'on' : ''} onClick={() => setKind('clip')}>
              <span className="s-rec-tab-ico pre"><ClockIcon className="ico" /></span>
              <span className="s-rec-tab-text">
                <strong>Pre-recorder <em>{counts.clip}</em></strong>
                <small>Moments saved after they happened</small>
              </span>
            </button>
          </div>

          {kind === 'clip' && (
            <div className="s-rec-explain">
              <ClockIcon className="ico" />
              <span>
                With the precorder on in a meeting or class, Zpot quietly keeps the last {MAX_CLIP_MINUTES} minutes. Press <kbd>F8</kbd> to save the last minute, or <kbd>⌘2</kbd>–<kbd>⌘{MAX_CLIP_MINUTES}</kbd> for
                the last 2–{MAX_CLIP_MINUTES} minutes (also in the Clip menu). Each clip lands here.
              </span>
            </div>
          )}

          <div className="s-row">
            <div className="s-row grow" style={{ position: 'relative' }}>
              <SearchIcon className="ico" />
              <input
                className="s-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={kind === 'clip' ? 'Search pre-recorded clips' : 'Search recordings'}
                aria-label="Search recordings"
              />
            </div>
          </div>

          {items && shown.length === 0 ? (
            <section className="s-card">
              <div className="s-empty">
                <PlayIcon className="ico" />
                <strong>
                  {query.trim()
                    ? 'Nothing matches'
                    : kind === 'clip'
                      ? 'No pre-recorded clips yet'
                      : 'No recordings yet'}
                </strong>
                <span>
                  {kind === 'clip'
                    ? `In a class, press F8 or ⌘2–⌘${MAX_CLIP_MINUTES} to save the last few minutes.`
                    : 'Press Record in a meeting or class and the full session appears here.'}
                </span>
              </div>
            </section>
          ) : (
            <div className="s-rec-grid">
              {shown.map((r) => (
                <article key={r.path} className="s-rec">
                  <button className="s-rec-thumb" onClick={() => setPlaying(r)} aria-label={`Play ${r.name}`}>
                    <video src={`${r.url}#t=1`} preload="metadata" muted />
                    <span className="s-rec-play">
                      <PlayIcon className="ico" />
                    </span>
                    {(() => {
                      const k = r.kind ?? (r.clip ? 'clip' : 'class')
                      return (
                        <span className={`s-badge s-rec-tag ${k === 'clip' ? 'violet' : k === 'meeting' ? 'blue' : 'green'}`}>
                          {k === 'clip' ? 'Clip' : k === 'meeting' ? 'Meeting' : 'Class'}
                        </span>
                      )
                    })()}
                  </button>
                  <div className="s-rec-meta">
                    <strong title={r.name}>{prettyName(r.name)}</strong>
                    <small>
                      {new Date(r.modifiedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} ·{' '}
                      {formatBytes(r.bytes)}
                      {r.vttUrl && ' · captions'}
                    </small>
                  </div>
                  <div className="s-rec-actions">
                    <button className="s-icon-btn" onClick={() => window.bell.recording.reveal(r.path)} title="Show in Finder">
                      <FolderIcon className="ico" />
                    </button>
                    <button className="s-icon-btn" onClick={() => void trash(r)} title="Move to Trash">
                      <TrashIcon className="ico" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {playing && (
        <div className="s-modal-back" onMouseDown={() => setPlaying(null)}>
          <div className="s-player" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={playing.name}>
            <div className="s-card-head">
              <h3>{prettyName(playing.name)}</h3>
              <button className="s-icon-btn" onClick={() => setPlaying(null)} aria-label="Close">
                <CloseIcon className="ico" />
              </button>
            </div>
            <video src={playing.url} controls autoPlay>
              {playing.vttUrl && <track kind="subtitles" src={playing.vttUrl} default label="Captions" />}
            </video>
          </div>
        </div>
      )}
    </div>
  )
}

function prettyName(name: string) {
  return name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ')
}

function formatBytes(n: number) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
