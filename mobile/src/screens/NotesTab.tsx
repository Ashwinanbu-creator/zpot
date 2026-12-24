import { useEffect, useRef, useState } from 'react'

import { addNote, notesStore, removeNote, updateNote, useStore, type Note } from '../../../src/lib/workspaceStore'

import { onBack } from '../native'
import { Empty } from '../ui'
import { IconBack, IconNotes, IconPin, IconPlus, IconTrash } from '../icons'

function when(ts: number) {
  const d = new Date(ts)
  const sameDay = d.toDateString() === new Date().toDateString()
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function NotesTab() {
  const notes = useStore(notesStore)
  const [openId, setOpenId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const open = notes.find((n) => n.id === openId) ?? null

  const q = query.trim().toLowerCase()
  const shown = notes
    .filter((n) => !q || n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)

  if (open) return <NoteEditor note={open} onClose={() => setOpenId(null)} />

  return (
    <div className="zm-scroll">
      <header className="zm-top"><h1>Notes</h1></header>
      {notes.length > 3 && (
        <input className="zm-search" type="search" placeholder="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {shown.length === 0 ? (
        <Empty icon={<IconNotes size={28} />} title={q ? 'No matches' : 'No notes yet'}
          body={q ? 'Try another word.' : 'Tap + to jot something down.'} />
      ) : (
        <div className="zm-notes">
          {shown.map((n) => (
            <button key={n.id} className="zm-note" onClick={() => setOpenId(n.id)}>
              {n.pinned && <span className="zm-note-pin"><IconPin size={14} /></span>}
              <strong>{n.title || 'Untitled'}</strong>
              <p>{n.body.slice(0, 140) || 'No text'}</p>
              <span>{when(n.updatedAt)}{n.meeting ? ' · ' + n.meeting.name : ''}</span>
            </button>
          ))}
        </div>
      )}
      <button className="zm-fab" aria-label="New note" onClick={() => setOpenId(addNote().id)}><IconPlus size={26} /></button>
    </div>
  )
}

function NoteEditor({ note, onClose }: { note: Note; onClose: () => void }) {
  const [title, setTitle] = useState(note.title)
  const [body, setBody] = useState(note.body)
  const closeRef = useRef<() => void>(() => undefined)

  // Empty notes are not worth keeping: leaving one deletes it.
  closeRef.current = () => {
    if (!title.trim() && !body.trim()) removeNote(note.id)
    else updateNote(note.id, { title, body })
    onClose()
  }
  useEffect(() => onBack(() => closeRef.current()), [])
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (title !== note.title || body !== note.body) updateNote(note.id, { title, body })
    }, 500)
    return () => window.clearTimeout(t)
  }, [title, body, note.id, note.title, note.body])

  return (
    <div className="zm-editor">
      <header className="zm-editor-bar">
        <button className="zm-icon-btn" aria-label="Back" onClick={() => closeRef.current()}><IconBack /></button>
        <span className="grow" />
        <button className={`zm-icon-btn ${note.pinned ? 'on' : ''}`} aria-label={note.pinned ? 'Unpin' : 'Pin'}
          onClick={() => updateNote(note.id, { pinned: !note.pinned })}><IconPin /></button>
        <button className="zm-icon-btn danger" aria-label="Delete note" onClick={() => { removeNote(note.id); onClose() }}><IconTrash /></button>
      </header>
      <input className="zm-editor-title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea className="zm-editor-body" placeholder="Start writing…" value={body} autoFocus={!note.body}
        onChange={(e) => setBody(e.target.value)} />
    </div>
  )
}
