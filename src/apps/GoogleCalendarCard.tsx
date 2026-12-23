import { useEffect, useState } from 'react'
import { GoogleCalIcon, RefreshIcon } from '../components/Icons'
import {
  connectGoogle,
  disconnectGoogle,
  googleBuiltIn,
  googleSettings,
  isDesktopGoogle,
  preloadGoogle,
  reconnectGoogle,
  syncGoogle,
  useGoogleSettings,
} from '../lib/googleCalendar'
import { relativeTime } from './NotesPage'

/** Settings card: one click to connect Google Calendar, then sync and disconnect. */
export function GoogleCalendarCard() {
  const g = useGoogleSettings()
  const [busy, setBusy] = useState<'' | 'connect' | 'sync'>('')
  const [err, setErr] = useState('')
  // null while we ask whether this build carries its own Google client.
  const [builtIn, setBuiltIn] = useState<boolean | null>(null)
  const desktop = isDesktopGoogle()
  const set = (p: Partial<typeof g>) => googleSettings.set((x) => ({ ...x, ...p }))
  const custom = g.clientId.trim()
  const canConnect = !!builtIn || !!custom

  useEffect(() => {
    preloadGoogle()
    let live = true
    void googleBuiltIn().then((v) => live && setBuiltIn(v))
    return () => {
      live = false
    }
  }, [])

  const run = async (kind: 'connect' | 'sync', fn: () => Promise<void>) => {
    setBusy(kind)
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr(friendly((e as Error).message))
    } finally {
      setBusy('')
    }
  }

  const advanced = (
    <details className="a-g-help" open={!!custom || undefined}>
      <summary>Advanced: use your own Google OAuth client</summary>
      <p className="s-hint">Not needed normally. Leave empty to use Zpot&apos;s built-in sign-in.</p>
      <label className="s-field">
        <span>Client ID ({desktop ? 'Desktop app' : 'Web application'} client)</span>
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
          <span>Client secret</span>
          <input
            className="s-input"
            type="password"
            value={g.clientSecret}
            onChange={(e) => set({ clientSecret: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
      )}
    </details>
  )

  return (
    <section className="s-card" id="google-calendar">
      <div className="s-card-head">
        <h2>
          <GoogleCalIcon className="ico" /> Google Calendar
        </h2>
        {g.accounts.length > 0 &&
          (g.accounts.every((a) => a.status === 'ok') ? <span className="s-badge green">Connected</span> : <span className="s-badge amber">Needs reconnect</span>)}
      </div>

      {g.accounts.length > 0 ? (
        <div className="a-g-body">
          <p className="s-hint" style={{ margin: 0 }}>
            Syncs when Zpot opens and every 5 minutes.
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
                      : desktop
                        ? 'Google needs you to sign in again'
                        : 'Session ended · click Reconnect'}
                  </small>
                </div>
                {a.status !== 'ok' && (
                  <button className="s-btn sm primary" disabled={!!busy} onClick={() => void run('connect', () => reconnectGoogle(a.email))}>
                    {busy === 'connect' ? 'Connecting…' : 'Reconnect'}
                  </button>
                )}
                <button className="s-btn sm ghost danger" disabled={!!busy} onClick={() => void run('sync', () => disconnectGoogle(a.email))}>
                  Disconnect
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
            <button className="s-btn" disabled={!!busy || !canConnect} onClick={() => void run('connect', () => connectGoogle())}>
              + Add another account
            </button>
          </div>
        </div>
      ) : (
        <div className="a-g-body">
          <p className="s-hint" style={{ margin: 0 }}>
            See your Google events next to your Zpot meetings, and put Zpot meetings on your Google Calendar automatically.
          </p>
          <div className="s-row">
            <button className="s-btn primary" disabled={!!busy || !canConnect} onClick={() => void run('connect', () => connectGoogle())}>
              <GoogleCalIcon className="ico" /> {busy === 'connect' ? (desktop ? 'Finish in your browser…' : 'Connecting…') : 'Connect Google Calendar'}
            </button>
          </div>
          {builtIn === false && !custom && (
            <p className="s-hint" style={{ margin: 0 }}>
              Google sign-in is not set up in this build of Zpot yet. The app owner adds it once (see GOOGLE_CALENDAR.md).
            </p>
          )}
          {advanced}
        </div>
      )}
      {(err || (g.error && !g.accounts.length)) && (
        <div className="s-alert" style={{ marginTop: 12 }}>
          {err || g.error}
        </div>
      )}
    </section>
  )
}

/** Google's raw errors, in words a user can act on. */
function friendly(msg: string): string {
  if (/popup_failed|failed to open popup|blocked/i.test(msg)) return 'Your browser blocked the Google window. Allow pop-ups for this site and try again.'
  if (/popup_closed|closed/i.test(msg)) return 'The Google window was closed before you clicked Allow.'
  if (/access_denied/i.test(msg)) return 'Google access was not allowed. If this app is in testing, the owner must add your Google account as a test user.'
  if (/idpiframe|origin/i.test(msg)) return `Google refused this site (${window.location.origin}). The owner must add it to the OAuth client's authorized JavaScript origins.`
  return msg
}
