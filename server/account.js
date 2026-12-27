/**
 * Zpot accounts on Catalyst Authentication.
 *
 * Catalyst holds the accounts and runs sign-up, sign-in and password reset on
 * its own login page (on the project's web hosting domain). That page can only
 * prove who someone is to Catalyst itself, with a cookie on that domain or a
 * one-hour access token from `catalyst.auth.generateAuthToken()`. The desktop
 * and phone apps run from local files and can hold neither for long, so the
 * server turns a Catalyst proof into a Zpot session:
 *
 *   POST /account/session   Authorization: <catalyst access token>
 *        -> { session, profile }           (the website, same login page)
 *   POST /account/code      Authorization: <catalyst access token>, { challenge }
 *        -> { code }                       (login page opened by an app)
 *   POST /account/exchange  { code, verifier }
 *        -> { session, profile }           (the app that opened the page)
 *   POST /account/signup    { name, email } -> { ok }   (Catalyst emails a set-password link)
 *   POST /account/refresh   { session }     -> { session, profile }
 *   POST /account/name      { session, name } -> { session, profile }
 *
 * The one-time code is bound to a SHA-256 challenge only the requesting app
 * knows the verifier for (PKCE), so a code caught on its way back through a
 * custom URL scheme is useless to whoever caught it. Codes and sessions are
 * signed, not stored, so any AppSail instance can check any of them.
 *
 * Zpot sessions travel in the JSON body (or X-Zpot-Session), never in
 * Authorization, which the Catalyst gateway consumes itself. The apps send
 * text/plain JSON so their requests need no CORS preflight: the gateway answers
 * preflights itself and refuses the desktop app's file:// origin.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const SESSION_TTL_MS = 7 * 24 * 3600_000
const CODE_TTL_MS = 2 * 60_000

const b64 = (buf) => Buffer.from(buf).toString('base64url')

export function createSigner(secret) {
  if (!secret || secret.length < 32) return null
  const mac = (text) => createHmac('sha256', secret).update(text).digest()
  return {
    sign(kind, payload, ttlMs) {
      const body = b64(JSON.stringify({ ...payload, kind, exp: Date.now() + ttlMs }))
      return `${body}.${b64(mac(`${kind}.${body}`))}`
    },
    verify(kind, token) {
      if (typeof token !== 'string' || token.length > 4096) return null
      const [body, sig, extra] = token.split('.')
      if (!body || !sig || extra !== undefined) return null
      const expected = mac(`${kind}.${body}`)
      const given = Buffer.from(sig, 'base64url')
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
      try {
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
        return payload.kind === kind && payload.exp > Date.now() ? payload : null
      } catch {
        return null
      }
    },
  }
}

export function profileOfCatalystUser(user) {
  const email = String(user?.email_id || '').toLowerCase()
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ').trim()
  return { id: String(user?.user_id || ''), email, name: name || email.split('@')[0] }
}

function usable(user) {
  // Catalyst marks accounts that confirmed their email and were not disabled.
  return Boolean(user?.user_id && user.email_id && user.status !== 'DISABLED' &&
    user.status !== 'disabled' && user.is_confirmed !== false)
}

export function createAccountHandler({ send, readBody, allow, catalyst, env = process.env }) {
  const signer = createSigner(env.ZPOT_SESSION_SECRET)
  const adminEmail = env.ZPOT_ADMIN_EMAIL?.trim().toLowerCase() || ''

  const issue = (profile) => ({
    session: signer.sign('session', { sub: profile.id, email: profile.email, name: profile.name }, SESSION_TTL_MS),
    profile: { email: profile.email, name: profile.name, savedAt: Date.now() },
    id: profile.id,
    isAdmin: Boolean(adminEmail) && profile.email === adminEmail,
  })

  async function json(req) {
    // text/plain is what the apps send, to stay a CORS "simple" request.
    if (!/^(application\/json|text\/plain)(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return null
    return readBody(req).catch(() => null)
  }

  /** The Catalyst user the request's Authorization token belongs to, or null. */
  async function catalystUser(req) {
    if (!req.headers.authorization) return null
    try {
      const user = await (await catalyst(req, 'user')).userManagement().getCurrentUser()
      return usable(user) ? user : null
    } catch {
      return null
    }
  }

  /** A Zpot session from X-Zpot-Session, re-checked against Catalyst. */
  async function sessionUser(req, body) {
    const claims = signer.verify('session', body?.session ?? req.headers['x-zpot-session'])
    if (!claims) return null
    const user = await (await catalyst(req, 'admin')).userManagement().getUserDetails(claims.sub)
      .catch(() => null)
    return usable(user) ? user : null
  }

  async function handle(req, res, url) {
    if (!signer) return send(res, 503, { error: 'Sign-in is not configured on this server.' })
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' })
    if (!allow(req, 'account')) return send(res, 429, { error: 'Too many sign-in requests. Try again shortly.' })
    const path = url.pathname
    const body = await json(req)

    if (path === '/account/signup') {
      // Catalyst sign-up takes no password: it emails a link where the person
      // sets one. Answer the same way whether or not the email already has an
      // account, so this cannot be used to find out who uses Zpot.
      const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : ''
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
      if (name.length < 2 || name.length > 80) return send(res, 400, { error: 'Enter your full name.' })
      if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) return send(res, 400, { error: 'Enter a valid email address.' })
      const domain = env.BELL_EMAIL_DOMAIN?.replace(/^@/, '').toLowerCase()
      if (domain && !email.endsWith(`@${domain}`)) return send(res, 400, { error: `Use your @${domain} address.` })
      const [first, ...rest] = name.split(' ')
      try {
        await (await catalyst(req, 'admin')).userManagement().registerUser(
          { platform_type: 'web', ...(env.ZPOT_LOGIN_PAGE ? { redirect_url: env.ZPOT_LOGIN_PAGE } : null) },
          { first_name: first, last_name: rest.join(' '), email_id: email },
        )
      } catch (error) {
        const text = String(error?.message ?? error)
        if (!/already|exist|duplicate/i.test(text)) {
          console.error('[zpot] Sign-up failed:', text.slice(0, 200))
          return send(res, 502, { error: 'Could not create the account. Try again later.' })
        }
      }
      return send(res, 200, { ok: true })
    }

    if (path === '/account/session' || path === '/account/code') {
      const user = await catalystUser(req)
      if (!user) return send(res, 401, { error: 'Sign in to continue.' })
      const profile = profileOfCatalystUser(user)
      if (path === '/account/session') return send(res, 200, issue(profile))
      const challenge = body?.challenge
      if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
        return send(res, 400, { error: 'Open sign-in from the Zpot app.' })
      }
      return send(res, 200, { code: signer.sign('code', { ...profile, challenge }, CODE_TTL_MS) })
    }

    if (path === '/account/exchange') {
      const claims = signer.verify('code', body?.code)
      const verifier = body?.verifier
      if (!claims || typeof verifier !== 'string' || verifier.length < 43 || verifier.length > 128 ||
        b64(createHash('sha256').update(verifier).digest()) !== claims.challenge) {
        return send(res, 401, { error: 'Sign-in expired. Try again.' })
      }
      return send(res, 200, issue({ id: claims.id, email: claims.email, name: claims.name }))
    }

    if (path === '/account/refresh' || path === '/account/name') {
      const user = await sessionUser(req, body)
      if (!user) return send(res, 401, { error: 'Your session expired. Sign in again.' })
      if (path === '/account/refresh') return send(res, 200, issue(profileOfCatalystUser(user)))
      const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : ''
      if (!name || name.length > 80) return send(res, 400, { error: 'Enter a name up to 80 characters.' })
      const [first, ...rest] = name.split(' ')
      const updated = await (await catalyst(req, 'admin')).userManagement().updateUserDetails(user.user_id, {
        email_id: user.email_id, first_name: first, last_name: rest.join(' '),
      })
      return send(res, 200, issue(profileOfCatalystUser({ ...user, ...updated })))
    }

    return send(res, 404, { error: 'not found' })
  }

  return { handle, sessionUser, adminEmail, ready: Boolean(signer) }
}

/**
 * Admin page: list and remove Zpot accounts. Only the account whose email is
 * ZPOT_ADMIN_EMAIL may use it.
 */
export function createAdminHandler({ send, readBody, allow, catalyst, accounts }) {
  return async function handleAdmin(req, res, url) {
    // POST with the session in a plain-text JSON body (no CORS preflight).
    const accessCheck = req.method === 'POST' && url.pathname === '/admin/access'
    const list = req.method === 'POST' && url.pathname === '/admin/users'
    const remove = req.method === 'POST' && url.pathname === '/admin/users/remove'
    if (!(accessCheck || list || remove)) return send(res, 404, { error: 'Page not found.' })
    if (!accounts.ready || !accounts.adminEmail) {
      return accessCheck ? send(res, 200, { allowed: false }) : send(res, 503, { error: 'Admin is not configured.' })
    }
    if (!allow(req, 'admin')) return send(res, 429, { error: 'Too many admin requests. Try again shortly.' })

    const body = /^(application\/json|text\/plain)(?:\s*;|$)/i.test(req.headers['content-type'] || '')
      ? await readBody(req).catch(() => null)
      : null
    try {
      const me = await accounts.sessionUser(req, body)
      if (!me) return send(res, 401, { error: 'Sign in to continue.' })
      const permitted = profileOfCatalystUser(me).email === accounts.adminEmail
      if (accessCheck) return send(res, 200, { allowed: permitted })
      if (!permitted) return send(res, 403, { error: 'Admin access is required.' })
      const users = (await catalyst(req, 'admin')).userManagement()

      if (list) {
        const all = await users.getAllUsers()
        return send(res, 200, {
          users: all.map((user) => {
            const profile = profileOfCatalystUser(user)
            return {
              id: profile.id,
              email: profile.email,
              name: profile.name,
              verified: user.is_confirmed !== false,
              createdAt: user.created_time ?? '',
              isAdmin: profile.email === accounts.adminEmail,
            }
          }),
          nextPage: null,
        })
      }

      const id = body?.id
      if (typeof id !== 'string' || !/^\d{1,32}$/.test(id)) return send(res, 400, { error: 'Select an account to remove.' })
      if (id === String(me.user_id)) return send(res, 403, { error: 'You cannot remove the admin account.' })
      const target = await users.getUserDetails(id).catch(() => null)
      if (!target) return send(res, 404, { error: 'This account no longer exists.' })
      if (profileOfCatalystUser(target).email === accounts.adminEmail) {
        return send(res, 403, { error: 'You cannot remove the admin account.' })
      }
      await users.deleteUser(id)
      return send(res, 200, { ok: true })
    } catch (error) {
      console.error('[zpot] Admin request failed', error?.code || error?.name)
      return send(res, 502, { error: 'Account service unavailable. Try again later.' })
    }
  }
}
