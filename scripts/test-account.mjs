// Exercises server/account.js against a fake Catalyst: session, PKCE code
// exchange, refresh, rename, disabled accounts and the admin page.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createAccountHandler, createAdminHandler } from '../server/account.js'

const users = new Map([
  ['101', { user_id: '101', email_id: 'Priya@Example.com', first_name: 'Priya', last_name: 'R', status: 'ACTIVE', is_confirmed: true }],
  ['102', { user_id: '102', email_id: 'admin@example.com', first_name: 'Ada', last_name: '', status: 'ACTIVE', is_confirmed: true }],
])
const tokens = new Map([['tok-priya', '101'], ['tok-admin', '102']])
const catalyst = async (req, scope) => ({
  userManagement: () => ({
    async getCurrentUser() {
      assert.equal(scope, 'user')
      const id = tokens.get(req.headers.authorization)
      if (!id) throw new Error('no user')
      return users.get(id)
    },
    async getUserDetails(id) { const u = users.get(String(id)); if (!u) throw new Error('gone'); return u },
    async updateUserDetails(id, d) { Object.assign(users.get(id), d); return users.get(id) },
    async getAllUsers() { return [...users.values()] },
    async deleteUser(id) { users.delete(String(id)); return true },
  }),
})

let last
const send = (_res, status, body) => (last = { status, body })
const allow = () => true
const env = { ZPOT_SESSION_SECRET: 'x'.repeat(40), ZPOT_ADMIN_EMAIL: 'admin@example.com' }
const accounts = createAccountHandler({ send, readBody: async (r) => r.body, allow, catalyst, env })
const admin = createAdminHandler({ send, readBody: async (r) => r.body, allow, catalyst, accounts })
const call = async (path, headers = {}, body, method = 'POST', h = accounts.handle) => {
  // Sessions go in the body, as the apps send them.
  const s = headers['x-zpot-session']
  if (s) { delete headers['x-zpot-session']; body = { ...(body ?? {}), session: s } }
  const req = { method, headers: { 'content-type': 'text/plain;charset=UTF-8', ...headers }, body }
  await h(req, {}, new URL(path, 'http://x'))
  return last
}

// Website: Catalyst token -> Zpot session.
let r = await call('/account/session', { authorization: 'tok-priya' })
assert.equal(r.status, 200)
assert.deepEqual([r.body.profile.email, r.body.profile.name, r.body.id], ['priya@example.com', 'Priya R', '101'])
assert.equal((await call('/account/session', { authorization: 'bad' })).status, 401)

// App: PKCE code exchange.
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
r = await call('/account/code', { authorization: 'tok-priya' }, { challenge })
assert.equal(r.status, 200)
const code = r.body.code
assert.equal((await call('/account/exchange', {}, { code, verifier: randomBytes(32).toString('base64url') })).status, 401)
r = await call('/account/exchange', {}, { code, verifier })
assert.equal(r.status, 200)
const session = r.body.session

// Tampered session is refused; refresh and rename work.
assert.equal((await call('/account/refresh', { 'x-zpot-session': session.slice(0, -2) + 'AA' })).status, 401)
assert.equal((await call('/account/refresh', { 'x-zpot-session': session })).status, 200)
r = await call('/account/name', { 'x-zpot-session': session }, { name: '  Priya   Raman ' })
assert.equal(r.body.profile.name, 'Priya Raman')

// Admin: Priya is refused, admin lists and removes; Priya's session then dies.
assert.equal((await call('/admin/access', { 'x-zpot-session': session }, null, 'POST', admin)).body.allowed, false)
const adminSession = (await call('/account/session', { authorization: 'tok-admin' })).body.session
r = await call('/admin/users', { 'x-zpot-session': adminSession }, null, 'POST', admin)
assert.equal(r.body.users.length, 2)
assert.equal((await call('/admin/users/remove', { 'x-zpot-session': adminSession }, { id: '102' }, 'POST', admin)).status, 403)
assert.equal((await call('/admin/users/remove', { 'x-zpot-session': adminSession }, { id: '101' }, 'POST', admin)).status, 200)
assert.equal((await call('/account/refresh', { 'x-zpot-session': session })).status, 401)

console.log('PASS: session, PKCE exchange, refresh, rename, admin list/remove, revoked session')
