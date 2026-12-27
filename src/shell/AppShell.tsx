import { inviteText } from '../lib/invite'
import { matchesShortcut } from '../lib/shortcuts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import './shell.css'

import { Logo } from '../components/Logo'
import { UpdateBanner } from '../components/UpdateBanner'
import {
  ArrowRightIcon,
  CalendarIcon,
  CheckIcon,
  ClassIcon,
  ClockIcon,
  ArrowLeftIcon,
  ChevronLeftIcon,
  KeypadIcon,
  GoogleCalIcon,
  RefreshIcon,
  CloseIcon,
  CopyIcon,
  DoorIcon,
  FilmIcon,
  FolderIcon,
  HomeIcon,
  LogOutIcon,
  MoonIcon,
  NotesIcon,
  PlayIcon,
  PlusIcon,
  SettingsIcon,
  ShieldIcon,
  HeadphonesIcon,
  AccessibilityIcon,
  ChartIcon,
  BellIcon,
  RecordDotIcon,
  UserIcon,
  InfoIcon,
  MonitorIcon,
  MaximizeIcon,
  MinimizeIcon,
  MinusIcon,
  SearchIcon,
  SunIcon,
  TasksIcon,
  TrashIcon,
  VideoIcon,
} from '../components/Icons'
import { TasksPage } from '../apps/TasksPage'
import { NotesPage } from '../apps/NotesPage'
import { CalendarPage } from '../apps/CalendarPage'
import { GoogleCalendarCard } from '../apps/GoogleCalendarCard'
import { Assistant } from '../apps/Assistant'
import { PreferencesCard } from '../apps/PreferencesCard'
import { startReminders, systemNotify } from '../lib/reminders'
import { forgetVisit, startRoomWatch, useVisited, visitedStore, type InboxAction } from '../lib/inbox'
import { NotificationBell } from './NotificationBell'
import { ProfilePage } from './ProfilePage'
import { lazy, Suspense } from 'react'
const WordFinder = lazy(() => import('../games/WordFinder').then((m) => ({ default: m.WordFinder })))
import { clockFormat, useSettings } from '../lib/settings'
import { placeOfZone, systemZone } from '../lib/timeZones'
import { useAllEvents } from '../lib/googleCalendar'
import { RecordingsPage } from './RecordingsPage'
import { AdminPage, adminRequest } from './AdminPage'
import { createRoom, lookupMeeting } from '../lib/api'
import { isBrowser, recallHostKey } from '../lib/platform'
import { warmMediaServer } from '../lib/warmMediaServer'
import {
  MODE_LABEL,
  eventsStore,
  prettyCode,
  removeRoom,
  roomsStore,
  saveRoom,
  tasksStore,
  themeStore,
  touchRoom,
  upcomingEvents,
  updateTask,
  addTask,
  useStore,
  ymd,
  type CalendarEvent,
  type MeetingMode,
  type SavedRoom,
} from '../lib/workspaceStore'
import type { BellConfig, JoinIntent, Profile } from '../types'
import { Avatar, ProfileEditor } from './ProfileEditor'
import {
  AccessibilitySettings,
  AudioSettings,
  ShortcutSettings,
  SoundSettings,
  StartupSettings,
  StatisticsSettings,
  TimeSettings,
  VideoSettings,
} from '../apps/SettingsSections'

export type ShellPage = 'home' | 'calendar' | 'tasks' | 'notes' | 'meeting' | 'class' | 'watch' | 'join' | 'recordings' | 'settings' | 'profile' | 'admin'

type WorkspacePage = 'calendar' | 'tasks' | 'notes' | 'recordings'
type PanelPage = WorkspacePage | 'settings' | 'profile'
function isWorkspacePage(page: ShellPage): page is WorkspacePage {
  return page === 'calendar' || page === 'tasks' || page === 'notes' || page === 'recordings'
}

const WORKSPACE_SHORTCUTS = { tasks: 'KeyY', notes: 'KeyN', recordings: 'KeyR' } as const

const PANEL_PAGES: ShellPage[] = ['calendar', 'tasks', 'notes', 'recordings', 'settings', 'profile']
const PANEL_TITLE: Record<PanelPage, string> = {
  calendar: 'Calendar',
  tasks: 'Tasks',
  notes: 'Notes',
  recordings: 'Recordings',
  settings: 'Settings',
  profile: 'Profile',
}

type Props = {
  /** Desktop: this window shows just this page, in its own window. */
  panel?: PanelPage
  config: BellConfig | null
  /** Null until they sign up — the dashboard is open to everyone. */
  profile: Profile | null
  /** Ask for sign-up first if needed, then run `then`. */
  onRequireProfile: (reason: string, then: (p: Profile) => void) => void
  onSignIn: () => void
  connecting: boolean
  error: string | null
  notice?: string | null
  onJoin: (intent: JoinIntent) => void
  onSignOut: () => void
  /** The profile was edited in Settings. */
  onProfileSaved?: (p: Profile) => void
  recordingsFolder: string
  onChangeRecordingsFolder: () => void
}

const MODE_ICON: Record<MeetingMode, typeof VideoIcon> = { meeting: VideoIcon, class: ClassIcon, watch: FilmIcon }
const MODE_BLURB: Record<MeetingMode, string> = {
  meeting: 'Everyone on camera, anyone can share their screen.',
  class: 'Teach from your workspace or whole screen. The original Zpot.',
  watch: 'Play a film together. The audience chats and reacts.',
}

function normaliseCode(raw: string) {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
}
const isFullCode = (c: string) => c.length === 6 || c.length === 8

function firstName(profile: Profile | null) {
  return profile?.name.trim().split(/\s+/)[0] || 'My'
}

export function AppShell(props: Props) {
  const { profile, onSignOut, error, notice } = props
  const panel = props.panel
  const [page, setPageRaw] = useState<ShellPage>(() => panel ?? (readLinkCode() ? 'join' : 'home'))
  const [workspaceView, setWorkspaceView] = useState<'dashboard' | 'floating' | 'collapsed'>('dashboard')
  const dashboard = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (dashboard.current) dashboard.current.scrollTop = 0
  }, [page, workspaceView])
  const workspace = isWorkspacePage(page) ? page : null
  const floating = !!workspace && workspaceView !== 'dashboard'
  const collapsed = workspaceView === 'collapsed'
  const usePanels = !isBrowser && !!window.bell.openPanel
  // Where you came from, so every page has a way back.
  const history = useRef<ShellPage[]>([])
  const setPage = (next: ShellPage) => {
    if (usePanels && next !== panel && (panel ? PANEL_PAGES.includes(next) : next === 'settings' || next === 'profile')) {
      window.bell.openPanel?.(next)
      return
    }
    if (panel) return
    setWorkspaceView('dashboard')
    if (next === page) return
    history.current.push(page)
    if (history.current.length > 30) history.current.shift()
    setPageRaw(next)
  }
  /** Settings (optionally at a section). Desktop: its own window. Web: the page. */
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>()
  const openSettings = (section?: SettingsSection) => {
    if (usePanels) {
      window.bell.openPanel?.('settings', section)
      return
    }
    setSettingsSection(section)
    setPage('settings')
  }
  const goBack = () => {
    setWorkspaceView('dashboard')
    const prev = history.current.pop()
    setPageRaw(prev && prev !== page ? prev : 'home')
  }
  const detachWorkspace = (workspacePage: WorkspacePage) => {
    if (usePanels) {
      window.bell.openPanel?.(workspacePage)
      setPage('home')
    } else {
      setWorkspaceView('floating')
    }
  }
  useEffect(() => {
    // Esc / Cmd+[ / mouse back button take you back too.
    const onKey = (e: KeyboardEvent) => {
      for (const next of ['tasks', 'notes', 'recordings'] as const) {
        if (!panel && matchesShortcut(e, WORKSPACE_SHORTCUTS[next])) {
          e.preventDefault()
          setPage(next)
          return
        }
      }
      const typing = (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable]')
      if (panel || page === 'home' || document.querySelector('[role="dialog"]:not(.s-workspace-window)')) return
      if ((e.key === 'Escape' && !typing) || ((e.metaKey || e.altKey) && (e.key === '[' || e.key === 'ArrowLeft'))) {
        e.preventDefault()
        if (e.key === 'Escape' && floating) setWorkspaceView('dashboard')
        else goBack()
      }
    }
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 && page !== 'home' && !panel) goBack()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  })
  const theme = useStore(themeStore)
  const tasks = useStore(tasksStore)
  const openToday = tasks.filter((t) => !t.done && t.due && t.due <= ymd()).length
  const [toast, setToast] = useState<string | null>(null)
  const lastNotice = useRef<string | null | undefined>(null)
  const toastTimer = useRef(0)
  const flash = (msg: string) => {
    setToast(msg)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 2400)
  }
  const [creatingRoom, setCreatingRoom] = useState(false)
  const createRoom = () =>
    props.onRequireProfile('Sign up to create a room. Your rooms stay on this dashboard.', () => setCreatingRoom(true))
  // "The host ended the meeting" and friends: a passing toast, never a banner.
  useEffect(() => {
    if (notice && notice !== lastNotice.current) flash(notice)
    lastNotice.current = notice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice])

  const resolvedDark =
    theme === 'dark' || (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)

  const nav = (id: ShellPage, label: string, Icon: typeof HomeIcon, badge?: number) => (
    <button className={`s-nav-item${page === id ? ' on' : ''}`} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)} title={label}>
      <Icon className="ico" />
      <span>{label}</span>
      {badge ? <em className="s-badge red">{badge}</em> : null}
    </button>
  )

  /** Start an event from the calendar: its room if it has one, else a fresh code. */
  function startEvent(ev: CalendarEvent) {
    if (ev.roomCode) touchRoom(ev.roomCode)
    props.onJoin({ kind: 'host', mode: ev.mode, className: ev.title || MODE_LABEL[ev.mode], code: ev.roomCode || undefined })
  }
  const startEventRef = useRef(startEvent)
  startEventRef.current = startEvent
  const signedIn = !!profile
  const endpoint = props.config?.tokenEndpoint
  const [adminAllowed, setAdminAllowed] = useState(false)
  useEffect(() => {
    setAdminAllowed(false)
    if (!signedIn || !endpoint || panel) return
    const controller = new AbortController()
    void adminRequest<{ allowed: boolean }>(endpoint, 'access', { signal: controller.signal })
      .then(({ allowed }) => {
        if (!controller.signal.aborted) setAdminAllowed(allowed)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [signedIn, endpoint, panel, profile?.email])
  useEffect(() => (panel || !signedIn ? undefined : startReminders((e) => startEventRef.current(e))), [panel, signedIn])

  // Existing rooms: tell me when their host starts a meeting.
  const joinRef = useRef(props.onJoin)
  joinRef.current = props.onJoin
  useEffect(
    () =>
      panel || !signedIn || !endpoint
        ? undefined
        : startRoomWatch(endpoint, (t, b, click) => systemNotify(t, b, click), (code) => joinRef.current({ kind: 'joinee', code })),
    [panel, endpoint, signedIn],
  )
  function onInboxAction(a: InboxAction) {
    if (a.type === 'join') props.onJoin({ kind: 'joinee', code: a.code })
    else if (a.type === 'start') {
      const ev = eventsStore.get().find((e) => e.id === a.eventId)
      if (ev) startEvent(ev)
      else setPage('calendar')
    } else setPage(a.page)
  }

  function workspaceContent(workspacePage: WorkspacePage) {
    if (!profile) {
      return (
        <div className="s-page">
          <div className="s-head"><h1>{PANEL_TITLE[workspacePage]}</h1></div>
          <section className="s-card">
            <div className="s-empty">
              <strong>Sign up or sign in to see your {PANEL_TITLE[workspacePage].toLowerCase()}.</strong>
              <div className="s-row">
                <button className="s-btn primary" onClick={() => props.onRequireProfile('', () => undefined)}>
                  Sign up
                </button>
                <button className="s-btn" onClick={props.onSignIn}>Sign in</button>
              </div>
            </div>
          </section>
        </div>
      )
    }
    if (workspacePage === 'calendar') return <CalendarPage onStart={startEvent} onOpenSettings={() => openSettings('calendar')} />
    if (workspacePage === 'tasks') return <TasksPage />
    if (workspacePage === 'notes') return <NotesPage />
    return <RecordingsPage folder={props.recordingsFolder} onChangeFolder={props.onChangeRecordingsFolder} />
  }

  if (panel) {
    return (
      <div className="shell is-panel">
        <main className="s-main">
          <header className="s-topbar s-panel-bar">
            <div className="traffic-gap" />
            <strong className="s-panel-title">{PANEL_TITLE[panel]}</strong>
          </header>
          {isWorkspacePage(panel) && workspaceContent(panel)}
          {panel === 'settings' && <SettingsPage {...props} onSignOut={onSignOut} />}
          {panel === 'profile' && <ProfilePage profile={props.profile} onSaved={props.onProfileSaved} onSignOut={onSignOut} onRequireProfile={props.onRequireProfile} />}
        </main>
        {toast && <div className="s-toast">{toast}</div>}
      </div>
    )
  }

  return (
    <div className="shell">
      <aside className="s-sidebar">
        <button type="button" className="s-brand" aria-label="Zpot dashboard" onClick={() => setPage('home')}>
          <Logo alt="" />
        </button>
        <nav className="s-nav">
          {nav('home', 'Home', HomeIcon)}
          <div className="s-nav-group">Plan</div>
          {nav('calendar', 'Calendar', CalendarIcon)}
          {nav('tasks', 'Tasks', TasksIcon, openToday)}
          {nav('notes', 'Notes', NotesIcon)}
          <div className="s-nav-group">Library</div>
          {nav('recordings', 'Recordings', FolderIcon)}
          {adminAllowed && nav('admin', 'Admin', ShieldIcon)}
        </nav>
        <div className="s-side-foot">
          <button className={`s-nav-item${page === 'settings' ? ' on' : ''}`} onClick={() => openSettings('general')} title="Settings">
            <SettingsIcon className="ico" />
            <span>Settings</span>
          </button>
          {profile ? (
            <button className="s-me" onClick={() => setPage('profile')} title="Profile">
              <Avatar name={profile.name} size={32} />
              <span>
                <strong>{profile.name}</strong>
                <small>{profile.email}</small>
              </span>
            </button>
          ) : null}
        </div>
      </aside>

      <main className="s-main" ref={dashboard}>
        {page === 'home' && (
          <header className="s-topbar">
            <div className="s-topbar-actions">
              <button
                className="s-theme-toggle"
                onClick={() => themeStore.set(resolvedDark ? 'light' : 'dark')}
                title={resolvedDark ? 'Switch to light theme' : 'Switch to dark theme'}
                aria-label="Toggle theme"
              >
                {resolvedDark ? <SunIcon className="ico" /> : <MoonIcon className="ico" />}
              </button>
              <NotificationBell onAction={onInboxAction} />
              {profile ? (
                <button className="s-join-pill" onClick={createRoom}>
                  <PlusIcon className="ico" />
                  Create new room
                </button>
              ) : (
                <>
                  <button className="s-btn ghost" onClick={props.onSignIn}>Sign in</button>
                  <button className="s-join-pill" onClick={() => props.onRequireProfile('', () => undefined)}>Sign up</button>
                </>
              )}
            </div>
          </header>
        )}
        {creatingRoom && props.config && (
          <NewRoomDialog
            config={props.config}
            defaultMode="meeting"
            onClose={() => setCreatingRoom(false)}
            onCreated={(r) => {
              setCreatingRoom(false)
              setPage('home')
              flash(`“${r.name}” is ready: ${prettyCode(r.code)}`)
            }}
          />
        )}
        {page !== 'home' && !workspace && (
          <div className="s-backbar">
            <button className="s-back" onClick={goBack} title="Back (Esc)">
              <ArrowLeftIcon className="ico" />
              Back
            </button>
          </div>
        )}
        {error && (
          <div className="s-page" style={{ paddingBottom: 0, paddingTop: 0 }}>
            <div className="s-alert">{error}</div>
          </div>
        )}
        {(page === 'home' || floating) && <HomePage {...props} go={setPage} flash={flash} onStartEvent={startEvent} onCreateRoom={createRoom} />}
        {(page === 'meeting' || page === 'class' || page === 'watch') && (
          <StartPage key={page} mode={page} {...props} flash={flash} />
        )}
        {page === 'join' && <JoinPage {...props} />}
        {workspace && (
          <section
            className={`s-workspace-window${floating ? ' is-floating' : ''}${collapsed ? ' is-collapsed' : ''}`}
            role={floating && !collapsed ? 'dialog' : undefined}
            aria-label={PANEL_TITLE[workspace]}
          >
            <div className="s-backbar s-workspace-bar">
              {floating ? (
                <>
                  <strong className="s-workspace-title">{PANEL_TITLE[workspace]}</strong>
                  <div className="s-workspace-controls">
                    <button className="s-icon-btn" onClick={() => setPage('home')} title="Close window" aria-label="Close window">
                      <CloseIcon className="ico" />
                    </button>
                    <button
                      className="s-icon-btn"
                      onClick={() => setWorkspaceView(collapsed ? 'floating' : 'collapsed')}
                      title={collapsed ? 'Restore floating window' : 'Minimize window'}
                      aria-label={collapsed ? 'Restore floating window' : 'Minimize window'}
                    >
                      {collapsed ? <PlusIcon className="ico" /> : <MinusIcon className="ico" />}
                    </button>
                    <button className="s-icon-btn" onClick={() => setWorkspaceView('dashboard')} title="Maximize window" aria-label="Maximize window">
                      <MaximizeIcon className="ico" />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <button className="s-back" onClick={goBack} title="Back (Esc)">
                    <ArrowLeftIcon className="ico" />
                    Back
                  </button>
                  <button className="s-btn ghost sm" onClick={() => detachWorkspace(workspace)}>
                    <MinimizeIcon className="ico" />
                    Minimize window
                  </button>
                </>
              )}
            </div>
            {workspaceContent(workspace)}
          </section>
        )}
        {page === 'settings' && <SettingsPage {...props} onSignOut={onSignOut} section={settingsSection} />}
        {page === 'profile' && <ProfilePage profile={props.profile} onSaved={props.onProfileSaved} onSignOut={onSignOut} onRequireProfile={props.onRequireProfile} />}
        {page === 'admin' && adminAllowed && endpoint && <AdminPage endpoint={endpoint} />}
      </main>
      <Assistant name={profile ? firstName(profile) : 'there'} />

      {toast && <div className="s-toast">{toast}</div>}
    </div>
  )
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0][1] ?? '')).toUpperCase()
}

function readLinkCode() {
  try {
    return normaliseCode(new URLSearchParams(window.location.search).get('code') ?? '')
  } catch {
    return ''
  }
}

/* ================================================================== *
 * Home
 * ================================================================== */

function HomePage(
  props: Props & { go: (p: ShellPage) => void; flash: (m: string) => void; onStartEvent: (e: CalendarEvent) => void; onCreateRoom: () => void },
) {
  const { profile, onJoin, connecting, go, flash, onStartEvent } = props
  const [playing, setPlaying] = useState(false)
  const events = useAllEvents()
  const tasks = useStore(tasksStore)
  const [roomsOpen, setRoomsOpen] = useState(false)
  const today = ymd()
  const todays = upcomingEvents(events).filter((e) => e.date === today)
  const next = upcomingEvents(events).slice(0, 5)
  const dueTasks = tasks
    .filter((t) => !t.done)
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))
    .slice(0, 6)
  const hour = new Date().getHours()
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'

  const quickStart = (mode: MeetingMode) => {
    if (connecting) return
    // Named after the person — who may only just have signed up.
    props.onRequireProfile('To start a session, tell us who you are. It takes a few seconds and only happens once.', (who) => {
      const name = mode === 'class' ? `${firstName(who)}'s class` : mode === 'watch' ? `${firstName(who)}'s watch party` : `${firstName(who)}'s meeting`
      onJoin({ kind: 'host', mode, className: name })
    })
  }

  return (
    <div className="s-page">
      <UpdateBanner />
      <HomeClock name={profile ? firstName(profile) : ''} todays={todays.length} />

      <div className="s-tiles" role="group" aria-label="Start">
        <button className="s-tile orange" disabled={connecting} onClick={() => quickStart('meeting')}>
          <span className="s-tile-ico"><VideoIcon className="ico" /></span>
          <span>New meeting</span>
        </button>
        <button className="s-tile green" disabled={connecting} onClick={() => quickStart('class')}>
          <span className="s-tile-ico"><ClassIcon className="ico" /></span>
          <span>New class</span>
        </button>
        <button className="s-tile violet" disabled={connecting} onClick={() => quickStart('watch')}>
          <span className="s-tile-ico"><FilmIcon className="ico" /></span>
          <span>Watch party</span>
        </button>
        <button className="s-tile blue" onClick={() => props.go('join')}>
          <span className="s-tile-ico"><PlusIcon className="ico" /></span>
          <span>Join</span>
        </button>
        <button className="s-tile pink" onClick={() => props.go('calendar')}>
          <span className="s-tile-ico s-tile-cal">
            <CalendarIcon className="ico" />
            <em>{new Date().getDate()}</em>
          </span>
          <span>Schedule</span>
        </button>
        <button className="s-tile amber" onClick={() => setPlaying(true)}>
          <span className="s-tile-ico" aria-hidden>
            <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path d="M7.5 7.5l9 9" strokeWidth="3.2" opacity=".55" />
              <circle cx="7.5" cy="7.5" r=".6" fill="currentColor" />
              <circle cx="12" cy="7.5" r=".6" fill="currentColor" />
              <circle cx="16.5" cy="7.5" r=".6" fill="currentColor" />
              <circle cx="7.5" cy="12" r=".6" fill="currentColor" />
              <circle cx="16.5" cy="12" r=".6" fill="currentColor" />
              <circle cx="7.5" cy="16.5" r=".6" fill="currentColor" />
              <circle cx="12" cy="16.5" r=".6" fill="currentColor" />
            </svg>
          </span>
          <span>Word Finder</span>
        </button>
      </div>
      {playing && (
        <Suspense fallback={null}>
          <WordFinder onClose={() => setPlaying(false)} />
        </Suspense>
      )}

      <RoomHero {...props} flash={flash} onAllRooms={() => setRoomsOpen(true)} onCreate={props.onCreateRoom} />

      <section className="s-section">
        <div className="s-section-head">
          <h2>Your day</h2>
          <p>What's coming up and what's still open.</p>
        </div>


      <div className="s-grid two">
        <section className="s-card">
          <div className="s-card-head">
            <h2>
              <ClockIcon className="ico" /> Upcoming
            </h2>
            <button className="s-btn ghost sm" onClick={() => go('calendar')}>
              Calendar <ArrowRightIcon className="ico" />
            </button>
          </div>
          {next.length === 0 ? (
            <div className="s-empty">
              <CalendarIcon className="ico" />
              <strong>No upcoming sessions</strong>
              <span>Schedule one on the calendar.</span>
            </div>
          ) : (
            <ul className="s-list">
              {next.map((ev) => (
                <li key={ev.id}>
                  <span className={`s-badge ${ev.mode === 'meeting' ? 'blue' : ev.mode === 'class' ? 'green' : 'pink'}`}>
                    {ev.date === today ? 'Today' : new Date(ev.date + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · {ev.start}
                  </span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <strong>{ev.title}</strong>
                  </span>
                  <button className="s-btn sm primary" disabled={props.connecting} onClick={() => onStartEvent(ev)}>
                    Start
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="s-card">
          <div className="s-card-head">
            <h2>
              <TasksIcon className="ico" /> Tasks
            </h2>
            <button className="s-btn ghost sm" onClick={() => go('tasks')}>
              All tasks <ArrowRightIcon className="ico" />
            </button>
          </div>
          {dueTasks.length === 0 ? (
            <div className="s-empty">
              <CheckIcon className="ico" />
              <strong>All clear</strong>
              <span>No open tasks.</span>
            </div>
          ) : (
            <ul className="s-list">
              {dueTasks.map((t) => (
                <li key={t.id}>
                  <button
                    className="s-check"
                    onClick={() => updateTask(t.id, { done: true })}
                    aria-label={`Complete ${t.title}`}
                    title="Mark done"
                  />
                  <span style={{ flex: 1, minWidth: 0 }}>{t.title}</span>
                  {t.due && (
                    <span className={`s-badge ${t.due < today ? 'red' : t.due === today ? 'blue' : ''}`}>
                      {t.due === today ? 'Today' : t.due < today ? 'Overdue' : t.due}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <QuickAddTask />
        </section>
      </div>
      </section>

      {roomsOpen && (
        <div className="s-modal-back" onMouseDown={() => setRoomsOpen(false)}>
          <div className="s-rooms-modal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Your rooms">
            <RoomsCard {...props} flash={flash} onClose={() => setRoomsOpen(false)} />
          </div>
        </div>
      )}
    </div>
  )
}

/* ================================================================== *
 * Your rooms — always on the dashboard
 * ================================================================== */

function RoomsCard({
  config,
  connecting,
  onJoin,
  onRequireProfile,
  flash,
  filter,
  onClose,
}: Props & { flash: (m: string) => void; filter?: MeetingMode; onClose?: () => void }) {
  const rooms = useStore(roomsStore)
  const shown = filter ? rooms.filter((r) => r.mode === filter) : rooms
  const [creating, setCreating] = useState(false)

  const start = (room: SavedRoom) => {
    if (connecting) return
    touchRoom(room.code)
    onClose?.()
    onJoin({ kind: 'host', mode: room.mode, className: room.name, code: room.code })
  }
  const copy = (room: SavedRoom) => {
    if (!navigator.clipboard) return flash('Clipboard unavailable.')
    void navigator.clipboard.writeText(inviteText(room.code, room.name))
      .then(() => flash('Invite copied with code and link.'))
      .catch(() => flash('Could not copy the invite.'))
  }

  return (
    <section className="s-card">
      <div className="s-card-head">
        <h2>
          <DoorIcon className="ico" /> Your rooms
        </h2>
        <span className="s-row">
        <button
          className="s-btn sm primary"
          onClick={() => onRequireProfile('Sign up to create a room. Your rooms stay on this dashboard.', () => setCreating(true))}
          disabled={!config}
        >
          <PlusIcon className="ico" /> New room
        </button>
        {onClose && (
          <button className="s-icon-btn" onClick={onClose} aria-label="Close" title="Close">
            <CloseIcon className="ico" />
          </button>
        )}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="s-hint">
          A room keeps the same code every day: share it once and people can always come back to it. They can even
          arrive before you and wait inside.
        </p>
      ) : (
        <div className="s-grid two" style={{ gap: 10 }}>
          {shown.map((room) => {
            const Icon = MODE_ICON[room.mode]
            return (
              <div className="s-room" key={room.code}>
                <span
                  className="s-room-ico"
                  style={{
                    background: `var(--s-${room.mode === 'meeting' ? 'accent' : room.mode === 'class' ? 'green' : 'pink'}-soft)`,
                    color: `var(--s-${room.mode === 'meeting' ? 'accent' : room.mode === 'class' ? 'green' : 'pink'})`,
                  }}
                >
                  <Icon className="ico" />
                </span>
                <div className="s-room-text">
                  <strong>{room.name}</strong>
                  <small>
                    {MODE_LABEL[room.mode]} · <span className="s-kbd">{prettyCode(room.code)}</span>
                  </small>
                </div>
                <button className="s-icon-btn" onClick={() => copy(room)} title="Copy the code" aria-label="Copy the code">
                  <CopyIcon className="ico" />
                </button>
                <button
                  className="s-icon-btn"
                  onClick={() => {
                    if (window.confirm(`Remove “${room.name}” from this computer? The code keeps working for anyone who has it.`))
                      removeRoom(room.code)
                  }}
                  title="Remove from this list"
                  aria-label="Remove room"
                >
                  <TrashIcon className="ico" />
                </button>
                <button className="s-btn sm primary" disabled={connecting} onClick={() => start(room)}>
                  Start
                </button>
              </div>
            )
          })}
        </div>
      )}
      {creating && config && (
        <NewRoomDialog
          config={config}
          defaultMode={filter ?? 'meeting'}
          onClose={() => setCreating(false)}
          onCreated={(room) => {
            setCreating(false)
            flash(`“${room.name}” is ready: ${prettyCode(room.code)}`)
          }}
        />
      )}
    </section>
  )
}

function NewRoomDialog({
  config,
  defaultMode,
  onClose,
  onCreated,
}: {
  config: BellConfig
  defaultMode: MeetingMode
  onClose: () => void
  onCreated: (room: { code: string; name: string }) => void
}) {
  const [name, setName] = useState('')
  const [mode, setMode] = useState<MeetingMode>(defaultMode)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function create() {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      const made = await createRoom(config.tokenEndpoint, {
        name: name.trim() || `${MODE_LABEL[mode]} room`,
        hostKey: recallHostKey() || config.hostKey,
      })
      saveRoom({ code: made.code, name: made.name, mode, roomKey: made.roomKey })
      onCreated(made)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The room could not be created.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="s-modal-back" onMouseDown={onClose}>
      <div className="s-modal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="New room">
        <h2>Create new room</h2>
        <p className="s-hint" style={{ marginTop: -6 }}>A room keeps the same code and link forever. Choose its mode once.</p>
        <div className="s-field">
          <label htmlFor="room-name">Name</label>
          <input
            id="room-name"
            className="s-input"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void create()}
            placeholder="e.g. Team stand-up, Grade 5 reading, Friday movie night"
          />
        </div>
        <div className="s-field">
          <span className="s-label">Mode</span>
          <div className="s-join-modes" role="radiogroup" aria-label="Mode">
            {(['meeting', 'class', 'watch'] as MeetingMode[]).map((m) => {
              const MIcon = MODE_ICON[m]
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  className={`s-join-mode pick is-${m}${mode === m ? ' on' : ''}`}
                  onClick={() => setMode(m)}
                >
                  <span className="s-join-mode-ico">
                    <MIcon className="ico" />
                  </span>
                  <strong>{MODE_LABEL[m]}</strong>
                </button>
              )
            })}
          </div>
          <p className="s-hint">{MODE_BLURB[mode]}</p>
        </div>
        {err && <div className="s-alert">{err}</div>}
        <div className="s-modal-actions">
          <button className="s-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="s-btn primary" onClick={() => void create()} disabled={busy}>
            {busy ? 'Creating…' : 'Create room'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ================================================================== *
 * Start a meeting / class / watch party
 * ================================================================== */

function StartPage(props: Props & { mode: MeetingMode; flash: (m: string) => void }) {
  const { mode, profile, connecting, onJoin } = props
  const Icon = MODE_ICON[mode]
  const defaultName =
    mode === 'class'
      ? props.config?.defaultClassName || (profile ? `${firstName(profile)}'s class` : 'New class')
      : profile
        ? `${firstName(profile)}'s ${MODE_LABEL[mode].toLowerCase()}`
        : `New ${MODE_LABEL[mode].toLowerCase()}`
  const [name, setName] = useState(defaultName)
  const [code, setCode] = useState('')

  const start = () => {
    if (connecting) return
    onJoin({
      kind: 'host',
      mode,
      className: name.trim() || defaultName,
      code: isFullCode(code) ? code : undefined,
    })
  }

  return (
    <div className="s-page">
      <div className="s-head">
        <div>
          <h1>{MODE_LABEL[mode]}</h1>
          <p>{MODE_BLURB[mode]}</p>
        </div>
      </div>
      <div className="s-grid two">
        <section className="s-card">
          <div className="s-card-head">
            <h2>
              <Icon className="ico" /> Start now
            </h2>
          </div>
          <div className="s-field">
            <label htmlFor="start-name">Name</label>
            <input
              id="start-name"
              className="s-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && start()}
            />
          </div>
          <div className="s-field">
            <label htmlFor="start-code">Code (optional)</label>
            <input
              id="start-code"
              className="s-input code"
              value={code}
              onChange={(e) => setCode(normaliseCode(e.target.value))}
              onKeyDown={(e) => e.key === 'Enter' && start()}
              placeholder="Zpot picks one"
              spellCheck={false}
            />
            <p className="s-hint">
              {code.length === 0
                ? 'Leave it empty and Zpot gives you a six-character code to share.'
                : code.length === 6
                  ? `People join with ${code}, if it is free.`
                  : code.length === 8
                    ? `Opens room ${prettyCode(code)}.`
                    : 'Six characters for a one-off code, eight for a room.'}
            </p>
          </div>
          <button className="s-btn primary lg block" onClick={start} disabled={connecting}>
            {connecting ? 'Starting…' : `Start ${MODE_LABEL[mode].toLowerCase()}`}
          </button>
          {mode === 'class' && !isBrowser && (
            <p className="s-hint">
              Class mode shares your workspace, or a whole screen or window, which needs Screen Recording permission in
              System Settings on a Mac.
            </p>
          )}
          {mode === 'watch' && (
            <p className="s-hint">
              Pick a video file (with an optional .srt subtitle file) once you are in, or share a screen. Viewers can't
              open a mic or camera; they chat and react.
            </p>
          )}
        </section>
        <RoomsCard {...props} filter={mode} />
      </div>
    </div>
  )
}

/* ================================================================== *
 * Join with a code
 * ================================================================== */

function JoinPage({ config, connecting, onJoin }: Props) {
  const [code, setCode] = useState(readLinkCode)
  const [found, setFound] = useState<{ className: string; mode?: MeetingMode; meetingRoom?: boolean } | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    setFound(null)
    if (!isFullCode(code) || !config) return
    const ctl = new AbortController()
    setChecking(true)
    const t = window.setTimeout(async () => {
      const hit = await lookupMeeting(config.tokenEndpoint, code, ctl.signal, 'preview')
      if (hit) warmMediaServer(hit.url)
      if (!ctl.signal.aborted) {
        setFound(hit)
        setChecking(false)
      }
    }, code.length === 6 ? 80 : 0)
    return () => {
      window.clearTimeout(t)
      ctl.abort()
      setChecking(false)
    }
  }, [code, config])

  const join = () => isFullCode(code) && !connecting && onJoin({ kind: 'joinee', code })

  return (
    <div className="s-page" style={{ maxWidth: 560 }}>
      <div className="s-head">
        <div>
          <h1>Join with a code</h1>
          <p>Enter the code from your host. Guests only need a display name.</p>
        </div>
      </div>
      <section className="s-card">
        <input
          className="s-input code"
          style={{ height: 52, fontSize: 22, textAlign: 'center' }}
          value={code}
          autoFocus
          onChange={(e) => setCode(normaliseCode(e.target.value))}
          onKeyDown={(e) => e.key === 'Enter' && join()}
          placeholder="4F7K2M"
          aria-label="Meeting code"
          spellCheck={false}
        />
        {isFullCode(code) && (
          <div className="s-join-result" aria-live="polite">
            {checking ? (
              <p className="s-join-status">Checking the code…</p>
            ) : !found ? (
              <p className="s-join-status bad">Nothing is running with that code. Check it with the host.</p>
            ) : (
              <>
                <p className="s-join-status ok">
                  <strong>{found.className}</strong>
                  {found.mode
                    ? ` is running as a ${MODE_LABEL[found.mode].toLowerCase()}.`
                    : ' is running. The host’s app sets the mode as you join.'}
                </p>
                <div className="s-join-modes">
                  {(['meeting', 'class', 'watch'] as const).map((m) => {
                    const MIcon = MODE_ICON[m]
                    const on = found.mode === m
                    return (
                      <div key={m} className={`s-join-mode is-${m}${on ? ' on' : ''}${found.mode && !on ? ' off' : ''}`}>
                        <span className="s-join-mode-ico">
                          <MIcon className="ico" />
                        </span>
                        <strong>{MODE_LABEL[m]}</strong>
                        {on && <small>This session</small>}
                      </div>
                    )
                  })}
                </div>
                {found.meetingRoom && <p className="s-hint">It's a room: you can wait inside until the host arrives.</p>}
              </>
            )}
          </div>
        )}
        <button className="s-btn primary lg block" disabled={!isFullCode(code) || connecting} onClick={join}>
          {connecting
            ? 'Joining…'
            : found?.mode
              ? `Join ${MODE_LABEL[found.mode].toLowerCase()}`
              : 'Join'}
        </button>
      </section>
      <ExistingRooms config={config} connecting={connecting} onJoin={(c) => onJoin({ kind: 'joinee', code: c })} />
    </div>
  )
}

/** Rooms other people created that you have joined before: one click to go back. */
function ExistingRooms({ config, connecting, onJoin }: { config: Props['config']; connecting: boolean; onJoin: (code: string) => void }) {
  const rooms = useVisited()
  // Refresh "live" for the list as soon as the page opens.
  useEffect(() => {
    if (!config || !rooms.length) return
    const ctl = new AbortController()
    void (async () => {
      for (const r of rooms) {
        const hit = await lookupMeeting(config.tokenEndpoint, r.code.replace(/[^A-Z0-9]/gi, ''), ctl.signal)
        if (ctl.signal.aborted) return
        if (hit && typeof hit.live === 'boolean')
          visitedStore.set((l) => l.map((x) => (x.code === r.code ? { ...x, live: hit.live, people: hit.people, name: hit.className || x.name } : x)))
      }
    })()
    return () => ctl.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, rooms.length])

  return (
    <section className="s-card s-existing">
      <div className="s-card-head">
        <h2>Existing rooms</h2>
        <span className="s-hint" style={{ margin: 0 }}>Rooms you joined before</span>
      </div>
      {rooms.length === 0 ? (
        <p className="s-hint" style={{ margin: 0 }}>
          When you join someone's room, it's saved here so you can come back without the code. You'll also get a notification when its host starts a
          meeting.
        </p>
      ) : (
        <ul className="s-existing-list">
          {rooms.map((r) => {
            const MIcon = MODE_ICON[r.mode] ?? VideoIcon
            return (
              <li key={r.code} className="s-existing-row">
                <span className={`s-existing-ico is-${r.mode}`}>
                  <MIcon className="ico" />
                </span>
                <div className="s-existing-text">
                  <strong>
                    {r.name}
                    {r.live && <em className="s-live-tag">Live{r.people ? ` · ${r.people}` : ''}</em>}
                  </strong>
                  <small>
                    {MODE_LABEL[r.mode]} · {prettyCode(r.code.replace(/[^A-Z0-9]/gi, ''))} · last joined{' '}
                    {new Date(r.lastJoined).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                  </small>
                </div>
                <button className={`s-btn sm${r.live ? ' primary' : ''}`} disabled={connecting} onClick={() => onJoin(r.code.replace(/[^A-Z0-9]/gi, ''))}>
                  {r.live ? 'Join now' : 'Join'}
                </button>
                <button className="s-icon-btn" aria-label={`Remove ${r.name}`} title="Remove from this list" onClick={() => forgetVisit(r.code)}>
                  ×
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/* ================================================================== *
 * Settings
 * ================================================================== */

type SettingsSection =
  | 'general' | 'video' | 'audio' | 'notifications' | 'calendar' | 'recording' | 'sharing'
  | 'accessibility' | 'shortcuts' | 'statistics' | 'account' | 'about'
const SETTINGS_SECTIONS: { id: SettingsSection; label: string; icon: typeof HomeIcon; keys: string }[] = [
  { id: 'general', label: 'General', icon: SettingsIcon, keys: 'appearance theme light dark system colour color mode time zone clock 12 24 hour country' },
  { id: 'video', label: 'Video & effects', icon: VideoIcon, keys: 'camera video webcam preview' },
  { id: 'audio', label: 'Audio', icon: HeadphonesIcon, keys: 'microphone mic speaker sound test mute' },
  { id: 'notifications', label: 'Notifications & sounds', icon: BellIcon, keys: 'reminder alert notification task due starting sound chime join chat' },
  { id: 'calendar', label: 'Calendar', icon: CalendarIcon, keys: 'google calendar sync' },
  { id: 'recording', label: 'Recording', icon: RecordDotIcon, keys: 'recording folder clips' },
  { id: 'sharing', label: 'Share screen', icon: MonitorIcon, keys: 'screen share permission' },
  { id: 'accessibility', label: 'Accessibility', icon: AccessibilityIcon, keys: 'captions subtitle size motion animation' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: KeypadIcon, keys: 'keyboard shortcuts keys hotkey' },
  { id: 'statistics', label: 'Statistics', icon: ChartIcon, keys: 'statistics history usage sessions time' },
  { id: 'account', label: 'My account', icon: UserIcon, keys: 'profile photo name email sign out account' },
  { id: 'about', label: 'About', icon: InfoIcon, keys: 'version about server' },
]

function initialSection(): SettingsSection {
  const s = new URLSearchParams(window.location.hash.slice(1)).get('section')
  return SETTINGS_SECTIONS.some((x) => x.id === s) ? (s as SettingsSection) : 'general'
}

function SettingsPage({
  profile,
  config,
  onSignOut,
  recordingsFolder,
  onChangeRecordingsFolder,
  onRequireProfile,
  onSignIn,
  onProfileSaved,
  section: forced,
}: Props & { section?: SettingsSection }) {
  const [section, setSection] = useState<SettingsSection>(() => forced ?? initialSection())
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState(false)
  const theme = useStore(themeStore)
  const [version, setVersion] = useState('')
  useEffect(() => {
    window.bell
      .appInfo()
      .then((i) => setVersion(i.version))
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    if (forced) setSection(forced)
  }, [forced])
  // Desktop: the main window asked this Settings window to show a section.
  useEffect(() => window.bell.onSettingsSection?.((id) => setSection(id as SettingsSection)), [])
  const counts = useMemo(() => ({ rooms: roomsStore.get().length }), [])

  const q = query.trim().toLowerCase()
  const visible = SETTINGS_SECTIONS.filter((x) => !q || x.label.toLowerCase().includes(q) || x.keys.includes(q))
  const current = SETTINGS_SECTIONS.find((x) => x.id === section)!

  return (
    <div className="s-page s-settings s-settings2">
      <aside className="s-set-nav">
        <label className="s-set-search">
          <SearchIcon className="ico" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search settings" />
        </label>
        <nav>
          {visible.map((x) => (
            <button key={x.id} className={x.id === section ? 'on' : ''} onClick={() => setSection(x.id)}>
              <x.icon className="ico" />
              {x.label}
            </button>
          ))}
          {!visible.length && <p className="s-hint" style={{ padding: '8px 12px' }}>No settings match.</p>}
        </nav>
      </aside>

      <div className="s-set-body">
        <h1 className="s-set-title">{section === 'general' ? 'Appearance' : current.label}</h1>

        {section === 'general' && (
          <section className="s-card">
            <div className="s-card-head">
              <h2>Color mode</h2>
            </div>
            <div className="s-modecards" role="radiogroup" aria-label="Color mode">
              {(
                [
                  ['light', 'Light'],
                  ['dark', 'Dark'],
                  ['system', 'System setting'],
                ] as const
              ).map(([v, label]) => (
                <button key={v} role="radio" aria-checked={theme === v} className={`s-modecard${theme === v ? ' on' : ''}`} onClick={() => themeStore.set(v)}>
                  <span className={`s-modecard-pic ${v}`}>
                    <i className="side" />
                    <i className="win">
                      <b />
                      <b />
                    </i>
                  </span>
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <p className="s-hint" style={{ marginTop: 14 }}>
              “System setting” follows your computer. Meetings, classes and watch parties use the same mode.
            </p>
          </section>
        )}

        {section === 'general' && <TimeSettings />}
        {section === 'general' && <StartupSettings />}
        {section === 'video' && <VideoSettings />}
        {section === 'audio' && <AudioSettings />}
        {section === 'notifications' && (
          <>
            <PreferencesCard title="Reminders" hideAppearance />
            <SoundSettings />
          </>
        )}
        {section === 'accessibility' && <AccessibilitySettings />}
        {section === 'shortcuts' && <ShortcutSettings />}
        {section === 'statistics' && <StatisticsSettings endpoint={config?.tokenEndpoint} version={version || __BELL_VERSION__} signedIn={!!profile} />}

        {section === 'calendar' && (profile ? <GoogleCalendarCard /> : <button className="s-btn" onClick={onSignIn}>Sign in to connect a calendar</button>)}

        {section === 'recording' && (
          <section className="s-card">
            <div className="s-card-head">
              <h2>Where recordings go</h2>
              {!isBrowser && (
                <button className="s-btn sm" onClick={onChangeRecordingsFolder}>
                  Change folder
                </button>
              )}
            </div>
            <p className="s-hint">
              {isBrowser ? 'In the browser, each recording is saved where you choose.' : recordingsFolder || 'Videos/Zpot'}
            </p>
            <p className="s-hint">Full recordings and pre-recorded clips both go here. Open them from Recordings.</p>
          </section>
        )}

        {section === 'sharing' && (
          <section className="s-card">
            <div className="s-card-head">
              <h2>Screen Recording permission</h2>
              {!isBrowser && (
                <button className="s-btn sm" onClick={() => window.bell.openScreenSettings()}>
                  Open macOS settings
                </button>
              )}
            </div>
            <p className="s-hint">
              Sharing a screen or window, and Class mode's workspace, need macOS Screen Recording permission for Zpot. After
              switching it on, quit and reopen Zpot.
            </p>
          </section>
        )}

        {section === 'account' && (
          <section className="s-card">
            <div className="s-card-head">
              <h2>Profile</h2>
              {profile ? (
                <div className="s-row" style={{ gap: 8 }}>
                  <button className="s-btn sm" onClick={() => setEditing(true)}>
                    Edit profile
                  </button>
                  <button className="s-btn danger sm" onClick={onSignOut}>
                    <LogOutIcon className="ico" /> Sign out
                  </button>
                </div>
              ) : (
                <button className="s-btn primary sm" onClick={() => onRequireProfile('Sign up to host sessions.', () => undefined)}>
                  Sign up
                </button>
              )}
            </div>
            {profile ? (
              <div className="s-account">
                <button className="s-pe-mini" onClick={() => setEditing(true)} title="Change photo">
                  <Avatar name={profile.name} size={88} />
                </button>
                <div>
                  <strong>{profile.name}</strong>
                  <p className="s-hint">{profile.email}</p>
                  <button className="s-link" onClick={() => setEditing(true)}>
                    Change photo or name
                  </button>
                </div>
              </div>
            ) : (
              <button className="s-btn ghost sm" onClick={onSignIn}>Sign in</button>
            )}
          </section>
        )}

        {section === 'about' && (
          <section className="s-card">
            <div className="s-card-head">
              <h2>Zpot {version || __BELL_VERSION__}</h2>
            </div>
            <p className="s-hint">
              {counts.rooms} saved {counts.rooms === 1 ? 'room' : 'rooms'}

            </p>
            <p className="s-hint">Web app · <a href="https://zpot-60088527616.development.catalystserverless.in/app/" target="_blank" rel="noreferrer">zpot on Catalyst</a></p>
            {config && <p className="s-hint">Meeting API · {config.tokenEndpoint}</p>}
            <p className="s-hint">Tasks, notes, calendar and rooms are kept on this computer only.</p>
          </section>
        )}

        {editing && profile && (
          <ProfileEditor profile={profile} onClose={() => setEditing(false)} onSaved={(p) => onProfileSaved?.(p)} />
        )}
      </div>
    </div>
  )
}

/** One line at the bottom of the Home tasks card: type, press Enter, done. */
function QuickAddTask() {
  const [title, setTitle] = useState('')
  const add = () => {
    const t = title.trim()
    if (!t) return
    addTask(t)
    setTitle('')
  }
  return (
    <form
      className="s-quickadd"
      onSubmit={(e) => {
        e.preventDefault()
        add()
      }}
    >
      <PlusIcon className="ico" />
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task and press Enter" maxLength={200} />
      {title.trim() && (
        <button type="submit" className="s-btn primary sm">
          Add
        </button>
      )}
    </form>
  )
}

/**
 * The big card on Home: your personal room, one click to go in.
 * No room yet: the same card offers to create one.
 */
function RoomHero(props: Props & { flash: (m: string) => void; onAllRooms: () => void; onCreate: () => void }) {
  const { connecting, onJoin, onRequireProfile, flash, onAllRooms, onCreate } = props
  const rooms = useStore(roomsStore)
  const sorted = useMemo(
    () => [...rooms].sort((a, b) => (b.lastUsedAt || b.createdAt) - (a.lastUsedAt || a.createdAt)),
    // Order is fixed while the carousel runs; only a new or removed room re-sorts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rooms.length, rooms.map((r) => r.code).join()],
  )
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const count = sorted.length
  const room = count ? sorted[index % count] : undefined

  // A newly created room is shown first.
  const lastCount = useRef(count)
  useEffect(() => {
    if (count > lastCount.current) setIndex(0)
    lastCount.current = count
  }, [count])

  // Slowly cycle through rooms; hovering the card holds it still.
  useEffect(() => {
    if (count < 2 || paused) return
    const id = window.setInterval(() => setIndex((i) => (i + 1) % count), 6000)
    return () => window.clearInterval(id)
  }, [count, paused, index])

  const enter = () => {
    if (!room || connecting) return
    onRequireProfile('To open your room, tell us who you are. It only happens once.', () => {
      touchRoom(room.code)
      onJoin({ kind: 'host', mode: room.mode, className: room.name, code: room.code })
    })
  }
  const copy = () => {
    if (!room) return
    if (!navigator.clipboard) return flash('Clipboard unavailable.')
    void navigator.clipboard.writeText(inviteText(room.code, room.name))
      .then(() => flash('Invite copied with code and link.'))
      .catch(() => flash('Could not copy the invite.'))
  }

  return (
    <section
      className={`s-roomhero${room ? ` is-${room.mode}` : ''}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="s-roomhero-text" key={room?.code ?? 'none'}>
        {room ? (
          <>
            <span className="s-eyebrow">
              {count > 1 ? `Room ${(index % count) + 1} of ${count}` : 'Your room'} · {MODE_LABEL[room.mode]} · {prettyCode(room.code)}
            </span>
            <h2>{room.name}</h2>
            <p>Same code every time. Share it once and people can always come back, even before you arrive.</p>
            <div className="s-roomhero-links">
              <button onClick={copy}>
                <CopyIcon className="ico" /> Copy invite
              </button>
              <button onClick={onAllRooms}>
                <DoorIcon className="ico" /> Manage rooms
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="s-eyebrow">Your room</span>
            <h2>Create your personal room</h2>
            <p>A room keeps the same code forever, so the people you meet with always know where to find you.</p>
          </>
        )}
      </div>
      <div className="s-roomhero-side">
        {room ? (
          <button className="s-roomhero-cta" onClick={enter} disabled={connecting}>
            Enter your room <ArrowRightIcon className="ico" />
          </button>
        ) : (
          <button
            className="s-roomhero-cta"
            onClick={() => onRequireProfile('Sign up to create a room. Your rooms stay on this dashboard.', onCreate)}
          >
            <PlusIcon className="ico" /> Create your room
          </button>
        )}
        {count > 1 && (
          <div className="s-roomhero-nav">
            <div className="s-roomhero-dots" role="tablist" aria-label="Your rooms">
              {sorted.map((r, i) => (
                <button
                  key={r.code}
                  role="tab"
                  aria-selected={i === index % count}
                  aria-label={r.name}
                  className={i === index % count ? 'on' : ''}
                  onClick={() => setIndex(i)}
                />
              ))}
            </div>
            <button className="s-roomhero-next" onClick={() => setIndex((i) => (i + 1) % count)} aria-label="Next room" title="Next room">
              <ArrowRightIcon className="ico" />
            </button>
          </div>
        )}
      </div>
      {count > 1 && !paused && <span className="s-roomhero-timer" key={`t${index}`} />}
    </section>
  )
}


/** The big clock at the top of Home. Ticks on the minute. */
function HomeClock({ name, todays }: { name: string; todays: number }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let id = 0
    const tick = () => {
      setNow(new Date())
      id = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50)
    }
    id = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50)
    return () => window.clearTimeout(id)
  }, [])
  const prefs = useSettings()
  const zone = prefs.timeZone || systemZone()
  const h = Number(now.toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: zone }))
  const greet = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
  const parts = new Intl.DateTimeFormat(undefined, clockFormat(prefs, { hour: 'numeric', minute: '2-digit', timeZone: zone })).formatToParts(now)
  const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim()
  const period = parts.find((p) => p.type === 'dayPeriod')?.value
  return (
    <div className="s-clock">
      <p className="s-clock-place">{placeOfZone(zone)}</p>
      <h1>
        {time}
        {period && <span className="s-clock-ampm">{period.toUpperCase()}</span>}
      </h1>
      <p className="s-clock-date">{now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: zone })}</p>
      <p className="s-clock-sub">
        {name ? `${greet}, ${name}. ` : `${greet}. `}
        {todays ? `You have ${todays} ${todays === 1 ? 'session' : 'sessions'} today.` : 'Nothing scheduled today.'}
      </p>
    </div>
  )
}
