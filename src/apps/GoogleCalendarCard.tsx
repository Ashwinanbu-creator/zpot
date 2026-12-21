import { useState } from 'react'
import { GoogleCalIcon, RefreshIcon } from '../components/Icons'
import {
  connectGoogle,
  disconnectGoogle,
  reconnectGoogle,
  googleSettings,
  isDesktopGoogle,
  syncGoogle,
  useGoogleSettings,
} from '../lib/googleCalendar'
import { relativeTime } from './NotesPage'

/** Settings card: set up, connect and control Google Calendar sync. */
export function GoogleCalendarCard() {
  const g = useGoogleSettings()
  const [busy, setBusy] = useState<'' | 'connect' | 'sync'>('')
  const [err, setErr] = useState('')
  const desktop = isDesktopGoogle()
  const set = (p: Partial<typeof g>) => googleSettings.set((x) => ({ ...x, ...p }))

  const run = async (kind: 'connect' | 'sync', fn: () => Promise<void>) => {
    setBusy(kind)
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="s-card" id="google-calendar">
      <div className="s-card-head">
        <h2>
          <GoogleCalIcon className="ico" /> Google Calendar
        </h2>
        {g.accounts.length > 0 && (g.accounts.every((a) => a.status === 'ok') ? <span className="s-badge green">Connected</span> : <span className="s-badge amber">Needs reconnect</span>)}
      </div>

      {g.accounts.length > 0 ? (
        <div className="a-g-body">
          <p className="s-hint" style={{ margin: 0 }}>
            Syncs automatically every time Zpot opens and every 5 minutes. Nothing to set up again.
          </p>
          <ul className="a-g-accounts">
            {g.accounts.map((a, i) => (
              <li key={a.email || i} className={`a-g-acc ${a.status}`}>
                <span className="a-g-dot" aria-hidden />
                <div className="a-g-acc-text">
                  <strong>
                    {a.email || 'Google account'}
                    {i === 0 && g.accounts.length > 1 && <em className="a-g-main">Main</em>}
                  </strong>
                  <small>
                    {a.status === 'ok'
                      ? `Connected${a.lastSync ? ` · synced ${relativeTime(a.lastSync)}` : ' · syncing…'}`
                      : 'Disconnected · Google needs you to sign in again'}
                  </small>
                </div>
                {a.status !== 'ok' && (
                  <button className="s-btn sm primary" disabled={!!busy} onClick={() => void run('connect', () => reconnectGoogle(a.email))}>
                    {busy === 'connect' ? 'Connecting…' : 'Reconnect'}
                  </button>
                )}
                <button className="s-btn sm ghost danger" disabled={!!busy} onClick={() => void run('sync', () => disconnectGoogle(a.email))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <label className="a-g-check">
            <input type="checkbox" checked={g.push} onChange={(e) => set({ push: e.target.checked })} />
            <span>Add events I schedule in Zpot to {g.accounts.length > 1 ? 'my main' : 'my'} Google Calendar (with the room code)</span>
          </label>
          <div className="s-row">
            <button className="s-btn" disabled={!!busy} onClick={() => void run('sync', syncGoogle)}>
              <RefreshIcon className="ico" /> {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </button>
            <button className="s-btn" disabled={!!busy} onClick={() => void run('connect', () => connectGoogle())}>
              + Add another account
            </button>
          </div>
        </div>
      ) : (
        <div className="a-g-body">
          <p className="s-hint" style={{ margin: 0 }}>
            See your Google events next to your Zpot meetings, and put Zpot meetings on your Google Calendar automatically.
          </p>
          <label className="s-field">
            <span>Google OAuth client ID</span>
            <input
              className="s-input"
              value={g.clientId}
              onChange={(e) => set({ clientId: e.target.value })}
              placeholder="1234567890-abc….apps.googleusercontent.com"
              spellCheck={false}
            />
          </label>
          {desktop && (
            <label className="s-field">
              <span>Client secret (Desktop app clients have one)</span>
              <input
                className="s-input"
                type="password"
                value={g.clientSecret}
                onChange={(e) => set({ clientSecret: e.target.value })}
                placeholder="GOCSPX-…"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
          )}
          <details className="a-g-help">
            <summary>How do I get a client ID?</summary>
            <ol>
              <li>Open Google Cloud Console → APIs &amp; Services, and enable the <b>Google Calendar API</b>.</li>
              <li>OAuth consent screen: add the scope <code>…/auth/calendar.events</code> and add yourself as a test user.</li>
              {desktop ? (
                <li>
                  Credentials → Create credentials → OAuth client ID → <b>Desktop app</b>. Copy the client ID and secret here.
                </li>
              ) : (
                <li>
                  Credentials → Create credentials → OAuth client ID → <b>Web application</b>, and add{' '}
                  <code>{window.location.origin}</code> under Authorised JavaScript origins.
                </li>
              )}
            </ol>
          </details>
          <div className="s-row">
            <button className="s-btn primary" disabled={!!busy || !g.clientId.trim()} onClick={() => void run('connect', () => connectGoogle())}>
              <GoogleCalIcon className="ico" /> {busy === 'connect' ? (desktop ? 'Finish in your browser…' : 'Connecting…') : 'Connect Google Calendar'}
            </button>
          </div>
        </div>
      )}
      {(err || (g.error && !g.accounts.length)) && <div className="s-alert" style={{ marginTop: 12 }}>{err || g.error}</div>}
    </section>
  )
}
