import { useEffect, useState } from 'react'
import { Logo } from '../components/Logo'
import type { Profile } from '../types'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/**
 * Zpot 3 sign-up.
 *
 * Nobody has to sign up to look around: the dashboard, calendar, tasks and
 * notes are all open on first launch. The moment someone starts or joins a
 * session, though, the meeting server needs a name to show and an email for
 * the host's register, so this asks — once — and then carries on with what
 * they were doing.
 */
export function SignUpDialog({
  emailDomain,
  reason,
  onSaved,
  onCancel,
}: {
  emailDomain: string
  reason: string
  onSaved: (profile: Profile) => void
  onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState('')

  const domain = emailDomain.replace(/^@/, '')
  const trimmedName = name.trim()
  const trimmedEmail = email.trim().toLowerCase()
  const nameError = trimmedName.length < 2 ? 'Enter your full name.' : null
  const emailError = !EMAIL_RE.test(trimmedEmail)
    ? 'Enter a valid email address.'
    : domain && !trimmedEmail.endsWith(`@${domain}`)
      ? `Use your @${domain} address.`
      : null

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  async function save() {
    if (saving) return
    setSubmitted(true)
    if (nameError || emailError) return
    setSaving(true)
    setFailed('')
    try {
      const saved = await window.bell.saveProfile({ name: trimmedName, email: trimmedEmail })
      // Asked here rather than at launch: the camera and microphone matter
      // only once somebody is about to be in a meeting.
      window.bell.requestMediaAccess().catch(() => undefined)
      onSaved(saved)
    } catch {
      setFailed('Your details could not be saved. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="s-modal-back" onMouseDown={onCancel}>
      <div className="s-modal s-signup" role="dialog" aria-label="Sign up" onMouseDown={(e) => e.stopPropagation()}>
        <div className="s-signup-head">
          <Logo />
          <div>
            <h2>Sign up to continue</h2>
            <p className="s-hint">{reason}</p>
          </div>
        </div>
        <div className="s-field">
          <label htmlFor="su-name">Full name</label>
          <input
            id="su-name"
            className="s-input"
            value={name}
            autoFocus
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            placeholder="e.g. Priya Kumar"
          />
          {submitted && nameError && <p className="s-hint err">{nameError}</p>}
        </div>
        <div className="s-field">
          <label htmlFor="su-email">Email</label>
          <input
            id="su-email"
            className="s-input"
            type="email"
            value={email}
            autoComplete="email"
            spellCheck={false}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            placeholder={domain ? `you@${domain}` : 'you@company.com'}
          />
          {submitted && emailError && <p className="s-hint err">{emailError}</p>}
        </div>
        {failed && <div className="s-alert">{failed}</div>}
        <p className="s-hint">
          Other people in a meeting see your name. Only the host sees your email. Saved on this device until you sign
          out.
        </p>
        <div className="s-modal-actions">
          <button className="s-btn" onClick={onCancel}>
            Not now
          </button>
          <button className="s-btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Sign up and continue'}
          </button>
        </div>
      </div>
    </div>
  )
}
