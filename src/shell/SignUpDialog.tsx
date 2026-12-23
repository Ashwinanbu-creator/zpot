import { useEffect, useState, type FormEvent } from 'react'
import { Logo } from '../components/Logo'
import { ArrowRightIcon } from '../components/Icons'
import { VerificationNeeded, accountError, registerAccount, resetAccountPassword, signIntoAccount } from '../lib/auth'
import type { Profile } from '../types'

type Mode = 'sign-in' | 'sign-up' | 'reset'

export function SignUpDialog({
  emailDomain,
  reason,
  initialMode,
  onSaved,
  onCancel,
}: {
  emailDomain: string
  reason: string
  initialMode: Exclude<Mode, 'reset'>
  onSaved: (account: { id: string; profile: Profile }) => void
  onCancel: () => void
}) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const title = mode === 'sign-up' ? 'Sign up' : mode === 'sign-in' ? 'Sign in' : 'Reset password'

  function changeMode(next: Mode) {
    setMode(next)
    setPassword('')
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
    const address = email.trim().toLowerCase()
    const domain = emailDomain.replace(/^@/, '').toLowerCase()
    setError('')
    setNotice('')
    if (domain && !address.endsWith(`@${domain}`)) {
      setError(`Use your @${domain} address.`)
      return
    }
    if (mode === 'sign-up' && name.trim().length < 2) {
      setError('Enter your full name.')
      return
    }

    const resend = (event.nativeEvent as SubmitEvent).submitter?.id === 'resend-verification'
    setBusy(true)
    try {
      if (mode === 'sign-up') {
        const saved = await registerAccount(name.trim(), address, password)
        changeMode('sign-in')
        setNotice((saved ? '' : 'Your display name could not be saved. ') + 'Check your inbox and spam folder for the verification link, then sign in.')
      } else if (mode === 'reset') {
        await resetAccountPassword(address)
        changeMode('sign-in')
        setNotice('If this email has an account, a password reset link is on its way.')
      } else {
        onSaved(await signIntoAccount(address, password, resend))
      }
    } catch (error) {
      if (error instanceof VerificationNeeded) {
        changeMode('sign-in')
        setNotice(error.message)
      } else if (mode === 'reset' && (error as { code?: string }).code === 'auth/user-not-found') {
        changeMode('sign-in')
        setNotice('If this email has an account, a password reset link is on its way.')
      } else {
        setError(accountError(error))
      }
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
        {mode === 'sign-up' && (
          <div className="s-field">
            <label htmlFor="su-name">Full name</label>
            <input id="su-name" className="s-input" autoComplete="name" autoFocus required maxLength={48} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
        )}
        <div className="s-field">
          <label htmlFor="su-email">Email</label>
          <input id="su-email" className="s-input" type="email" autoComplete="email" autoFocus={mode !== 'sign-up'} required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        {mode !== 'reset' && (
          <div className="s-field">
            <label htmlFor="su-password">Password</label>
            <input id="su-password" className="s-input" type="password" autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'} required minLength={mode === 'sign-up' ? 8 : undefined} value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
        )}
        {error && <div className="s-alert" role="alert">{error}</div>}
        {notice && <p className="s-hint" role="status">{notice}</p>}
        <div className="s-modal-actions">
          <button type="button" className="s-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="s-btn primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'reset' ? 'Send reset link' : title}
          </button>
        </div>
        {mode === 'sign-in' && (
          <button id="resend-verification" type="submit" className="s-btn ghost sm" disabled={busy}>
            Resend verification email
          </button>
        )}
        <div className="s-row">
          <button type="button" className="s-btn ghost sm" onClick={() => changeMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')} disabled={busy}>
            {mode === 'sign-in' ? 'Create an account' : mode === 'sign-up' ? 'Already have an account?' : 'Back to sign in'}
            {mode === 'sign-up' && <ArrowRightIcon className="ico" />}
          </button>
          {mode === 'sign-in' && (
            <button type="button" className="s-btn ghost sm" onClick={() => changeMode('reset')} disabled={busy}>Forgot password?</button>
          )}
        </div>
      </form>
    </div>
  )
}
