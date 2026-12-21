/**
 * Where a class lives between requests.
 *
 * Join codes and rosters used to be plain Maps in this process. That is correct
 * for exactly one server and wrong the moment there are two, or one that
 * restarts: AppSail decides on its own how many instances to run, so a
 * participant's /join can land on an instance that never saw the host's
 * /meetings and is told "No meeting with that code" — for a class that is
 * plainly running. Nothing in the app can detect that; it just looks broken.
 *
 * Two implementations behind one interface:
 *
 * - **memory** — the original Maps. Used for `node server/index.js` on a
 *   laptop, where there is one process by definition and a cache round trip per
 *   request would be pure cost.
 * - **cache** — Catalyst Cache, shared by every instance and outliving all of
 *   them. TTL does the expiring, so nothing has to sweep.
 *
 * The cache implementation degrades to memory if the SDK cannot start, rather
 * than taking the service down. A class that works on one instance is worth
 * more than a clean failure.
 *
 * ## What is deliberately NOT stored
 *
 * `byRoom`. A room name is `bell-` + the lowercased code, so the mapping is
 * arithmetic, not data — keeping a second index of it only created a way for
 * the two to disagree.
 *
 * ## The race, named honestly
 *
 * Roster writes are read-modify-write with no compare-and-set, so two people
 * joining the same class on two instances in the same instant can cost one
 * roster row. The register is a convenience for the host, not an access
 * control, and the token that was issued is unaffected — so this is a wrong
 * name in a list, briefly, rather than anything that lets somebody in.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * The request currently being served, for the Catalyst SDK.
 *
 * On AppSail the SDK authenticates from headers the platform injects into each
 * incoming request — `catalyst.initialize(req)` — and has no other way in. The
 * store used to call `catalyst.initialize()` with nothing, at startup, before
 * any request existed, and the SDK answered "unable to find the type of
 * initialisation". The probe failed on every deploy, the store fell back to
 * per-instance memory, and that is the root of why each instance had to ask
 * LiveKit about classes it had not created.
 *
 * index.js runs every request inside this scope, so the store can reach the
 * current request without it being threaded through every function between.
 */
export const requestScope = new AsyncLocalStorage()

/**
 * Whether a request carries the project headers the SDK authenticates with.
 *
 * Not every request does. The platform's own probes of a fresh instance arrive
 * without them — and the first request an instance sees used to decide, for its
 * whole life, whether the shared store worked. One header-less probe arriving
 * first was enough to leave that instance on private memory, where it could not
 * see classes opened elsewhere and answered "no such class" for them.
 */
export function hasCatalystCredentials(req) {
  return Boolean(req?.headers?.['x-zc-projectid'] && req?.headers?.['x-zc-project-key'])
}

/** Headers from the most recent request that had them; see credentialedRequest. */
let lastCredentials = null

/**
 * The current request if it can authenticate, otherwise the last one that
 * could — so background work that outlives its request, and the odd request
 * that arrives without the headers, still reach the cache. Only the headers are
 * kept, never the request itself, which would pin its socket.
 */
function credentialedRequest() {
  const req = requestScope.getStore()
  if (hasCatalystCredentials(req)) {
    lastCredentials = { headers: { ...req.headers } }
    return req
  }
  return lastCredentials
}

/** `bell-4f7k2m` -> `4F7K2M`. The inverse of how rooms are named. */
export function codeOfRoom(room) {
  const name = String(room || '')
  return name.startsWith('bell-') ? name.slice(5).toUpperCase() : ''
}

/* ------------------------------------------------------------------ *
 * Serialisation
 *
 * A meeting holds Maps and Sets. JSON.stringify turns both into `{}` without
 * complaining, which would have silently emptied every moderator's powers and
 * every removal the moment this moved off a single process.
 * ------------------------------------------------------------------ */

function encodeMeeting(meeting) {
  return JSON.stringify({
    code: meeting.code,
    room: meeting.room,
    className: meeting.className,
    mode: meeting.mode || 'class',
    createdAt: meeting.createdAt,
    hostEmail: meeting.hostEmail,
    hostSecret: meeting.hostSecret,
    closed: Boolean(meeting.closed),
    admins: Array.from(meeting.admins ?? []),
    muted: Array.from(meeting.muted ?? []),
    removed: Array.from(meeting.removed ?? []),
  })
}

function decodeMeeting(text) {
  if (!text) return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const admins = new Map(raw.admins ?? [])
  // Rebuilt rather than stored: one direction is the truth, and a stored
  // reverse index is a second thing that can fall out of step with it.
  const adminSecrets = new Map()
  for (const [identity, secret] of admins) adminSecrets.set(secret, identity)
  return {
    ...raw,
    admins,
    adminSecrets,
    muted: new Set(raw.muted ?? []),
    removed: new Set(raw.removed ?? []),
  }
}

/* ------------------------------------------------------------------ *
 * In-process
 * ------------------------------------------------------------------ */

function memoryStore(ttlMs) {
  const meetings = new Map()
  const rosters = new Map()

  return {
    kind: 'memory',
    async getMeeting(code) {
      return meetings.get(code) ?? null
    },
    async putMeeting(meeting) {
      meetings.set(meeting.code, meeting)
    },
    async deleteMeeting(code) {
      meetings.delete(code)
    },
    async getRoster(room) {
      return rosters.get(room) ?? []
    },
    async addToRoster(room, entry) {
      const rows = rosters.get(room) ?? []
      rows.push(entry)
      rosters.set(room, rows)
    },
    async deleteRoster(room) {
      rosters.delete(room)
    },
    async prune() {
      const cutoff = Date.now() - ttlMs
      for (const [code, meeting] of meetings) {
        if (meeting.createdAt < cutoff) {
          meetings.delete(code)
          rosters.delete(meeting.room)
        }
      }
    },
  }
}

/* ------------------------------------------------------------------ *
 * Catalyst Cache
 * ------------------------------------------------------------------ */

/**
 * Why the shared store was not used, in one line — reported by /health.
 *
 * The fallback to memory is deliberately silent to users, which made it silent
 * to everyone: the service ran for weeks on per-instance memory while it looked
 * healthy, and the only evidence was a line in a log nobody reads. Every
 * request then had to ask LiveKit whether a class existed, at up to a second a
 * time, to make up for instances not sharing what they knew. This makes the
 * reason visible from the outside without exposing anything secret.
 */
let cacheRefusedBecause = ''

/** Per-room tail of pending roster writes; see addToRoster. */
const rosterQueue = new Map()

async function cacheStore(ttlMs) {
  let catalyst
  try {
    catalyst = (await import('zcatalyst-sdk-node')).default
  } catch (err) {
    cacheRefusedBecause = `zcatalyst-sdk-node not installed: ${err?.message ?? err}`
    console.warn(`[bell] zcatalyst-sdk-node is not installed (${err?.message}); staying in memory`)
    return null
  }

  // Hours, because that is the only unit Catalyst Cache takes. Rounded up: a
  // code that expires slightly late is survivable, one that expires during the
  // class it belongs to is not.
  const ttlHours = Math.max(1, Math.ceil(ttlMs / 3_600_000))

  function segment() {
    const req = credentialedRequest()
    if (!req) throw new Error('no request carrying Catalyst credentials to authenticate with')
    // No id: the project's default segment, which exists without being created.
    // Admin scope, because this is the service's own state, not a signed-in
    // end user's — the platform supplies both credentials on the request.
    return catalyst.initialize(req, { scope: 'admin' }).cache().segment()
  }

  async function read(key) {
    try {
      const item = await segment().getValue(key)
      return typeof item === 'string' ? item : (item?.cache_value ?? null)
    } catch {
      return null
    }
  }

  async function write(key, value) {
    await segment().put(key, value, ttlHours)
  }

  async function drop(key) {
    try {
      await segment().delete(key)
    } catch {
      /* Already gone is the state we wanted. */
    }
  }

  // Prove it actually works before the service commits to it. An SDK that
  // imports but cannot reach the cache would otherwise fail on the first class.
  try {
    await write('bell:probe', String(Date.now()))
    await drop('bell:probe')
  } catch (err) {
    // First line only: enough to diagnose, and a stack can carry request detail.
    cacheRefusedBecause = `cache probe failed: ${String(err?.message ?? err).split('\n')[0].slice(0, 200)}`
    console.warn(`[bell] Catalyst Cache probe failed: ${err?.stack ?? err?.message ?? err}`)
    console.warn('[bell] staying in memory — class state will not survive an instance change')
    return null
  }

  return {
    kind: 'cache',
    async getMeeting(code) {
      return decodeMeeting(await read(`bell:m:${code}`))
    },
    async putMeeting(meeting) {
      await write(`bell:m:${meeting.code}`, encodeMeeting(meeting))
    },
    async deleteMeeting(code) {
      await drop(`bell:m:${code}`)
    },
    async getRoster(room) {
      const text = await read(`bell:r:${room}`)
      if (!text) return []
      try {
        const rows = JSON.parse(text)
        return Array.isArray(rows) ? rows : []
      } catch {
        return []
      }
    },
    /**
     * Serialised per room, within this instance.
     *
     * The roster is read, appended to and written back whole, and Catalyst
     * Cache has no compare-and-set. While the shared store silently fell back
     * to memory this never mattered: Map writes cannot interleave. Now that the
     * cache really is in use, forty students pressing Join in the same second
     * would each read the same list and each write back their own one-longer
     * copy, and the register would end up with a handful of names. Chaining
     * writes for a room makes each one start from the previous one's result.
     */
    addToRoster(room, entry) {
      const previous = rosterQueue.get(room) ?? Promise.resolve()
      const next = previous
        .catch(() => undefined)
        .then(async () => {
          const rows = await this.getRoster(room)
          rows.push(entry)
          await write(`bell:r:${room}`, JSON.stringify(rows))
        })
      rosterQueue.set(room, next)
      next.finally(() => {
        if (rosterQueue.get(room) === next) rosterQueue.delete(room)
      }).catch(() => undefined)
      return next
    },
    async deleteRoster(room) {
      await drop(`bell:r:${room}`)
    },
    async prune() {
      /* The TTL does it. Nothing to sweep. */
    },
  }
}

/**
 * Pick a store.
 *
 * Catalyst sets X_ZOHO_CATALYST_LISTEN_PORT in its own runtime, which is the
 * one reliable signal that this process is somewhere instances come and go.
 * BELL_STORE forces either way, for testing.
 */
/**
 * The Catalyst Cache store, switched on by the first request able to prove it.
 *
 * It cannot be probed at startup: the SDK authenticates from a request and
 * there is none yet (see requestScope). Nor can it be decided by whichever
 * request happens to arrive first, because some arrive without credentials —
 * see hasCatalystCredentials. So the instance serves from memory until a
 * credentialed request comes in, probes then, switches to the cache if the
 * probe works, and retries after a failure instead of giving up for good.
 * /health reports which it is using and, if memory, why.
 */
function deferredCacheStore(ttlMs) {
  // Used until the cache is proven, and kept if it never is. One instance, so a
  // class opened before the switch is still found by this instance afterwards.
  const memory = memoryStore(ttlMs)
  let cache = null
  let probing = null
  let lastProbeAt = 0
  /** A failed probe is retried, not final: it may have been a passing blip. */
  const RETRY_MS = 30_000

  const wrapper = {
    kind: 'memory',
    note: 'waiting for a request that carries Catalyst credentials',
    async ready() {
      if (cache) return cache
      // A request without credentials cannot prove anything either way, so it
      // is served from memory without deciding — rather than deciding "memory"
      // for the rest of the instance's life, which is what used to happen.
      if (!hasCatalystCredentials(requestScope.getStore())) return memory
      if (!probing && Date.now() - lastProbeAt > RETRY_MS) {
        lastProbeAt = Date.now()
        probing = cacheStore(ttlMs)
          .then((found) => {
            if (found) {
              cache = found
              wrapper.kind = 'cache'
              wrapper.note = ''
              console.log('[bell] class state is in Catalyst Cache, shared across instances')
            } else {
              wrapper.note = cacheRefusedBecause || 'cache unavailable'
              console.log(`[bell] WARNING: class state is in memory for now (${wrapper.note})`)
            }
          })
          .finally(() => {
            probing = null
          })
      }
      if (probing) await probing
      return cache ?? memory
    },
  }
  for (const method of [
    'getMeeting', 'putMeeting', 'deleteMeeting', 'getRoster', 'addToRoster', 'deleteRoster', 'prune',
  ]) {
    wrapper[method] = async (...args) => (await wrapper.ready())[method](...args)
  }
  return wrapper
}

export async function createStore(ttlMs) {
  const forced = process.env.BELL_STORE
  /**
   * Any X_ZOHO_CATALYST_* variable means the Catalyst runtime, not just the
   * listen port. Keying off one specific name was too narrow: the port can
   * arrive as plain PORT, and the service then quietly chose the in-memory
   * store on exactly the platform the shared one exists for.
   */
  const signals = Object.keys(process.env).filter((k) => k.startsWith('X_ZOHO_CATALYST'))
  const onCatalyst = signals.length > 0
  const wantCache = forced ? forced === 'cache' : onCatalyst
  console.log(
    `[bell] store: forced=${forced ?? 'no'} catalyst-env=[${signals.join(',') || 'none'}]`,
  )

  if (wantCache) return deferredCacheStore(ttlMs)
  console.log(
    onCatalyst
      ? '[bell] WARNING: class state is in memory on a platform that may run more than one instance.'
      : '[bell] class state is in memory (single process)',
  )
  const memory = memoryStore(ttlMs)
  memory.note = wantCache
    ? cacheRefusedBecause || 'cache unavailable'
    : forced
      ? `BELL_STORE=${forced}`
      : 'no X_ZOHO_CATALYST_* variables, so the cache was never tried'
  return memory
}
