import type { Profile } from '../types'

/*
 * Zpot accounts live in Catalyst Authentication.
 *
 * Signing in happens on Zpot's Catalyst login page (auth.html on the project's
 * web hosting domain), which can see the Catalyst session. It hands the result
 * back to the Zpot server, which issues a Zpot session the apps keep here.
 *
 * - Website (same domain as the login page): the page is opened in place and
 *   writes the session straight into localStorage, then comes back.
 * - Desktop app: the main process opens the login page in a window and returns
 *   a one-time code when it finishes.
 * - Phone app: the login page opens in the system browser and returns the code
 *   through the zpot:// link.
 *
 * A one-time code is redeemed with a secret verifier only this app instance
 * holds (PKCE), so a code caught on the way back is useless to anyone else.
 */

export const LOGIN_PAGE: string = import.meta.env.VITE_ZPOT_LOGIN_PAGE ||
  'https://zpot-60088527616.development.catalystserverless.in/app/auth.html'
const STORAGE_KEY = 'zpotAccount'
const REFRESH_MS = 10 * 60_000

type Stored = { session: string; id: string; profile: Profile; isAdmin?: boolean; checkedAt: number }
export type Account = { id: string; profile: Profile }

/** How a native shell opens the login page: given its URL, resolves with the one-time code. */
export type SignInOpener = { returnTo: 'desktop' | 'phone'; open: (url: string) => Promise<string>; signOut?: () => Promise<void> | void }
let opener: SignInOpener | null = null
export function setSignInOpener(next: SignInOpener | null) { opener = next }

function desktopOpener(): SignInOpener | null {
  const bell = window.bell as unknown as { signIn?: (url: string) => Promise<string>; signOut?: () => Promise<void> } | undefined
  return bell?.signIn ? { returnTo: 'desktop', open: (url) => bell.signIn!(url), signOut: () => bell.signOut?.() } : null
}

async function apiOrigin(): Promise<string> {
  try {
    const config = await window.bell?.getConfig()
    if (config?.tokenEndpoint) return config.tokenEndpoint.replace(/\/$/, '')
  } catch { /* fall through */ }
  return (import.meta.env.VITE_ZPOT_API_ORIGIN || window.location.origin).replace(/\/$/, '')
}

class AccountError extends Error {
  constructor(message: string, readonly status = 0) { super(message) }
}

async function api<T>(path: string, body?: unknown, session?: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${await apiOrigin()}/account/${path}`, {
      method: 'POST',
      // Plain text and the session in the body keep this a "simple" request with
      // no CORS preflight (see api.ts).
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ ...(body as object ?? {}), ...(session ? { session } : null) }),
      cache: 'no-store',
    })
  } catch {
    throw new AccountError('Could not reach Zpot sign-in. Check your connection and try again.')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new AccountError(payload?.error || 'Could not complete sign-in. Try again.', response.status)
  return payload as T
}

/* ------------------------------------------------------------------ *
 * Stored session
 * ------------------------------------------------------------------ */

function read(): Stored | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    return value?.session && value?.profile?.email ? value : null
  } catch {
    return null
  }
}

const listeners = new Set<(account: Account | null) => void>()
function current(): Account | null {
  const stored = read()
  return stored ? { id: stored.id, profile: stored.profile } : null
}
function emit() { const account = current(); for (const fn of listeners) fn(account) }

type Issued = { session: string; id: string; profile: Profile; isAdmin?: boolean }
function save(issued: Issued): Account {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...issued, checkedAt: Date.now() } satisfies Stored))
  emit()
  return { id: issued.id, profile: issued.profile }
}
function clear() {
  if (localStorage.getItem(STORAGE_KEY) === null) return
  localStorage.removeItem(STORAGE_KEY)
  emit()
}

let refreshing: Promise<void> | null = null
function refresh(force = false) {
  const stored = read()
  if (!stored || refreshing || (!force && Date.now() - stored.checkedAt < 60_000)) return refreshing
  refreshing = api<Issued>('refresh', {}, stored.session)
    .then((issued) => { if (read()?.session === stored.session) save(issued) })
    .catch((error) => {
      // Only a definite "no" signs out: offline or a sleeping server keeps the session.
      if (error instanceof AccountError && error.status === 401 && read()?.session === stored.session) clear()
    })
    .finally(() => { refreshing = null })
  return refreshing
}

export function observeAccount(callback: (account: Account | null) => void) {
  listeners.add(callback)
  setTimeout(() => callback(current()), 0)
  void refresh(true)
  const check = () => { void refresh() }
  const onStorage = (event: StorageEvent) => { if (event.key === STORAGE_KEY) callback(current()) }
  const timer = window.setInterval(() => void refresh(true), REFRESH_MS)
  window.addEventListener('focus', check)
  window.addEventListener('online', check)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(callback)
    window.clearInterval(timer)
    window.removeEventListener('focus', check)
    window.removeEventListener('online', check)
    window.removeEventListener('storage', onStorage)
  }
}

/** The Zpot session, for requests to the Zpot server (sent in the JSON body as `session`). */
export async function accountToken() {
  const stored = read()
  if (!stored) throw new Error('Sign in to continue.')
  return stored.session
}

/* ------------------------------------------------------------------ *
 * Sign up, sign in, sign out
 * ------------------------------------------------------------------ */

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Creates the account; Catalyst emails a link where the person sets their password. */
export async function registerAccount(name: string, email: string) {
  await api('signup', { name, email })
}

export async function signIntoAccount(): Promise<Account> {
  if (!LOGIN_PAGE) throw new AccountError('Sign-in is not set up in this build of Zpot.')
  const native = opener ?? desktopOpener()
  if (!native) {
    // Website: open the login page in place; it signs this site in and comes back.
    const url = new URL(LOGIN_PAGE)
    url.searchParams.set('mode', 'web')
    url.searchParams.set('back', window.location.href)
    window.location.assign(url.toString())
    return new Promise<Account>(() => {})
  }
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const url = new URL(LOGIN_PAGE)
  url.searchParams.set('mode', 'app')
  url.searchParams.set('challenge', challenge)
  url.searchParams.set('return', native.returnTo)
  const code = await native.open(url.toString())
  return save(await api<Issued>('exchange', { code, verifier }))
}

export async function signOutAccount() {
  clear()
  await (opener ?? desktopOpener())?.signOut?.()
}

export async function renameAccount(name: string, email: string) {
  const stored = read()
  if (!stored || stored.profile.email !== email.trim().toLowerCase()) {
    throw new Error('Sign in with your account before editing your profile.')
  }
  return save(await api<Issued>('name', { name }, stored.session)).profile
}

export function accountError(error: unknown): string {
  if (error instanceof Error && /(^|: )cancelled$/.test(error.message)) return 'Sign-in was closed before it finished.'
  return error instanceof Error && error.message ? error.message : 'Could not complete sign-in. Try again.'
}
