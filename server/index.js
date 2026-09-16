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
 *   POST /meetings        { className, name, email, hostKey } -> { code, token, ... }
 *   GET  /meetings/:code                                      -> { code, className }
 *   POST /join            { code, name, email }               -> { token, className, ... }
 *   POST /roster          { room, hostKey }                   -> { participants: [...] }
 *   GET  /health
 *
 * Run:  LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... BELL_HOST_KEY=... node server/index.js
 */

import http from 'node:http'
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk'

const PORT = Number(process.env.PORT || 8787)
const API_KEY = process.env.LIVEKIT_API_KEY || 'devkey'
const API_SECRET = process.env.LIVEKIT_API_SECRET || 'secret-at-least-32-characters-long!!'
const PUBLIC_LIVEKIT_URL = process.env.LIVEKIT_PUBLIC_URL || 'ws://localhost:7880'
const HOST_KEY = process.env.BELL_HOST_KEY || ''
const ALLOWED_ORIGIN = process.env.BELL_ALLOWED_ORIGIN || '*'
/** Optional: refuse anyone whose email is not on this domain, e.g. zohocorp.com */
const EMAIL_DOMAIN = (process.env.BELL_EMAIL_DOMAIN || '').toLowerCase().replace(/^@/, '')
/** How long a join code stays valid. */
const MEETING_TTL_MS = Number(process.env.BELL_MEETING_TTL_HOURS || 12) * 60 * 60 * 1000

/**
 * LiveKit's HTTP API, used to actually tear a room down when the host ends the
 * class. Derived from the public WebSocket URL unless overridden — inside
 * Docker these differ, because the Macs dial the published host while this
 * process talks to the container.
 */
const LIVEKIT_HOST_URL =
  process.env.LIVEKIT_HOST_URL || PUBLIC_LIVEKIT_URL.replace(/^ws/, 'http')

const rooms = new RoomServiceClient(LIVEKIT_HOST_URL, API_KEY, API_SECRET)

if (API_SECRET === 'secret-at-least-32-characters-long!!') {
  console.warn('[bell] WARNING: using the development LiveKit secret. Set LIVEKIT_API_SECRET.')
}
if (!HOST_KEY) {
  console.error('[bell] BELL_HOST_KEY is not set.')
  console.error('[bell] Without it anyone who can reach this service can start a class as host.')
  console.error('[bell] Set it and restart, e.g.  BELL_HOST_KEY=letmein node server/index.js')
  process.exit(1)
}

/* ------------------------------------------------------------------ *
 * State
 *
 * In memory, deliberately. A restart drops live join codes, which is
 * survivable for a meeting app and avoids standing up a database for what is
 * essentially a day's worth of six-character strings. Move it to Redis if you
 * ever run two token services behind a load balancer.
 * ------------------------------------------------------------------ */

/** code -> { code, room, className, createdAt, hostEmail, hostSecret } */
const meetings = new Map()
/** room -> the same meeting object, for roster lookups */
const byRoom = new Map()
/** room -> Map(identity -> { identity, name, email, role, joinedAt }) */
const rosters = new Map()

function prune() {
  const cutoff = Date.now() - MEETING_TTL_MS
  for (const [code, meeting] of meetings) {
    if (meeting.createdAt < cutoff) {
      meetings.delete(code)
      byRoom.delete(meeting.room)
      rosters.delete(meeting.room)
    }
  }
}

// Deliberately excludes I, O, 0 and 1 — these codes get read aloud over a
// meeting and written on whiteboards.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function makeCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = ''
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    if (!meetings.has(code)) return code
  }
  throw new Error('could not allocate a unique meeting code')
}

/** Accepts "4f7-k2m", "4F7 K2M", "4F7K2M" — people retype these from memory. */
function normaliseCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6)
}

/* ------------------------------------------------------------------ *
 * HTTP helpers
 * ------------------------------------------------------------------ */

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'access-control-allow-origin': ALLOWED_ORIGIN,
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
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
  // Looking up a code is the enumeration surface: keep it tight.
  lookup: { perMinute: 20, burst: 10 },
  // Joining is a real action a person does a few times an hour.
  join: { perMinute: 10, burst: 5 },
  // Opening a class is rarer still, and already needs the host key.
  create: { perMinute: 6, burst: 3 },
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const forwarded = req.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim()
    }
  }
  return req.socket.remoteAddress || 'unknown'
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

/** Both identity fields are mandatory — the host has to know who is in the room. */
function readIdentityFields(body) {
  const name = sanitiseName(body.name)
  const email = sanitiseEmail(body.email)
  if (!name) return { error: 'A name is required.' }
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

async function issueToken({ room, name, email, role }) {
  // Unique per connection: two people called "Arun" must not evict each other,
  // which is what LiveKit does on a duplicate identity.
  const identity = `${role}-${randomUUID().slice(0, 12)}`

  const at = new AccessToken(API_KEY, API_SECRET, {
    identity,
    name,
    // Role only. Email is intentionally absent — metadata reaches every client.
    metadata: JSON.stringify({ role }),
    ttl: '6h',
  })

  at.addGrant({
    room,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    // Host only. A joinee token with roomCreate can *revive* a class the host
    // just ended: their connect lands after deleteRoom and LiveKit obligingly
    // makes the room again, leaving people in a class the host believes is shut
    // and can no longer reach.
    roomCreate: role === 'host',
    // Only the host may publish the shared workspace. These must be TrackSource
    // enum members, not the lowercase strings that end up in the JWT — the SDK
    // does that conversion itself and throws on anything else.
    canPublishSources:
      role === 'host'
        ? [
            TrackSource.CAMERA,
            TrackSource.MICROPHONE,
            TrackSource.SCREEN_SHARE,
            TrackSource.SCREEN_SHARE_AUDIO,
          ]
        : [TrackSource.CAMERA, TrackSource.MICROPHONE],
  })

  let roster = rosters.get(room)
  if (!roster) {
    roster = new Map()
    rosters.set(room, roster)
  }
  roster.set(identity, { identity, name, email, role, joinedAt: Date.now() })

  return { token: await at.toJwt(), identity }
}

/* ------------------------------------------------------------------ *
 * Routes
 * ------------------------------------------------------------------ */

async function handleCreateMeeting(body, res) {
  if (HOST_KEY && !secretsMatch(body.hostKey, HOST_KEY)) {
    return send(res, 403, { error: 'That host key was not accepted.' })
  }

  const identity = readIdentityFields(body)
  if (identity.error) return send(res, 400, { error: identity.error })

  const className = sanitiseClassName(body.className) || 'Booking reading class'
  const code = makeCode()
  const room = `bell-${code.toLowerCase()}`

  // Per-meeting, returned only in this response. The shared BELL_HOST_KEY says
  // "you may open a class"; this says "you opened *this* class". Roster reads
  // are gated on the latter, so a participant who knows the shared key — or
  // overhears another class's code — still cannot read anyone's email.
  const hostSecret = randomUUID()

  const meeting = {
    code,
    room,
    className,
    createdAt: Date.now(),
    hostEmail: identity.email,
    hostSecret,
  }
  meetings.set(code, meeting)
  byRoom.set(room, meeting)

  const { token, identity: id } = await issueToken({
    room,
    name: identity.name,
    email: identity.email,
    role: 'host',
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
    hostSecret,
  })
}

async function handleJoin(body, res) {
  const code = normaliseCode(body.code)
  if (code.length !== 6) return send(res, 400, { error: 'Enter the six-character meeting code.' })

  const meeting = meetings.get(code)
  if (!meeting || meeting.closed) {
    return send(res, 404, { error: 'No meeting with that code. Check it with the host.' })
  }

  const identity = readIdentityFields(body)
  if (identity.error) return send(res, 400, { error: identity.error })

  const { token, identity: id } = await issueToken({
    room: meeting.room,
    name: identity.name,
    email: identity.email,
    role: 'joinee',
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
  })
}

function handleLookup(code, res) {
  const meeting = meetings.get(normaliseCode(code))
  if (!meeting || meeting.closed) return send(res, 404, { error: 'No meeting with that code.' })
  // The code is itself the secret, so no auth here — but only the class name
  // comes back, never the roster.
  return send(res, 200, { code: meeting.code, className: meeting.className })
}

function handleRoster(body, res) {
  // The whole point of this endpoint: emails are host-only, and host-of-*this*-
  // class only. Checking the shared key alone would let anyone who has ever
  // hosted read the register of any class whose code they overheard — and room
  // names are derived from codes, which get read aloud.
  const meeting = byRoom.get(String(body.room || ''))
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const secret = String(body.hostSecret || '')
  if (!secret || !secretsMatch(secret, meeting.hostSecret)) {
    return send(res, 403, { error: 'Only the host of this class can see participant details.' })
  }

  const roster = rosters.get(meeting.room)
  return send(res, 200, { participants: roster ? Array.from(roster.values()) : [] })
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
  const meeting = byRoom.get(String(body.room || ''))
  if (!meeting) return send(res, 404, { error: 'No such class.' })

  const secret = String(body.hostSecret || '')
  if (!secret || !secretsMatch(secret, meeting.hostSecret)) {
    return send(res, 403, { error: 'Only the host of this class can end it.' })
  }

  try {
    await rooms.deleteRoom(meeting.room)
  } catch (err) {
    console.error(`[bell] could not delete room ${meeting.room}:`, err)
    // Stop new arrivals, but keep the meeting so the host can retry — a failed
    // delete means the room is probably still live with people in it, and
    // locking the host out of ending it would be the worst outcome. Flagged
    // rather than removed from `meetings`, because prune() walks that map: a
    // removed entry would strand its roster — every name and email in the
    // class — in memory past the TTL if the host never retried.
    meeting.closed = true
    return send(res, 502, {
      error:
        'The code has been switched off so nobody else can join, but the meeting server did not confirm the class shut down. Try End again.',
    })
  }

  meetings.delete(meeting.code)
  byRoom.delete(meeting.room)
  rosters.delete(meeting.room)

  console.log(`[bell] class ${meeting.code} "${meeting.className}" ended by the host`)
  return send(res, 200, { ok: true })
}

/* ------------------------------------------------------------------ *
 * Server
 * ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {})
  prune()

  const url = req.url || '/'

  if (req.method === 'GET' && url.startsWith('/health')) {
    return send(res, 200, { ok: true, livekit: PUBLIC_LIVEKIT_URL, meetings: meetings.size })
  }

  if (req.method === 'GET' && url.startsWith('/meetings/')) {
    if (!allow(req, 'lookup')) return tooMany(res)
    return handleLookup(url.slice('/meetings/'.length).split('?')[0], res)
  }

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
    if (url.startsWith('/join')) {
      if (!allow(req, 'join')) return tooMany(res)
      return await handleJoin(body, res)
    }
    // /roster and /end are already gated on a per-class secret nobody can guess,
    // so they need no separate throttle.
    if (url.startsWith('/roster')) return handleRoster(body, res)
    if (url.startsWith('/end')) return await handleEnd(body, res)
  } catch (err) {
    console.error('[bell] request failed:', err)
    return send(res, 500, { error: 'Something went wrong on the meeting server.' })
  }

  return send(res, 404, { error: 'not found' })
})

server.listen(PORT, () => {
  console.log(`[bell] token service on http://0.0.0.0:${PORT}`)
  console.log(`[bell] handing out tokens for ${PUBLIC_LIVEKIT_URL}`)
  if (EMAIL_DOMAIN) console.log(`[bell] restricted to @${EMAIL_DOMAIN} email addresses`)
})
