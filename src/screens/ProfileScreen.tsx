import { useEffect, useState } from 'react'
import { Logo } from '../components/Logo'
import { isBrowser } from '../lib/platform'
import type { Profile } from '../types'

type Props = {
  /** Set when editing an existing profile rather than creating the first one. */
  existing: Profile | null
  emailDomain: string
  onSaved: (profile: Profile) => void
  onCancel?: () => void
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/**
 * First-run identity. Both fields are required and there is no way past this
 * screen without them: the host has to be able to tell who is in the room, and
 * a meeting full of "Guest 1" defeats the point.
 */
export function ProfileScreen({ existing, emailDomain, onSaved, onCancel }: Props) {
  const [name, setName] = useState(existing?.name ?? '')
  const [email, setEmail] = useState(existing?.email ?? '')
  const [touched, setTouched] = useState({ name: false, email: false })
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    // Ask for the camera and mic here, while there is nothing on screen to
    // obscure — rather than during the host's first meeting.
    window.bell.requestMediaAccess().catch(() => undefined)
  }, [])

  const trimmedName = name.trim()
  const trimmedEmail = email.trim().toLowerCase()

  const nameError = trimmedName.length < 2 ? 'Enter your full name.' : null
  const emailError = !EMAIL_RE.test(trimmedEmail)
    ? 'Enter a valid email address.'
    : emailDomain && !trimmedEmail.endsWith(`@${emailDomain.replace(/^@/, '')}`)
      ? `Use your @${emailDomain.replace(/^@/, '')} address.`
      : null

  const valid = !nameError && !emailError

  async function save() {
    if (saving) return
    setSubmitted(true)
    if (!valid) return
    setSaving(true)
    try {
      const saved = await window.bell.saveProfile({ name: trimmedName, email: trimmedEmail })
      onSaved(saved)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="lobby">
      <div className="lobby-card">
        <div className="wordmark">
          <Logo className="wordmark-icon" />
          <div>
            <h1>Zpot</h1>
            <p>{existing ? 'Update your details.' : 'Tell us who you are, once.'}</p>
          </div>
        </div>

        <div className="field">
          <label htmlFor="pname">Full name</label>
          <input
            id="pname"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, name: true }))}
            placeholder="e.g. Anbarasan V"
            autoComplete="name"
            autoFocus
          />
          {(touched.name || submitted) && nameError && <p className="field-error">{nameError}</p>}
        </div>

        <div className="field">
          <label htmlFor="pemail">Work email</label>
          <input
            id="pemail"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, email: true }))}
            onKeyDown={(e) => e.key === 'Enter' && save()}
            placeholder={emailDomain ? `you@${emailDomain.replace(/^@/, '')}` : 'you@zohocorp.com'}
            autoComplete="email"
            spellCheck={false}
          />
          {(touched.email || submitted) && emailError && <p className="field-error">{emailError}</p>}
        </div>

        <div className="role-row">
          <button className="role-btn primary wide" disabled={saving} onClick={save}>
            <strong>{saving ? 'Saving…' : existing ? 'Save changes' : 'Continue'}</strong>
            <span>Your name and email are shown to the host of any meeting you join</span>
          </button>
          {onCancel && (
            <button className="role-btn" onClick={onCancel}>
              <strong>Cancel</strong>
              <span>Keep the details you already have</span>
            </button>
          )}
        </div>

        <p className="lobby-note">
          {isBrowser ? 'Saved in this browser until you sign out, and sent to the BELL meeting server.' : "Stored on this Mac and sent only to your organisation's Zpot server."}
          {' '}Other participants see your name; only the host sees your email.
        </p>
      </div>
    </section>
  )
}
