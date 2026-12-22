import { cert, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'

const PROJECT_ID = 'zpot-c6cfb'
const INVALID_TOKEN_CODES = new Set([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/invalid-id-token',
  'auth/user-disabled',
  'auth/user-not-found',
])

function configuredAuth(env) {
  const secret = env.ZPOT_FIREBASE_ADMIN_CREDENTIALS
  if (!secret) return null
  try {
    const credentials = JSON.parse(secret)
    if (credentials.project_id !== PROJECT_ID) throw new Error('Wrong Firebase project')
    return getAuth(initializeApp({ projectId: PROJECT_ID, credential: cert(credentials) }, 'zpot-admin'))
  } catch {
    // Credential contents must never appear in logs or responses.
    console.error('[zpot] Firebase admin credentials could not be loaded')
    return null
  }
}

export function createAdminHandler({ send, readBody, allow, env = process.env, auth = configuredAuth(env) }) {
  const adminEmail = env.ZPOT_ADMIN_EMAIL?.trim().toLowerCase()
  return async function handleAdmin(req, res, url) {
    const accessCheck = req.method === 'GET' && url.pathname === '/admin/access'
    const list = req.method === 'GET' && url.pathname === '/admin/users'
    const remove = req.method === 'POST' && url.pathname === '/admin/users/remove'
    if (!(accessCheck || list || remove)) return send(res, 404, { error: 'Page not found.' })
    if (!auth || !adminEmail) {
      return accessCheck
        ? send(res, 200, { allowed: false })
        : send(res, 503, { error: 'Admin is not configured.' })
    }
    if (!allow(req, 'admin')) return send(res, 429, { error: 'Too many admin requests. Try again shortly.' })
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]
    if (!token || token.length > 8192) return send(res, 401, { error: 'Sign in to continue.' })

    try {
      const identity = await auth.verifyIdToken(token, true)
      const permitted = identity.email_verified === true && identity.email?.toLowerCase() === adminEmail
      if (accessCheck) return send(res, 200, { allowed: permitted })
      if (!permitted) return send(res, 403, { error: 'Admin access is required.' })

      if (list) {
        const page = url.searchParams.get('page') || undefined
        if (page && page.length > 2048) return send(res, 400, { error: 'Invalid page.' })
        const result = await auth.listUsers(100, page)
        return send(res, 200, {
          users: result.users.map((user) => ({
            id: user.uid,
            email: user.email ?? '',
            name: user.displayName ?? '',
            verified: user.emailVerified,
            createdAt: user.metadata.creationTime,
            isAdmin: user.uid === identity.uid || user.email?.toLowerCase() === adminEmail,
          })),
          nextPage: result.pageToken ?? null,
        })
      }

      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        return send(res, 415, { error: 'Send account details as JSON.' })
      }
      const body = await readBody(req).catch(() => null)
      const id = body?.id
      if (typeof id !== 'string' || id.length < 1 || id.length > 128) {
        return send(res, 400, { error: 'Select an account to remove.' })
      }
      if (id === identity.uid) return send(res, 403, { error: 'You cannot remove the admin account.' })
      const target = await auth.getUser(id).catch((error) => {
        if (error.code === 'auth/user-not-found') return null
        throw error
      })
      if (!target) return send(res, 404, { error: 'This account no longer exists.' })
      if (target.email?.toLowerCase() === adminEmail) {
        return send(res, 403, { error: 'You cannot remove the admin account.' })
      }
      await auth.deleteUser(target.uid)
      return send(res, 200, { ok: true })
    } catch (error) {
      if (INVALID_TOKEN_CODES.has(error.code)) return send(res, 401, { error: 'Your session expired. Sign in again.' })
      if (error.code === 'auth/invalid-page-token') return send(res, 400, { error: 'Refresh the user list and try again.' })
      console.error('[zpot] Admin request failed', error.code || error.name)
      return send(res, 502, { error: 'Account service unavailable. Try again later.' })
    }
  }
}
