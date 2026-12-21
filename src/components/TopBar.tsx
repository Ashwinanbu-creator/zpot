import { ThemeToggle } from './ThemeToggle'
import { useEffect, useState } from 'react'
import { Logo } from './Logo'
import { PeopleIcon, SidebarIcon } from './Icons'
import { isBrowser } from '../lib/platform'
import type { Role } from '../types'
import type { RoomStatus } from '../hooks/useBellRoom'

type Props = {
  className: string
  code: string
  role: Role
  status: RoomStatus
  startedAt: number
  /** Everyone sees these, host and participant alike — see the chips below. */
  recording?: boolean
  paused?: boolean
  /**
   * Web host only: choose, or swap, what the class is watching.
   *
   * It lives up here rather than over the workspace because the workspace is
   * the picture being published — a control sitting on it is a control the
   * class can see. The title bar is outside that, which is the same reason the
   * register is a side column rather than a pop-up.
   */
  onShareScreen?: () => void
  /** Zpot 3: the desktop class host shares a screen or window, not "the workspace". */
  shareLabel?: string
  onStopSharing?: () => void
  sharing?: boolean
  shareBusy?: boolean
  /**
   * The register has been dragged out into its own window.
   *
   * When it has, this is the only way back — the side panel is showing chat
   * and nothing else, so the control to undo it cannot live there. It sits up
   * here beside Live, which is where the host's eye already goes.
   */
  peopleDetached?: boolean
  onRestorePeople?: () => void
  /** Chat, people, notes and tasks: open or folded away. */
  sidebarOpen?: boolean
  onToggleSidebar?: () => void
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

export function TopBar({
  className,
  code,
  role,
  status,
  startedAt,
  recording,
  paused,
  onShareScreen,
  shareLabel,
  onStopSharing,
  sharing,
  shareBusy,
  peopleDetached,
  onRestorePeople,
  sidebarOpen,
  onToggleSidebar,
}: Props) {
  const elapsed = useElapsed(startedAt)
  const [copied, setCopied] = useState(false)
  // ABC-DEF for a class, ABCD-EFGH for a meeting room.
  const half = code.length === 8 ? 4 : 3
  const pretty = code.length > half ? `${code.slice(0, half)}-${code.slice(half)}` : code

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
        Zpot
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
      {onShareScreen && (
        <button
          className={`chip share${sharing ? ' on' : ''}`}
          onClick={onShareScreen}
          disabled={shareBusy}
          title={
            sharing
              ? 'Pick a different screen, window or tab for the class to watch'
              : 'Pick what the class watches'
          }
        >
          {shareBusy ? 'Please wait…' : sharing ? 'Re-share' : shareLabel ?? 'Share workspace'}
        </button>
      )}
      {sharing && onStopSharing && (
        <button
          className="chip stop-share"
          onClick={onStopSharing}
          disabled={shareBusy}
          title="Stop sharing with the class"
        >
          Stop sharing
        </button>
      )}

      <div className="spacer" />

      {/* Shown to everyone, not just the host who switched it on. Being recorded
          without being told is not something to leave to the host remembering to
          mention it, and a class that has quietly gone to a break should say so
          rather than looking like a frozen stream. */}
      {paused && <span className="chip warn">Paused</span>}
      {recording && (
        <span className="chip rec" title="This class is being recorded">
          <span className="rec-dot" />
          Recording
        </span>
      )}

      {peopleDetached && onRestorePeople && (
        <button
          className="chip people-back"
          onClick={onRestorePeople}
          title="Bring the register back into the side panel"
        >
          <PeopleIcon className="ico xs" />
          People
        </button>
      )}

      {onToggleSidebar && (
        <button
          className={`chip sidebar-toggle${sidebarOpen ? '' : ' closed'}`}
          onClick={onToggleSidebar}
          aria-expanded={!!sidebarOpen}
          title={sidebarOpen ? 'Hide chat, people, notes and tasks' : 'Show chat, people, notes and tasks'}
        >
          <SidebarIcon className="ico xs" />
          {sidebarOpen ? 'Close sidebar' : 'Show sidebar'}
        </button>
      )}

      {status === 'reconnecting' && <span className="chip warn">Reconnecting…</span>}
      {status === 'connected' && <span className="chip live">Live</span>}
      <ThemeToggle className="in-topbar" />
    </header>
  )
}
