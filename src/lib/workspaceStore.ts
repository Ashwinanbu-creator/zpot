/**
 * Zpot 3 personal workspace: tasks, notes, calendar events and rooms.
 *
 * Kept on this machine in localStorage, like MEZY. Nothing here goes to the
 * token service — it is the person's own planner, and the meeting server has
 * no business holding it. Every list is a tiny external store so any screen
 * (the dashboard, a page, the in-meeting panel) re-renders when another one
 * changes it.
 */
import { useSyncExternalStore } from 'react'

export type MeetingMode = 'meeting' | 'class' | 'watch'

export type Task = {
  id: string
  title: string
  done: boolean
  /** YYYY-MM-DD, or '' for no due date. */
  due: string
  priority: 'low' | 'normal' | 'high'
  createdAt: number
  /** Set when the task was added from inside a meeting. */
  meeting?: { code: string; name: string }
}

export type Note = {
  id: string
  title: string
  body: string
  pinned: boolean
  createdAt: number
  updatedAt: number
  meeting?: { code: string; name: string }
}

export type CalendarEvent = {
  id: string
  title: string
  /** YYYY-MM-DD */
  date: string
  /** HH:MM, 24-hour */
  start: string
  /** Minutes. */
  duration: number
  mode: MeetingMode
  /** A saved room to open; empty means a fresh code when started. */
  roomCode: string
  notes: string
  createdAt: number
  /** Set once the event has been copied to Google Calendar. */
  googleId?: string
  /** Events that came from Google Calendar (read-only in Zpot). */
  source?: 'google'
  link?: string
  allDay?: boolean
}

/** A room that stays on the dashboard: same code every time. */
export type SavedRoom = {
  code: string
  name: string
  mode: MeetingMode
  createdAt: number
  lastUsedAt: number
  /**
   * The server's proof that this machine created the room. Needed to start it
   * as host; never shown or shared — the code is what participants get.
   */
  roomKey?: string
}

/** The stored owner key for a room code, if this machine created that room. */
export function roomKeyFor(code: string | undefined): string | undefined {
  if (!code) return undefined
  return roomsStore.get().find((r) => r.code === code)?.roomKey
}

export type ThemeChoice = 'system' | 'light' | 'dark'

/* ------------------------------------------------------------------ */

export type Store<T> = {
  get(): T
  set(next: T | ((prev: T) => T)): void
  subscribe(fn: () => void): () => void
}

let accountScope: { id: string; legacyOwner: boolean } | null = null
const scopedStores = new Set<() => void>()

export function setWorkspaceAccount(id: string | null, legacyOwner = false) {
  if ((accountScope?.id ?? null) === id) return
  accountScope = id ? { id, legacyOwner } : null
  scopedStores.forEach((refresh) => refresh())
}

export function getWorkspaceAccount() {
  return accountScope?.id ?? null
}

export function persisted<T>(key: string, fallback: T, validate: (v: unknown) => v is T, scoped = false): Store<T> {
  const activeKey = () => scoped ? (accountScope && `zpot.account.${accountScope.id}.${key}`) : key
  let value: T = fallback
  const listeners = new Set<() => void>()
  function refresh() {
    value = fallback
    const storageKey = activeKey()
    try {
      if (storageKey) {
        let raw = localStorage.getItem(storageKey)
        if (scoped && raw === null && accountScope?.legacyOwner) {
          raw = localStorage.getItem(key)
          if (raw === null && key === 'bell3.rooms') raw = JSON.stringify(migrateRooms())
          // Record even an empty migration so later sign-ins never restore old data.
          localStorage.setItem(storageKey, raw ?? JSON.stringify(fallback))
        }
        if (raw !== null) {
          const parsed = JSON.parse(raw)
          if (validate(parsed)) value = parsed
        }
      }
    } catch {
      // Keep the in-memory fallback when storage is unavailable.
    }
    listeners.forEach((fn) => fn())
  }
  refresh()
  if (scoped) scopedStores.add(refresh)
  // Another Zpot window (or tab) changed this key: follow it.
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key !== activeKey()) return
      try {
        const parsed = e.newValue == null ? fallback : JSON.parse(e.newValue)
        if (e.newValue == null || validate(parsed)) {
          value = parsed
          listeners.forEach((fn) => fn())
        }
      } catch {
        /* ignore a half-written value */
      }
    })
  }
  return {
    get: () => value,
    set(next) {
      value = typeof next === 'function' ? (next as (p: T) => T)(value) : next
      try {
        const storageKey = activeKey()
        if (storageKey) localStorage.setItem(storageKey, JSON.stringify(value))
      } catch {
        /* storage off: keep it for this session */
      }
      listeners.forEach((fn) => fn())
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}

const isArray = (v: unknown): v is any[] => Array.isArray(v)

export const tasksStore = persisted<Task[]>('bell3.tasks', [], isArray, true)
export const notesStore = persisted<Note[]>('bell3.notes', [], isArray, true)
export const eventsStore = persisted<CalendarEvent[]>('bell3.events', [], isArray, true)
export const themeStore = persisted<ThemeChoice>(
  'bell3.theme',
  'system',
  (v): v is ThemeChoice => v === 'system' || v === 'light' || v === 'dark',
)

/**
 * Rooms. Migrates the 2.x lobby's list (bell.meetingRooms, class rooms only)
 * the first time, so nobody loses a code they have already handed out.
 */
export const roomsStore = persisted<SavedRoom[]>('bell3.rooms', [], isArray, true)

function migrateRooms(): SavedRoom[] {
  try {
    const old = JSON.parse(localStorage.getItem('bell.meetingRooms') ?? '[]')
    if (!Array.isArray(old)) return []
    return old
      .filter((r) => r && typeof r.code === 'string')
      .map((r) => ({
        code: r.code,
        name: String(r.name || 'Meeting room'),
        mode: 'class' as MeetingMode,
        createdAt: Date.now(),
        lastUsedAt: 0,
      }))
  } catch {
    return []
  }
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}

export const uid = () =>
  (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).slice(0, 12)

/* ---------------- helpers ---------------- */

/** Local-time YYYY-MM-DD. toISOString() would give UTC and shift the day in India after 18:30. */
export function ymd(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function addTask(title: string, extra: Partial<Task> = {}): Task {
  const task: Task = {
    id: uid(),
    title: title.trim(),
    done: false,
    due: '',
    priority: 'normal',
    createdAt: Date.now(),
    ...extra,
  }
  tasksStore.set((list) => [task, ...list])
  return task
}

export function updateTask(id: string, patch: Partial<Task>) {
  tasksStore.set((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)))
}

export function removeTask(id: string) {
  tasksStore.set((list) => list.filter((t) => t.id !== id))
}

export function addNote(extra: Partial<Note> = {}): Note {
  const now = Date.now()
  const note: Note = { id: uid(), title: '', body: '', pinned: false, createdAt: now, updatedAt: now, ...extra }
  notesStore.set((list) => [note, ...list])
  return note
}

export function updateNote(id: string, patch: Partial<Note>) {
  notesStore.set((list) => list.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)))
}

export function removeNote(id: string) {
  notesStore.set((list) => list.filter((n) => n.id !== id))
}

/** Google Calendar sync listens here (set by lib/googleCalendar). */
export const eventHooks: {
  added?: (e: CalendarEvent) => void
  updated?: (e: CalendarEvent) => void
  removed?: (e: CalendarEvent) => void
} = {}

export function addEvent(ev: Omit<CalendarEvent, 'id' | 'createdAt'>): CalendarEvent {
  const event: CalendarEvent = { ...ev, id: uid(), createdAt: Date.now() }
  eventsStore.set((list) => [...list, event])
  eventHooks.added?.(event)
  return event
}

export function updateEvent(id: string, patch: Partial<CalendarEvent>) {
  eventsStore.set((list) => list.map((e) => (e.id === id ? { ...e, ...patch } : e)))
  const now = eventsStore.get().find((e) => e.id === id)
  if (now) eventHooks.updated?.(now)
}

export function removeEvent(id: string) {
  const gone = eventsStore.get().find((e) => e.id === id)
  eventsStore.set((list) => list.filter((e) => e.id !== id))
  if (gone) eventHooks.removed?.(gone)
}

/** Events sorted by start, from today on. */
export function upcomingEvents(list: CalendarEvent[], from = new Date()): CalendarEvent[] {
  const today = ymd(from)
  return list
    .filter((e) => e.date >= today)
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
}

export function saveRoom(room: Omit<SavedRoom, 'createdAt' | 'lastUsedAt'>) {
  roomsStore.set((list) => [
    { ...room, createdAt: Date.now(), lastUsedAt: 0 },
    ...list.filter((r) => r.code !== room.code),
  ])
}

export function touchRoom(code: string) {
  roomsStore.set((list) => list.map((r) => (r.code === code ? { ...r, lastUsedAt: Date.now() } : r)))
}

export function removeRoom(code: string) {
  roomsStore.set((list) => list.filter((r) => r.code !== code))
}

export const MODE_LABEL: Record<MeetingMode, string> = {
  meeting: 'Meeting',
  class: 'Class',
  watch: 'Watch party',
}

/** ABCD-EFGH for eight-character room codes, as-is for six. */
export const prettyCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code)
