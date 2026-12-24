import { useState } from 'react'

import {
  VerificationNeeded,
  accountError,
  registerAccount,
  resetAccountPassword,
  signIntoAccount,
} from '../../../src/lib/auth'
import type { Profile } from '../../../src/types'

import { Sheet } from '../ui'
import { IconArrow } from '../icons'
import { CodeInput, cleanCode } from './CodeInput'

type Props = {
  connecting: boolean
  error: string | null
  notice: string | null
  onSignedIn: (account: { id: string; profile: Profile }) => void
  onGuestJoin: (code: string, name: string) => void
}

export function Welcome({ connecting, error, notice, onSignedIn, onGuestJoin }: Props) {
  const [auth, setAuth] = useState<null | 'sign-in' | 'sign-up'>(null)
  const [code, setCode] = useState('')
  const [askName, setAskName] = useState(false)
  const [name, setName] = useState(() => {
    try { return localStorage.getItem('zm.guestName') || '' } catch { return '' }
  })

  return (
    <main className="zm-welcome">
      <div className="zm-welcome-hero">
        <img className="zm-welcome-logo" src="./icon-192.png" alt="" />
        <h1>Zpot</h1>
        <p>Meetings, classes and watch parties — with your tasks, notes and calendar in one place.</p>
      </div>

      {(error || notice) && <div className={error ? 'zm-banner error' : 'zm-banner'}>{error || notice}</div>}

      <section className="zm-card zm-join-card">
        <label htmlFor="guest-code">Have a meeting code?</label>
        <div className="zm-join-row">
          <CodeInput id="guest-code" value={code} onChange={setCode} />
          <button className="zm-btn primary round" disabled={cleanCode(code).length < 6 || connecting}
            onClick={() => setAskName(true)} aria-label="Join">
            {connecting ? <span className="zm-spin" /> : <IconArrow />}
          </button>
        </div>
        <p className="zm-hint">Join as a guest — no account needed.</p>
      </section>

      <div className="zm-welcome-actions">
        <button className="zm-btn primary block" onClick={() => setAuth('sign-up')}>Create an account</button>
        <button className="zm-btn block" onClick={() => setAuth('sign-in')}>Sign in</button>
      </div>

      {askName && (
        <Sheet title="Join as a guest" onClose={() => setAskName(false)}>
          <form className="zm-form" onSubmit={(e) => {
            e.preventDefault()
            const n = name.trim()
            if (!n) return
            try { localStorage.setItem('zm.guestName', n) } catch { /* fine */ }
            setAskName(false)
            onGuestJoin(cleanCode(code), n)
          }}>
            <label className="zm-field">
              <span>Your name</span>
              <input autoFocus required maxLength={48} autoComplete="name" value={name}
                onChange={(e) => setName(e.target.value)} placeholder="How others will see you" />
            </label>
            <button className="zm-btn primary block" disabled={!name.trim()}>Join meeting</button>
          </form>
        </Sheet>
      )}

      {auth && <AuthSheet mode={auth} onMode={setAuth} onClose={() => setAuth(null)} onSignedIn={onSignedIn} />}
    </main>
  )
}

function AuthSheet({ mode, onMode, onClose, onSignedIn }: {
  mode: 'sign-in' | 'sign-up'
  onMode: (m: 'sign-in' | 'sign-up') => void
  onClose: () => void
  onSignedIn: (account: { id: string; profile: Profile }) => void
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [canResend, setCanResend] = useState(false)

  const submit = async (resend = false) => {
    setBusy(true)
    setError('')
    setInfo('')
    try {
      if (mode === 'sign-up') {
        await registerAccount(name.trim(), email.trim(), password)
        setInfo('We sent a verification link to ' + email.trim() + '. Open it, then sign in here.')
        onMode('sign-in')
      } else {
        const account = await signIntoAccount(email.trim(), password, resend)
        onSignedIn(account)
        onClose()
      }
    } catch (e) {
      if (e instanceof VerificationNeeded) {
        setInfo(e.message)
        setCanResend(true)
      } else {
        setError(accountError(e))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet title={mode === 'sign-up' ? 'Create your account' : 'Welcome back'} onClose={onClose}>
      <form className="zm-form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {mode === 'sign-up' && (
          <label className="zm-field">
            <span>Name</span>
            <input required maxLength={48} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="zm-field">
          <span>Email</span>
          <input required type="email" inputMode="email" autoComplete="email" autoCapitalize="off"
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="zm-field">
          <span>Password</span>
          <input required type="password" minLength={6}
            autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'}
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>

        {error && <p className="zm-form-error">{error}</p>}
        {info && <p className="zm-form-info">{info}</p>}

        <button className="zm-btn primary block" disabled={busy}>
          {busy ? <span className="zm-spin" /> : mode === 'sign-up' ? 'Create account' : 'Sign in'}
        </button>

        {mode === 'sign-in' && canResend && (
          <button type="button" className="zm-btn ghost block" disabled={busy} onClick={() => void submit(true)}>
            Resend verification email
          </button>
        )}
        {mode === 'sign-in' && (
          <button type="button" className="zm-link" disabled={busy || !email.trim()} onClick={() => {
            resetAccountPassword(email.trim())
              .then(() => setInfo('Password reset link sent to ' + email.trim() + '.'))
              .catch((e) => setError(accountError(e)))
          }}>Forgot password?</button>
        )}
        <p className="zm-switch">
          {mode === 'sign-up' ? 'Already have an account?' : 'New to Zpot?'}{' '}
          <button type="button" className="zm-link" onClick={() => { setError(''); onMode(mode === 'sign-up' ? 'sign-in' : 'sign-up') }}>
            {mode === 'sign-up' ? 'Sign in' : 'Create one'}
          </button>
        </p>
      </form>
    </Sheet>
  )
}
