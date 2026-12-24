import { useCallback, useEffect, useRef, useState } from 'react'

import { observeAccount, signOutAccount } from '../../src/lib/auth'
import { forgetHostKey } from '../../src/lib/platform'
import { logSession } from '../../src/lib/settings'
import { recordVisit } from '../../src/lib/inbox'
import { setWorkspaceAccount, themeStore, useStore } from '../../src/lib/workspaceStore'
import { useBellRoom } from '../../src/hooks/useBellRoom'
import type { BellConfig, JoinIntent, Profile } from '../../src/types'

import { setStatusBar } from './native'
import { Welcome } from './screens/Welcome'
import { Tabs } from './screens/Tabs'
import { CallScreen } from './screens/Call'

/**
 * Zpot for phones.
 *
 * The same accounts, rooms and meeting engine as the desktop app and the
 * website (all imported from ../src), with its own screens: a bottom tab bar
 * instead of a sidebar, sheets instead of dialogs, one-handed call controls.
 */
export function MobileApp() {
  const [config, setConfig] = useState<BellConfig | null>(null)
  const [configError, setConfigError] = useState('')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [accountReady, setAccountReady] = useState(false)
  const [epoch, setEpoch] = useState(0)
  const [startedAt, setStartedAt] = useState(Date.now())
  const activeAccount = useRef<string | null>(null)

  const room = useBellRoom(config)
  const leaveRef = useRef(room.leave)
  leaveRef.current = room.leave

  useEffect(() => {
    window.bell.getConfig()
      .then(setConfig)
      .catch((e: unknown) => setConfigError(e instanceof Error ? e.message : 'Could not load Zpot settings.'))
  }, [])

  const applyAccount = useCallback((account: { id: string; profile: Profile } | null) => {
    const id = account?.id ?? null
    if (activeAccount.current && activeAccount.current !== id) {
      leaveRef.current()
      setEpoch((n) => n + 1)
    }
    activeAccount.current = id
    setWorkspaceAccount(id, false)
    setProfile(account?.profile ?? null)
  }, [])

  useEffect(() => observeAccount((account) => {
    applyAccount(account)
    setAccountReady(true)
  }), [applyAccount])

  /* ---------- theme: follows the phone unless chosen ---------- */
  const theme = useStore(themeStore)
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && (media?.matches ?? true))
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      setStatusBar(dark, dark ? '#0e1012' : '#f6f7f8')
    }
    apply()
    media?.addEventListener?.('change', apply)
    return () => media?.removeEventListener?.('change', apply)
  }, [theme])

  /* ---------- session history, same as desktop ---------- */
  const live = room.status === 'connected' || room.status === 'reconnecting'
  const session = useRef<{ start: number; mode: string; role: 'host' | 'guest'; name: string } | null>(null)
  useEffect(() => {
    if (live && !session.current) {
      session.current = { start: Date.now(), mode: room.mode, role: room.role === 'host' ? 'host' : 'guest', name: room.className }
      if (room.role !== 'host' && room.code) recordVisit(room.code, room.className, room.mode)
    } else if (!live && session.current) {
      logSession({ ...session.current, end: Date.now() })
      session.current = null
    }
  }, [live, room.mode, room.role, room.className, room.code])

  const join = useCallback(async (intent: JoinIntent, who: Profile) => {
    setStartedAt(Date.now())
    try {
      await room.join(intent, who)
    } catch {
      /* shown through room.error */
    }
  }, [room])

  const signOut = useCallback(async () => {
    applyAccount(null)
    forgetHostKey()
    await signOutAccount()
  }, [applyAccount])

  if (!accountReady) return <div className="zm-boot"><img src="./icon-192.png" alt="" /></div>

  if (live && config) {
    return <CallScreen room={room} startedAt={startedAt} />
  }

  if (!profile) {
    return (
      <Welcome
        connecting={room.status === 'connecting'}
        error={room.error || configError || null}
        notice={room.endedMessage}
        onSignedIn={applyAccount}
        onGuestJoin={(code, name) => void join({ kind: 'joinee', code }, { name, email: '', savedAt: 0 })}
      />
    )
  }

  return (
    <Tabs
      key={epoch}
      profile={profile}
      config={config}
      connecting={room.status === 'connecting'}
      error={room.error || configError || null}
      notice={room.endedMessage}
      onJoin={(intent) => void join(intent, profile)}
      onProfile={setProfile}
      onSignOut={signOut}
    />
  )
}
