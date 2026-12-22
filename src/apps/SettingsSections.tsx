import { useEffect, useMemo, useRef, useState } from 'react'
import { PrefToggle } from './PreferencesCard'
import { chime, clockFormat, historyStore, settingsStore, useSettings, type BellSettings } from '../lib/settings'
import { allZones, placeOfZone, systemZone } from '../lib/timeZones'
import { notesStore, roomsStore, tasksStore, useStore } from '../lib/workspaceStore'
import { isBrowser } from '../lib/platform'
import { meetingNetworkStore } from '../lib/networkStats'
import { backgroundSupported, processRawTrack, type RawEffect } from '../lib/background'
import { sampleKeyColorFromTrack } from '../lib/chromaKey'
import {
  defaultBgStore,
  drawPreset,
  fileToStoredImage,
  PRESETS,
  sameBackground,
  savedChroma,
  savedToChoice,
  useDefaultBackground,
  type SavedBackground,
} from '../lib/defaultBackground'

/* ------------------------------------------------------------------ */
/* Devices                                                             */
/* ------------------------------------------------------------------ */

function useDevices(kind: MediaDeviceKind) {
  const [list, setList] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const load = () =>
      navigator.mediaDevices
        ?.enumerateDevices()
        .then((all) => setList(all.filter((d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== 'communications')))
        .catch(() => setList([]))
    void load()
    navigator.mediaDevices?.addEventListener?.('devicechange', load)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load)
  }, [kind])
  return list
}

function DeviceSelect({ label, kind, value, onChange }: { label: string; kind: MediaDeviceKind; value: string; onChange: (id: string) => void }) {
  const list = useDevices(kind)
  return (
    <div className="s-pref-row">
      <div>
        <strong>{label}</strong>
        <small>{list.length ? `${list.length} found` : 'Allow access once (test below) to see device names.'}</small>
      </div>
      <select className="s-select s-pref-select" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        <option value="">System default</option>
        {list.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `${label} ${i + 1}`}
          </option>
        ))}
      </select>
    </div>
  )
}

const set = (patch: Partial<BellSettings>) => settingsStore.set(patch)

/* ------------------------------------------------------------------ */
/* Video & effects                                                     */
/* ------------------------------------------------------------------ */

export function VideoSettings() {
  const s = useSettings()
  const saved = useDefaultBackground()
  const videoRef = useRef<HTMLVideoElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState(false)
  const [error, setError] = useState('')
  const [raw, setRaw] = useState<MediaStreamTrack | null>(null)
  const [supported, setSupported] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  /** What is being tried in the preview; starts as the saved default. */
  const [trial, setTrial] = useState<SavedBackground>(saved)
  const [asked, setAsked] = useState(false)

  useEffect(() => {
    void backgroundSupported().then(setSupported)
  }, [])

  // Open the camera.
  useEffect(() => {
    if (!preview) return
    let stream: MediaStream | null = null
    let cancelled = false
    setError('')
    navigator.mediaDevices
      .getUserMedia({ video: s.camId ? { deviceId: { exact: s.camId }, width: 1280, height: 720 } : { width: 1280, height: 720 } })
      .then((st) => {
        if (cancelled) return st.getTracks().forEach((t) => t.stop())
        stream = st
        setRaw(st.getVideoTracks()[0])
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'The camera could not be opened.'))
    return () => {
      cancelled = true
      stream?.getTracks().forEach((t) => t.stop())
      setRaw(null)
    }
  }, [preview, s.camId])

  // Put the chosen background on the preview — the same effect meetings use.
  useEffect(() => {
    if (!raw) return
    let alive = true
    let effect: RawEffect | null = null
    const show = (t: MediaStreamTrack) => {
      if (videoRef.current) videoRef.current.srcObject = new MediaStream([t])
    }
    void (async () => {
      const choice = await savedToChoice(trial)
      if (!alive) return
      if (choice.mode === 'none' || !supported) return show(raw)
      setBusy(true)
      try {
        let chroma = savedChroma(trial)
        if (chroma.enabled && !trial.keyColor) {
          const found = await sampleKeyColorFromTrack(raw)
          if (found) chroma = { ...chroma, keyColor: found }
        }
        effect = await processRawTrack(raw, choice, chroma)
        if (alive) show(effect.track)
        else void effect.stop()
      } catch (e) {
        setError(e instanceof Error ? e.message : 'The background could not be applied.')
        show(raw)
      } finally {
        if (alive) setBusy(false)
      }
    })()
    return () => {
      alive = false
      void effect?.stop()
    }
  }, [raw, trial, supported])

  const pick = (next: SavedBackground) => {
    setTrial(next)
    setAsked(!sameBackground(next, defaultBgStore.get()))
    if (!preview) setPreview(true)
  }
  const isOn = (t: Partial<SavedBackground>) =>
    trial.mode === t.mode && (trial.preset ?? '') === (t.preset ?? '') && (t.image === undefined || trial.image === t.image)

  async function upload(file: File) {
    try {
      const image = await fileToStoredImage(file)
      pick({ mode: 'image', image, name: file.name.replace(/\.[^.]+$/, ''), greenScreen: trial.greenScreen })
    } catch {
      setError('That picture could not be opened.')
    }
  }

  const label = (b: SavedBackground) =>
    b.mode === 'none' ? 'No background' : b.mode === 'blur' ? 'Blur' : b.name || 'Picture'

  return (
    <>
      <section className="s-card">
        <div className="s-card-head">
          <h2>Camera</h2>
          <button className="s-btn sm" onClick={() => setPreview((v) => !v)}>
            {preview ? 'Stop preview' : 'Test camera'}
          </button>
        </div>
        <div className={`s-cam-preview${preview ? ' on' : ''}`}>
          {preview ? <video ref={videoRef} autoPlay muted playsInline /> : <span>Press “Test camera” to see yourself.</span>}
          {busy && <em className="s-cam-busy">Applying…</em>}
          {error && <p className="s-pe-error">{error}</p>}
        </div>

        {asked && (
          <div className="s-bg-ask" role="status">
            <span>
              Use <strong>{label(trial)}{trial.greenScreen && trial.mode !== 'none' ? ' + green screen' : ''}</strong> every time you join? You can still change
              it during a meeting.
            </span>
            <span className="s-bg-ask-btns">
              <button className="s-btn sm" onClick={() => { setTrial(defaultBgStore.get()); setAsked(false) }}>
                Not now
              </button>
              <button className="s-btn sm primary" onClick={() => { defaultBgStore.set(trial); setAsked(false) }}>
                Set as default
              </button>
            </span>
          </div>
        )}
      </section>

      <section className="s-card">
        <div className="s-card-head">
          <h2>Background</h2>
          <span className="s-hint" style={{ margin: 0 }}>
            Default: <strong>{label(saved)}{saved.greenScreen && saved.mode !== 'none' ? ' + green screen' : ''}</strong>
          </span>
        </div>
        {supported === false ? (
          <p className="s-hint" style={{ margin: 0 }}>This browser cannot change your background. Chrome, Edge or the Zpot desktop app can.</p>
        ) : (
          <div className="s-bg-grid">
            <button className={`s-bg-tile none${isOn({ mode: 'none' }) ? ' on' : ''}`} onClick={() => pick({ mode: 'none', greenScreen: trial.greenScreen })}>
              <span>None</span>
            </button>
            <button className={`s-bg-tile blur${isOn({ mode: 'blur' }) ? ' on' : ''}`} onClick={() => pick({ mode: 'blur', greenScreen: trial.greenScreen })}>
              <span>Blur</span>
            </button>
            {PRESETS.map((p) => (
              <button
                key={p.id}
                className={`s-bg-tile${isOn({ mode: 'image', preset: p.id }) ? ' on' : ''}`}
                style={{ backgroundImage: `url(${presetThumb(p.id)})` }}
                onClick={() => pick({ mode: 'image', preset: p.id, name: p.name, greenScreen: trial.greenScreen })}
                title={p.name}
              >
                <span>{p.name}</span>
              </button>
            ))}
            {trial.mode === 'image' && trial.image && (
              <button className="s-bg-tile on" style={{ backgroundImage: `url(${trial.image})` }} title={trial.name}>
                <span>{trial.name || 'Your picture'}</span>
              </button>
            )}
            <button className="s-bg-tile add" onClick={() => fileRef.current?.click()}>
              <span>+ Upload</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void upload(f)
                e.target.value = ''
              }}
            />
          </div>
        )}
      </section>

      <section className="s-card s-prefs">
        <PrefToggle
          title="I have a green screen"
          hint="Cuts you out by the backdrop colour instead of guessing. Sharper edges when a green (or any plain) cloth is behind you."
          on={trial.greenScreen}
          onToggle={() => pick({ ...trial, greenScreen: !trial.greenScreen, keyColor: undefined, mode: trial.mode === 'none' ? 'blur' : trial.mode })}
        />
        <DeviceSelect label="Camera" kind="videoinput" value={s.camId} onChange={(camId) => set({ camId })} />
        <PrefToggle
          title="Turn on my camera when I join a meeting"
          hint="Meeting mode only. In a class or watch party you stay off camera until you choose."
          on={s.joinCamOnInMeeting}
          onToggle={() => set({ joinCamOnInMeeting: !s.joinCamOnInMeeting })}
        />
      </section>
    </>
  )
}

const thumbs = new Map<string, string>()
function presetThumb(id: string) {
  if (!thumbs.has(id)) thumbs.set(id, drawPreset(id, 320, 180).toDataURL('image/jpeg', 0.8))
  return thumbs.get(id)!
}

/* ------------------------------------------------------------------ */
/* Audio                                                               */
/* ------------------------------------------------------------------ */

export function AudioSettings() {
  const s = useSettings()
  const [testing, setTesting] = useState(false)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState('')
  const canPickSpeaker = typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === 'function'

  useEffect(() => {
    if (!testing) return
    let stream: MediaStream | null = null
    let raf = 0
    let ac: AudioContext | null = null
    setError('')
    navigator.mediaDevices
      .getUserMedia({ audio: s.micId ? { deviceId: { exact: s.micId } } : true })
      .then((st) => {
        stream = st
        ac = new AudioContext()
        const an = ac.createAnalyser()
        an.fftSize = 512
        ac.createMediaStreamSource(st).connect(an)
        const buf = new Uint8Array(an.fftSize)
        const tick = () => {
          an.getByteTimeDomainData(buf)
          let peak = 0
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128))
          setLevel(Math.min(1, peak / 64))
          raf = requestAnimationFrame(tick)
        }
        tick()
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'The microphone could not be opened.'))
    return () => {
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
      void ac?.close()
      setLevel(0)
    }
  }, [testing, s.micId])

  async function testSpeaker() {
    try {
      const ctx = new AudioContext()
      const dest = ctx.createMediaStreamDestination()
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.frequency.value = 660
      g.gain.setValueAtTime(0.15, ctx.currentTime)
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.8)
      o.connect(g).connect(dest)
      const el = new Audio()
      el.srcObject = dest.stream
      if (s.speakerId && canPickSpeaker) await (el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(s.speakerId)
      await el.play()
      o.start()
      o.stop(ctx.currentTime + 0.85)
      window.setTimeout(() => void ctx.close(), 1200)
    } catch {
      chime('test')
    }
  }

  return (
    <>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>Microphone</h2>
        </div>
        <DeviceSelect label="Microphone" kind="audioinput" value={s.micId} onChange={(micId) => set({ micId })} />
        <div className="s-pref-row">
          <div>
            <strong>Test your microphone</strong>
            <small>Speak — the bar should move.</small>
          </div>
          <div className="s-mic-test">
            <span className="s-meter">
              <i style={{ transform: `scaleX(${level})` }} />
            </span>
            <button className="s-btn sm" onClick={() => setTesting((v) => !v)}>
              {testing ? 'Stop' : 'Test mic'}
            </button>
          </div>
        </div>
        {error && <p className="s-pe-error" style={{ padding: '0 28px 16px' }}>{error}</p>}
        <PrefToggle
          title="Start with my microphone on"
          hint="When you start a meeting or class. Turn off to start muted."
          on={s.startMicOn}
          onToggle={() => set({ startMicOn: !s.startMicOn })}
        />
      </section>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>Speaker</h2>
        </div>
        {canPickSpeaker ? (
          <DeviceSelect label="Speaker" kind="audiooutput" value={s.speakerId} onChange={(speakerId) => set({ speakerId })} />
        ) : (
          <div className="s-pref-row">
            <div>
              <strong>Speaker</strong>
              <small>This browser always uses the system speaker.</small>
            </div>
          </div>
        )}
        <div className="s-pref-row">
          <div>
            <strong>Test speaker</strong>
            <small>Plays a short tone.</small>
          </div>
          <button className="s-btn sm" onClick={() => void testSpeaker()}>
            Play test sound
          </button>
        </div>
      </section>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Sounds (part of Notifications)                                      */
/* ------------------------------------------------------------------ */

export function SoundSettings() {
  const s = useSettings()
  return (
    <section className="s-card s-prefs">
      <div className="s-prefs-head">
        <h2>Sounds</h2>
      </div>
      <PrefToggle
        title="Play a sound when someone joins"
        hint="Only for small sessions, so a big class does not ring all the time."
        on={s.joinSound}
        onToggle={() => {
          set({ joinSound: !s.joinSound })
          if (!s.joinSound) chime('join')
        }}
      />
      <PrefToggle
        title="Play a sound for new chat messages"
        hint="A soft tick when someone else writes in the chat."
        on={s.chatSound}
        onToggle={() => {
          set({ chatSound: !s.chatSound })
          if (!s.chatSound) chime('chat')
        }}
      />
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* General extras                                                      */
/* ------------------------------------------------------------------ */

export function StartupSettings() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    window.bell.loginItem?.get().then(setOn).catch(() => setOn(null))
  }, [])
  if (isBrowser || !window.bell.loginItem || on === null) return null
  return (
    <section className="s-card s-prefs">
      <PrefToggle
        title="Open Zpot when I log in to my Mac"
        hint="Zpot starts in the background so your reminders arrive on time."
        on={on}
        onToggle={() => window.bell.loginItem?.set(!on).then(setOn).catch(() => undefined)}
      />
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* Accessibility                                                       */
/* ------------------------------------------------------------------ */

export function AccessibilitySettings() {
  const s = useSettings()
  const sizes: [BellSettings['captionSize'], string][] = [
    ['sm', 'Small'],
    ['md', 'Medium'],
    ['lg', 'Large'],
    ['xl', 'Extra large'],
  ]
  return (
    <>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>Captions</h2>
        </div>
        <div className="s-pref-row">
          <div>
            <strong>Caption text size</strong>
            <small>Subtitles in meetings, classes and watch parties.</small>
          </div>
          <div className="s-pref-seg" role="radiogroup" aria-label="Caption text size">
            {sizes.map(([v, label]) => (
              <button key={v} role="radio" aria-checked={s.captionSize === v} className={s.captionSize === v ? 'on' : ''} onClick={() => set({ captionSize: v })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className={`s-caption-sample size-${s.captionSize}`}>
          {s.captionSpeakerNames && <b>Speaker </b>}This is how captions will look.
        </div>
        <PrefToggle title="High-contrast captions" hint="Use white text on a black caption bar." on={s.captionContrast} onToggle={() => set({ captionContrast: !s.captionContrast })} />
        <PrefToggle title="Show speaker names" hint="Identify who is speaking in live captions." on={s.captionSpeakerNames} onToggle={() => set({ captionSpeakerNames: !s.captionSpeakerNames })} />
      </section>
      <section className="s-card s-prefs">
        <div className="s-prefs-head"><h2>Keyboard navigation</h2></div>
        <PrefToggle title="Stronger focus outline" hint="Make the selected control easier to see when using the keyboard." on={s.strongerFocus} onToggle={() => set({ strongerFocus: !s.strongerFocus })} />
      </section>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>Motion</h2>
        </div>
        <div className="s-pref-row">
          <div>
            <strong>Motion</strong>
            <small>
              {s.motion === 'off'
                ? 'No animation anywhere. Buttons only change colour when you point at them.'
                : s.motion === 'reduced'
                  ? 'Fewer and shorter animations.'
                  : 'Smooth animations across Zpot.'}
            </small>
          </div>
          <div className="s-pref-seg" role="radiogroup" aria-label="Motion">
            {(
              [
                ['full', 'Full'],
                ['reduced', 'Reduce motion'],
                ['off', 'Motion off'],
              ] as const
            ).map(([v, label]) => (
              <button key={v} role="radio" aria-checked={s.motion === v} className={s.motion === v ? 'on' : ''} onClick={() => set({ motion: v, reduceMotion: v !== 'full' })}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Keyboard shortcuts                                                  */
/* ------------------------------------------------------------------ */

const mod = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl'
const SHORTCUTS: { group: string; rows: [string[], string][] }[] = [
  {
    group: 'Anywhere',
    rows: [
      [[mod, 'K'], 'Open or close Zpot Assistant'],
      [['Esc'], 'Go back, or close a dialog or picker'],
      [[mod, '['], 'Go back'],
    ],
  },
  {
    group: 'Dashboard',
    rows: [
      [['Alt', 'Shift', 'N'], 'Open Notes'],
      [['Alt', 'Shift', 'Y'], 'Open Tasks'],
      [['Alt', 'Shift', 'R'], 'Open Recordings'],
      [['Enter'], 'Add a task from the new task field'],
    ],
  },
  {
    group: 'While hosting a class',
    rows: [
      [['Alt', 'Shift', 'V'], 'Start or stop recording'],
      [['Alt', 'Shift', 'C'], 'Save the last minute as a clip'],
      [['F8'], 'Save the last minute as a clip'],
      [[mod, '2 … 9'], 'Save the last 2–9 minutes as a clip'],
    ],
  },
  {
    group: 'Chat',
    rows: [[['Enter'], 'Send the message']],
  },
]

export function ShortcutSettings() {
  return (
    <>
      {SHORTCUTS.filter((g) => !(isBrowser && g.group.includes('desktop'))).map((g) => (
        <section key={g.group} className="s-card s-prefs">
          <div className="s-prefs-head">
            <h2>{g.group}</h2>
          </div>
          {g.rows.map(([keys, what]) => (
            <div key={what} className="s-pref-row">
              <div>
                <strong style={{ fontWeight: 500 }}>{what}</strong>
              </div>
              <span className="s-keys">
                {keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </span>
            </div>
          ))}
        </section>
      ))}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Statistics                                                          */
/* ------------------------------------------------------------------ */

const fmtDur = (ms: number) => {
  const m = Math.round(ms / 60000)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

function NetworkStatistics({ endpoint, version }: { endpoint?: string; version: string }) {
  const meeting = useStore(meetingNetworkStore)
  const [checking, setChecking] = useState(false)
  const [apiLatency, setApiLatency] = useState<string>('Run a check')
  const connection = (navigator as Navigator & {
    connection?: { downlink?: number; effectiveType?: string; type?: string }
  }).connection
  const bitrate = (bps: number | null | undefined) => bps == null ? 'Unavailable' : `${(bps / 1000).toFixed(0)} kbps`
  const rows = [
    ['Meeting round-trip latency', meeting?.latencyMs == null ? 'Unavailable' : `${Math.round(meeting.latencyMs)} ms`],
    ['Media bandwidth', meeting ? `↑ ${bitrate(meeting.sentBps)} · ↓ ${bitrate(meeting.receivedBps)}` : 'Unavailable'],
    ['Estimated media send capacity', bitrate(meeting?.availableSendBps)],
    ['Browser downlink estimate', connection?.downlink == null ? 'Unavailable' : `${connection.downlink} Mbps`],
    ['Network type', connection?.type || (connection?.effectiveType ? `${connection.effectiveType.toUpperCase()} performance class` : 'Unavailable')],
    ['Media connection', meeting?.connection ?? 'Unavailable'],
    ['Data center region', meeting?.region ?? 'Unavailable'],
    ['Media encryption cipher', meeting?.cipher ?? 'Unavailable'],
    ['App version', version],
  ]

  async function checkApi() {
    if (!endpoint || checking) return
    setChecking(true)
    const start = performance.now()
    try {
      const result = await fetch(`${endpoint.replace(/\/$/, '')}/health`, { cache: 'no-store', signal: AbortSignal.timeout(45000) })
      if (!result.ok || !(await result.json()).ok) throw new Error('Unavailable')
      setApiLatency(`${Math.round(performance.now() - start)} ms`)
    } catch {
      setApiLatency('Meeting API did not respond')
    } finally {
      setChecking(false)
    }
  }

  return (
    <section className="s-card s-prefs">
      <div className="s-prefs-head">
        <h2>Network</h2>
        <p className="s-hint">{meeting ? `Most recent meeting sample · ${new Date(meeting.sampledAt).toLocaleString()}` : 'Join a session to collect WebRTC statistics.'}</p>
      </div>
      {rows.map(([label, value]) => (
        <div key={label} className="s-pref-row"><strong>{label}</strong><span>{value}</span></div>
      ))}
      <div className="s-pref-row">
        <div><strong>Meeting API response time</strong><small>Includes any server startup delay.</small></div>
        <div className="s-row">
          <span role="status">{apiLatency}</span>
          <button className="s-btn sm" disabled={checking || !endpoint} onClick={() => void checkApi()}>{checking ? 'Checking…' : 'Check connection'}</button>
        </div>
      </div>
    </section>
  )
}

export function StatisticsSettings({ endpoint, version, signedIn }: { endpoint?: string; version: string; signedIn: boolean }) {
  const history = useStore(historyStore)
  const tasks = useStore(tasksStore)
  const notes = useStore(notesStore)
  const rooms = useStore(roomsStore)
  const [recs, setRecs] = useState<{ n: number; bytes: number } | null>(null)
  useEffect(() => {
    if (!signedIn) return
    window.bell.recording.list?.()
      .then((r) => setRecs({ n: r.items.length, bytes: r.items.reduce((a, x) => a + x.bytes, 0) }))
      .catch(() => setRecs(null))
  }, [signedIn])

  const stats = useMemo(() => {
    const weekAgo = Date.now() - 7 * 864e5
    const week = history.filter((h) => h.start >= weekAgo)
    const total = (list: typeof history) => list.reduce((a, h) => a + (h.end - h.start), 0)
    const by = (mode: string) => history.filter((h) => h.mode === mode).length
    return {
      weekCount: week.length,
      weekTime: total(week),
      allCount: history.length,
      allTime: total(history),
      meeting: by('meeting'),
      klass: by('class'),
      watch: by('watch'),
      hosted: history.filter((h) => h.role === 'host').length,
    }
  }, [history])

  const tiles: [string, string][] = [
    ['This week', `${stats.weekCount} ${stats.weekCount === 1 ? 'session' : 'sessions'}`],
    ['Time this week', fmtDur(stats.weekTime)],
    ['All time', `${stats.allCount} · ${fmtDur(stats.allTime)}`],
    ['You hosted', String(stats.hosted)],
  ]
  return (
    <>
      <NetworkStatistics endpoint={endpoint} version={version} />
      <div className="s-stat-grid">
        {tiles.map(([k, v]) => (
          <div key={k} className="s-stat">
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>By mode</h2>
        </div>
        {(
          [
            ['Meetings', stats.meeting],
            ['Classes', stats.klass],
            ['Watch parties', stats.watch],
          ] as const
        ).map(([label, n]) => (
          <div key={label} className="s-pref-row">
            <div>
              <strong style={{ fontWeight: 500 }}>{label}</strong>
            </div>
            <span className="s-stat-bar">
              <i style={{ width: `${stats.allCount ? (n / stats.allCount) * 100 : 0}%` }} />
              <em>{n}</em>
            </span>
          </div>
        ))}
      </section>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>On this computer</h2>
        </div>
        {(
          [
            ['Rooms', String(rooms.length)],
            ['Tasks done', `${tasks.filter((t) => t.done).length} of ${tasks.length}`],
            ['Notes', String(notes.length)],
            ['Recordings', recs ? `${recs.n} · ${(recs.bytes / 1024 ** 3).toFixed(2)} GB` : isBrowser ? 'Saved by your browser' : '—'],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="s-pref-row">
            <div>
              <strong style={{ fontWeight: 500 }}>{k}</strong>
            </div>
            <span className="s-hint" style={{ margin: 0 }}>{v}</span>
          </div>
        ))}
      </section>
      <section className="s-card s-prefs">
        <div className="s-prefs-head">
          <h2>Recent sessions</h2>
          {history.length > 0 && (
            <button className="s-btn sm" onClick={() => window.confirm('Clear your session history on this computer?') && historyStore.set([])}>
              Clear history
            </button>
          )}
        </div>
        {history.length === 0 ? (
          <div className="s-pref-row">
            <small className="s-hint" style={{ margin: 0 }}>Sessions you join or host appear here (anything over 30 seconds).</small>
          </div>
        ) : (
          history.slice(0, 12).map((h) => (
            <div key={h.start} className="s-pref-row">
              <div>
                <strong style={{ fontWeight: 500 }}>{h.name || 'Session'}</strong>
                <small>
                  {new Date(h.start).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} ·{' '}
                  {h.mode === 'watch' ? 'Watch party' : h.mode === 'class' ? 'Class' : 'Meeting'} · {h.role === 'host' ? 'hosted' : 'joined'}
                </small>
              </div>
              <span className="s-hint" style={{ margin: 0 }}>{fmtDur(h.end - h.start)}</span>
            </div>
          ))
        )}
      </section>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Date & time (General)                                               */
/* ------------------------------------------------------------------ */

export function TimeSettings() {
  const s = useSettings()
  const zones = useMemo(() => allZones(), [])
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000)
    return () => window.clearInterval(id)
  }, [])
  const zone = s.timeZone || systemZone()
  const sample = now.toLocaleTimeString(undefined, clockFormat(s, { hour: 'numeric', minute: '2-digit' }))
  return (
    <section className="s-card s-prefs">
      <div className="s-prefs-head">
        <h2>Date &amp; time</h2>
        <span className="s-hint" style={{ margin: 0 }}>
          {placeOfZone(zone)} · {sample}
        </span>
      </div>
      <div className="s-pref-row">
        <div>
          <strong>Time zone</strong>
          <small>The clock on Home shows this place's time.</small>
        </div>
        <select className="s-select s-pref-select" style={{ maxWidth: 320 }} value={s.timeZone} onChange={(e) => set({ timeZone: e.target.value })} aria-label="Time zone">
          <option value="">Automatic — {placeOfZone(systemZone())}</option>
          {zones.map((z) => (
            <option key={z.zone} value={z.zone}>
              {z.label}
            </option>
          ))}
        </select>
      </div>
      <div className="s-pref-row">
        <div>
          <strong>Clock</strong>
          <small>12-hour shows AM or PM next to the time.</small>
        </div>
        <div className="s-pref-seg" role="radiogroup" aria-label="Clock format">
          {(
            [
              ['', 'Automatic'],
              ['12', '12-hour'],
              ['24', '24-hour'],
            ] as const
          ).map(([v, label]) => (
            <button key={v || 'auto'} role="radio" aria-checked={s.clock === v} className={s.clock === v ? 'on' : ''} onClick={() => set({ clock: v })}>
              {label}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
