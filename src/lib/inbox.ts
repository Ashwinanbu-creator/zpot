/**
 * Notifications inside Zpot (the bell icon in the top bar), plus the rooms
 * you have joined that someone else owns ("Existing rooms").
 *
 * Every reminder also goes to the system as a desktop notification; the inbox
 * keeps them so nothing is lost if the system one was missed.
 */
import { lookupMeeting } from './api'
import { persisted, roomsStore, useStore } from './workspaceStore'
import type { MeetingMode } from './workspaceStore'

export type InboxAction =
  | { type: 'join'; code: string }
  | { type: 'start'; eventId: string }
  | { type: 'page'; page: 'calendar' | 'tasks' | 'join' }

export type InboxItem = {
  id: string
  kind: 'room' | 'event' | 'task'
  title: string
  body: string
  at: number
  read: boolean
  action?: InboxAction
}

const isArr = <T,>(v: unknown): v is T[] => Array.isArray(v)
export const inboxStore = persisted<InboxItem[]>('bell3.inbox', [], isArr, true)
export const useInbox = () => useStore(inboxStore)

export function pushInbox(item: Omit<InboxItem, 'at' | 'read'>) {
  inboxStore.set((list) => [{ ...item, at: Date.now(), read: false }, ...list.filter((x) => x.id !== item.id)].slice(0, 100))
}
export const markAllRead = () => inboxStore.set((l) => l.map((x) => ({ ...x, read: true })))
export const markRead = (id: string) => inboxStore.set((l) => l.map((x) => (x.id === id ? { ...x, read: true } : x)))
export const clearInbox = () => inboxStore.set([])

/* ---------------- Existing rooms ---------------- */

export type VisitedRoom = {
  code: string
  name: string
  mode: MeetingMode
  lastJoined: number
  /** Last known state, so "started" is announced once per meeting. */
  live?: boolean
  people?: number
  checkedAt?: number
}
export const visitedStore = persisted<VisitedRoom[]>('bell3.visited', [], isArr, true)
export const useVisited = () => useStore(visitedStore)

const plain = (c: string) => c.replace(/[^A-Z0-9]/gi, '').toUpperCase()
/** Rooms (8 characters) last; one-off classes (6) end, so they are not kept. */
export const isRoomCode = (c: string) => plain(c).length === 8

/** Remember a room someone else created, after you joined it. */
export function recordVisit(code: string, name: string, mode: MeetingMode) {
  if (!isRoomCode(code)) return
  if (roomsStore.get().some((r) => plain(r.code) === plain(code))) return // your own room
  visitedStore.set((list) => [
    { ...(list.find((r) => plain(r.code) === plain(code)) ?? {}), code, name: name || 'Room', mode, lastJoined: Date.now(), live: true },
    ...list.filter((r) => plain(r.code) !== plain(code)),
  ].slice(0, 30))
}
export const forgetVisit = (code: string) => visitedStore.set((l) => l.filter((r) => plain(r.code) !== plain(code)))

/* ---------------- watcher ---------------- */

const MODE_WORD: Record<MeetingMode, string> = { meeting: 'meeting', class: 'class', watch: 'watch party' }

let watchTimer: number | undefined
/** Check each existing room once a minute; announce when its host starts. */
export function startRoomWatch(base: string, sysNotify: (title: string, body: string, onClick: () => void) => void, onJoin: (code: string) => void) {
  if (watchTimer) return () => undefined
  let busy = false
  let stopped = false
  const tick = async () => {
    if (stopped || busy || !navigator.onLine) return
    busy = true
    try {
      for (const r of visitedStore.get()) {
        const hit = await lookupMeeting(base, plain(r.code))
        if (stopped) return
        if (!hit || typeof hit.live !== 'boolean') continue // an older server cannot tell
        const mode = (hit.mode as MeetingMode) || r.mode
        const name = hit.className || r.name
        const started = hit.live && r.live === false
        visitedStore.set((list) =>
          list.map((x) => (x.code === r.code ? { ...x, name, mode, live: hit.live, people: hit.people, checkedAt: Date.now() } : x)),
        )
        if (started) {
          const title = `${name} is live`
          const body = `The host started a ${MODE_WORD[mode]} in your existing room “${name}”. Join now?`
          pushInbox({ id: `live:${r.code}:${Date.now()}`, kind: 'room', title, body, action: { type: 'join', code: plain(r.code) } })
          sysNotify(title, body, () => { if (!stopped) onJoin(plain(r.code)) })
        }
      }
    } finally {
      busy = false
    }
  }
  // A room you are leaving is still "live"; the first check after that sets the baseline.
  const firstCheck = window.setTimeout(() => void tick(), 4000)
  watchTimer = window.setInterval(() => void tick(), 60_000)
  return () => {
    stopped = true
    window.clearTimeout(firstCheck)
    window.clearInterval(watchTimer)
    watchTimer = undefined
  }
}
