import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../server/store.js'

const dir = mkdtempSync(join(tmpdir(), 'zpot-test-'))
const open = () => createStore(60000, join(dir, 'meeting.sqlite'))
let db = open()
try {
  const meeting = { code: 'ABC234', room: 'bell-abc234', createdAt: Date.now(),
    mode: 'watch', admins: new Map([['alice', 'example']]), removed: new Set(['guest']) }
  await db.putMeeting(meeting)
  await Promise.all(Array.from({ length: 50 }, (_, id) => db.addToRoster(meeting.room, { id })))
  db.close()
  db = open()
  const saved = await db.getMeeting(meeting.code)
  assert.equal(saved.adminSecrets.get('example'), 'alice')
  assert.ok(saved.removed.has('guest'))
  assert.equal(saved.mode, 'watch')
  assert.equal((await db.getRoster(meeting.room)).length, 50)
  await db.deleteMeeting(meeting.code)
  assert.deepEqual(await db.getRoster(meeting.room), [])
  await db.putMeeting({ ...meeting, createdAt: Date.now() - 61000 })
  assert.equal(await db.getMeeting(meeting.code), null)
  console.log('PASS: reopen, roles, roster, deletion and expiry')
} finally {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}
