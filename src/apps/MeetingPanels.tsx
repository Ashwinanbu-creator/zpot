/**
 * Notes and tasks inside a live meeting's side panel.
 *
 * These render in the dark meeting UI, so they use the meeting-screen tokens
 * (--panel, --raise, --line…) under the a-mp- prefix, never the shell's --s-*.
 */
import { useMemo, useState } from 'react'
import './apps.css'
import {
  addNote,
  addTask,
  notesStore,
  removeTask,
  tasksStore,
  updateNote,
  updateTask,
  useStore,
  type Task,
} from '../lib/workspaceStore'
import { CheckIcon, ChevronRightIcon, PlusIcon, TrashIcon } from '../components/Icons'

type MeetingRef = { code: string; name: string }

const todayLabel = () => new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function ago(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/* ------------------------------------------------------------------ */

export function MeetingNotesPanel({ meeting }: { meeting: MeetingRef }) {
  const notes = useStore(notesStore)
  const title = `${meeting.name} — ${todayLabel()}`

  // Today's note for this meeting, if one exists. Remember its id so a rename
  // in the Notes page doesn't make us start a second one.
  const [noteId, setNoteId] = useState<string | null>(
    () => notesStore.get().find((n) => n.meeting?.code === meeting.code && n.title === title)?.id ?? null,
  )
  const active = noteId ? notes.find((n) => n.id === noteId) ?? null : null

  const onToday = !active || active.title === title
  const others = useMemo(
    () =>
      notes
        .filter((n) => n.meeting?.code === meeting.code && n.id !== active?.id)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [notes, meeting.code, active?.id],
  )

  const onChange = (body: string) => {
    if (active) {
      updateNote(active.id, { body })
    } else {
      // Created lazily on the first keystroke so opening the panel leaves no empty notes behind.
      const n = addNote({ title, body, meeting: { code: meeting.code, name: meeting.name } })
      setNoteId(n.id)
    }
  }

  return (
    <div className="a-mp">
      <div className="a-mp-head">
        <strong title={active?.title ?? title}>{active?.title || title}</strong>
        <span className={`a-mp-status${active ? ' ok' : ''}`}>{active ? 'Saved to Notes' : 'Autosaves'}</span>
      </div>
      <textarea
        className="a-mp-textarea"
        aria-label="Meeting notes"
        placeholder="Type notes for this meeting. They save to your Notes automatically."
        value={active?.body ?? ''}
        onChange={(e) => onChange(e.target.value)}
      />
      {(others.length > 0 || !onToday) && (
        <>
          <div className="a-mp-label">Earlier notes for this room</div>
          <div className="a-mp-others">
            {others.map((n) => (
              <button
                key={n.id}
                type="button"
                className="a-mp-other"
                onClick={() => setNoteId(n.id)}
                title="Open this note here"
              >
                <strong>{n.title.trim() || 'Untitled'}</strong>
                <small>
                  {ago(n.updatedAt)}
                  {n.body.trim() ? ` · ${n.body.replace(/\s+/g, ' ').trim().slice(0, 60)}` : ''}
                </small>
              </button>
            ))}
            {!onToday && !others.some((n) => n.title === title) && (
              <button
                type="button"
                className="a-mp-other"
                onClick={() =>
                  setNoteId(notesStore.get().find((n) => n.meeting?.code === meeting.code && n.title === title)?.id ?? null)
                }
              >
                <strong>Back to today’s note</strong>
                <small>{title}</small>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */

function MpTaskRow({ task, showMeeting }: { task: Task; showMeeting?: boolean }) {
  return (
    <li className={`a-mp-task${task.done ? ' done' : ''}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={task.done}
        className={`a-mp-check${task.done ? ' on' : ''}`}
        aria-label={task.done ? `Mark "${task.title}" as not done` : `Mark "${task.title}" as done`}
        title={task.done ? 'Mark as not done' : 'Mark as done'}
        onClick={() => updateTask(task.id, { done: !task.done })}
      >
        <CheckIcon className="ico" />
      </button>
      <div className="a-mp-task-text">
        <span>{task.title}</span>
        {showMeeting && task.meeting && <small>From {task.meeting.name}</small>}
        {showMeeting && !task.meeting && task.due && <small>Due {task.due}</small>}
      </div>
      <button
        type="button"
        className="a-mp-del"
        title="Delete task"
        aria-label={`Delete "${task.title}"`}
        onClick={() => removeTask(task.id)}
      >
        <TrashIcon className="ico" />
      </button>
    </li>
  )
}

export function MeetingTasksPanel({ meeting }: { meeting: MeetingRef }) {
  const tasks = useStore(tasksStore)
  const [text, setText] = useState('')
  const [showAll, setShowAll] = useState(false)

  const mine = useMemo(
    () =>
      tasks
        .filter((t) => t.meeting?.code === meeting.code)
        .sort((a, b) => (a.done !== b.done ? (a.done ? 1 : -1) : b.createdAt - a.createdAt)),
    [tasks, meeting.code],
  )
  const otherOpen = useMemo(() => tasks.filter((t) => !t.done && t.meeting?.code !== meeting.code), [tasks, meeting.code])

  const submit = () => {
    const title = text.trim()
    if (!title) return
    addTask(title, { meeting: { code: meeting.code, name: meeting.name } })
    setText('')
  }

  const openCount = mine.filter((t) => !t.done).length

  return (
    <div className="a-mp">
      <form
        className="a-mp-add"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <input
          className="a-mp-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add an action item"
          aria-label="New task for this meeting"
        />
        <button type="submit" className="a-mp-btn" title="Add task" aria-label="Add task" disabled={!text.trim()}>
          <PlusIcon className="ico" />
        </button>
      </form>

      <div className="a-mp-scroll">
        <div className="a-mp-label">
          This meeting{mine.length ? ` · ${openCount} open` : ''}
        </div>
        {mine.length === 0 ? (
          <div className="a-mp-empty">No action items yet. Anything you add here also shows in Tasks.</div>
        ) : (
          <ul className="a-mp-list">
            {mine.map((t) => (
              <MpTaskRow key={t.id} task={t} />
            ))}
          </ul>
        )}

        <button
          type="button"
          className={`a-mp-toggle${showAll ? ' open' : ''}`}
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
        >
          <ChevronRightIcon className="ico" />
          All open tasks · {otherOpen.length}
        </button>
        {showAll &&
          (otherOpen.length === 0 ? (
            <div className="a-mp-empty">No other open tasks.</div>
          ) : (
            <ul className="a-mp-list">
              {otherOpen.map((t) => (
                <MpTaskRow key={t.id} task={t} showMeeting />
              ))}
            </ul>
          ))}
      </div>
    </div>
  )
}
