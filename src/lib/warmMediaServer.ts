import { Room } from 'livekit-client'

/**
 * Open the road to the media server before anybody needs it.
 *
 * Joining a class is two steps one after the other: ask Zpot's server for a
 * token, then connect to LiveKit with it. The second step starts cold — a DNS
 * lookup and a TLS handshake to a host the app has not spoken to yet — and
 * measured from here that coldness costs about 120 ms of the ~760 ms connect
 * (761 ms median cold, 643 ms warmed; five runs each). LiveKit's
 * `prepareConnection` does exactly that work up front, so this runs it while
 * the token request is still in flight, and once more as early as the address
 * is known, so the connect that follows finds DNS cached and TLS ready.
 *
 * A throwaway Room is used deliberately: `prepareConnection` only does useful
 * work on a disconnected room, and the warmed DNS and TLS state belongs to the
 * browser, not to the object — so the real Room created later benefits all the
 * same, without this having to know anything about it.
 *
 * Never awaited by anything that matters and never throws: a failed warm-up
 * costs nothing but the warm-up.
 */

const STORE_KEY = 'bell.livekitUrl'
/** Re-warming inside this window does nothing useful; TLS is still hot. */
const QUIET_MS = 20_000
let lastWarmed = 0
let lastUrl = ''

export function warmMediaServer(url?: string | null): void {
  const target = url || rememberedMediaServer()
  if (!target) return
  const now = Date.now()
  if (target === lastUrl && now - lastWarmed < QUIET_MS) return
  lastUrl = target
  lastWarmed = now
  void new Room().prepareConnection(target).catch(() => undefined)
}

/**
 * Keep the address for next time.
 *
 * The desktop app has it in its config, but the website learns it only from a
 * token response — so without this a returning web user would start every
 * class cold. Storage can be unavailable (private browsing); that only means
 * no warm start.
 */
export function rememberMediaServer(url?: string | null): void {
  if (!url) return
  try {
    localStorage.setItem(STORE_KEY, url)
  } catch {
    /* no storage, no warm start next time */
  }
}

function rememberedMediaServer(): string {
  try {
    return localStorage.getItem(STORE_KEY) || ''
  } catch {
    return ''
  }
}
