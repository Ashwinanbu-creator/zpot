import { useEffect, useState } from 'react'
import { accountToken } from '../lib/auth'

type Account = {
  id: string
  email: string
  name: string
  verified: boolean
  createdAt: string
  isAdmin: boolean
}

export async function adminRequest<T>(endpoint: string, path: string, options: { body?: string; signal?: AbortSignal } = {}): Promise<T> {
  // POST with the session in a plain-text JSON body: a "simple" request, so no
  // CORS preflight for the Catalyst gateway to refuse.
  const extra = options.body ? JSON.parse(options.body) : {}
  const response = await fetch(`${endpoint.replace(/\/$/, '')}/admin/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ ...extra, session: await accountToken() }),
    signal: options.signal,
    cache: 'no-store',
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new Error(payload?.error || 'Could not reach account management.')
  return payload as T
}

type Result = { users: Account[]; nextPage: string | null }

export function AdminPage({ endpoint }: { endpoint: string }) {
  const [users, setUsers] = useState<Account[]>([])
  const [nextPage, setNextPage] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    adminRequest<Result>(endpoint, 'users', { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      setUsers(result.users)
      setNextPage(result.nextPage)
    }).catch((error) => {
      if (!controller.signal.aborted) setError(error.message)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [endpoint])

  async function loadPage(page?: string) {
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const result = await adminRequest<Result>(endpoint, page ? `users?${new URLSearchParams({ page })}` : 'users')
      setUsers((current) => page ? [...new Map([...current, ...result.users].map((user) => [user.id, user])).values()] : result.users)
      setNextPage(result.nextPage)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setLoading(false)
    }
  }

  async function remove(user: Account) {
    if (user.isAdmin || removing || loading) return
    if (!window.confirm(`Remove ${user.email || user.name || 'this account'}? Their existing login will stop working. They can sign up again as a new account.`)) return
    setRemoving(user.id)
    setError('')
    setNotice('')
    try {
      await adminRequest(endpoint, 'users/remove', { body: JSON.stringify({ id: user.id }) })
      setUsers((current) => current.filter((entry) => entry.id !== user.id))
      setNotice('Account removed.')
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setRemoving(null)
    }
  }

  const needle = query.trim().toLowerCase()
  const shown = users.filter((user) => !needle || `${user.name} ${user.email}`.toLowerCase().includes(needle))
  return (
    <div className="s-page s-admin-page">
      <div className="s-head">
        <div>
          <h1>Admin</h1>
          {(!loading || users.length > 0) && !error && (
            <p>{nextPage ? `${users.length} accounts loaded` : `${users.length} registered accounts`}</p>
          )}
        </div>
        <button className="s-btn" onClick={() => void loadPage()} disabled={loading || !!removing}>Refresh</button>
      </div>
      <input className="s-input" type="search" placeholder="Filter loaded accounts by name or email" aria-label="Filter loaded accounts" value={query} onChange={(event) => setQuery(event.target.value)} />
      {error && <div className="s-alert" role="alert">{error}</div>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p className="s-hint" role="status">Loading accounts…</p>}
      {shown.length > 0 && (
        <section className="s-card s-prefs" aria-label="Registered accounts">
          {shown.map((user) => (
            <div className="s-pref-row" key={user.id}>
              <div>
                <strong>{user.name || user.email || 'Unnamed account'}</strong>
                {user.name && <small>{user.email || 'No email'}</small>}
                <small>{user.isAdmin ? 'Administrator' : user.verified ? 'Email verified' : 'Email pending verification'}</small>
              </div>
              {!user.isAdmin && (
                <button className="s-btn danger sm" aria-label={`Remove ${user.email || user.name || 'account'}`} onClick={() => void remove(user)} disabled={loading || !!removing}>
                  {removing === user.id ? 'Removing…' : 'Remove'}
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      {!loading && !error && !shown.length && <p className="s-hint">No accounts to show.</p>}
      {nextPage && <button className="s-btn" disabled={loading || !!removing} onClick={() => void loadPage(nextPage)}>Load more accounts</button>}
    </div>
  )
}
