import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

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

// One API instance per persistent local disk. Each join inserts a separate row.
export function createStore(ttlMs, path = process.env.BELL_DB_PATH ||
  fileURLToPath(new URL('./data/zpot.sqlite', import.meta.url))) {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('Invalid meeting lifetime')
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS meetings (
      code TEXT PRIMARY KEY, room TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS meeting_expiry ON meetings(expires);
    CREATE TABLE IF NOT EXISTS roster (
      room TEXT REFERENCES meetings(room) ON DELETE CASCADE, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS roster_room ON roster(room);
  `)
  const lookup = db.prepare('SELECT body FROM meetings WHERE code=? AND expires>?')
  const put = db.prepare(`INSERT INTO meetings(code,room,expires,body) VALUES(?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET expires=excluded.expires, body=excluded.body`)
  const remove = db.prepare('DELETE FROM meetings WHERE code=?')
  const list = db.prepare('SELECT body FROM roster WHERE room=? ORDER BY rowid')
  const add = db.prepare('INSERT INTO roster(room,body) VALUES(?,?)')
  const clear = db.prepare('DELETE FROM roster WHERE room=?')
  const expire = db.prepare('DELETE FROM meetings WHERE expires<=?')
  const clean = () => expire.run(Date.now())
  clean()
  const timer = setInterval(clean, 60000)
  timer.unref()
  return {
    kind: 'sqlite',
    async getMeeting(code) { return decodeMeeting(lookup.get(code, Date.now())?.body) },
    async putMeeting(m) {
      expire.run(Date.now())
      put.run(m.code, m.room, m.createdAt + ttlMs, encodeMeeting(m))
    },
    async deleteMeeting(code) { remove.run(code) },
    async getRoster(room) { return list.all(room).map(row => JSON.parse(row.body)) },
    async addToRoster(room, entry) { add.run(room, JSON.stringify(entry)) },
    async deleteRoster(room) { clear.run(room) },
    close() { clearInterval(timer); db.close() },
  }
}
