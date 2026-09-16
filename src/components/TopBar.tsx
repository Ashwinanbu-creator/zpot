import { useEffect, useState } from 'react'
import { Logo } from './Logo'
import { isBrowser } from '../lib/platform'
import type { Role } from '../types'
import type { RoomStatus } from '../hooks/useBellRoom'

type Props = {
  className: string
  code: string
  role: Role
  status: RoomStatus
  startedAt: number
}

function useElapsed(startedAt: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const total = Math.max(0, Math.floor((now - startedAt) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export function TopBar({ className, code, role, status, startedAt }: Props) {
  const elapsed = useElapsed(startedAt)
  const [copied, setCopied] = useState(false)
  const pretty = code.length > 3 ? `${code.slice(0, 3)}-${code.slice(3)}` : code

  async function copy() {
    try {
      const link = new URL(window.location.href)
      link.search = ''
      link.hash = ''
      link.searchParams.set('code', code)
      await navigator.clipboard.writeText(isBrowser ? link.href : code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      /* clipboard refused — the code is on screen anyway */
    }
  }

  return (
    <header className="topbar">
      {/* Leaves room for the macOS traffic lights (window is hiddenInset). */}
      <div className="traffic-gap" />
      <div className="mark">
        <Logo className="markicon" />
        ZS Bell
      </div>

      <div className="meta">
        <span className="classname" title={className}>
          {className}
        </span>
        <span className="timer">{elapsed}</span>
      </div>

      {/* The host reads this out; everyone else may need to pass it on. */}
      <button className="codechip" onClick={copy} title={isBrowser ? 'Copy the meeting link' : 'Copy the meeting code'}>
        <span className="codechip-label">Code</span>
        <b>{pretty}</b>
        <span className="codechip-hint">{copied ? 'Copied' : isBrowser ? 'Copy link' : 'Copy'}</span>
      </button>

      <span className={`chip role${role === 'host' ? ' host' : ''}`}>
        {role === 'host' ? 'Host' : 'Participant'}
      </span>
      <div className="spacer" />
      {status === 'reconnecting' && <span className="chip warn">Reconnecting…</span>}
      {status === 'connected' && <span className="chip live">Live</span>}
    </header>
  )
}
