/**
 * Bell token service.
 *
 * Small on purpose: the SFU (LiveKit) does the hard work. This process exists
 * to decide three things the Mac app cannot be trusted to decide for itself:
 *
 *   - who is allowed to be the host (a participant could just edit local state)
 *   - which meeting a join code refers to
 *   - who is allowed to see participants' email addresses
 *
 * That last one is why email is NOT put in LiveKit participant metadata:
 * metadata is broadcast to every client in the room, so hiding it in the UI
 * would be theatre. Instead the roster lives here and only a caller holding the
 * host key can read it.
 *
 *   POST /meetings        { className, name, email, mode?, code? } -> { code, token, mode, ... }
 *   POST /rooms           { name, hostKey }                  -> { code, name }  (a permanent room)
 *   GET  /meetings/:code                                      -> { code, className }
 *   POST /join            { code, name, email? }               -> { token, className, ... }
 *   POST /roster          { room, hostSecret }               -> { participants: [...] }
 *   POST /speaking        { room, hostSecret, identity, canPublish } -> { ok }
 *   POST /admin           { room, hostSecret, identity, admin }    -> { ok }
 *   POST /mute            { room, hostSecret, identity, muted }    -> { ok }
 *   POST /remove          { room, hostSecret, identity }           -> { ok, banned }
 *   POST /end             { room, hostSecret }               -> { ok }
 *   GET  /health
 *
 * Run:  LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... BELL_HOST_KEY=... node server/index.js
 */

import http from 'node:http'
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  AccessToken,
  DataPacket_Kind,
  RoomConfiguration,
  RoomServiceClient,
  TrackSource,
} from 'livekit-server-sdk'

import { serveWebsite } from './static.js'
import { createAccountHandler, createAdminHandler } from './account.js'
import { catalystApp } from './catalyst.js'
import { codeOfRoom, createCatalystStore, createStore } from './store.js'
import { AsyncLocalStorage } from 'node:async_hooks'

const requestScope = new AsyncLocalStorage()
// AppSail chooses the port and announces it in X_ZOHO_CATALYST_LISTEN_PORT.
const ON_APPSAIL = Boolean(process.env.X_ZOHO_CATALYST_LISTEN_PORT)
const PORT = Number(process.env.X_ZOHO_CATALYST_LISTEN_PORT || process.env.PORT || 8787)
const API_KEY = process.env.LIVEKIT_API_KEY || 'devkey'
const API_SECRET = process.env.LIVEKIT_API_SECRET || 'secret'
const PUBLIC_LIVEKIT_URL = process.env.LIVEKIT_PUBLIC_URL || 'ws://localhost:7880'
const HOST_KEY = process.env.BELL_HOST_KEY || ''
const ALLOWED_ORIGIN = process.env.BELL_ALLOWED_ORIGIN || '*'
/**
 * Origins the Catalyst gateway already answers CORS for (the project's own web
 * hosting domain, and any added under the project's CORS settings). It adds
 * Access-Control-Allow-Origin itself for those, so adding ours too would give
 * the browser two values, and it refuses the response.
 */
const GATEWAY_ORIGINS = new Set((process.env.ZPOT_GATEWAY_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean))
/** Optional: refuse anyone whose email is not on this domain, e.g. zohocorp.com */
const EMAIL_DOMAIN = (process.env.BELL_EMAIL_DOMAIN || '').toLowerCase().replace(/^@/, '')
/** How long a join code stays valid. */
const MEETING_TTL_MS = Number(process.env.BELL_MEETING_TTL_HOURS || 12) * 60 * 60 * 1000

/**
 * The hard ceiling on a class, set on the room when it is created.
 *
 * It is a backstop, not a capacity plan. A thousand people listening to one
 * shared workspace is a routing problem the SFU is built for; a thousand people
 * all publishing at once is not, and since everyone may now publish (see
 * issueToken) this number is the only hard stop there is. Raise it if you have
 * the SFU capacity; lower it to keep a runaway link from filling a room.
 */
const MAX_PARTICIPANTS = Number(process.env.BELL_MAX_PARTICIPANTS || 1200)

/**
 * LiveKit's HTTP API, used to actually tear a room down when the host ends the
 * class. Derived from the public WebSocket URL unless overridden — inside
 * Docker these differ, because the Macs dial the published host while this
 * process talks to the container.
 */
const LIVEKIT_HOST_URL =
  process.env.LIVEKIT_HOST_URL || PUBLIC_LIVEKIT_URL.replace(/^ws/, 'http')

const rooms = new RoomServiceClient(LIVEKIT_HOST_URL, API_KEY, API_SECRET)

const encoder = new TextEncoder()

/**
 * Everything this service signs — host secrets, room codes, room keys — is an
 * HMAC under API_SECRET. On the development default, which is printed in this
 * file for anyone to read, all of it is forgeable: a stranger could compute the
 * host secret of any class and end it, read its register, or remove people.
 * So a deployed server refuses to start without real credentials, rather than
 * running "fine" with every lock open. Local development (a localhost media
 * server, no hosting platform) keeps the convenient defaults.
 */
const DEPLOYED =
  process.env.NODE_ENV === 'production' ||
  !/^wss?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(PUBLIC_LIVEKIT_URL)
const DEV_SECRET = API_SECRET === 'secret' || API_SECRET === 'secret-at-least-32-characters-long!!' || API_KEY === 'devkey'
if (DEPLOYED && !PUBLIC_LIVEKIT_URL.startsWith('wss://')) {
  throw new Error('Production requires a secure LIVEKIT_PUBLIC_URL')
}
if (DEV_SECRET && DEPLOYED) {
  console.error('[bell] REFUSING TO START: LIVEKIT_API_KEY / LIVEKIT_API_SECRET are not set, and the development')
  console.error('[bell] defaults are public. Set both from your LiveKit project and restart.')
  process.exit(1)
}
if (DEV_SECRET) console.warn('[bell] WARNING: using the development LiveKit secret. Set LIVEKIT_API_SECRET.')
if (DEPLOYED && API_SECRET.length < 32) {
  console.warn('[bell] WARNING: LIVEKIT_API_SECRET is shorter than 32 characters; use the full secret LiveKit generated.')
}
/**
 * Bell 3: hosting needs no key. Anyone signed in to the app can start a
 * meeting, a class or a watch party — the join code is what keeps a session
 * private, exactly as in every other meeting app.
 *
 * An installation that still wants the old gate sets BELL_REQUIRE_HOST_KEY=1
 * alongside BELL_HOST_KEY.
 */
const REQUIRE_HOST_KEY = process.env.BELL_REQUIRE_HOST_KEY === '1' && Boolean(HOST_KEY)
if (REQUIRE_HOST_KEY) console.log('[bell] hosting requires BELL_HOST_KEY (BELL_REQUIRE_HOST_KEY=1)')
if (REQUIRE_HOST_KEY && HOST_KEY.length < 16) {
  console.warn('[bell] WARNING: BELL_HOST_KEY is short and guessable. Use 16+ random characters, e.g.  openssl rand -base64 24')
}

/**
 * Rooms made before room keys existed. Their creators' apps hold no key, so
 * while this is on, anybody who knows such a room's code can open it as host —
 * the hole room keys close. Off unless an installation explicitly opts in for
 * a migration period.
 */
const ALLOW_KEYLESS_ROOMS = process.env.BELL_ALLOW_KEYLESS_ROOMS === '1'
if (ALLOW_KEYLESS_ROOMS) console.warn('[bell] WARNING: BELL_ALLOW_KEYLESS_ROOMS=1 — any participant can open an old meeting room as host.')

/* ------------------------------------------------------------------ *
 * State
 *
 * ------------------------------------------------------------------ */
const store = ON_APPSAIL || process.env.ZPOT_STORE === 'catalyst'
  ? createCatalystStore(MEETING_TTL_MS, () => requestScope.getStore()?.req)
  : createStore(MEETING_TTL_MS)

/**
 * The per-class host secret, derived rather than remembered.
 *
 * It used to be a random UUID held in this process. That made every host-only
 * action — ending the class, muting, removing, reading the register — answerable
 * only by the instance that happened to open the class. A cluster may run as many
 * instances as it likes, so the host's "End class" could land on one that had
 * never heard of their class and be told "No such class", with nothing logged,
 * for a class plainly running. That is exactly what happened to DNDMFM.
 *
 * Derived from the LiveKit API secret, which every instance already has and
 * which never leaves the server, so any instance can check any host's claim
 * without sharing state. Still unguessable: it is an HMAC, and the room name
 * alone does not produce it.
 */
function hostSecretFor(room) {
  return createHmac('sha256', API_SECRET).update(`bell-host:${room}`).digest('hex')
}

/**
 * Find a class: this instance's record first, the SFU only when it has none.
 *
 * ## Why the order changed
 *
 * This used to ask LiveKit first, on every lookup and every join, so that an
 * instance which had never heard of a class could still resolve it and one
 * which had heard of it could not keep serving it after another instance ended
 * it. Both were real problems. But LiveKit's room API is slow from here —
 * measured at 0.36–0.9 s per call *on a warm, reused connection*, and 2 s to
 * create a room — so a participant typing a code and pressing Join waited on two
 * of those back to back, and a host opening a class waited on two more. That is
 * the delay people felt before every class, and it was not the network.
 *
 * The second guarantee turns out not to need the check. Participant tokens do
 * not carry `roomCreate` (see issueToken), so LiveKit itself refuses a joinee
 * whose class has been ended — the room is gone and they cannot make it again.
 * A stale record here can therefore cost somebody a failed connect, never a
 * ghost class. And verifyLater() below removes such a record within seconds,
 * without anybody waiting on it.
 *
 * So the SFU is now asked only for codes this instance genuinely does not
 * know, and the answer is kept, so each instance pays for a class once rather
 * than once per student.
 */
async function findMeeting(code) {
  if (!code) return null
  const room = `bell-${code.toLowerCase()}`

  const scope = requestScope.getStore()
  const known = await store.getMeeting(code)
  if (known && !(known.closed && isRoomCode(code))) {
    if (scope) scope.bellVia = 'store'
    verifyLater(known)
    return known
  }
  // A meeting room exists by virtue of its signature; see makeRoomCode.
  if (isRoomCode(code)) {
    if (scope) scope.bellVia = 'room'
    const record = roomRecord(code)
    await store.putMeeting(record)
    return record
  }
  if (scope) scope.bellVia = 'livekit'
  // After a cold start, a whole class may need the same LiveKit lookup.
  if (pendingLookups.has(code)) return pendingLookups.get(code)
  const pending = recoverMeeting(code, room).finally(() => pendingLookups.delete(code))
  pendingLookups.set(code, pending)
  return pending
}

const pendingLookups = new Map()
async function recoverMeeting(code, room) {
  let info
  try {
    info = (await rooms.listRooms([room]))?.[0]
  } catch (err) {
    console.error(`[bell] could not ask LiveKit about ${room}:`, err)
    return null
  }
  if (!info) return null

  let className = 'Class'
  let mode = 'class'
  try {
    const meta = JSON.parse(info.metadata || '{}')
    className = meta.className || className
    mode = normaliseMode(meta.mode)
  } catch {
    /* Older rooms carry no metadata; the name is cosmetic here. */
  }
  const rebuilt = {
    code,
    room,
    className,
    mode,
    createdAt: Date.now(),
    hostEmail: '',
    hostSecret: hostSecretFor(room),
    closed: false,
    admins: new Map(),
    adminSecrets: new Map(),
    muted: new Set(),
    removed: new Set(),
    reconstructed: true,
  }
  // Kept, so the rest of the class joining through this instance is answered
  // from memory instead of each of them paying for the same LiveKit call.
  await store.putMeeting(rebuilt)
  return rebuilt
}

/**
 * Check, without anybody waiting, that a class this instance knows about is
 * still running — and forget it if not.
 *
 * This is what keeps the fast path honest across instances. If another instance
 * ended the class, LiveKit no longer has the room; the next request here
 * notices and drops the record, so the stale window is one request rather than
 * the twelve-hour life of the code.
 *
 * Two limits. A class younger than two minutes is left alone: its room only
 * exists once the host has connected, and absence before then means "not yet",
 * not "over". And each class is checked at most every 30 s, so forty students
 * arriving together cost one API call, not forty.
 */
const verifiedAt = new Map()
function verifyLater(meeting) {
  // A meeting room with nobody in it has no LiveKit room, and is not over.
  if (isRoomCode(meeting.code)) return
  const now = Date.now()
  if (now - (meeting.createdAt ?? now) < 2 * 60_000) return
  if (now - (verifiedAt.get(meeting.code) ?? 0) < 30_000) return
  if (verifiedAt.size > 5000) verifiedAt.clear()
  verifiedAt.set(meeting.code, now)
  rooms
    .listRooms([meeting.room])
    .then(async (list) => {
      if (list?.length) return
      console.log(`[bell] class ${meeting.code} is no longer running; forgetting it`)
      verifiedAt.delete(meeting.code)
      await store.deleteMeeting(meeting.code)
      await store.deleteRoster(meeting.room)
    })
    .catch(() => {
      /* LiveKit did not answer; keep what we have and try again later. */
    })
}

/** The meeting a room belongs to. Rooms are named after codes, so this is a lookup. */
function meetingOfRoom(room) {
  return findMeeting(codeOfRoom(room))
}

/**
 * LiveKit only materialises a room once somebody connects, and drops it again
 * when the last person leaves. So "room does not exist" on delete is not a
 * failure — it is the state we were trying to reach.
 */
function isRoomMissing(err) {
  return err?.status === 404 || err?.code === 'not_found'
}

/** Creating a room that is already there is a no-op, not a problem. */
function isRoomAlreadyExists(err) {
  return err?.status === 409 || err?.code === 'already_exists'
}

// Deliberately excludes I, O, 0 and 1 — these codes get read aloud over a
// meeting and written on whiteboards.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/* ------------------------------------------------------------------ *
 * Meeting rooms: permanent codes that need no database
 *
 * A one-off class lives for twelve hours. A meeting room is a code a host
 * makes once and reuses every day: students join it whenever they like —
 * before the host, if they are early, and wait — and the host opens it with
 * the same code each time.
 *
 * Nothing is stored to make that true. A room code is eight characters: five
 * random, then three that are a signature of those five under the server's
 * secret. Any instance can check a code by recomputing the signature, so a
 * room cannot expire, cannot be lost to a cache eviction or a redeploy, and
 * works on every instance — the failure modes a stored list would bring are
 * simply absent. The length tells the two kinds apart at a glance.
 *
 * What the signature buys: three characters is 15 bits, one valid code in
 * about 33,000. At the 20-per-minute lookup limit that is over a day of
 * guessing per IP to find any room at all, and the room is a class, not a
 * vault — the host key is still what it takes to host one.
 * ------------------------------------------------------------------ */

const ROOM_CODE_LENGTH = 8

function roomSignature(body) {
  const digest = createHmac('sha256', API_SECRET).update(`bell-room:${body}`).digest()
  let out = ''
  for (let i = 0; i < 3; i++) out += CODE_ALPHABET[digest[i] % CODE_ALPHABET.length]
  return out
}

/**
 * The proof that you *made* a meeting room, as opposed to merely knowing its
 * code.
 *
 * The code is handed to every participant — that is what it is for — so it
 * cannot also be what lets someone open the room as host. Opening as host
 * yields the room's host secret: the register with everyone's email, and the
 * power to mute, remove and end. Before this key, any participant could take a
 * room over by sending its code to POST /meetings.
 *
 * Returned once, to the creator, by POST /rooms; kept on their machine with the
 * room. Derived, like everything else here, so nothing is stored.
 */
function roomOwnerKey(code) {
  return createHmac('sha256', API_SECRET).update(`bell-room-owner:${code}`).digest('hex').slice(0, 32)
}

function makeRoomCode() {
  let body = ''
  for (let i = 0; i < 5; i++) body += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return body + roomSignature(body)
}

/** A real meeting room code: the right length, and signed by this server. */
function isRoomCode(code) {
  if (typeof code !== 'string' || code.length !== ROOM_CODE_LENGTH) return false
  return secretsMatch(code.slice(5), roomSignature(code.slice(0, 5)))
}

/** The record for a meeting room nobody has opened yet this session. */
function roomRecord(code, className) {
  const room = `bell-${code.toLowerCase()}`
  return {
    code,
    room,
    className: className || 'Meeting room',
    createdAt: Date.now(),
    hostEmail: '',
    hostSecret: hostSecretFor(room),
    closed: false,
    admins: new Map(),
    adminSecrets: new Map(),
    muted: new Set(),
    removed: new Set(),
  }
}

async function makeCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = ''
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    /**
     * Against this instance's store only, not the SFU.
     *
     * Asking LiveKit cost up to a second on every "Host a class" to guard
     * against a collision that, for a random code, essentially cannot happen:
     * 32^6 is just over a billion, so even a hundred classes running at once on
     * other instances leave odds of about one in ten million per new class.
     * A code the host *chose* is still checked against the SFU — see
     * handleCreateMeeting — because people do pick the same easy codes.
     */
    if (!(await store.getMeeting(code))) return code
  }
  throw new Error('could not allocate a unique meeting code')
}

/** Accepts "4f7-k2m", "4F7 K2M", "4F7K2M" — people retype these from memory. */
function normaliseCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    // Six for a class, eight for a meeting room.
    .slice(0, ROOM_CODE_LENGTH)
}

/* ------------------------------------------------------------------ *
 * HTTP helpers
 * ------------------------------------------------------------------ */

/**
 * Which process answered, and how it found the class.
 *
 */
const INSTANCE = randomUUID().slice(0, 8)

function send(res, status, body) {
  const payload = JSON.stringify(body)
  const via = requestScope.getStore()?.bellVia
  res.writeHead(status, {
    'x-bell-instance': INSTANCE,
    ...(via ? { 'x-bell-via': via } : null),
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    ...(GATEWAY_ORIGINS.has(requestScope.getStore()?.req?.headers?.origin) ? null : {
      'access-control-allow-origin': ALLOWED_ORIGIN,
      'access-control-allow-headers': 'content-type, authorization, x-zpot-session',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
    }),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function tooMany(res) {
  return send(res, 429, { error: 'Too many attempts. Wait a moment and try again.' })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 16_384) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

/* ------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------ */

/**
 * Constant-time secret comparison.
 *
 * `a === b` on a string returns as soon as two characters differ, so the time it
 * takes leaks how much of the secret was right — enough, over many attempts, to
 * recover a host key one character at a time. This always costs the same.
 */
function secretsMatch(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8')
  const right = Buffer.from(String(b ?? ''), 'utf8')
  if (left.length !== right.length) {
    // Still burn a comparison so the length itself is not a fast path.
    timingSafeEqual(left, left)
    return false
  }
  return timingSafeEqual(left, right)
}

/* ------------------------------------------------------------------ *
 * Rate limiting
 *
 * The join code is six characters from a 32-character alphabet — a billion
 * combinations, which sounds ample until you notice that guessing them was
 * free and unlimited. A caller could grind through codes as fast as the network
 * allowed, and a hit returns the class name. This makes each caller pay for
 * their attempts.
 *
 * In-memory and per-IP, which suits a single node. Behind a TLS terminator set
 * BELL_TRUST_PROXY=1 so the real client IP is read from X-Forwarded-For rather
 * than every request appearing to come from the proxy.
 * ------------------------------------------------------------------ */

const TRUST_PROXY = process.env.BELL_TRUST_PROXY === '1'
const buckets = new Map() // ip -> { tokens, updatedAt }

const LIMITS = {
  admin: { burst: 12, perMinute: 60 },
  account: { burst: 20, perMinute: 60 },
  // Keep the original limits on distinct codes. Repeated requests for the
  // same code share a separate, bounded allowance for classrooms behind NAT.
  lookupTraffic: { perMinute: 240, burst: 200 },
  joinTraffic: { perMinute: 120, burst: 100 },
  lookup: { perMinute: 20, burst: 10 },
  join: { perMinute: 10, burst: 5 },
  // Opening a class is rarer still, and already needs the host key.
  create: { perMinute: 6, burst: 3 },
}

/** Loopback, private and link-local addresses: hops inside the platform, never a client. */
function isInternalIp(ip) {
  const v = ip.replace(/^::ffff:/, '')
  return (
    /^(10\.|127\.|192\.168\.|169\.254\.)/.test(v) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(v) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v) ||
    v === '::1' ||
    /^f[cd][0-9a-f]{2}:/i.test(v) ||
    /^fe80:/i.test(v)
  )
}

/**
 * The address the request really came from.
 *
 * X-Forwarded-For is a list each proxy *appends* to, so only its right-hand end
 * was written by infrastructure; the left-hand end is whatever the client sent.
 * Reading the first entry — as this used to — let anyone send a fresh made-up
 * address with every request and get a fresh rate-limit bucket each time,
 * which made guessing join codes free again. So: walk from the right, skip the
 * platform's own internal hops, and take the first outside address.
 */
function clientIp(req) {
  const socketIp = req.socket.remoteAddress || 'unknown'
  if (!TRUST_PROXY) return socketIp
  const forwarded = req.headers['x-forwarded-for']
  const hops = (Array.isArray(forwarded) ? forwarded.join(',') : String(forwarded || ''))
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!isInternalIp(hops[i])) return hops[i]
  }
  return hops[0] || socketIp
}

/** Token bucket: returns false when the caller has spent their allowance. */
function allow(req, kind) {
  const limit = LIMITS[kind]
  const key = `${kind}:${clientIp(req)}`
  const now = Date.now()
  const bucket = buckets.get(key) ?? { tokens: limit.burst, updatedAt: now }

  const refill = ((now - bucket.updatedAt) / 60_000) * limit.perMinute
  bucket.tokens = Math.min(limit.burst, bucket.tokens + refill)
  bucket.updatedAt = now

  if (bucket.tokens < 1) {
    buckets.set(key, bucket)
    return false
  }
  bucket.tokens -= 1
  buckets.set(key, bucket)
  return true
}

// Admit a code once per IP and action for one minute, including while the
// first lookup is still pending. This stores no meeting data or permissions.
function allowMeetingRequest(req, kind, rawCode) {
  if (!allow(req, kind + 'Traffic')) return false
  const code = normaliseCode(rawCode)
  const key = kind + ':' + clientIp(req)
  const now = Date.now()
  const recent = buckets.get(key)?.recent ?? new Map()
  if (recent.get(code) > now) return true
  if (!allow(req, kind)) return false
  for (const [oldCode, expires] of recent) {
    if (expires <= now) recent.delete(oldCode)
  }
  recent.set(code, now + 60_000)
  buckets.get(key).recent = recent
  return true
}

// Buckets at full allowance carry no information; drop them so a long-running
// server does not accumulate an entry per IP it has ever seen.
setInterval(() => {
  const now = Date.now()
  for (const [key, bucket] of buckets) {
    if (now - bucket.updatedAt > 10 * 60_000) buckets.delete(key)
  }
}, 60_000).unref()

function stripControl(value) {
  return Array.from(String(value || ''))
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0
      return code >= 0x20 && code !== 0x7f
    })
    .join('')
}

function sanitiseName(value) {
  // Control characters can forge line breaks in logs and UI labels. Spaces stay
  // — "Anbarasan V" must not arrive as "AnbarasanV".
  return stripControl(value).replace(/\s+/g, ' ').trim().slice(0, 48)
}

function sanitiseClassName(value) {
  return stripControl(value).replace(/\s+/g, ' ').trim().slice(0, 80)
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function sanitiseEmail(value) {
  const email = stripControl(value).trim().toLowerCase().slice(0, 254)
  if (!EMAIL_RE.test(email)) return null
  if (EMAIL_DOMAIN && !email.endsWith(`@${EMAIL_DOMAIN}`)) return null
  return email
}

/** Only unrestricted participant joins may omit email. */
function readIdentityFields(body, allowGuest = false) {
  const name = sanitiseName(body.name)
  const email = sanitiseEmail(body.email)
  if (!name) return { error: 'A name is required.' }
  if (allowGuest && !EMAIL_DOMAIN && body.email === undefined) return { name, email: '' }
  if (!email) {
    return {
      error: EMAIL_DOMAIN
        ? `A valid @${EMAIL_DOMAIN} email address is required.`
        : 'A valid email address is required.',
    }
  }
  return { name, email }
}

/* ------------------------------------------------------------------ *
 * Tokens
 * ------------------------------------------------------------------ */

/**
 * One description of a class's room, used by both the token and createRoom so
 * the two routes that can create it cannot drift apart.
 */
const MODES = new Set(['meeting', 'class', 'watch'])
/** Bell 3 session kinds. Anything unknown is a class, which is what 2.x clients open. */
function normaliseMode(value) {
  return MODES.has(value) ? value : 'class'
}

function roomOptions(room, className, mode = 'class') {
  return {
    name: room,
    maxParticipants: MAX_PARTICIPANTS,
    // The class name, so an instance that never saw this class created can
    // still answer a lookup for it. Deliberately nothing else: room metadata is
    // readable by every client in the room.
    metadata: JSON.stringify({ className, mode }),
    // A class whose host has not arrived yet, or has dropped off Wi-Fi, should
    // survive a couple of minutes rather than evaporating.
    emptyTimeout: 300,
    departureTimeout: 120,
  }
}

async function issueToken({ room, name, email, role, roomConfig, allowCreate = false, mode = 'class' }) {
  // Unique per connection: two people called "Arun" must not evict each other,
  // which is what LiveKit does on a duplicate identity.
  const identity = `${role}-${randomUUID().slice(0, 12)}`

  const at = new AccessToken(API_KEY, API_SECRET, {
    identity,
    name,
    // Role only. Email is intentionally absent — metadata reaches every client.
    metadata: JSON.stringify({ role, mode }),
    ttl: '6h',
  })

  at.addGrant({
    room,
    roomJoin: true,
    /**
     * Everyone may speak and show their camera, from the moment they arrive.
     * No hand to raise, nobody to ask.
     *
     * Worth knowing what this costs at the top of the range Bell claims: a
     * thousand people who *may* publish is fine, because they join muted and
     * most stay that way, but a thousand who actually unmute is a thousand
     * uplinks and a thousand decodes, and 999 of them carry room noise over
     * the one voice that matters. LiveKit caps how many streams each client
     * subscribes to, so nobody's machine melts — but a busy class gets noisy
     * long before it gets slow, and the fix for that is a teacher asking for
     * quiet, not a permission.
     *
     * /speaking is still here and still works: it is how a host takes
     * publishing away from one disruptive participant. Nothing in the app
     * calls it now.
     */
    // A watch party viewer may talk and show their camera (never share a
    // screen — see the sources below), so friends watching together can react.
    canPublish: true,
    canSubscribe: true,
    // Chat, reactions and captions all ride the data channel.
    canPublishData: true,
    // Host only. A joinee token with roomCreate can *revive* a class the host
    // just ended: their connect lands after deleteRoom and LiveKit obligingly
    // makes the room again, leaving people in a class the host believes is shut
    // and can no longer reach.
    //
    // Except in a meeting room, where arriving before the host and waiting is
    // the point — and where there is no "ended for good" to revive.
    roomCreate: role === 'host' || allowCreate,
    // Only the host may publish the shared workspace. These must be TrackSource
    // enum members, not the lowercase strings that end up in the JWT — the SDK
    // does that conversion itself and throws on anything else.
    // In an ordinary meeting everybody may share their screen.
    canPublishSources:
      role === 'host' || mode === 'meeting'
        ? [
            TrackSource.CAMERA,
            TrackSource.MICROPHONE,
            TrackSource.SCREEN_SHARE,
            TrackSource.SCREEN_SHARE_AUDIO,
          ]
        : mode === 'watch'
          ? [TrackSource.MICROPHONE, TrackSource.CAMERA]
          : [TrackSource.CAMERA, TrackSource.MICROPHONE],
  })

  // Whoever may create the room carries its settings, so the cap applies
  // whichever of them arrives first. See handleCreateMeeting.
  if (roomConfig) at.roomConfig = new RoomConfiguration(roomConfig)

  store
    .addToRoster(room, { identity, name, email, role, joinedAt: Date.now() })
    .catch((err) => console.error(`[bell] could not record ${identity} in the register:`, err))

  return { token: await at.toJwt(), identity }
}

/* ------------------------------------------------------------------ *
 * Routes
 * ------------------------------------------------------------------ */

async function handleCreateMeeting(body, res) {
  if (REQUIRE_HOST_KEY && !secretsMatch(body.hostKey, HOST_KEY)) {
    return send(res, 403, { error: 'That host key was not accepted.' })
  }

  const identity = readIdentityFields(body)
  if (identity.error) return send(res, 400, { error: identity.error })

  const mode = normaliseMode(body.mode)
  const className =
    sanitiseClassName(body.className) ||
    (mode === 'watch' ? 'Watch party' : mode === 'meeting' ? 'Meeting' : 'Class')
  const requested = normaliseCode(body.code)
  // The host may choose the code they are about to read out. It has to be free:
  // reusing a live one would drop their class on top of somebody else's.
  // Six characters either way. A host who types one usually types six digits,
  // which is a millionth of the space rather than a billionth — the code is the
  // only thing between a stranger and the class, so a class that must stay
  // private is better off letting makeCode() pick from the full alphabet.
  const openingRoom = requested.length === ROOM_CODE_LENGTH
  if (openingRoom && !isRoomCode(requested)) {
    return send(res, 404, { error: 'That meeting room code is not one of yours. Check it, or create a new room.' })
  }
  if (openingRoom && !ALLOW_KEYLESS_ROOMS && !secretsMatch(body.roomKey, roomOwnerKey(requested))) {
    return send(res, 403, {
      error: 'Only the person who created this room can start it. To take part, join it with the code instead.',
    })
  }
  if (requested && !openingRoom && requested.length !== 6) {
    return send(res, 400, { error: 'A meeting code is six characters — letters or numbers.' })
  }
  // A meeting room is meant to be reused, and students may already be in it
  // waiting: opening it is joining it as host, not a clash.
  if (requested && !openingRoom && (await findMeeting(requested))) {
    return send(res, 409, { error: `The code ${requested} is already in use. Choose another.` })
  }
  const code = requested || (await makeCode())
  const room = `bell-${code.toLowerCase()}`

  /**
   * The room is described in the host's token and created in the background —
   * not awaited.
   *
   * Creating it explicitly matters, because LiveKit will not retrofit
   * maxParticipants onto a room already in use, so the cap has to exist before
   * anybody arrives. But `createRoom` takes about two seconds from here, and the
   * host sat through all of it before their class even began to open.
   *
   * Both routes now carry the same settings (roomOptions), and whichever lands
   * first creates the room correctly:
   *
   * - the host's token carries them as `roomConfig`, so the host's own connect
   *   creates the room with the cap if it gets there first — which it usually
   *   does, a second or so after this response;
   * - the background `createRoom` makes the room exist even if the host's
   *   connect is slow, so students who arrive first are not turned away.
   *
   * The loser of that race finds the room already there, which is a no-op.
   */
  const options = roomOptions(room, className, mode)
  rooms.createRoom(options).catch((err) => {
    if (!isRoomAlreadyExists(err)) console.error(`[bell] could not create room ${room}:`, err)
  })

  // The shared BELL_HOST_KEY says "you may open a class"; this says "you opened
  // *this* class". Roster reads and every moderator action are gated on the
  // latter, so a participant who knows the shared key — or overhears another
  // class's code — still cannot read anyone's email.
  //
  // Derived rather than random so that any instance can verify it. See
  // hostSecretFor.
  const hostSecret = hostSecretFor(room)

  const meeting = {
    code,
    room,
    className,
    mode,
    createdAt: Date.now(),
    hostEmail: identity.email,
    hostSecret,
    /**
     * Moderation state, all per-class and all in memory with the rest.
     *
     * `admins` maps an identity to the secret that participant must present to
     * exercise a moderator's power, and `adminSecrets` is the reverse lookup.
     * The secret is what makes the power real: the admin *badge* lives in
     * LiveKit attributes where every client can see it, but a badge cannot
     * authorise anything, because every token carries canPublishData and a
     * participant could simply announce themselves an admin over the data
     * channel. Only a holder of a secret this process minted can act.
     */
    admins: new Map(),
    adminSecrets: new Map(),
    /** Identities a moderator has muted. UI state only — see handleMute. */
    muted: new Set(),
    /** Emails of people removed from this class. See handleRemove. */
    removed: new Set(),
  }
  await store.putMeeting(meeting)

  const { token, identity: id } = await issueToken({
    room,
    name: identity.name,
    email: identity.email,
    role: 'host',
    roomConfig: options,
    mode,
  })

  // Deliberately no email address: this log is the only durable copy of the
  // register, and nothing rotates it. The identity is enough to correlate.
  console.log(`[bell] class ${code} "${className}" opened by ${id}`)
  return send(res, 200, {
    code,
    room,
    className,
    token,
    identity: id,
    url: PUBLIC_LIVEKIT_URL,
    role: 'host',
    mode,
    hostSecret,
  })
}

/**
 * Make a meeting room: a code for every class from now on. See makeRoomCode.
 *
 * Host key required, like opening a class. Nothing is stored — the code is its
 * own proof — so the name is only the host's label for it; it is shown to
 * students once the host has opened the room.
 */
async function handleCreateRoom(body, res) {
  if (REQUIRE_HOST_KEY && !secretsMatch(body.hostKey, HOST_KEY)) {
    return send(res, 403, { error: 'That host key was not accepted.' })
  }
  const name = sanitiseClassName(body.name) || 'Meeting room'
  const code = makeRoomCode()
  console.log(`[bell] meeting room ${code} "${name}" created`)
  return send(res, 200, { code, name, roomKey: roomOwnerKey(code) })
}

async function handleJoin(body, res) {
  const code = normaliseCode(body.code)
  if (code.length !== 6 && code.length !== ROOM_CODE_LENGTH) {
    return send(res, 400, { error: 'Enter the six-character meeting code, or an eight-character meeting room code.' })
  }

  const meeting = await findMeeting(code)
  if (!meeting || meeting.closed) {
    return send(res, 404, { error: 'No meeting with that code. Check it with the host.' })
  }

  const identity = readIdentityFields(body, true)
  if (identity.error) return send(res, 400, { error: identity.error })

  // Optional chaining, so a meeting object from before this field existed
  // cannot throw. This check sits inside the rate-limited /join path on
  // purpose: grinding fresh addresses stays slow.
  if (meeting.removed?.has(identity.email)) {
    return send(res, 403, { error: 'The host removed you from this class.' })
  }

  // In a meeting room a student may be first in, and waits for the host there.
  const permanent = isRoomCode(meeting.code)
  const { token, identity: id } = await issueToken({
    room: meeting.room,
    name: identity.name,
    email: identity.email,
    role: 'joinee',
    allowCreate: permanent,
    roomConfig: permanent ? roomOptions(meeting.room, meeting.className, normaliseMode(meeting.mode)) : undefined,
    mode: normaliseMode(meeting.mode),
  })

  console.log(`[bell] ${id} joined ${code} "${meeting.className}"`)
  return send(res, 200, {
    code: meeting.code,
    room: meeting.room,
    className: meeting.className,
    token,
    identity: id,
    url: PUBLIC_LIVEKIT_URL,
    role: 'joinee',
    mode: normaliseMode(meeting.mode),
    meetingRoom: permanent,
  })
}

async function handleLookup(code, res, preview) {
  const meeting = await findMeeting(normaliseCode(code))
  if (!meeting || meeting.closed) return send(res, 404, { error: 'No meeting with that code.' })
  // Code entry only needs metadata. Saved rooms also request a live headcount.
  const summary = {
    code: meeting.code,
    className: meeting.className,
    url: PUBLIC_LIVEKIT_URL,
    mode: normaliseMode(meeting.mode),
    meetingRoom: isRoomCode(meeting.code),
  }
  if (preview) return send(res, 200, summary)
  // `live`: somebody is in the room right now (for a room, that means the host
  // has started a meeting there). Only a count, never who.
  let live = false
  let people = 0
  try {
    const info = (await Promise.race([
      rooms.listRooms([meeting.room]),
      new Promise((r) => setTimeout(() => r(null), 2500)),
    ]))?.[0]
    people = info ? Number(info.numParticipants || 0) : 0
    live = people > 0
  } catch {
    /* LiveKit did not answer; report not live rather than fail the lookup. */
  }
  return send(res, 200, {
    ...summary,
    live,
    people,
  })
}

async function handleRoster(body, res) {
  // The whole point of this endpoint: emails are host-only, and host-of-*this*-
  // class only. Checking the shared key alone would let anyone who has ever
  // hosted read the register of any class whose code they overheard — and room
  // names are derived from codes, which get read aloud.
  const meeting = await meetingOfRoom(body.room)
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const secret = String(body.hostSecret || '')
  if (!secret || !secretsMatch(secret, meeting.hostSecret)) {
    return send(res, 403, { error: 'Only the host of this class can see participant details.' })
  }

  return send(res, 200, { participants: await store.getRoster(meeting.room) })
}

/**
 * Host: grant or revoke one participant's right to publish.
 *
 * This is what a raised hand turns into. The participant's token was issued
 * without `canPublish`, so nothing they do locally can put a track on the wire;
 * `updateParticipant` rewrites that grant on the SFU, which pushes the new
 * permissions down and lets their client open a microphone.
 *
 * Gated on the per-class `hostSecret`, not the shared host key — otherwise
 * anyone who has ever hosted could hand out the floor in someone else's class.
 */
/**
 * Who may mute and remove: the host, or an admin the host appointed.
 *
 * The host presents the per-class `hostSecret`; an admin presents the secret
 * this process minted for them. Returns the acting identity, or an object with
 * `error` and `status` to send straight back.
 *
 * An admin's secret is re-checked against the SFU on every call, because
 * nothing here is told when somebody leaves: without that, a participant who
 * was made admin once would keep the power after rejoining as a different
 * identity with no badge on them.
 */
async function authoriseModerator(meeting, body) {
  const secret = String(body.hostSecret || '')
  if (!secret) return { error: 'Who is asking?', status: 403 }
  if (secretsMatch(secret, meeting.hostSecret)) return { actor: 'host', admin: false }

  for (const [candidate, identity] of meeting.adminSecrets) {
    if (!secretsMatch(secret, candidate)) continue
    try {
      await rooms.getParticipant(meeting.room, identity)
    } catch (err) {
      // They are gone. Their power goes with them.
      meeting.adminSecrets.delete(candidate)
      meeting.admins.delete(identity)
      await store.putMeeting(meeting)
      if (isRoomMissing(err)) return { error: 'You are no longer in this class.', status: 403 }
      console.error(`[bell] could not confirm admin ${identity}:`, err)
      return { error: 'The meeting server did not answer.', status: 502 }
    }
    return { actor: identity, admin: true }
  }
  return { error: 'Only the host or an admin can do that.', status: 403 }
}

/** Nobody may act on the host through these routes, admins least of all. */
function targetOf(body) {
  const identity = String(body.identity || '').slice(0, 64)
  if (!identity) return { error: 'Which participant?' }
  if (identity.startsWith('host-')) {
    return { error: 'The host cannot be muted or removed from their own class.' }
  }
  return { identity }
}

/**
 * Host only: appoint or dismiss an admin.
 *
 * Two separate writes, because the badge and the power are separate things.
 * The badge goes into LiveKit attributes — merge semantics, so it cannot clob
 * the role in metadata — and every client sees it. The power is a secret sent
 * to that one participant and to nobody else.
 */
async function handleAdmin(body, res) {
  const meeting = await meetingOfRoom(body.room)
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const secret = String(body.hostSecret || '')
  if (!secret || !secretsMatch(secret, meeting.hostSecret)) {
    return send(res, 403, { error: 'Only the host can appoint an admin.' })
  }
  const target = targetOf(body)
  if (target.error) return send(res, 400, { error: target.error })
  const { identity } = target
  const admin = body.admin === true

  const granted = admin ? randomUUID() : ''
  try {
    // The badge and the secret are separate deliveries with no order between
    // them — see the comment above — so they go together rather than one
    // second-long LiveKit call after the other.
    await Promise.all([
      rooms.updateParticipant(meeting.room, identity, {
        // Empty string removes the attribute, per UpdateParticipantOptions.
        attributes: { admin: admin ? '1' : '' },
      }),
      admin
        ? rooms.sendData(
            meeting.room,
            encoder.encode(JSON.stringify({ kind: 'mod-grant', secret: granted })),
            DataPacket_Kind.RELIABLE,
            { destinationIdentities: [identity] },
          )
        : null,
    ])
  } catch (err) {
    if (isRoomMissing(err)) {
      return send(res, 404, { error: 'That person has already left the class.' })
    }
    console.error(`[bell] could not change admin for ${identity}:`, err)
    return send(res, 502, { error: 'The meeting server did not accept that change.' })
  }

  const previous = meeting.admins.get(identity)
  if (previous) meeting.adminSecrets.delete(previous)
  if (admin) {
    meeting.admins.set(identity, granted)
    meeting.adminSecrets.set(granted, identity)
  } else {
    meeting.admins.delete(identity)
  }
  // Written back, because `meeting` may be a copy decoded from the store rather
  // than the shared object it used to be. Mutating it alone would have made
  // every appointment vanish on the next request.
  await store.putMeeting(meeting)

  console.log(`[bell] ${identity} is ${admin ? 'now an admin of' : 'no longer an admin of'} ${meeting.room}`)
  return send(res, 200, { ok: true })
}

/**
 * Mute or unmute somebody. A state, not a one-shot.
 *
 * "The host can mute anyone" in a classroom means they stay muted until the
 * teacher says otherwise. Killing the live track alone would not do that — the
 * next tap of their microphone button takes livekit-client's unmute path, which
 * never re-checks permission. So the grant is narrowed first, which is the part
 * that sticks and is enforced by the SFU, and only then is the track that is
 * live right now silenced.
 */
async function handleMute(body, res) {
  const meeting = await meetingOfRoom(body.room)
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const auth = await authoriseModerator(meeting, body)
  if (auth.error) return send(res, auth.status, { error: auth.error })

  const target = targetOf(body)
  if (target.error) return send(res, 400, { error: target.error })
  const { identity } = target
  const muted = body.muted === true

  try {
    /**
     * The permission change and the track lookup run together.
     *
     * They were three LiveKit calls in a row, and LiveKit's API takes up to a
     * second each from here — so after the host pressed Mute, the student went
     * on talking to the class for two seconds or more. Nothing about reading
     * the participant's tracks depends on having narrowed their permissions
     * first, so the two now overlap and the host waits for two calls, not three.
     */
    const [, info] = await Promise.all([
      rooms.updateParticipant(meeting.room, identity, {
        // Written whole: permissions are atomic, and an empty canPublishSources
        // would mean "every source", handing out screen share by accident.
        permission: {
          canSubscribe: true,
          canPublishData: true,
          canPublish: true,
          canPublishSources: [
            TrackSource.CAMERA,
            ...(muted ? [] : [TrackSource.MICROPHONE]),
            // A meeting lets everybody share their screen; muting must not take that away.
            ...(meeting.mode === 'meeting' ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : []),
          ],
        },
      }),
      muted ? rooms.getParticipant(meeting.room, identity) : null,
    ])
    if (muted) {
      const mic = (info?.tracks || []).find((t) => t.source === TrackSource.MICROPHONE)
      // No live microphone track is success, not failure: the narrowed grant
      // may already have made the SFU drop it. And because the lookup above ran
      // alongside that change, it can name a track the SFU dropped a moment
      // later — so a failure here means the job is already done, not that it
      // could not be.
      if (mic) {
        await rooms.mutePublishedTrack(meeting.room, identity, mic.sid, true).catch((err) => {
          console.warn(`[bell] mic for ${identity} was already gone when muting:`, err?.message ?? err)
        })
      }
    }
  } catch (err) {
    if (isRoomMissing(err)) {
      return send(res, 404, { error: 'That person has already left the class.' })
    }
    console.error(`[bell] could not mute ${identity} in ${meeting.room}:`, err)
    return send(res, 502, { error: 'The meeting server did not accept that change.' })
  }

  if (muted) meeting.muted.add(identity)
  else meeting.muted.delete(identity)
  await store.putMeeting(meeting)

  console.log(`[bell] ${identity} ${muted ? 'muted' : 'unmuted'} by ${auth.actor}`)
  return send(res, 200, { ok: true })
}

/**
 * Remove somebody from the class.
 *
 * `revokeTokenTs` is not optional in spirit: every Bell token is valid for six
 * hours and carries an `nbf`, so without it the removed client still holds a
 * good token and reconnects immediately without ever touching this service.
 *
 * The email then goes on a denylist for this class. Be clear about what that is
 * worth: the email on /join is self-asserted, so it stops the person who was
 * removed and gives up, not somebody determined with a second address. It is a
 * real boundary only when BELL_EMAIL_DOMAIN narrows the space to addresses the
 * organisation controls. The join rate limit is what makes grinding slow.
 */
async function handleRemove(body, res) {
  const meeting = await meetingOfRoom(body.room)
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const auth = await authoriseModerator(meeting, body)
  if (auth.error) return send(res, auth.status, { error: auth.error })

  const target = targetOf(body)
  if (target.error) return send(res, 400, { error: target.error })
  const { identity } = target

  // Resolved before the call, because the roster row is the only place their
  // email exists and the identity is useless afterwards — a rejoin mints a new
  // one.
  const email = (await store.getRoster(meeting.room)).find((row) => row.identity === identity)?.email

  try {
    await rooms.removeParticipant(meeting.room, identity, {
      revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)),
    })
  } catch (err) {
    if (isRoomMissing(err)) {
      return send(res, 404, { error: 'That person has already left the class.' })
    }
    console.error(`[bell] could not remove ${identity} from ${meeting.room}:`, err)
    return send(res, 502, { error: 'The meeting server did not accept that change.' })
  }

  const previous = meeting.admins.get(identity)
  if (previous) meeting.adminSecrets.delete(previous)
  meeting.admins.delete(identity)
  meeting.muted.delete(identity)
  if (email) meeting.removed.add(email)
  await store.putMeeting(meeting)

  console.log(`[bell] ${identity} removed from ${meeting.room} by ${auth.actor}`)
  return send(res, 200, { ok: true, banned: Boolean(email) })
}

async function handleSpeaking(body, res) {
  const meeting = await meetingOfRoom(body.room)
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const secret = String(body.hostSecret || '')
  if (!secret || !secretsMatch(secret, meeting.hostSecret)) {
    return send(res, 403, { error: 'Only the host of this class can let someone speak.' })
  }

  const identity = String(body.identity || '').slice(0, 64)
  if (!identity) return send(res, 400, { error: 'Which participant?' })
  // The host cannot silence themselves through this route; they would have no
  // way back, since the only caller that can grant permissions is the host.
  if (identity.startsWith('host-')) {
    return send(res, 400, { error: 'The host always has the floor.' })
  }
  const canPublish = body.canPublish === true

  try {
    await rooms.updateParticipant(meeting.room, identity, {
      permission: {
        canSubscribe: true,
        canPublishData: true,
        canPublish,
        // Voice and camera only. The shared workspace stays the host's alone,
        // however many people are given the floor.
        canPublishSources: canPublish ? [TrackSource.CAMERA, TrackSource.MICROPHONE] : [],
      },
    })
  } catch (err) {
    if (isRoomMissing(err)) {
      return send(res, 404, { error: 'That person has already left the class.' })
    }
    console.error(`[bell] could not update ${identity} in ${meeting.room}:`, err)
    return send(res, 502, { error: 'The meeting server did not accept that change.' })
  }

  console.log(`[bell] ${identity} ${canPublish ? 'may now speak' : 'is back in the audience'}`)
  return send(res, 200, { ok: true })
}

/**
 * Ends the class for everyone.
 *
 * Deleting the LiveKit room is what actually does it — every participant is
 * disconnected with ROOM_DELETED. Forgetting the code as well matters just as
 * much: otherwise the class is "over" but anyone who wrote the code down walks
 * straight back into an empty room and it quietly restarts.
 */
async function handleEnd(body, res) {
  const meeting = await meetingOfRoom(body.room)
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const secret = String(body.hostSecret || '')
  if (!secret || !secretsMatch(secret, meeting.hostSecret)) {
    return send(res, 403, { error: 'Only the host of this class can end it.' })
  }

  const permanent = isRoomCode(meeting.code)
  try {
    await rooms.deleteRoom(meeting.room)
  } catch (err) {
    // Already gone is what End was for — nobody had connected, or everyone had
    // left. Treating it as a failure used to switch the code off, which for a
    // meeting room meant twelve hours in which nobody could use it.
    if (isRoomMissing(err)) return finishEnd(meeting, res)
    console.error(`[bell] could not delete room ${meeting.room}:`, err)
    // A meeting room's code is never switched off: it belongs to every future
    // class, not this one. Ask the host to try again instead.
    if (permanent) {
      return send(res, 502, { error: 'The meeting server did not confirm the class shut down. Try End again.' })
    }
    // Stop new arrivals, but keep the meeting so the host can retry — a failed
    // delete means the room is probably still live with people in it, and
    // locking the host out of ending it would be the worst outcome. Flagged
    // rather than deleted, because deleting the meeting would strand its
    // roster — every name and email in the class — with nothing left holding a
    // reference to sweep it, until its own TTL came round.
    meeting.closed = true
    await store.putMeeting(meeting)
    return send(res, 502, {
      error:
        'The code has been switched off so nobody else can join, but the meeting server did not confirm the class shut down. Try End again.',
    })
  }

  return finishEnd(meeting, res)
}

/** The class is over: forget it. A meeting room's code still works next time. */
async function finishEnd(meeting, res) {
  await store.deleteMeeting(meeting.code)
  await store.deleteRoster(meeting.room)
  console.log(`[bell] class ${meeting.code} "${meeting.className}" ended by the host`)
  return send(res, 200, { ok: true })
}

/* ------------------------------------------------------------------ *
 * Server
 * ------------------------------------------------------------------ */

const accounts = createAccountHandler({ send, readBody, allow, catalyst: catalystApp })
const handleAccountAdmin = createAdminHandler({ send, readBody, allow, catalyst: catalystApp, accounts })
const server = http.createServer((req, res) => requestScope.run({ req }, async () => {
  try {
    await handleRequest(req, res)
  } catch (err) {
    console.error('[zpot] request failed', err)
    if (!res.headersSent) send(res, 500, { error: 'Meeting service unavailable' })
    else res.destroy()
  }
}))

async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {})


  const url = req.url || '/'
  if (url.startsWith('/admin/')) return handleAccountAdmin(req, res, new URL(url, 'http://localhost'))
  if (url.startsWith('/account/')) return accounts.handle(req, res, new URL(url, 'http://localhost'))

  if (req.method === 'GET' && url.startsWith('/health')) {
    return send(res, 200, {
      ok: true,
      livekit: PUBLIC_LIVEKIT_URL,
      store: store.kind,
      instance: INSTANCE,
    })
  }

  if (req.method === 'GET' && url.startsWith('/meetings/')) {
    const [code, query] = url.slice('/meetings/'.length).split('?')
    if (!allowMeetingRequest(req, 'lookup', code)) return tooMany(res)
    return await handleLookup(code, res, new URLSearchParams(query).get('preview') === '1')
  }

  // The website itself, out of dist-web.
  //
  // Last of the GET routes deliberately: /health and /meetings/:code are
  // reserved above, so no file that happens to be in the build can shadow an
  // API path. serveWebsite returns false when it has nothing to serve, which
  // falls through to the 404 below.
  if (req.method === 'GET' && url.split('?')[0] === '/' && PUBLIC_LIVEKIT_URL.startsWith('wss://')) {
    // Begin DNS and TLS while the browser is still loading the dashboard.
    const origin = new URL(PUBLIC_LIVEKIT_URL.replace(/^wss:/, 'https:')).origin
    res.setHeader('Link', '<' + origin + '>; rel=preconnect; crossorigin')
  }
  if (await serveWebsite(req, res)) return

  if (req.method !== 'POST') return send(res, 404, { error: 'not found' })

  let body
  try {
    body = await readBody(req)
  } catch {
    return send(res, 400, { error: 'invalid JSON body' })
  }

  try {
    if (url.startsWith('/meetings')) {
      if (!allow(req, 'create')) return tooMany(res)
      return await handleCreateMeeting(body, res)
    }
    if (url.startsWith('/rooms')) {
      if (!allow(req, 'create')) return tooMany(res)
      return await handleCreateRoom(body, res)
    }
    if (url.startsWith('/join')) {
      if (!allowMeetingRequest(req, 'join', body?.code)) return tooMany(res)
      return await handleJoin(body, res)
    }
    // /roster and /end are already gated on a per-class secret nobody can guess,
    // so they need no separate throttle.
    if (url.startsWith('/roster')) return await handleRoster(body, res)
    if (url.startsWith('/speaking')) return await handleSpeaking(body, res)
    if (url.startsWith('/admin')) return await handleAdmin(body, res)
    if (url.startsWith('/mute')) return await handleMute(body, res)
    if (url.startsWith('/remove')) return await handleRemove(body, res)
    if (url.startsWith('/end')) return await handleEnd(body, res)
  } catch (err) {
    console.error('[bell] request failed:', err)
    return send(res, 500, { error: 'Something went wrong on the meeting server.' })
  }

  return send(res, 404, { error: 'not found' })
}

const bind = process.env.BELL_BIND || (ON_APPSAIL ? '0.0.0.0' : '127.0.0.1')
server.listen(PORT, bind, () => {
  console.log(`[bell] token service on http://${bind}:${PORT}`)
  console.log(`[bell] handing out tokens for ${PUBLIC_LIVEKIT_URL}`)
  if (EMAIL_DOMAIN) console.log(`[bell] restricted to @${EMAIL_DOMAIN} email addresses`)
  console.log(`[bell] class state: ${store.kind}`)
})
