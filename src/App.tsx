import { useCallback, useEffect, useState } from 'react'

import { Lobby } from './screens/Lobby'
import { ProfileScreen } from './screens/ProfileScreen'
import { HostScreen } from './screens/HostScreen'
import { BrowserHostScreen } from './screens/BrowserHostScreen'
import { isBrowser } from './lib/platform'
import { JoineeScreen } from './screens/JoineeScreen'
import { useBellRoom } from './hooks/useBellRoom'
import type { BellConfig, JoinIntent, Profile } from './types'

export default function App() {
  const [config, setConfig] = useState<BellConfig | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [setupError, setSetupError] = useState<string | null>(null)
  const [editingProfile, setEditingProfile] = useState(false)
  const [startedAt, setStartedAt] = useState(Date.now())

  const room = useBellRoom(config)

  useEffect(() => {
    Promise.all([window.bell.getConfig(), window.bell.getProfile()])
      .then(([cfg, prof]) => {
        setConfig(cfg)
        setProfile(prof)
      })
      .catch((err) => setSetupError(err instanceof Error ? err.message : 'BELL could not load its settings.'))
      .finally(() => setLoaded(true))
  }, [])

  const handleJoin = useCallback(
    async (intent: JoinIntent) => {
      if (!profile) return
      setStartedAt(Date.now())
      try {
        await room.join(intent, profile)
      } catch {
        /* surfaced through room.error */
      }
    },
    [room, profile],
  )

  const handleLeave = useCallback(() => {
    room.leave()
  }, [room])

  if (!loaded) return <section className="lobby" />
  if (setupError) return (
    <section className="lobby"><div className="lobby-card">
      <h1>BELL</h1><p role="alert">{setupError}</p>
      <p>Ask the organiser for an updated meeting link.</p>
      <button className="role-btn primary" onClick={() => window.location.reload()}>Try again</button>
    </div></section>
  )

  // Identity is mandatory, and there is no route past it.
  if (!profile || editingProfile) {
    return (
      <ProfileScreen
        existing={profile}
        emailDomain={config?.emailDomain ?? ''}
        onSaved={(saved) => {
          setProfile(saved)
          setEditingProfile(false)
        }}
        onCancel={profile ? () => setEditingProfile(false) : undefined}
      />
    )
  }

  if (room.status === 'connected' || room.status === 'reconnecting') {
    return room.role === 'host' && config ? (
      // The host has no "leave": the only way out is ending the class, which
      // ControlBar drives through room.endMeeting().
      isBrowser ? <BrowserHostScreen room={room} config={config} startedAt={startedAt} />
        : <HostScreen room={room} config={config} startedAt={startedAt} />
    ) : (
      <JoineeScreen room={room} startedAt={startedAt} onLeave={handleLeave} />
    )
  }

  return (
    <Lobby
      config={config}
      profile={profile}
      connecting={room.status === 'connecting'}
      error={room.error}
      notice={room.endedMessage}
      onJoin={handleJoin}
      onSignOut={async () => {
        await window.bell.clearProfile()
        setProfile(null)
      }}
    />
  )
}
