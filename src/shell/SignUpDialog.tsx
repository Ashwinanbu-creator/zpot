import { useEffect, useState, type FormEvent } from 'react'
import { Logo } from '../components/Logo'
import { ArrowRightIcon } from '../components/Icons'
import { accountError, registerAccount, signIntoAccount } from '../lib/auth'
import type { Profile } from '../types'

type Mode = 'sign-in' | 'sign-up'

export function SignUpDialog({
  emailDomain,
  reason,
  initialMode,
  onSaved,
  onCancel,
}: {
  emailDomain: string
  reason: string
  initialMode: Mode
  onSaved: (account: { id: string; profile: Profile }) => void
  onCancel: () => void
}) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const title = mode === 'sign-up' ? 'Sign up' : 'Sign in'

  function changeMode(next: Mode) {
    setMode(next)
    setNotice('')
    setError('')
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    setNotice('')
    if (mode === 'sign-up') {
      const address = email.trim().toLowerCase()
      const domain = emailDomain.replace(/^@/, '').toLowerCase()
      if (domain && !address.endsWith(`@${domain}`)) {
        setError(`Use your @${domain} address.`)
        return
      }
      if (name.trim().length < 2) {
        setError('Enter your full name.')
        return
      }
    }
    setBusy(true)
    try {
      if (mode === 'sign-up') {
        await registerAccount(name.trim(), email.trim().toLowerCase())
        changeMode('sign-in')
        setNotice('Check your inbox (and spam folder) for the email from Zpot. Set your password from its link, then sign in.')
      } else {
        onSaved(await signIntoAccount())
      }
    } catch (error) {
      setError(accountError(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="s-modal-back" onMouseDown={() => !busy && onCancel()}>
      <form className="s-modal s-signup" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit} onMouseDown={(event) => event.stopPropagation()}>
        <div className="s-signup-head">
          <Logo />
          <div>
            <h2>{title}</h2>
            {reason && <p className="s-hint">{reason}</p>}
          </div>
        </div>
        {mode === 'sign-up' ? (
          <>
            <div className="s-field">
              <label htmlFor="su-name">Full name</label>
              <input id="su-name" className="s-input" autoComplete="name" autoFocus required maxLength={48} value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="s-field">
              <label htmlFor="su-email">Email</label>
              <input id="su-email" className="s-input" type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
            </div>
            <p className="s-hint">We'll email you a link to set your password.</p>
          </>
        ) : (
          <p className="s-hint">Sign in on the Zpot sign-in page. Forgot your password? Use the link on that page.</p>
        )}
        {error && <div className="s-alert" role="alert">{error}</div>}
        {notice && <p className="s-hint" role="status">{notice}</p>}
        <div className="s-modal-actions">
          <button type="button" className="s-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="s-btn primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'sign-up' ? 'Create account' : 'Continue to sign in'}
          </button>
        </div>
        <div className="s-row">
          <button type="button" className="s-btn ghost sm" onClick={() => changeMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')} disabled={busy}>
            {mode === 'sign-in' ? 'Create an account' : 'Already have an account?'}
            {mode === 'sign-up' && <ArrowRightIcon className="ico" />}
          </button>
        </div>
      </form>
    </div>
  )
}
