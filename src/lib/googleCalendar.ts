/**
 * Google Calendar sync (Zpot 3.0.1).
 *
 * - Pull: events on the user's primary Google calendar (30 days back, 120
 *   ahead) are shown in Zpot's calendar and on Home, read-only, refreshed on
 *   launch, every 5 minutes and on demand.
 * - Push: events created in Zpot are copied to Google with the room code in
 *   the description; edits and deletes follow. Changes made in Google to a
 *   copied event come back into Zpot on the next pull.
 *
 * Sign-in: in the browser build, Google Identity Services (needs an OAuth
 * "Web application" client whose JavaScript origin is the site). In the
 * desktop app, a loopback sign-in in the main process (an OAuth "Desktop app"
 * client), see electron/main.ts.
 */
import { useSyncExternalStore } from 'react'
import {
  eventHooks,
  eventsStore,
  getWorkspaceAccount,
  persisted,
  prettyCode,
  type CalendarEvent,
  type MeetingMode,
} from './workspaceStore'

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const SCOPE = 'https://www.googleapis.com/auth/calendar.events'

export type GoogleSettings = {
  clientId: string
  clientSecret: string
  connected: boolean
  account: string
  push: boolean
  lastSync: number
  error: string
  /** Every connected Google account; the first one receives events made in Zpot. */
  accounts: GoogleAccountState[]
}
export type GoogleAccountState = {
  email: string
  /** ok: syncing. reconnect: Google needs you to sign in again (one click). */
  status: 'ok' | 'reconnect'
  error: string
  lastSync: number
}
const DEFAULTS: GoogleSettings = {
  clientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) || '',
  clientSecret: '',
  connected: false,
  account: '',
  push: true,
  lastSync: 0,
  error: '',
  accounts: [],
}
export const googleSettings = persisted<GoogleSettings>(
  'bell3.google',
  DEFAULTS,
  (v): v is GoogleSettings => !!v && typeof v === 'object' && Array.isArray((v as GoogleSettings).accounts),
  true,
)
export const googleEvents = persisted<CalendarEvent[]>('bell3.google.events', [], (v): v is CalendarEvent[] => Array.isArray(v), true)

const patch = (p: Partial<GoogleSettings>) => googleSettings.set((g) => ({ ...g, ...p }))
export const isDesktopGoogle = () => !!window.bell?.google

/* ---------------- tokens (one per account) ---------------- */

const tokens = new Map<string, { value: string; expires: number }>()

declare global {
  interface Window {
    google?: any
  }
}

function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('Could not load Google sign-in. Check your internet connection.'))
    document.head.appendChild(s)
  })
}

/** Browser: a Google popup. `hint` picks the account; `fresh` lets you choose another. */
async function webToken(hint: string, fresh: boolean): Promise<{ value: string; expires: number }> {
  const { clientId } = googleSettings.get()
  if (!clientId) throw new Error('Add your Google client ID first.')
  await loadGis()
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      prompt: fresh ? 'consent select_account' : '',
      ...(hint ? { login_hint: hint } : {}),
      callback: (r: any) => {
        if (r.error || !r.access_token) reject(new Error(r.error_description || r.error || 'Google sign-in failed.'))
        else resolve({ value: r.access_token, expires: Date.now() + (Number(r.expires_in) - 60) * 1000 })
      },
      error_callback: (e: any) => reject(new Error(e?.message || 'Google sign-in was closed.')),
    })
    client.requestAccessToken()
  })
}

async function accessToken(email: string): Promise<string> {
  const t = tokens.get(email)
  if (t && t.expires > Date.now()) return t.value
  if (isDesktopGoogle()) {
    const r = await window.bell.google!.token(email)
    if (!r) throw new Error('Reconnect this Google account.')
    tokens.set(email, { value: r.accessToken, expires: Date.now() + (r.expiresIn - 60) * 1000 })
    return r.accessToken
  }
  // A browser cannot refresh without a click: show Reconnect.
  throw new Error('Reconnect this Google account.')
}

async function gapi(email: string, url: string, init: RequestInit = {}, retry = true): Promise<any> {
  const t = await accessToken(email)
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', ...(init.headers || {}) },
  })
  if (res.status === 401 && retry) {
    tokens.delete(email)
    return gapi(email, url, init, false)
  }
  if (res.status === 204 || res.status === 410) return null
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message || `Google Calendar answered ${res.status}`)
  return body
}

const primary = () => googleSettings.get().accounts[0]?.email ?? ''
const setAccount = (email: string, p: Partial<GoogleAccountState>) =>
  googleSettings.set((g) => ({ ...g, accounts: g.accounts.map((a) => (a.email === email ? { ...a, ...p } : a)) }))

/* ---------------- connect ---------------- */

/** Connect a Google account (another one if some are connected already). */
export async function connectGoogle(hint = ''): Promise<void> {
  const account = getWorkspaceAccount()
  if (!account) throw new Error('Sign in to Zpot first.')
  const { clientId, clientSecret } = googleSettings.get()
  if (!/\.apps\.googleusercontent\.com$/.test(clientId.trim()))
    throw new Error('That does not look like a client ID. It ends in .apps.googleusercontent.com')
  let tok: { value: string; expires: number }
  if (isDesktopGoogle()) {
    const t = await window.bell.google!.connect({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })
    tok = { value: t.accessToken, expires: Date.now() + (t.expiresIn - 60) * 1000 }
  } else {
    tok = await webToken(hint, !hint)
  }
  const cal = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary', { headers: { authorization: `Bearer ${tok.value}` } })
    .then((r) => r.json())
    .catch(() => ({}))
  if (getWorkspaceAccount() !== account) return
  const email: string = cal?.id || hint || 'Google account'
  tokens.set(email, tok)
  const first = googleSettings.get().accounts.length === 0
  googleSettings.set((g) => {
    // A 3.0 save may hold one account with no address yet.
    const rest = g.accounts.filter((a) => a.email && a.email !== email)
    const mine: GoogleAccountState = { email, status: 'ok', error: '', lastSync: 0 }
    const accounts = g.accounts.some((a) => a.email === email) || !g.accounts[0]?.email ? [mine, ...rest] : [...rest, mine]
    return { ...g, accounts, connected: true, account: accounts[0].email, error: '' }
  })
  await syncGoogle()
  // Copy Zpot events that were made before connecting.
  if (getWorkspaceAccount() === account && first && googleSettings.get().push) {
    for (const e of eventsStore.get()) if (!e.googleId && isFuture(e)) void pushAdd(e)
  }
}

/** One click when Google asks you to sign in again. */
export const reconnectGoogle = (email: string) => connectGoogle(email)

/** Remove one account, or all of them. */
export async function disconnectGoogle(email?: string) {
  const account = getWorkspaceAccount()
  const list = email ? [email] : googleSettings.get().accounts.map((a) => a.email)
  for (const e of list) {
    const t = tokens.get(e)?.value
    tokens.delete(e)
    if (isDesktopGoogle()) await window.bell.google!.disconnect(e).catch(() => undefined)
    else if (t && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(t, () => undefined)
  }
  if (getWorkspaceAccount() !== account) return
  googleSettings.set((g) => {
    const accounts = g.accounts.filter((a) => !list.includes(a.email))
    return { ...g, accounts, connected: accounts.length > 0, account: accounts[0]?.email ?? '', lastSync: accounts.length ? g.lastSync : 0, error: '' }
  })
  if (!googleSettings.get().accounts.length) googleEvents.set([])
  else void syncGoogle().catch(() => undefined)
}

/* ---------------- pull ---------------- */

const pad = (n: number) => String(n).padStart(2, '0')
const localYmd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const localHm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

function detectMode(text: string): MeetingMode {
  const t = text.toLowerCase()
  if (/bell class|\bclass\b|lecture|lesson/.test(t)) return 'class'
  if (/watch party|movie|film/.test(t)) return 'watch'
  return 'meeting'
}

function fromGoogle(g: any): CalendarEvent | null {
  if (g.status === 'cancelled') return null
  const allDay = !!g.start?.date
  const start = new Date(allDay ? `${g.start.date}T00:00:00` : g.start?.dateTime)
  const end = new Date(allDay ? `${g.end.date}T00:00:00` : g.end?.dateTime)
  if (isNaN(+start)) return null
  const desc: string = g.description || ''
  const code = /(?:Zpot|Bell) code:\s*([A-Z0-9]{4})-?([A-Z0-9]{4})/i.exec(desc)
  return {
    id: `g:${g.id}`,
    googleId: g.id,
    source: 'google',
    link: g.htmlLink,
    allDay,
    title: g.summary || '(No title)',
    date: localYmd(start),
    start: allDay ? '00:00' : localHm(start),
    duration: Math.max(15, Math.round((+end - +start) / 60000) || 60),
    mode: detectMode(`${g.summary || ''} ${desc}`),
    roomCode: code ? `${code[1]}${code[2]}`.toUpperCase() : '',
    notes: desc.replace(/<[^>]+>/g, ''),
    createdAt: Date.parse(g.created) || Date.now(),
  }
}

async function fetchAccount(email: string): Promise<any[]> {
  const from = new Date(Date.now() - 30 * 864e5).toISOString()
  const to = new Date(Date.now() + 120 * 864e5).toISOString()
  const items: any[] = []
  let pageToken = ''
  do {
    const q = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: 'true', orderBy: 'startTime', maxResults: '250' })
    if (pageToken) q.set('pageToken', pageToken)
    const page = await gapi(email, `${API}?${q}`)
    items.push(...(page?.items || []))
    pageToken = page?.nextPageToken || ''
  } while (pageToken && items.length < 1500)
  return items
}

let syncing: Promise<void> | null = null
/** Pull every connected account. One account failing does not stop the others. */
export function syncGoogle(): Promise<void> {
  const account = getWorkspaceAccount()
  if (!account || !googleSettings.get().accounts.length) return Promise.resolve()
  if (syncing) return syncing
  syncing = (async () => {
    try {
      const linked = new Map(eventsStore.get().filter((e) => e.googleId).map((e) => [e.googleId!, e]))
      const kept = new Map(googleEvents.get().map((e) => [e.id, e]))
      const shown: CalendarEvent[] = []
      const seen = new Set<string>()
      let anyOk = false
      let lastErr = ''
      for (const acc of googleSettings.get().accounts) {
        let items: any[]
        try {
          items = await fetchAccount(acc.email)
          if (getWorkspaceAccount() !== account) return
          setAccount(acc.email, { status: 'ok', error: '', lastSync: Date.now() })
          anyOk = true
        } catch (e) {
          if (getWorkspaceAccount() !== account) return
          lastErr = (e as Error).message
          setAccount(acc.email, { status: 'reconnect', error: lastErr })
          // Keep showing what we had from this account.
          for (const ev of kept.values()) if ((ev as CalendarEvent & { gAccount?: string }).gAccount === acc.email) shown.push(ev)
          continue
        }
        for (const g of items) {
          const ev = fromGoogle(g)
          if (!ev || seen.has(ev.id)) continue
          seen.add(ev.id)
          const mine = linked.get(g.id)
          if (mine) {
            // Edited in Google: bring the change home without echoing it back.
            if (mine.title !== ev.title || mine.date !== ev.date || mine.start !== ev.start || mine.duration !== ev.duration) {
              eventsStore.set((list) =>
                list.map((e) => (e.id === mine.id ? { ...e, title: ev.title, date: ev.date, start: ev.start, duration: ev.duration } : e)),
              )
            }
            continue
          }
          shown.push({ ...ev, gAccount: acc.email } as CalendarEvent)
        }
      }
      googleEvents.set(shown)
      patch(anyOk ? { lastSync: Date.now(), error: '' } : { error: lastErr })
    } finally {
      syncing = null
    }
  })()
  return syncing
}

/* ---------------- push ---------------- */

function isFuture(e: CalendarEvent) {
  return new Date(`${e.date}T${e.start}:00`).getTime() + e.duration * 60000 > Date.now()
}

const LABEL: Record<MeetingMode, string> = { meeting: 'Meeting', class: 'Class', watch: 'Watch party' }

function toGoogle(e: CalendarEvent) {
  const start = new Date(`${e.date}T${e.start}:00`)
  const end = new Date(start.getTime() + e.duration * 60000)
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const lines = [`Zpot ${LABEL[e.mode].toLowerCase()}`]
  if (e.roomCode) lines.push(`Zpot code: ${prettyCode(e.roomCode)}`)
  if (e.notes) lines.push('', e.notes)
  return {
    summary: e.title || `Zpot ${LABEL[e.mode].toLowerCase()}`,
    description: lines.join('\n'),
    start: { dateTime: start.toISOString(), timeZone: tz },
    end: { dateTime: end.toISOString(), timeZone: tz },
    extendedProperties: { private: { bellId: e.id, bellMode: e.mode } },
  }
}

const canPush = () => {
  const g = googleSettings.get()
  return g.accounts.length > 0 && g.push
}

async function pushAdd(e: CalendarEvent) {
  const account = getWorkspaceAccount()
  try {
    const made = await gapi(primary(), API, { method: 'POST', body: JSON.stringify(toGoogle(e)) })
    if (getWorkspaceAccount() !== account) return
    if (made?.id) eventsStore.set((list) => list.map((x) => (x.id === e.id ? { ...x, googleId: made.id } : x)))
  } catch (err) {
    if (getWorkspaceAccount() === account) patch({ error: (err as Error).message })
  }
}

eventHooks.added = (e) => {
  if (canPush()) void pushAdd(e)
}
eventHooks.updated = (e) => {
  if (!canPush()) return
  if (!e.googleId) return void pushAdd(e)
  const account = getWorkspaceAccount()
  void gapi(primary(), `${API}/${encodeURIComponent(e.googleId)}`, { method: 'PATCH', body: JSON.stringify(toGoogle(e)) }).catch((err) => {
    if (getWorkspaceAccount() === account) patch({ error: (err as Error).message })
  })
}
eventHooks.removed = (e) => {
  if (!googleSettings.get().accounts.length || !e.googleId) return
  void gapi(primary(), `${API}/${encodeURIComponent(e.googleId)}`, { method: 'DELETE' }).catch(() => undefined)
}

/* ---------------- background + hooks ---------------- */

export function startGoogleSync() {
  const tick = () => {
    if (googleSettings.get().accounts.length) void syncGoogle().catch(() => undefined)
  }
  tick()
  const timer = window.setInterval(tick, 5 * 60_000)
  const onFocus = () => {
    if (Date.now() - googleSettings.get().lastSync > 60_000) tick()
  }
  window.addEventListener('focus', onFocus)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('focus', onFocus)
    tokens.clear()
  }
}

function useS<T>(store: { get(): T; subscribe(fn: () => void): () => void }) {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
export const useGoogleSettings = () => useS(googleSettings)

/** Zpot's own events plus the ones pulled from Google. */
export function useAllEvents(): CalendarEvent[] {
  const mine = useS(eventsStore)
  const theirs = useS(googleEvents)
  return theirs.length ? [...mine, ...theirs] : mine
}
