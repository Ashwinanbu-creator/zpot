import { useState } from 'react'

import type { JoinIntent, Profile } from '../../../src/types'
import {
  MODE_LABEL,
  eventsStore,
  prettyCode,
  roomsStore,
  tasksStore,
  updateTask,
  upcomingEvents,
  useStore,
  ymd,
  type MeetingMode,
} from '../../../src/lib/workspaceStore'
import { useVisited } from '../../../src/lib/inbox'

import { Sheet } from '../ui'
import { IconArrow, IconCheck, IconClass, IconVideo, IconWatch } from '../icons'
import { CodeInput, cleanCode } from './CodeInput'
import type { Tab } from './Tabs'

type Props = {
  profile: Profile
  connecting: boolean
  error: string | null
  notice: string | null
  onJoin: (intent: JoinIntent) => void
  onTab: (t: Tab) => void
}

const MODE_ICON: Record<MeetingMode, JSX.Element> = {
  meeting: <IconVideo size={20} />,
  class: <IconClass size={20} />,
  watch: <IconWatch size={20} />,
}

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function Home({ profile, connecting, error, notice, onJoin, onTab }: Props) {
  const [code, setCode] = useState('')
  const [starting, setStarting] = useState(false)
  const rooms = useStore(roomsStore)
  const visited = useVisited()
  const events = useStore(eventsStore)
  const tasks = useStore(tasksStore)

  const today = ymd()
  const nowHM = new Date().toTimeString().slice(0, 5)
  const next = upcomingEvents(events)
    .filter((e) => e.date > today || e.allDay || e.start >= nowHM)
    .slice(0, 3)
  const dueToday = tasks.filter((t) => !t.done && t.due && t.due <= today).slice(0, 4)
  const first = profile.name.split(/\s+/)[0]

  return (
    <div className="zm-scroll">
      <header className="zm-top">
        <div>
          <p className="zm-eyebrow">{greeting()}</p>
          <h1>{first}</h1>
        </div>
        <img className="zm-top-logo" src="./icon-192.png" alt="Zpot" />
      </header>

      {(error || notice) && <div className={error ? 'zm-banner error' : 'zm-banner'}>{error || notice}</div>}
      {connecting && <div className="zm-banner"><span className="zm-spin" /> Connecting…</div>}

      <section className="zm-hero-actions">
        <button className="zm-big-action primary" disabled={connecting} onClick={() => setStarting(true)}>
          <span className="zm-big-icon"><IconVideo size={26} /></span>
          <strong>New meeting</strong>
          <span>Start now, share the code</span>
        </button>
        <div className="zm-card zm-join-card compact">
          <label htmlFor="home-code">Join with a code</label>
          <div className="zm-join-row">
            <CodeInput id="home-code" value={code} onChange={setCode} />
            <button className="zm-btn primary round" aria-label="Join"
              disabled={cleanCode(code).length < 6 || connecting}
              onClick={() => onJoin({ kind: 'joinee', code: cleanCode(code) })}>
              <IconArrow />
            </button>
          </div>
        </div>
      </section>

      {(rooms.length > 0 || visited.length > 0) && (
        <section className="zm-section">
          <h2>Your rooms</h2>
          <div className="zm-hscroll">
            {rooms.map((r) => (
              <button key={'r' + r.code} className="zm-room" disabled={connecting}
                onClick={() => onJoin({ kind: 'host', mode: r.mode, className: r.name, code: r.code })}>
                <span className={`zm-room-icon ${r.mode}`}>{MODE_ICON[r.mode]}</span>
                <strong>{r.name}</strong>
                <span>{prettyCode(r.code)} · Host</span>
              </button>
            ))}
            {visited.map((r) => (
              <button key={'v' + r.code} className="zm-room" disabled={connecting}
                onClick={() => onJoin({ kind: 'joinee', code: r.code })}>
                <span className={`zm-room-icon ${r.mode}`}>{MODE_ICON[r.mode]}</span>
                <strong>{r.name}</strong>
                <span>{prettyCode(r.code)} · {MODE_LABEL[r.mode]}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="zm-section">
        <div className="zm-section-head">
          <h2>Up next</h2>
          <button className="zm-link" onClick={() => onTab('calendar')}>Calendar</button>
        </div>
        {next.length === 0 ? (
          <p className="zm-muted-line">Nothing scheduled. Enjoy the quiet.</p>
        ) : (
          <ul className="zm-list">
            {next.map((e) => (
              <li key={e.id} className="zm-row">
                <span className="zm-when">
                  <strong>{e.allDay ? 'All day' : e.start}</strong>
                  <span>{e.date === today ? 'Today' : new Date(e.date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}</span>
                </span>
                <span className="zm-row-main">
                  <strong>{e.title || MODE_LABEL[e.mode]}</strong>
                  <span>{e.source === 'google' ? 'Google Calendar' : MODE_LABEL[e.mode]}</span>
                </span>
                {e.source !== 'google' && e.date === today && (
                  <button className="zm-btn small primary" disabled={connecting}
                    onClick={() => onJoin({ kind: 'host', mode: 'meeting', className: e.title || 'Meeting', code: e.roomCode || undefined })}>
                    Start
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="zm-section">
        <div className="zm-section-head">
          <h2>Due today</h2>
          <button className="zm-link" onClick={() => onTab('tasks')}>All tasks</button>
        </div>
        {dueToday.length === 0 ? (
          <p className="zm-muted-line">You’re all caught up.</p>
        ) : (
          <ul className="zm-list">
            {dueToday.map((t) => (
              <li key={t.id} className="zm-row">
                <button className="zm-check" aria-label="Mark done" onClick={() => updateTask(t.id, { done: true })}>
                  <IconCheck size={14} />
                </button>
                <span className="zm-row-main"><strong>{t.title}</strong>{t.due < today && <span className="late">Overdue</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {starting && (
        <StartSheet name={first} onClose={() => setStarting(false)} onStart={(title) => {
          setStarting(false)
          onJoin({ kind: 'host', mode: 'meeting', className: title })
        }} />
      )}
    </div>
  )
}

function StartSheet({ name, onClose, onStart }: { name: string; onClose: () => void; onStart: (title: string) => void }) {
  const [title, setTitle] = useState(`${name}'s meeting`)
  return (
    <Sheet title="New meeting" onClose={onClose}>
      <form className="zm-form" onSubmit={(e) => { e.preventDefault(); onStart(title.trim() || 'Meeting') }}>
        <label className="zm-field">
          <span>Meeting name</span>
          <input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <p className="zm-hint">You’ll get a code to share as soon as it starts. Classes and watch parties can be joined from your phone; host them from the Zpot desktop app.</p>
        <button className="zm-btn primary block">Start meeting</button>
      </form>
    </Sheet>
  )
}
