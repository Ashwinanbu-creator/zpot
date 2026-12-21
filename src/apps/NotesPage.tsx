import { useEffect, useMemo, useRef, useState } from 'react'
import './apps.css'
import { addNote, notesStore, removeNote, updateNote, useStore, type Note } from '../lib/workspaceStore'
import { CheckIcon, CloseIcon, NotesIcon, PlusIcon, SearchIcon, TrashIcon, VideoIcon } from '../components/Icons'

/** Not in the shared icon set; same grid and stroke. */
const PinIcon = ({ className, filled }: { className?: string; filled?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    className={className}
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M9 3.5h6l-1 6 3.5 3.5v1.5h-11V13L10 9.5z" />
    <path d="M12 14.5v6" />
  </svg>
)

export function relativeTime(ts: number, now = Date.now()): string {
  const s = Math.round((now - ts) / 1000)
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d === 1) return 'yesterday'
  if (d < 7) return `${d} days ago`
  const date = new Date(ts)
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric',
  })
}

const snippet = (body: string) => body.replace(/\s+/g, ' ').trim().slice(0, 140)

const isBlank = (n: Note) => !n.title.trim() && !n.body.trim()

export function NotesPage() {
  const notes = useStore(notesStore)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [, tick] = useState(0)
  const titleRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)

  // Keep "2 min ago" honest.
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 30_000)
    return () => window.clearInterval(t)
  }, [])

  const sorted = useMemo(
    () => [...notes].sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : b.updatedAt - a.updatedAt)),
    [notes],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sorted
    return sorted.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        (n.meeting?.name.toLowerCase().includes(q) ?? false),
    )
  }, [sorted, query])

  const selected = notes.find((n) => n.id === selectedId) ?? sorted[0] ?? null

  const select = (id: string) => {
    if (selected && selected.id !== id && isBlank(selected)) removeNote(selected.id)
    setSelectedId(id)
    setConfirmDelete(false)
  }

  const create = () => {
    if (selected && isBlank(selected)) {
      titleRef.current?.focus()
      return
    }
    const n = addNote()
    setSelectedId(n.id)
    setConfirmDelete(false)
    setQuery('')
    requestAnimationFrame(() => titleRef.current?.focus())
  }

  const doDelete = () => {
    if (!selected) return
    const idx = sorted.findIndex((n) => n.id === selected.id)
    const next = sorted[idx + 1] ?? sorted[idx - 1] ?? null
    removeNote(selected.id)
    setSelectedId(next?.id ?? null)
    setConfirmDelete(false)
  }

  return (
    <div className="s-page a-notes">
      <div className="s-head">
        <div>
          <h1>Notes</h1>
          <p>
            {notes.length === 0
              ? 'Jot things down. Notes stay on this computer.'
              : `${notes.length} note${notes.length === 1 ? '' : 's'}${
                  notes.some((n) => n.pinned) ? ` · ${notes.filter((n) => n.pinned).length} pinned` : ''
                }`}
          </p>
        </div>
        <div className="s-head-actions">
          <button type="button" className="s-btn primary" onClick={create}>
            <PlusIcon className="ico" />
            New note
          </button>
        </div>
      </div>

      {notes.length === 0 ? (
        <div className="s-card a-notes-empty">
          <div className="s-empty">
            <NotesIcon className="ico" />
            <strong>No notes yet</strong>
            <span>Notes you take here, or during a meeting, show up in this list.</span>
            <button type="button" className="s-btn primary" style={{ marginTop: 10 }} onClick={create}>
              <PlusIcon className="ico" />
              Write your first note
            </button>
          </div>
        </div>
      ) : (
        <div className="a-notes-wrap">
          <aside className="s-card a-notes-side" aria-label="Notes list">
            <div className="a-search">
              <SearchIcon className="ico" />
              <input
                className="s-input"
                type="search"
                placeholder="Search notes"
                aria-label="Search notes"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {filtered.length === 0 ? (
              <div className="s-empty">
                <SearchIcon className="ico" />
                <span>No notes match “{query.trim()}”.</span>
              </div>
            ) : (
              <ul className="a-note-list">
                {filtered.map((n) => {
                  const snip = snippet(n.body)
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        className={`a-note-item${selected?.id === n.id ? ' on' : ''}`}
                        aria-current={selected?.id === n.id ? 'true' : undefined}
                        onClick={() => select(n.id)}
                      >
                        <span className="a-note-item-top">
                          {n.pinned && <PinIcon className="a-pin" filled />}
                          <strong>{n.title.trim() || 'Untitled'}</strong>
                          <small>{relativeTime(n.updatedAt)}</small>
                        </span>
                        <span className={`a-note-snippet${snip ? '' : ' empty'}`}>{snip || 'No content'}</span>
                        {n.meeting && (
                          <span className="s-badge violet">
                            <VideoIcon className="ico" />
                            {n.meeting.name}
                          </span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </aside>

          {selected ? (
            <section className="s-card a-editor" aria-label="Note editor">
              <div className="a-editor-bar">
                <div className="grow">
                  {selected.meeting ? (
                    <span className="s-badge violet" title={`Meeting code ${selected.meeting.code}`}>
                      <VideoIcon className="ico" />
                      From {selected.meeting.name}
                    </span>
                  ) : null}
                  <span>Edited {relativeTime(selected.updatedAt)}</span>
                </div>
                {confirmDelete ? (
                  <span className="a-confirm">
                    Delete this note?
                    <button type="button" className="s-btn sm danger" onClick={doDelete}>
                      <CheckIcon className="ico" />
                      Delete
                    </button>
                    <button
                      type="button"
                      className="s-icon-btn"
                      title="Cancel"
                      aria-label="Cancel delete"
                      onClick={() => setConfirmDelete(false)}
                    >
                      <CloseIcon className="ico" />
                    </button>
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`s-icon-btn${selected.pinned ? ' on' : ''}`}
                      title={selected.pinned ? 'Unpin' : 'Pin to top'}
                      aria-label={selected.pinned ? 'Unpin note' : 'Pin note'}
                      aria-pressed={selected.pinned}
                      onClick={() => updateNote(selected.id, { pinned: !selected.pinned })}
                    >
                      <PinIcon className="ico" filled={selected.pinned} />
                    </button>
                    <button
                      type="button"
                      className="s-icon-btn del"
                      title="Delete note"
                      aria-label="Delete note"
                      onClick={() => setConfirmDelete(true)}
                    >
                      <TrashIcon className="ico" />
                    </button>
                  </>
                )}
              </div>
              <input
                ref={titleRef}
                className="a-editor-title"
                placeholder="Untitled"
                aria-label="Note title"
                value={selected.title}
                onChange={(e) => updateNote(selected.id, { title: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    bodyRef.current?.focus()
                  }
                }}
              />
              <textarea
                ref={bodyRef}
                className="a-editor-body"
                placeholder="Start writing…"
                aria-label="Note text"
                value={selected.body}
                onChange={(e) => updateNote(selected.id, { body: e.target.value })}
              />
            </section>
          ) : (
            <div className="s-card a-notes-empty">
              <div className="s-empty">
                <NotesIcon className="ico" />
                <strong>No note selected</strong>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
