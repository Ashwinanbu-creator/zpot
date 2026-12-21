import { useEffect, useMemo, useState, type ComponentType } from 'react'
import './apps.css'
import {
  addEvent,
  eventsStore,
  MODE_LABEL,
  prettyCode,
  removeEvent,
  roomsStore,
  upcomingEvents,
  updateEvent,
  useStore,
  ymd,
  type CalendarEvent,
  type MeetingMode,
} from '../lib/workspaceStore'
import {
  CalendarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClassIcon,
  CloseIcon,
  FilmIcon,
  PlusIcon,
  TrashIcon,
  VideoIcon,
  GoogleCalIcon,
  RefreshIcon,
} from '../components/Icons'
import { prefsStore } from '../lib/reminders'
import { syncGoogle, useAllEvents, useGoogleSettings } from '../lib/googleCalendar'

const MODES: MeetingMode[] = ['meeting', 'class', 'watch']
const MODE_ICON: Record<MeetingMode, ComponentType<{ className?: string }>> = {
  meeting: VideoIcon,
  class: ClassIcon,
  watch: FilmIcon,
}
const DURATIONS = [15, 30, 45, 60, 90, 120]
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

type Draft = Omit<CalendarEvent, 'id' | 'createdAt'>
type ModalState = { kind: 'new'; draft: Draft } | { kind: 'edit'; id: string; draft: Draft } | null

/** Parse YYYY-MM-DD as a local date. */
function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function fmtTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date()
  d.setHours(h || 0, m || 0, 0, 0)
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function endTime(start: string, minutes: number): string {
  const [h, m] = start.split(':').map(Number)
  const total = (h || 0) * 60 + (m || 0) + minutes
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(Math.floor(total / 60) % 24)}:${p(total % 60)}`
}

function fmtDuration(min: number): string {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} h ${m} min` : `${h} h`
}

function dayHeading(date: string, today: string): string {
  const d = parseYmd(date)
  const t = parseYmd(today)
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  return d.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric',
  })
}

/** Next round half hour from now, for new events on today. */
function defaultStart(date: string): string {
  if (date !== ymd()) return '10:00'
  const now = new Date()
  const mins = Math.min(23 * 60 + 30, Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(Math.floor(mins / 60))}:${p(mins % 60)}`
}

const blankDraft = (date: string): Draft => ({
  title: '',
  date,
  start: defaultStart(date),
  duration: prefsStore.get().duration,
  mode: prefsStore.get().type,
  roomCode: '',
  notes: '',
})

export function CalendarPage({
  onStart,
  onOpenSettings,
}: {
  onStart: (event: CalendarEvent) => void
  onOpenSettings?: () => void
}) {
  const events = useAllEvents()
  const g = useGoogleSettings()
  const [syncing, setSyncing] = useState(false)
  const today = ymd()
  const [cursor, setCursor] = useState(() => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  const [modal, setModal] = useState<ModalState>(null)

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>()
    for (const e of events) {
      const list = map.get(e.date)
      if (list) list.push(e)
      else map.set(e.date, [e])
    }
    for (const list of map.values()) list.sort((a, b) => a.start.localeCompare(b.start))
    return map
  }, [events])

  const cells = useMemo(() => {
    const y = cursor.getFullYear()
    const m = cursor.getMonth()
    const offset = (new Date(y, m, 1).getDay() + 6) % 7 // Monday first
    const daysInMonth = new Date(y, m + 1, 0).getDate()
    const total = Math.ceil((offset + daysInMonth) / 7) * 7
    return Array.from({ length: total }, (_, i) => {
      const d = new Date(y, m, 1 - offset + i)
      return { date: ymd(d), day: d.getDate(), inMonth: d.getMonth() === m, weekend: i % 7 >= 5 }
    })
  }, [cursor])

  const upcoming = useMemo(() => {
    const nowHm = (() => {
      const n = new Date()
      return `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`
    })()
    // Hide today's events that have already finished.
    return upcomingEvents(events)
      .filter((e) => e.date !== today || endTime(e.start, e.duration) > nowHm || endTime(e.start, e.duration) < e.start)
      .slice(0, 10)
  }, [events, today])

  const monthLabel = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  const shift = (n: number) => setCursor((c) => new Date(c.getFullYear(), c.getMonth() + n, 1))
  const goToday = () => {
    const d = new Date()
    setCursor(new Date(d.getFullYear(), d.getMonth(), 1))
  }

  const openNew = (date: string) => setModal({ kind: 'new', draft: blankDraft(date) })
  const openEdit = (e: CalendarEvent) => {
    if (e.source === 'google') {
      if (e.link) window.open(e.link, '_blank', 'noopener')
      return
    }
    const { id, createdAt, ...draft } = e
    void createdAt
    setModal({ kind: 'edit', id, draft })
  }

  const thisMonthCount = events.filter((e) => {
    const d = parseYmd(e.date)
    return d.getFullYear() === cursor.getFullYear() && d.getMonth() === cursor.getMonth()
  }).length

  return (
    <div className="s-page a-cal">
      <div className="s-head">
        <div>
          <h1>Calendar</h1>
          <p>
            {upcoming.length
              ? `${upcomingEvents(events).length} upcoming · ${thisMonthCount} in ${cursor.toLocaleDateString(undefined, { month: 'long' })}`
              : 'Schedule meetings, classes and watch parties.'}
          </p>
        </div>
        <div className="s-head-actions">
          {g.connected ? (
            <button
              type="button"
              className="s-btn"
              disabled={syncing}
              title={g.error || (g.lastSync ? `Google Calendar · synced ${new Date(g.lastSync).toLocaleTimeString()}` : 'Google Calendar')}
              onClick={() => {
                setSyncing(true)
                void syncGoogle()
                  .catch(() => undefined)
                  .finally(() => setSyncing(false))
              }}
            >
              <RefreshIcon className="ico" /> {syncing ? 'Syncing…' : g.error ? 'Google: retry' : 'Google synced'}
            </button>
          ) : (
            <button type="button" className="s-btn" onClick={onOpenSettings}>
              <GoogleCalIcon className="ico" /> Connect Google Calendar
            </button>
          )}
          <button type="button" className="s-btn primary" onClick={() => openNew(today)}>
            <PlusIcon className="ico" />
            Schedule
          </button>
        </div>
      </div>

      <div className="a-cal-wrap">
        <section className="s-card a-cal-card" aria-label="Month view">
          <div className="a-cal-nav">
            <h2>{monthLabel}</h2>
            <button type="button" className="s-icon-btn" title="Previous month" aria-label="Previous month" onClick={() => shift(-1)}>
              <ChevronLeftIcon className="ico" />
            </button>
            <button type="button" className="s-icon-btn" title="Next month" aria-label="Next month" onClick={() => shift(1)}>
              <ChevronRightIcon className="ico" />
            </button>
            <button type="button" className="s-btn sm" onClick={goToday}>
              Today
            </button>
            <span className="spacer" />
            <div className="a-cal-legend" aria-hidden="true">
              {MODES.map((m) => (
                <span key={m}>
                  <i className={`a-mode-dot ${m}`} />
                  {MODE_LABEL[m]}
                </span>
              ))}
            </div>
          </div>

          <div className="a-cal-grid" role="grid">
            {DOW.map((d) => (
              <div key={d} className="a-cal-dow" role="columnheader">
                {d}
              </div>
            ))}
            {cells.map((c) => {
              const list = byDate.get(c.date) ?? []
              const label = parseYmd(c.date).toLocaleDateString(undefined, {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })
              return (
                <div
                  key={c.date}
                  role="gridcell"
                  tabIndex={0}
                  aria-label={`${label}${list.length ? `, ${list.length} event${list.length === 1 ? '' : 's'}` : ''}. Press Enter to schedule.`}
                  className={`a-cal-day${c.inMonth ? '' : ' out'}${c.date === today ? ' today' : ''}${c.weekend ? ' weekend' : ''}`}
                  onClick={() => openNew(c.date)}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      openNew(c.date)
                    }
                  }}
                >
                  <span className="a-cal-num">{c.day}</span>
                  {list.slice(0, 3).map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      className={`a-chip ${ev.mode}${ev.source === 'google' ? ' google' : ''}`}
                      title={`${ev.title || 'Untitled'} · ${fmtTime(ev.start)} · ${MODE_LABEL[ev.mode]}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        openEdit(ev)
                      }}
                    >
                      <time>{ev.start}</time>
                      <span>{ev.title || 'Untitled'}</span>
                    </button>
                  ))}
                  {list.length > 3 && <span className="a-more">+{list.length - 3} more</span>}
                </div>
              )
            })}
          </div>
        </section>

        <aside className="s-card a-agenda" aria-label="Upcoming events">
          <div className="s-card-head">
            <h2>
              <CalendarIcon className="ico" />
              Upcoming
            </h2>
          </div>
          {upcoming.length === 0 ? (
            <div className="s-empty">
              <CalendarIcon className="ico" />
              <strong>Nothing scheduled</strong>
              <span>Click a day to plan something.</span>
            </div>
          ) : (
            <ul className="a-agenda-list">
              {upcoming.map((ev, i) => {
                const Icon = MODE_ICON[ev.mode]
                const showDay = i === 0 || upcoming[i - 1].date !== ev.date
                return (
                  <li key={ev.id}>
                    {showDay && <div className="a-agenda-day">{dayHeading(ev.date, today)}</div>}
                    <div className="a-agenda-item">
                      <span className={`a-agenda-ico ${ev.mode}`}>
                        <Icon className="ico" />
                      </span>
                      <button type="button" className="a-agenda-text" onClick={() => openEdit(ev)} title={ev.source === 'google' ? 'Open in Google Calendar' : 'Edit event'}>
                        <strong>
                          {ev.title || 'Untitled'}
                          {ev.source === 'google' && <em className="a-g-tag">Google</em>}
                        </strong>
                        <small>
                          {ev.allDay ? 'All day' : `${fmtTime(ev.start)} – ${fmtTime(endTime(ev.start, ev.duration))}`}
                          {ev.roomCode ? ` · ${prettyCode(ev.roomCode)}` : ''}
                        </small>
                      </button>
                      <button
                        type="button"
                        className="s-btn sm"
                        onClick={() => onStart(ev)}
                        aria-label={`Start ${ev.title || 'event'} now`}
                      >
                        Start
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>
      </div>

      {modal && (
        <EventModal
          state={modal}
          onClose={() => setModal(null)}
          onStart={(ev) => {
            setModal(null)
            onStart(ev)
          }}
        />
      )}
    </div>
  )
}

function EventModal({
  state,
  onClose,
  onStart,
}: {
  state: NonNullable<ModalState>
  onClose: () => void
  onStart: (event: CalendarEvent) => void
}) {
  const rooms = useStore(roomsStore)
  const [draft, setDraft] = useState<Draft>(state.draft)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const editing = state.kind === 'edit'

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }))

  const modeRooms = rooms.filter((r) => r.mode === draft.mode)
  // Keep a saved room visible even if it no longer matches (e.g. removed from the dashboard).
  const orphanRoom = draft.roomCode && !modeRooms.some((r) => r.code === draft.roomCode) ? draft.roomCode : ''

  const setMode = (mode: MeetingMode) =>
    setDraft((d) => ({
      ...d,
      mode,
      roomCode: rooms.some((r) => r.mode === mode && r.code === d.roomCode) ? d.roomCode : '',
    }))

  const clean = (): Draft => ({
    ...draft,
    title: draft.title.trim() || `${MODE_LABEL[draft.mode]}`,
    notes: draft.notes.trim(),
  })

  const valid = !!draft.date && /^\d{2}:\d{2}$/.test(draft.start)

  const save = () => {
    if (!valid) return
    if (state.kind === 'edit') updateEvent(state.id, clean())
    else addEvent(clean())
    onClose()
  }

  const startNow = () => {
    if (state.kind !== 'edit') return
    const patch = clean()
    updateEvent(state.id, patch)
    const current = eventsStore.get().find((e) => e.id === state.id)
    if (current) onStart({ ...current, ...patch })
  }

  const heading = editing
    ? 'Edit event'
    : `Schedule · ${parseYmd(state.draft.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`

  return (
    <div
      className="s-modal-back"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        className="s-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="a-event-title"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="a-modal-head">
          <h2 id="a-event-title">{heading}</h2>
          <button type="button" className="s-icon-btn" title="Close" aria-label="Close" onClick={onClose}>
            <CloseIcon className="ico" />
          </button>
        </div>

        <div className="s-field">
          <label htmlFor="a-ev-title">Title</label>
          <input
            id="a-ev-title"
            className="s-input"
            autoFocus
            placeholder={`${MODE_LABEL[draft.mode]} title`}
            value={draft.title}
            onChange={(e) => set('title', e.target.value)}
          />
        </div>

        <div className="s-field">
          <span className="s-label" id="a-ev-mode-label">
            Type
          </span>
          <div className="s-seg a-seg-modes" role="radiogroup" aria-labelledby="a-ev-mode-label">
            {MODES.map((m) => {
              const Icon = MODE_ICON[m]
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={draft.mode === m}
                  className={`${m}${draft.mode === m ? ' on' : ''}`}
                  onClick={() => setMode(m)}
                >
                  <Icon className="ico" />
                  {MODE_LABEL[m]}
                </button>
              )
            })}
          </div>
        </div>

        <div className="a-form-grid">
          <div className="s-field">
            <label htmlFor="a-ev-date">Date</label>
            <input
              id="a-ev-date"
              type="date"
              className="s-input"
              required
              value={draft.date}
              onChange={(e) => set('date', e.target.value)}
            />
          </div>
          <div className="s-field">
            <label htmlFor="a-ev-start">Start time</label>
            <input
              id="a-ev-start"
              type="time"
              className="s-input"
              required
              value={draft.start}
              onChange={(e) => set('start', e.target.value)}
            />
          </div>
          <div className="s-field">
            <label htmlFor="a-ev-duration">Duration</label>
            <select
              id="a-ev-duration"
              className="s-select"
              value={draft.duration}
              onChange={(e) => set('duration', Number(e.target.value))}
            >
              {(DURATIONS.includes(draft.duration) ? DURATIONS : [...DURATIONS, draft.duration].sort((a, b) => a - b)).map(
                (d) => (
                  <option key={d} value={d}>
                    {fmtDuration(d)}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>

        <div className="s-field">
          <label htmlFor="a-ev-room">Room</label>
          <select id="a-ev-room" className="s-select" value={draft.roomCode} onChange={(e) => set('roomCode', e.target.value)}>
            <option value="">New code when it starts</option>
            {modeRooms.map((r) => (
              <option key={r.code} value={r.code}>
                {r.name} · {prettyCode(r.code)}
              </option>
            ))}
            {orphanRoom && <option value={orphanRoom}>{prettyCode(orphanRoom)}</option>}
          </select>
          {modeRooms.length === 0 && (
            <p className="s-hint">No saved {MODE_LABEL[draft.mode].toLowerCase()} rooms yet; a fresh code will be made.</p>
          )}
        </div>

        <div className="s-field">
          <label htmlFor="a-ev-notes">Notes</label>
          <textarea
            id="a-ev-notes"
            className="s-textarea"
            rows={3}
            placeholder="Agenda, links, anything to remember"
            value={draft.notes}
            onChange={(e) => set('notes', e.target.value)}
          />
        </div>

        <div className="a-modal-actions">
          {editing &&
            (confirmDelete ? (
              <>
                <button
                  type="button"
                  className="s-btn danger"
                  onClick={() => {
                    if (state.kind === 'edit') removeEvent(state.id)
                    onClose()
                  }}
                >
                  <TrashIcon className="ico" />
                  Confirm delete
                </button>
                <button type="button" className="s-btn ghost" onClick={() => setConfirmDelete(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button type="button" className="s-btn ghost danger" onClick={() => setConfirmDelete(true)}>
                <TrashIcon className="ico" />
                Delete
              </button>
            ))}
          <span className="spacer" />
          {editing ? (
            <>
              <button type="submit" className="s-btn" disabled={!valid}>
                Save
              </button>
              <button type="button" className="s-btn primary" disabled={!valid} onClick={startNow}>
                <VideoIcon className="ico" />
                Start now
              </button>
            </>
          ) : (
            <>
              <button type="button" className="s-btn ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="s-btn primary" disabled={!valid}>
                Save
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  )
}
