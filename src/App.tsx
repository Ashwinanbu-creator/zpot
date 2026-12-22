import { observeAccount, signOutAccount } from './lib/auth'
import { applyDocumentSettings, logSession } from './lib/settings'
import { recordVisit } from './lib/inbox'
import { useCallback, useEffect, useRef, useState } from 'react'

import { startGoogleSync } from './lib/googleCalendar'
import { AppShell } from './shell/AppShell'
import { SignUpDialog } from './shell/SignUpDialog'
import { MeetingScreen } from './screens/MeetingScreen'
import { WatchScreen } from './screens/WatchScreen'
import { setWorkspaceAccount, themeStore, useStore } from './lib/workspaceStore'
import { RecordingsFolderScreen } from './screens/RecordingsFolderScreen'
import { canChooseFolder, forgetHostKey, isBrowser } from './lib/platform'
import { HostScreen } from './screens/HostScreen'
import { BrowserHostScreen } from './screens/BrowserHostScreen'
import { JoineeScreen } from './screens/JoineeScreen'
import { useBellRoom } from './hooks/useBellRoom'
import type { BellConfig, JoinIntent, Profile } from './types'

/** Set when this window is a desktop panel (Calendar, Settings…) rather than the main window. */
const PANEL = (() => {
  if (isBrowser) return null
  const p = new URLSearchParams(window.location.hash.slice(1)).get('panel')
  return p && ['calendar', 'tasks', 'notes', 'recordings', 'settings', 'profile'].includes(p)
    ? (p as 'calendar' | 'tasks' | 'notes' | 'recordings' | 'settings' | 'profile')
    : null
})()

export default function App() {
  const [config, setConfig] = useState<BellConfig | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [accountReady, setAccountReady] = useState(false)
  const [accountId, setAccountId] = useState<string | null>(null)
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0)
  const activeAccount = useRef<string | null>(null)
  const legacyEmail = useRef<string | null>(null)
  const [startedAt, setStartedAt] = useState(Date.now())
  /** Where a recording would land now — resolved by the main process, not guessed. */
  const [recordingsFolder, setRecordingsFolder] = useState('')
  /**
   * They pressed "Not now" this launch.
   *
   * Deliberately component state and not config: skipping writes nothing, so
   * the question comes back next time Zpot opens. That is the difference
   * between asking once and letting somebody opt out for ever by accident.
   */
  const [folderSkipped, setFolderSkipped] = useState(false)

  const room = useBellRoom(config)
  const leaveSession = useRef(room.leave)
  leaveSession.current = room.leave

  /**
   * Zpot 3: nobody has to sign up to open the app. Starting or joining a
   * session asks for a name and email first, then carries on with whatever
   * the person pressed — `signUp.then` is that action.
   */
  const [signUp, setSignUp] = useState<{ mode: 'sign-in' | 'sign-up'; reason: string; then: (p: Profile) => void } | null>(null)
  // A ref as well as state: the action that runs right after sign-up was
  // created before the profile existed, and must not see the stale null.
  const profileRef = useRef<Profile | null>(null)
  profileRef.current = profile
  const requireProfile = useCallback((reason: string, then: (p: Profile) => void) => {
    const who = profileRef.current
    if (who) then(who)
    else setSignUp({ mode: 'sign-up', reason, then })
  }, [])

  const openSignIn = () => setSignUp({ mode: 'sign-in', reason: '', then: () => undefined })
  const applyAccount = useCallback((account: { id: string; profile: Profile } | null) => {
    const id = account?.id ?? null
    if (activeAccount.current && activeAccount.current !== id) {
      leaveSession.current()
      setWorkspaceEpoch((epoch) => epoch + 1)
    }
    activeAccount.current = id
    let ownsLegacyWorkspace = false
    if (account && legacyEmail.current === account.profile.email) {
      try {
        const key = 'zpot.legacyWorkspaceOwner'
        const owner = localStorage.getItem(key)
        if (!owner) localStorage.setItem(key, account.id)
        ownsLegacyWorkspace = !owner || owner === account.id
      } catch {
        // Do not assign old data if the permanent owner cannot be recorded.
      }
    }
    setWorkspaceAccount(id, ownsLegacyWorkspace)
    profileRef.current = account?.profile ?? null
    setProfile(profileRef.current)
    setAccountId(id)
  }, [])
  useEffect(() => {
    let disposed = false
    let stop: (() => void) | undefined
    void window.bell.getProfile().catch(() => null).then((previous) => {
      if (disposed) return
      legacyEmail.current = previous?.email.trim().toLowerCase() ?? null
      stop = observeAccount((account) => {
        applyAccount(account)
        setAccountReady(true)
      })
    })
    return () => {
      disposed = true
      stop?.()
    }
  }, [applyAccount])

  /**
   * Light or dark, everywhere. 'system' follows the OS and keeps following it
   * while Zpot is open.
   */
  const theme = useStore(themeStore)
  // Google Calendar: pull on launch, then every 5 minutes.
  useEffect(() => (PANEL || !accountId ? undefined : startGoogleSync()), [accountId])
  useEffect(() => applyDocumentSettings(), [])

  // Statistics: remember each session (mode, role, length) on this device.
  const live = room.status === 'connected' || room.status === 'reconnecting'
  const sessionRef = useRef<{ start: number; mode: string; role: 'host' | 'guest'; name: string } | null>(null)
  useEffect(() => {
    if (live && !sessionRef.current) {
      sessionRef.current = { start: Date.now(), mode: room.mode, role: room.role === 'host' ? 'host' : 'guest', name: room.className }
      // Someone else's room: keep it under Join → Existing rooms.
      if (room.role !== 'host' && room.code) recordVisit(room.code, room.className, room.mode)
    } else if (!live && sessionRef.current) {
      logSession({ ...sessionRef.current, end: Date.now() })
      sessionRef.current = null
    }
  }, [live, room.mode, room.role, room.className, room.code])
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && (media?.matches ?? true))
      const root = document.documentElement
      const next = dark ? 'dark' : 'light'
      if (root.dataset.theme === next) return
      const first = !root.dataset.theme
      const doc = document as Document & {
        startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished?: Promise<void> }
      }
      const reduce =
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || root.classList.contains('reduce-motion')
      if (first || reduce || !doc.startViewTransition) {
        root.dataset.theme = next
        return
      }
      // Dark sweeps in from the bottom-right corner, light from the top-left.
      const w = window.innerWidth
      const h = window.innerHeight
      const x = dark ? w : 0
      const y = dark ? h : 0
      const r = Math.hypot(w, h)
      root.classList.add('theme-sweep')
      const t = doc.startViewTransition(() => {
        root.dataset.theme = next
        // Settle every style now so the "after" picture is final, not mid-fade.
        void root.offsetHeight
      })
      t.ready
        .then(() => {
          const a = root.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
            { duration: 700, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'both', pseudoElement: '::view-transition-new(root)' },
          )
          // Keep transitions off until the view transition has fully ended.
          void a.finished.catch(() => undefined)
        })
        .catch(() => undefined)
      t.finished?.finally(() => requestAnimationFrame(() => root.classList.remove('theme-sweep')))
    }
    apply()
    media?.addEventListener?.('change', apply)
    return () => media?.removeEventListener?.('change', apply)
  }, [theme])

  useEffect(() => {
    // Platform-specific chrome keys off this: the gap reserved for the macOS
    // traffic lights must not appear on Windows, where there are none.
    window.bell
      .appInfo()
      .then((info) => {
        document.documentElement.dataset.platform = info.isMac ? 'mac' : 'other'
      })
      .catch(() => undefined)

    window.bell.getConfig()
      .then(setConfig)
      .catch(console.error)
      .finally(() => setLoaded(true))

    window.bell.recording
      .folder()
      .then(setRecordingsFolder)
      .catch(() => undefined)
  }, [])

  /** Another window changed the profile, config or folder: re-read them. */
  const reloadState = useCallback(() => {
    return Promise.all([window.bell.getConfig(), window.bell.recording.folder()])
      .then(([cfg, folder]) => {
        setConfig(cfg)
        setRecordingsFolder(folder)
      })
      .catch(() => undefined)
  }, [])
  useEffect(() => window.bell.onStateChanged?.(() => void reloadState()), [reloadState])
  const notifyOthers = () => window.bell.notifyStateChanged?.()

  const handleJoin = useCallback(
    (intent: JoinIntent) => {
      requireProfile(
        intent.kind === 'host'
          ? 'To start a session, tell us who you are. It takes a few seconds and only happens once.'
          : 'To join, tell us who you are so the host and others know who is in.',
        async (who) => {
          setStartedAt(Date.now())
          try {
            await room.join(intent, who)
          } catch {
            /* surfaced through room.error */
          }
        },
      )
    },
    [room, requireProfile],
  )

  // A panel window asked to start or join: do it here, with fresh state.
  useEffect(() => {
    if (PANEL) return
    return window.bell.onJoinIntent?.((intent) => {
      void reloadState().then(() => handleJoin(intent))
    })
  }, [handleJoin, reloadState])

  const handleLeave = useCallback(() => {
    room.leave()
  }, [room])

  const handleSignOut = useCallback(async () => {
    applyAccount(null)
    forgetHostKey()
    await signOutAccount()
  }, [applyAccount])

  if (!loaded || !accountReady) return <section className="lobby" />

  const authDialog = signUp && (
    <SignUpDialog
      emailDomain={config?.emailDomain ?? ''}
      initialMode={signUp.mode}
      reason={signUp.reason}
      onCancel={() => setSignUp(null)}
      onSaved={(account) => {
        const next = signUp.then
        setSignUp(null)
        applyAccount(account)
        next(account.profile)
      }}
    />
  )

  /**
   * Asked once, after we know who they are and before they can open a class:
   * where do recorded classes go?
   *
   * Guarded on whether this build can offer a folder at all. The desktop app
   * always can; a browser can only where showDirectoryPicker exists, and
   * without that check this becomes an un-passable wall in Safari and Firefox.
   */
  if (PANEL) {
    return (
      <>
        <AppShell
          panel={PANEL}
          key={workspaceEpoch}
          onSignIn={openSignIn}
          onRequireProfile={requireProfile}
          config={config}
          profile={profile}
          connecting={false}
          error={null}
          notice={null}
          onJoin={(intent) => window.bell.panelJoin?.(intent)}
          onSignOut={handleSignOut}
          onProfileSaved={(saved) => {
            profileRef.current = saved
            setProfile(saved)
            notifyOthers()
          }}
          recordingsFolder={recordingsFolder}
          onChangeRecordingsFolder={() => {
            window.bell.recording
              .chooseFolder()
              .then((folder) => {
                if (!folder) return
                window.bell.getConfig().then(setConfig).catch(() => undefined)
                setRecordingsFolder(folder)
                notifyOthers()
              })
              .catch(() => undefined)
          }}
        />
        {authDialog}
      </>
    )
  }

  if (profile && canChooseFolder && config && config.recordingsChosenAt === 0 && !folderSkipped) {
    return (
      <RecordingsFolderScreen
        suggested={recordingsFolder || (isBrowser ? 'the browser save dialog' : 'Videos/Zpot')}
        onAccepted={() => {
          // Re-read rather than patch locally: the main process owns the file,
          // and recordingsChosenAt is what lets this screen go away.
          window.bell.getConfig().then(setConfig).catch(() => setFolderSkipped(true))
          window.bell.recording.folder().then(setRecordingsFolder).catch(() => undefined)
        }}
        onSkip={() => setFolderSkipped(true)}
      />
    )
  }

  if ((room.status === 'connected' || room.status === 'reconnecting') && config) {
    // Zpot 3 modes. A class keeps the original host and participant screens.
    if (room.mode === 'meeting') {
      return <MeetingScreen room={room} config={config} startedAt={startedAt} onLeave={handleLeave} />
    }
    if (room.mode === 'watch') {
      return <WatchScreen room={room} config={config} startedAt={startedAt} onLeave={handleLeave} />
    }
    if (room.role === 'host') {
      // The host has no "leave": the only way out is ending the class, which
      // ControlBar drives through room.endMeeting().
      //
      // Two host screens, and the split is not cosmetic. HostScreen's workspace
      // is an Electron <webview>; a browser has no such element and renders it
      // as nothing, so a web host sent here gets a blank stage, no workspace
      // tabs, and a PDF button wired to an openPdf that returns null. BrowserHostScreen shares a tab
      // or window through getDisplayMedia instead, which is the only thing a
      // page is allowed to do.
      return isBrowser ? (
        <BrowserHostScreen room={room} config={config} startedAt={startedAt} />
      ) : (
        <HostScreen room={room} config={config} startedAt={startedAt} />
      )
    }
    return <JoineeScreen room={room} config={config} startedAt={startedAt} onLeave={handleLeave} />
  }

  return (
    <>
    <AppShell
      key={workspaceEpoch}
      onSignIn={openSignIn}
      onRequireProfile={requireProfile}
      config={config}
      profile={profile}
      connecting={room.status === 'connecting'}
      error={room.error}
      notice={room.endedMessage}
      onJoin={handleJoin}
      onSignOut={handleSignOut}
      onProfileSaved={(saved) => {
        profileRef.current = saved
        setProfile(saved)
        notifyOthers()
      }}
      recordingsFolder={recordingsFolder}
      onChangeRecordingsFolder={() => {
        window.bell.recording
          .chooseFolder()
          .then((folder) => {
            if (!folder) return
            window.bell.getConfig().then(setConfig).catch(() => undefined)
            setRecordingsFolder(folder)
            notifyOthers()
          })
          .catch(() => undefined)
      }}
    />
    {authDialog}
    </>
  )
}
