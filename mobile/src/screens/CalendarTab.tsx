import { useState } from 'react'

import type { JoinIntent } from '../../../src/types'
import {
  MODE_LABEL,
  addEvent,
  eventsStore,
  removeEvent,
  updateEvent,
  useStore,
  ymd,
  type CalendarEvent,
  type MeetingMode,
} from '../../../src/lib/workspaceStore'

import { Empty, Sheet } from '../ui'
import { IconBack, IconCalendar, IconPlus, IconTrash } from '../icons'

function startOfWeek(d: Date) {
  const s = new Date(d)
  s.setHours(0, 0, 0, 0)
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7)) // Monday first
  return s
}

function endTime(start: string, minutes: number) {
  const [h, m] = start.split(':').map(Number)
  const t = h * 60 + m + minutes
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

export function CalendarTab({ onJoin }: { onJoin: (intent: JoinIntent) => void }) {
  const events = useStore(eventsStore)
  const [selected, setSelected] = useState(ymd())
  const [week, setWeek] = useState(() => startOfWeek(new Date()))
  const [editing, setEditing] = useState<CalendarEvent | 'new' | null>(null)
  const today = ymd()

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(week)
    d.setDate(d.getDate() + i)
    return d
  })
  const dayEvents = events
    .filter((e) => e.date === selected)
    .sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a.start.localeCompare(b.start))
  const busy = new Set(events.map((e) => e.date))
  const shift = (n: number) => {
    const w = new Date(week)
    w.setDate(w.getDate() + 7 * n)
    setWeek(w)
  }

  return (
    <div className="zm-scroll">
      <header className="zm-top">
        <h1>{week.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h1>
        <div className="zm-top-actions">
          <button className="zm-icon-btn" aria-label="Previous week" onClick={() => shift(-1)}><IconBack /></button>
          <button className="zm-btn small" onClick={() => { setWeek(startOfWeek(new Date())); setSelected(today) }}>Today</button>
          <button className="zm-icon-btn flip" aria-label="Next week" onClick={() => shift(1)}><IconBack /></button>
        </div>
      </header>

      <div className="zm-week">
        {days.map((d) => {
          const key = ymd(d)
          return (
            <button key={key} className={`${key === selected ? 'on' : ''} ${key === today ? 'today' : ''}`} onClick={() => setSelected(key)}>
              <span>{d.toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
              <strong>{d.getDate()}</strong>
              <i className={busy.has(key) ? 'dot' : ''} />
            </button>
          )
        })}
      </div>

      <h2 className="zm-day-title">
        {selected === today ? 'Today' : new Date(selected + 'T00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
      </h2>

      {dayEvents.length === 0 ? (
        <Empty icon={<IconCalendar size={28} />} title="Free day" body="Tap + to schedule a meeting." />
      ) : (
        <ul className="zm-list cards">
          {dayEvents.map((e) => (
            <li key={e.id} className={`zm-row event ${e.mode}`}>
              <span className="zm-when">
                <strong>{e.allDay ? 'All day' : e.start}</strong>
                {!e.allDay && <span>{endTime(e.start, e.duration)}</span>}
              </span>
              <button className="zm-row-main as-btn" onClick={() => e.source !== 'google' && setEditing(e)}>
                <strong>{e.title || MODE_LABEL[e.mode]}</strong>
                <span>{e.source === 'google' ? 'Google Calendar' : MODE_LABEL[e.mode]}{e.notes ? ' · ' + e.notes.slice(0, 40) : ''}</span>
              </button>
              {e.source !== 'google' && e.date === today && (
                <button className="zm-btn small primary"
                  onClick={() => onJoin({ kind: 'host', mode: 'meeting', className: e.title || 'Meeting', code: e.roomCode || undefined })}>
                  Start
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <button className="zm-fab" aria-label="New event" onClick={() => setEditing('new')}><IconPlus size={26} /></button>
      {editing && <EventSheet event={editing === 'new' ? null : editing} date={selected} onClose={() => setEditing(null)} />}
    </div>
  )
}

function EventSheet({ event, date, onClose }: { event: CalendarEvent | null; date: string; onClose: () => void }) {
  const nextHour = `${String((new Date().getHours() + 1) % 24).padStart(2, '0')}:00`
  const [title, setTitle] = useState(event?.title ?? '')
  const [day, setDay] = useState(event?.date ?? date)
  const [start, setStart] = useState(event?.start ?? nextHour)
  const [duration, setDuration] = useState(event?.duration ?? 30)
  const [mode, setMode] = useState<MeetingMode>(event?.mode ?? 'meeting')
  const [notes, setNotes] = useState(event?.notes ?? '')

  return (
    <Sheet title={event ? 'Edit event' : 'New event'} onClose={onClose}
      actions={event && <button className="zm-icon-btn danger" aria-label="Delete event" onClick={() => { removeEvent(event.id); onClose() }}><IconTrash /></button>}>
      <form className="zm-form" onSubmit={(e) => {
        e.preventDefault()
        const data = { title: title.trim() || MODE_LABEL[mode], date: day, start, duration, mode, notes }
        if (event) updateEvent(event.id, data)
        else addEvent({ ...data, roomCode: '' })
        onClose()
      }}>
        <label className="zm-field">
          <span>Title</span>
          <input value={title} maxLength={80} placeholder="Team sync" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="zm-field-row">
          <label className="zm-field">
            <span>Date</span>
            <input type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <label className="zm-field">
            <span>Time</span>
            <input type="time" required value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
        </div>
        <div className="zm-field">
          <span>Length</span>
          <div className="zm-seg">
            {[15, 30, 45, 60, 90].map((m) => (
              <button type="button" key={m} className={duration === m ? 'on' : ''} onClick={() => setDuration(m)}>
                {m < 60 ? `${m}m` : `${m / 60}h`.replace('1.5h', '1½h')}
              </button>
            ))}
          </div>
        </div>
        <div className="zm-field">
          <span>Type</span>
          <div className="zm-seg">
            {(['meeting', 'class', 'watch'] as MeetingMode[]).map((m) => (
              <button type="button" key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{MODE_LABEL[m]}</button>
            ))}
          </div>
        </div>
        <label className="zm-field">
          <span>Notes</span>
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <button className="zm-btn primary block">{event ? 'Save' : 'Add to calendar'}</button>
      </form>
    </Sheet>
  )
}
