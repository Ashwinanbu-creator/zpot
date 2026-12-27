/**
 * The Catalyst SDK, initialised from a request.
 *
 * On AppSail the SDK authenticates from headers the platform adds to every
 * incoming request (x-zc-projectid, x-zc-project-key, ...); it has no other way
 * in. Admin-scope work (Data Store, user admin) may use the last request that
 * carried those headers, so work that outlives its request still reaches the
 * project. User-scope work must use the request itself: the signed-in user is
 * whoever its Authorization token belongs to.
 */

let sdk = null
let lastCredentials = null

export function hasCatalystCredentials(req) {
  return Boolean(req?.headers?.['x-zc-projectid'] && req?.headers?.['x-zc-project-key'])
}

export async function catalystApp(req, scope = 'admin') {
  sdk ??= (await import('zcatalyst-sdk-node')).default
  if (hasCatalystCredentials(req)) lastCredentials = { headers: { ...req.headers } }
  if (scope === 'user') {
    if (!hasCatalystCredentials(req)) throw new Error('Request has no Catalyst credentials')
    return sdk.initialize(req, { scope: 'user' })
  }
  if (!lastCredentials) throw new Error('No request carrying Catalyst credentials yet')
  return sdk.initialize(lastCredentials, { scope: 'admin' })
}
