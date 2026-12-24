import { useState } from 'react'

import type { Profile } from '../../../src/types'
import { accountError, renameAccount } from '../../../src/lib/auth'
import { historyStore } from '../../../src/lib/settings'
import { themeStore, useStore, type ThemeChoice } from '../../../src/lib/workspaceStore'

import { Avatar, Sheet } from '../ui'

export function MeTab({ profile, onProfile, onSignOut }: {
  profile: Profile
  onProfile: (p: Profile) => void
  onSignOut: () => void
}) {
  const theme = useStore(themeStore)
  const history = useStore(historyStore)
  const [editing, setEditing] = useState(false)
  const [confirmOut, setConfirmOut] = useState(false)

  const week = Date.now() - 7 * 864e5
  const recent = history.filter((h) => h.start >= week)
  const minutes = Math.round(recent.reduce((sum, h) => sum + (h.end - h.start), 0) / 60000)

  return (
    <div className="zm-scroll">
      <header className="zm-top"><h1>Me</h1></header>

      <section className="zm-card zm-profile">
        <Avatar name={profile.name} size={64} />
        <div>
          <strong>{profile.name}</strong>
          <span>{profile.email}</span>
        </div>
        <button className="zm-btn small" onClick={() => setEditing(true)}>Edit</button>
      </section>

      <section className="zm-stats">
        <div className="zm-card"><strong>{recent.length}</strong><span>sessions this week</span></div>
        <div className="zm-card"><strong>{minutes < 60 ? `${minutes}m` : `${(minutes / 60).toFixed(1)}h`}</strong><span>time in calls</span></div>
      </section>

      <section className="zm-section">
        <h2>Appearance</h2>
        <div className="zm-seg wide">
          {(['system', 'light', 'dark'] as ThemeChoice[]).map((t) => (
            <button key={t} className={theme === t ? 'on' : ''} onClick={() => themeStore.set(t)}>
              {t === 'system' ? 'Phone' : t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </section>

      <section className="zm-section">
        <h2>About</h2>
        <ul className="zm-list cards">
          <li className="zm-row"><span className="zm-row-main"><strong>Zpot for Android</strong><span>Version {__BELL_VERSION__} · preview</span></span></li>
          <li className="zm-row"><span className="zm-row-main"><strong>Your data</strong><span>Tasks, notes and calendar are kept on this phone.</span></span></li>
        </ul>
      </section>

      <button className="zm-btn danger block zm-signout" onClick={() => setConfirmOut(true)}>Sign out</button>

      {editing && <EditProfile profile={profile} onClose={() => setEditing(false)} onSaved={(p) => { onProfile(p); setEditing(false) }} />}
      {confirmOut && (
        <Sheet title="Sign out?" onClose={() => setConfirmOut(false)}>
          <div className="zm-form">
            <p className="zm-hint">Your tasks, notes and calendar stay on this phone and come back when you sign in again.</p>
            <button className="zm-btn danger block" onClick={() => { setConfirmOut(false); onSignOut() }}>Sign out</button>
            <button className="zm-btn block" onClick={() => setConfirmOut(false)}>Cancel</button>
          </div>
        </Sheet>
      )}
    </div>
  )
}

function EditProfile({ profile, onClose, onSaved }: { profile: Profile; onClose: () => void; onSaved: (p: Profile) => void }) {
  const [name, setName] = useState(profile.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Sheet title="Your profile" onClose={onClose}>
      <form className="zm-form" onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        renameAccount(name.trim(), profile.email)
          .then(onSaved)
          .catch((err) => setError(accountError(err)))
          .finally(() => setBusy(false))
      }}>
        <label className="zm-field">
          <span>Name</span>
          <input required maxLength={48} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="zm-field">
          <span>Email</span>
          <input value={profile.email} disabled />
        </label>
        {error && <p className="zm-form-error">{error}</p>}
        <button className="zm-btn primary block" disabled={busy || !name.trim()}>Save</button>
      </form>
    </Sheet>
  )
}
