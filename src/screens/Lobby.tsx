import { useEffect, useRef, useState } from 'react'
import { Logo } from '../components/Logo'
import { lookupMeeting } from '../lib/api'
import { isBrowser } from '../lib/platform'
import type { BellConfig, JoinIntent, Profile } from '../types'

type Props = {
  config: BellConfig | null
  profile: Profile
  connecting: boolean
  error: string | null
  /** Neutral news, e.g. "The host ended the class." — not a failure. */
  notice?: string | null
  onJoin: (intent: JoinIntent) => void
  onSignOut: () => void
}

const REMEMBER_KEY = 'bell.lobby'

function normalise(raw: string) {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6)
}

export function Lobby({
  config,
  profile,
  connecting,
  error,
  notice,
  onJoin,
  onSignOut,
}: Props) {
  const [mode, setMode] = useState<'join' | 'host'>('join')
  const [className, setClassName] = useState('')
  const [code, setCode] = useState(() => isBrowser ? normalise(new URLSearchParams(window.location.search).get('code') || '') : '')
  const [hostCode, setHostCode] = useState('')
  const [hostKey, setHostKey] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  // The default is applied once, not whenever the field happens to be empty —
  // otherwise selecting the prefilled name and deleting it just refills it and
  // the host can never type their own.
  const seededRef = useRef(false)
  useEffect(() => {
    if (seededRef.current || !config) return
    seededRef.current = true
    try {
      const saved = JSON.parse(localStorage.getItem(REMEMBER_KEY) ?? '{}')
      setClassName(
        typeof saved.className === 'string' && saved.className
          ? saved.className
          : config.defaultClassName,
      )
    } catch {
      setClassName(config.defaultClassName)
    }
  }, [config])

  // Look the code up as it is typed, so a mistyped digit is caught here rather
  // than after someone has already joined the wrong class.
  const lookupRef = useRef<AbortController | null>(null)
  useEffect(() => {
    lookupRef.current?.abort()
    setPreview(null)
    // Reset here too: backspacing during the debounce used to leave the hint
    // stuck on "Checking…" for the rest of the session.
    setChecking(false)
    if (mode !== 'join' || code.length !== 6 || !config) return

    const controller = new AbortController()
    lookupRef.current = controller
    setChecking(true)
    const timer = window.setTimeout(async () => {
      const found = await lookupMeeting(config.tokenEndpoint, code, controller.signal)
      if (!controller.signal.aborted) {
        setPreview(found ? found.className : null)
        setChecking(false)
      }
    }, 250)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [code, mode, config])

  // Both guard on `connecting`: these are also wired to Enter, which auto-
  // repeats while held, and each call opens a class or a connection.
  function startHosting() {
    if (connecting || hostCode.length !== 6 || (isBrowser && !hostKey)) return
    const name = className.trim() || config?.defaultClassName || 'Booking reading class'
    localStorage.setItem(REMEMBER_KEY, JSON.stringify({ className: name }))
    onJoin({ kind: 'host', className: name, code: hostCode, ...(isBrowser ? { hostKey } : {}) })
  }

  function joinByCode() {
    if (connecting || code.length !== 6) return
    onJoin({ kind: 'joinee', code })
  }

  return (
    <section className="lobby">
      <div className="lobby-card">
        <div className="wordmark">
          <Logo className="wordmark-icon" />
          <div>
            <h1>ZS Bell</h1>
            <p>The bell rang — join now!</p>
          </div>
        </div>

        <div className="whoami">
          <div>
            <strong>{profile.name}</strong>
            <span>{profile.email}</span>
          </div>
          <button className="link" onClick={onSignOut}>
            Sign out
          </button>
        </div>

        <div className="segmented">
          <button className={mode === 'join' ? 'on' : ''} onClick={() => setMode('join')}>
            Join a class
          </button>
          <button className={mode === 'host' ? 'on' : ''} onClick={() => setMode('host')}>
            Host a class
          </button>
        </div>

        {mode === 'join' ? (
          <>
            <div className="field">
              <label htmlFor="code">Meeting code</label>
              {/* Raw value, not the hyphenated form. Formatting the value of a
                  controlled input throws the caret to the end on every mid-word
                  edit and makes Backspace over the separator a no-op; the
                  letter-spacing in .codebox gives the same legibility for free. */}
              <input
                id="code"
                className="codebox"
                value={code}
                onChange={(e) => setCode(normalise(e.target.value))}
                onKeyDown={(e) => e.key === 'Enter' && joinByCode()}
                placeholder="4F7K2M"
                autoComplete="off"
                spellCheck={false}
                maxLength={6}
                autoFocus
              />
              <p className={preview ? 'field-hint found' : 'field-hint'}>
                {checking || (code.length === 6 && !config)
                  ? 'Checking…'
                  : preview
                    ? `“${preview}”`
                    : code.length === 6
                      ? 'No meeting with that code.'
                      : 'Six characters, from whoever is hosting.'}
              </p>
            </div>

            <button
              className="role-btn primary wide"
              disabled={code.length !== 6 || connecting}
              onClick={joinByCode}
            >
              <strong>{connecting ? 'Joining…' : 'Join'}</strong>
              <span>Watch the host's workspace and chat</span>
            </button>
          </>
        ) : (
          <>
            <div className="field">
              <label htmlFor="class">Class name</label>
              <input
                id="class"
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                placeholder="Booking reading class"
                autoComplete="off"
                autoFocus
              />
            </div>

            <div className="field">
              <label htmlFor="hostcode">Meeting code</label>
              <input
                id="hostcode"
                className="codebox"
                value={hostCode}
                onChange={(e) => setHostCode(normalise(e.target.value))}
                onKeyDown={(e) => e.key === 'Enter' && startHosting()}
                placeholder="4F7K2M"
                autoComplete="off"
                spellCheck={false}
                maxLength={6}
              />
              <p className="field-hint">
                Six characters you choose — this is what you read out for people to join.
              </p>
            </div>

            {isBrowser && <div className="field">
              <label htmlFor="host-key">Host password</label>
              <input id="host-key" type="password" value={hostKey}
                onChange={(e) => setHostKey(e.target.value)} autoComplete="off"
                onKeyDown={(e) => e.key === 'Enter' && startHosting()} />
              <p className="field-hint">Provided by your organiser. Participants do not need it.</p>
            </div>}
            <button
              className="role-btn primary wide"
              disabled={hostCode.length !== 6 || connecting || (isBrowser && !hostKey)}
              onClick={startHosting}
            >
              <strong>{connecting ? 'Opening…' : 'Start the class'}</strong>
              <span>Opens the room on your code, so you can read it out</span>
            </button>
          </>
        )}

        {notice && !error && <p className="lobby-info">{notice}</p>}
        {error && <p className="lobby-error">{error}</p>}

        <p className="lobby-note">
          {isBrowser
            ? 'Host or join from your phone or computer. Screen sharing needs a supported desktop browser.'
            : 'Hosting needs Screen Recording permission, which macOS only grants from System Settings. Bell will tell you if it is missing.'}
        </p>
      </div>
    </section>
  )
}
