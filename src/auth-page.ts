/*
 * Zpot's login page (auth.html), served from the Catalyst project's web hosting
 * domain so Catalyst's embedded login and session work here.
 *
 * Opened three ways:
 *   ?mode=web&back=<same-origin URL>          by the website: signs this site in and goes back
 *   ?mode=app&challenge=..&return=desktop     by the desktop app: ends at ?done=desktop&code=..
 *   ?mode=app&challenge=..&return=phone       by the phone app: ends at zpot://auth?code=..
 *
 * The request is kept in sessionStorage because Catalyst's login returns to
 * this page without its query string. Return targets are a fixed list, never a
 * URL taken from the query, so a crafted link cannot send a code elsewhere.
 */

declare const catalyst: {
  auth: {
    signIn(elementId: string, config?: Record<string, unknown>): void
    signOut(redirect: string): void
    isUserAuthenticated(): Promise<unknown>
    generateAuthToken(): Promise<{ access_token: string }>
  }
}

type Request =
  | { mode: 'web'; back: string }
  | { mode: 'app'; challenge: string; returnTo: 'desktop' | 'phone' }

const API = String(import.meta.env.VITE_ZPOT_API_ORIGIN || '').replace(/\/$/, '')
const KEY = 'zpotAuthRequest'
const $ = (id: string) => document.getElementById(id)!

function status(text: string, error = false) {
  $('status').innerHTML = ''
  const p = document.createElement('p')
  p.textContent = text
  if (error) p.className = 'error'
  $('status').append(p)
}

function parse(): Request | null {
  const q = new URLSearchParams(location.search)
  if (q.get('mode') === 'web') {
    try {
      const back = new URL(q.get('back') || './', location.href)
      if (back.origin === location.origin) return { mode: 'web', back: back.toString() }
    } catch { /* invalid */ }
    return { mode: 'web', back: new URL('./', location.href).toString() }
  }
  const challenge = q.get('challenge') || ''
  const returnTo = q.get('return')
  if (q.get('mode') === 'app' && /^[A-Za-z0-9_-]{43}$/.test(challenge) && (returnTo === 'desktop' || returnTo === 'phone')) {
    return { mode: 'app', challenge, returnTo }
  }
  return null
}

function request(): Request | null {
  const fresh = parse()
  if (fresh) {
    sessionStorage.setItem(KEY, JSON.stringify(fresh))
    // Drop the query so Catalyst's redirect back here starts clean.
    history.replaceState(null, '', location.pathname)
    return fresh
  }
  try { return JSON.parse(sessionStorage.getItem(KEY) || 'null') } catch { return null }
}

async function post<T>(path: string, token: string, body: unknown): Promise<T> {
  const response = await fetch(`${API}/account/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: token },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new Error(payload?.error || 'Could not reach the Zpot server.')
  return payload as T
}

function goBackTo(url: string, label: string) {
  const link = $('back') as HTMLAnchorElement
  link.href = url
  link.hidden = false
  $('actions').hidden = false
  status(label)
  // Some browsers only follow an app link after a tap; the button covers that.
  location.replace(url)
}

async function finish(req: Request) {
  status('Signing you in to Zpot…')
  const { access_token: token } = await catalyst.auth.generateAuthToken()
  if (req.mode === 'web') {
    const issued = await post<{ session: string; id: string; profile: unknown; isAdmin?: boolean }>('session', token, {})
    localStorage.setItem('zpotAccount', JSON.stringify({ ...issued, checkedAt: Date.now() }))
    sessionStorage.removeItem(KEY)
    location.replace(req.back)
    return
  }
  const { code } = await post<{ code: string }>('code', token, { challenge: req.challenge })
  sessionStorage.removeItem(KEY)
  if (req.returnTo === 'desktop') {
    location.replace(`${location.pathname}?done=desktop&code=${encodeURIComponent(code)}`)
  } else {
    goBackTo(`zpot://auth?code=${encodeURIComponent(code)}`, 'Signed in. Returning to the Zpot app…')
  }
}

async function main() {
  const q = new URLSearchParams(location.search)
  if (q.get('done')) { status('Signed in. You can close this window.'); return }
  $('switch').addEventListener('click', () => catalyst.auth.signOut(location.pathname))
  const req = request()
  if (!req) { status('Open sign-in from the Zpot app or website.', true); return }
  if (!API) { status('This Zpot build has no server address.', true); return }

  const signedIn = await catalyst.auth.isUserAuthenticated().then(() => true, () => false)
  if (!signedIn) {
    $('status').hidden = true
    $('login').hidden = false
    catalyst.auth.signIn('login', { service_url: location.pathname })
    return
  }
  try {
    await finish(req)
  } catch (error) {
    status(error instanceof Error ? error.message : 'Sign-in failed. Try again.', true)
    $('actions').hidden = false
  }
}

void main()
