/**
 * Preferences and reminders (Zpot 3.0.2).
 *
 * Reminders are desktop notifications raised by Zpot itself while it is open
 * (in the desktop app it keeps running in the background). Fired reminders are
 * remembered so a restart never repeats one.
 */
import { useSyncExternalStore } from 'react'
import { eventsStore, persisted, tasksStore, ymd, type CalendarEvent, type MeetingMode } from './workspaceStore'
import { googleEvents } from './googleCalendar'
import { pushInbox, type InboxAction, type InboxItem } from './inbox'

export type Prefs = {
  duration: number
  /** Minutes before; 0 = no reminder. */
  reminder: number
  type: MeetingMode
  meetingReminders: boolean
  startAlert: boolean
  taskReminders: boolean
}
const DEFAULTS: Prefs = { duration: 60, reminder: 15, type: 'meeting', meetingReminders: true, startAlert: true, taskReminders: true }

export const prefsStore = persisted<Prefs>('bell3.prefs', DEFAULTS, (v): v is Prefs => !!v && typeof v === 'object')
prefsStore.set((p) => ({ ...DEFAULTS, ...p }))
// 3.1: task reminders are on by default; switch them on once for older installs.
if (!localStorage.getItem('bell3.prefs.tasksOn')) {
  localStorage.setItem('bell3.prefs.tasksOn', '1')
  prefsStore.set((p) => ({ ...p, taskReminders: true }))
}
export const usePrefs = () => useSyncExternalStore(prefsStore.subscribe, prefsStore.get, prefsStore.get)
export const setPrefs = (p: Partial<Prefs>) => prefsStore.set((x) => ({ ...x, ...p }))

const fired = persisted<string[]>('bell3.reminders.fired', [], (v): v is string[] => Array.isArray(v))

export async function askNotificationPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  return (await Notification.requestPermission()) === 'granted'
}

/** A system notification only (no inbox entry). */
export function systemNotify(title: string, body: string, onClick?: () => void) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const n = new Notification(title, { body, silent: false })
  n.onclick = () => {
    window.focus()
    onClick?.()
    n.close()
  }
}

function notify(
  key: string,
  title: string,
  body: string,
  onClick?: () => void,
  inbox?: { kind: InboxItem['kind']; action?: InboxAction },
) {
  if (fired.get().includes(key)) return
  fired.set((list) => [...list.slice(-300), key])
  if (inbox) pushInbox({ id: key, kind: inbox.kind, title, body, action: inbox.action })
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const n = new Notification(title, { body, tag: key, silent: false })
  n.onclick = () => {
    window.focus()
    onClick?.()
    n.close()
  }
}

const startOf = (e: CalendarEvent) => {
  const [y, mo, d] = e.date.split('-').map(Number)
  const [h, m] = e.start.split(':').map(Number)
  return new Date(y, mo - 1, d, h, m).getTime()
}
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const LABEL: Record<MeetingMode, string> = { meeting: 'Meeting', class: 'Class', watch: 'Watch party' }

let timer: number | undefined
let onStartRef: ((e: CalendarEvent) => void) | null = null

/** Runs every 20 s. `onStart` opens the session when "Starting now" is clicked. */
export function startReminders(onStart: (e: CalendarEvent) => void) {
  onStartRef = onStart
  if (timer) return
  const tick = () => {
    const p = prefsStore.get()
    const now = Date.now()
    const events = [...eventsStore.get(), ...googleEvents.get()].filter((e) => !e.allDay)
    for (const e of events) {
      const at = startOf(e)
      if (p.meetingReminders && p.reminder > 0) {
        const remindAt = at - p.reminder * 60_000
        if (now >= remindAt && now < at) {
          notify(
            `r:${e.id}:${e.date}:${e.start}`,
            `${e.title || LABEL[e.mode]} in ${Math.max(1, Math.round((at - now) / 60000))} min`,
            `Scheduled ${LABEL[e.mode].toLowerCase()} at ${time(at)}.`,
            undefined,
            { kind: 'event', action: e.source === 'google' ? { type: 'page', page: 'calendar' } : { type: 'start', eventId: e.id } },
          )
        }
      }
      if (p.startAlert && now >= at && now < at + 5 * 60_000) {
        notify(`s:${e.id}:${e.date}:${e.start}`, `${e.title || LABEL[e.mode]} is starting now`, e.source === 'google' ? 'From Google Calendar' : 'Click to start it in Zpot', () => {
          if (e.source !== 'google') onStartRef?.(e)
        }, { kind: 'event', action: e.source === 'google' ? { type: 'page', page: 'calendar' } : { type: 'start', eventId: e.id } })
      }
    }
    if (p.taskReminders && new Date().getHours() >= 9) {
      const today = ymd()
      const open = tasksStore.get().filter((t) => !t.done)
      const due = open.filter((t) => t.due === today)
      const late = open.filter((t) => t.due && t.due < today)
      const undated = open.filter((t) => !t.due)
      const toTasks = { kind: 'task' as const, action: { type: 'page', page: 'tasks' } as InboxAction }
      if (due.length)
        notify(`t:${today}`, due.length === 1 ? `Due today: ${due[0].title}` : `${due.length} tasks due today`,
          'Finish them today, or move them to another day. ' + due.slice(0, 3).map((t) => `• ${t.title}`).join(' '), undefined, toTasks)
      if (late.length)
        notify(`tl:${today}`, late.length === 1 ? `Overdue: ${late[0].title}` : `${late.length} tasks are overdue`,
          'They passed their due date. Complete them or pick a new day.', undefined, toTasks)
      if (undated.length)
        notify(`tu:${today}`, undated.length === 1 ? `When will you finish “${undated[0].title}”?` : `${undated.length} tasks have no due date`,
          'Give each one a day so Zpot can remind you.', undefined, toTasks)
    }
  }
  tick()
  timer = window.setInterval(tick, 20_000)
}
