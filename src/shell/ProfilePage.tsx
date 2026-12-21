import { useRef, useState } from 'react'
import { LogOutIcon, TrashIcon } from '../components/Icons'
import { avatarStore, imageToAvatar, useAvatar } from '../lib/avatar'
import { STOCK_AVATARS } from '../lib/stockAvatars'
import { GoogleCalendarCard } from '../apps/GoogleCalendarCard'
import { initialsOf } from './ProfileEditor'
import { forgetAccount, MAX_ACCOUNTS, rememberCurrent, switchTo, useAccounts } from '../lib/accounts'
import { useEffect } from 'react'
import type { Profile } from '../types'

/** Its own window on desktop: your name, email, picture, calendars and sign out. */
export function ProfilePage({
  profile,
  onSaved,
  onSignOut,
  onRequireProfile,
}: {
  profile: Profile | null
  onSaved?: (p: Profile) => void
  onSignOut: () => void
  onRequireProfile: (why: string, then: (p: Profile) => void) => void
}) {
  const photo = useAvatar()
  const [name, setName] = useState(profile?.name ?? '')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => setName(profile?.name ?? ''), [profile?.name, profile?.email])

  if (!profile) {
    return (
      <div className="s-page s-profile-page">
        <section className="s-card s-profile-empty">
          <h2>You're not signed up yet</h2>
          <p className="s-hint">Add your name and email to keep a profile, a photo and your calendars.</p>
          <button className="s-btn primary" onClick={() => onRequireProfile('Sign up to create your profile.', () => undefined)}>
            Sign up
          </button>
        </section>
      </div>
    )
  }

  const dirty = name.trim() !== profile.name
  async function saveName() {
    const n = name.trim()
    if (n.length < 2) return setMsg({ ok: false, text: 'Enter your name (at least 2 letters).' })
    setSaving(true)
    try {
      const saved = await window.bell.saveProfile({ name: n, email: profile!.email })
      onSaved?.(saved)
      setMsg({ ok: true, text: 'Name saved.' })
    } catch {
      setMsg({ ok: false, text: 'Could not save. Try again.' })
    } finally {
      setSaving(false)
    }
  }

  async function upload(file: File | undefined) {
    if (!file) return
    try {
      avatarStore.set(await imageToAvatar(file))
      rememberCurrent(profile)
      setMsg({ ok: true, text: 'Photo updated.' })
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'That image could not be read.' })
    }
  }

  return (
    <div className="s-page s-profile-page">
      <section className="s-card s-profile-hero">
        <button className="s-profile-photo" onClick={() => fileRef.current?.click()} title="Upload a photo">
          {photo ? <img src={photo} alt="Your profile picture" /> : <span>{initialsOf(profile.name)}</span>}
          <em>Change</em>
        </button>
        <div className="s-profile-id">
          <h2>{profile.name}</h2>
          <p>{profile.email}</p>
        </div>
      </section>

      <section className="s-card">
        <div className="s-card-head">
          <h2>Profile picture</h2>
          <span className="s-row">
            {photo && (
              <button className="s-btn sm ghost" onClick={() => { avatarStore.set(null); rememberCurrent(profile) }}>
                <TrashIcon className="ico" /> Remove
              </button>
            )}
          </span>
        </div>
        <p className="s-hint" style={{ marginTop: 0 }}>Choose one of these, or press + to use your own photo from any folder.</p>
        <div className="s-stock-grid" role="radiogroup" aria-label="Built-in pictures">
          {STOCK_AVATARS.map((a) => (
            <button
              key={a.id}
              role="radio"
              aria-checked={photo === a.url}
              className={`s-stock${photo === a.url ? ' on' : ''}`}
              onClick={() => {
                avatarStore.set(a.url)
                rememberCurrent(profile)
                setMsg({ ok: true, text: `Picture set to ${a.name.toLowerCase()}.` })
              }}
              title={a.name}
            >
              <img src={a.url} alt={a.name} />
            </button>
          ))}
          <button className="s-stock s-stock-add" onClick={() => fileRef.current?.click()} title="Choose from your computer">
            <span className="s-stock-plus" aria-hidden>
              +
            </span>
            <small>Choose from your computer</small>
          </button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
      </section>

      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>Details</h2>
        </div>
        <div className="s-pref-row">
          <div>
            <strong>Name</strong>
            <small>Shown to others in meetings and classes.</small>
          </div>
          <span className="s-row">
            <input
              className="s-input"
              style={{ width: 220 }}
              value={name}
              maxLength={48}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && dirty && void saveName()}
              aria-label="Name"
            />
            <button className="s-btn sm primary" disabled={!dirty || saving} onClick={() => void saveName()}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </span>
        </div>
        <div className="s-pref-row">
          <div>
            <strong>Email</strong>
            <small>Your sign-in address.</small>
          </div>
          <span className="s-profile-email">{profile.email}</span>
        </div>
        <AccountSwitcher profile={profile} onSaved={onSaved} onMessage={setMsg} />
      </section>

      {msg && <p className={`s-profile-msg${msg.ok ? ' ok' : ''}`} role="status">{msg.text}</p>}

      <GoogleCalendarCard />

      <section className="s-card s-profile-out">
        <div>
          <strong>Sign out</strong>
          <small>Your rooms, notes and tasks stay on this computer.</small>
        </div>
        <button className="s-btn danger" onClick={onSignOut}>
          <LogOutIcon className="ico" /> Sign out
        </button>
      </section>
    </div>
  )
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** Accounts on this computer (up to 3): switch, add, remove. */
function AccountSwitcher({
  profile,
  onSaved,
  onMessage,
}: {
  profile: Profile
  onSaved?: (p: Profile) => void
  onMessage: (m: { ok: boolean; text: string }) => void
}) {
  const accounts = useAccounts()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)

  // Keep this account in the list (its photo is saved when it is changed).
  useEffect(() => rememberCurrent(profile), [profile.email, profile.name])

  const others = accounts.filter((a) => a.email.toLowerCase() !== profile.email.toLowerCase())
  const full = accounts.length >= MAX_ACCOUNTS

  async function go(next: { name: string; email: string }, verb: string) {
    setBusy(true)
    try {
      const saved = await switchTo(profile, next)
      onSaved?.(saved)
      onMessage({ ok: true, text: `${verb} ${saved.name}.` })
      setAdding(false)
      setName('')
      setEmail('')
    } catch (e) {
      onMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not switch account.' })
    } finally {
      setBusy(false)
    }
  }

  function add(e: React.FormEvent) {
    e.preventDefault()
    const n = name.trim()
    const m = email.trim()
    if (n.length < 2) return onMessage({ ok: false, text: 'Enter a name for the new account.' })
    if (!EMAIL.test(m)) return onMessage({ ok: false, text: 'Enter a valid email address.' })
    if (accounts.some((a) => a.email.toLowerCase() === m.toLowerCase())) return onMessage({ ok: false, text: 'That account is already here.' })
    void go({ name: n, email: m }, 'Signed in as')
  }

  return (
    <div className="s-acc">
      {others.map((a) => (
        <div key={a.email} className="s-acc-row">
          <span className="s-acc-pic">{a.avatar ? <img src={a.avatar} alt="" /> : initialsOf(a.name)}</span>
          <div className="s-acc-text">
            <strong>{a.name}</strong>
            <small>{a.email}</small>
          </div>
          <button className="s-btn sm primary" disabled={busy} onClick={() => void go(a, 'Switched to')}>
            Switch
          </button>
          <button className="s-btn sm ghost" disabled={busy} onClick={() => forgetAccount(a.email)} aria-label={`Remove ${a.email}`}>
            Remove
          </button>
        </div>
      ))}

      {adding ? (
        <form className="s-acc-add-form" onSubmit={add}>
          <input className="s-input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={48} autoFocus aria-label="Name" />
          <input className="s-input" type="email" placeholder="you@gmail.com or you@zohocorp.com" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} aria-label="Email" />
          <button type="button" className="s-btn sm" onClick={() => setAdding(false)}>
            Cancel
          </button>
          <button type="submit" className="s-btn sm primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      ) : (
        <button className="s-acc-add" disabled={full} onClick={() => setAdding(true)}>
          <span className="s-acc-plus" aria-hidden>
            +
          </span>
          <span>
            <strong>Add another account</strong>
            <small>{full ? `You have the maximum of ${MAX_ACCOUNTS} accounts. Remove one to add another.` : `Up to ${MAX_ACCOUNTS} accounts; switch any time.`}</small>
          </span>
        </button>
      )}
    </div>
  )
}
