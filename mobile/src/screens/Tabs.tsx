import { useEffect, useState } from 'react'

import type { BellConfig, JoinIntent, Profile } from '../../../src/types'
import { useStore, tasksStore } from '../../../src/lib/workspaceStore'

import { IconCalendar, IconHome, IconNotes, IconTasks, IconUser } from '../icons'
import { Home } from './Home'
import { CalendarTab } from './CalendarTab'
import { TasksTab } from './TasksTab'
import { NotesTab } from './NotesTab'
import { MeTab } from './MeTab'
import { onBack } from '../native'

export type Tab = 'home' | 'calendar' | 'tasks' | 'notes' | 'me'

type Props = {
  profile: Profile
  config: BellConfig | null
  connecting: boolean
  error: string | null
  notice: string | null
  onJoin: (intent: JoinIntent) => void
  onProfile: (p: Profile) => void
  onSignOut: () => void
}

export function Tabs(props: Props) {
  const [tab, setTab] = useState<Tab>('home')
  const tasks = useStore(tasksStore)
  const open = tasks.filter((t) => !t.done).length

  // Back from any other tab goes Home first, like most Android apps.
  useEffect(() => (tab === 'home' ? undefined : onBack(() => setTab('home'))), [tab])

  const items: { id: Tab; label: string; icon: JSX.Element; badge?: number }[] = [
    { id: 'home', label: 'Home', icon: <IconHome /> },
    { id: 'calendar', label: 'Calendar', icon: <IconCalendar /> },
    { id: 'tasks', label: 'Tasks', icon: <IconTasks />, badge: open },
    { id: 'notes', label: 'Notes', icon: <IconNotes /> },
    { id: 'me', label: 'Me', icon: <IconUser /> },
  ]

  return (
    <div className="zm-app">
      <div className="zm-page" key={tab}>
        {tab === 'home' && <Home {...props} onTab={setTab} />}
        {tab === 'calendar' && <CalendarTab onJoin={props.onJoin} />}
        {tab === 'tasks' && <TasksTab />}
        {tab === 'notes' && <NotesTab />}
        {tab === 'me' && <MeTab profile={props.profile} onProfile={props.onProfile} onSignOut={props.onSignOut} />}
      </div>
      <nav className="zm-tabbar" aria-label="Sections">
        {items.map((it) => (
          <button key={it.id} className={tab === it.id ? 'on' : ''} onClick={() => setTab(it.id)}
            aria-current={tab === it.id ? 'page' : undefined}>
            <span className="zm-tab-icon">
              {it.icon}
              {!!it.badge && <em>{it.badge > 9 ? '9+' : it.badge}</em>}
            </span>
            <span>{it.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
