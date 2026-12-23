import { inviteText } from '../lib/invite'
import { useEffect, useRef, useState } from 'react'
import { Logo } from '../components/Logo'
import { UpdateBanner } from '../components/UpdateBanner'
import { createRoom, lookupMeeting } from '../lib/api'
import { isBrowser, recallHostKey } from '../lib/platform'
import { warmMediaServer } from '../lib/warmMediaServer'
import type { BellConfig, JoinIntent, Profile } from '../types'

type Props = {
  config: BellConfig | null
  profile: Profile
  connecting: boolean
  error: string | null
  /** Neutral news, e.g. "The host ended the class." — not a failure. */
  notice?: string | null
  onJoin: (intent: JoinIntent) => void
  /**
   * Forget who this machine belongs to. Not "edit your details": the person is
   * handing the Mac back, or it is a shared machine and the next class is
   * somebody else's. Zpot asks who you are again from scratch.
   */
  onSignOut: () => void
  /** Where recordings land, resolved by the main process. Empty in the browser. */
  recordingsFolder: string
  /**
   * Change that folder. Offered here and nowhere else: the question belongs
   * before a class, not in the middle of one, which is where the old "Save to"
   * button lived.
   */
  onChangeRecordingsFolder: () => void
}

const REMEMBER_KEY = 'bell.lobby'

function normalise(raw: string) {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    // Six for a one-off class, eight for a meeting room.
    .slice(0, 8)
}

/** A complete code of either kind. */
const isFullCode = (code: string) => code.length === 6 || code.length === 8

/**
 * The host's meeting rooms, kept on this machine.
 *
 * The server stores nothing about a room — its code is its own proof — so the
 * list of rooms a host has made, and the names they gave them, live here. A
 * host on another computer adds a room by typing its code into the field
 * below; it works from anywhere.
 */
type SavedRoom = { code: string; name: string }
const ROOMS_KEY = 'bell.meetingRooms'

function loadRooms(): SavedRoom[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(ROOMS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((r) => r && typeof r.code === 'string') : []
  } catch {
    return []
  }
}

function saveRooms(rooms: SavedRoom[]) {
  try {
    localStorage.setItem(ROOMS_KEY, JSON.stringify(rooms))
  } catch {
    /* storage off: the room still works, it just is not remembered here */
  }
}

/** ABCD-EFGH, for reading out. */
const prettyRoom = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

export function Lobby({
  config,
  profile,
  connecting,
  error,
  notice,
  onJoin,
  onSignOut,
  recordingsFolder,
  onChangeRecordingsFolder,
}: Props) {
  const [mode, setMode] = useState<'join' | 'host'>('join')
  const [className, setClassName] = useState('')
  /**
   * Prefilled with the key the last successful class used, so a host types it
   * once on this browser rather than before every lesson. Read as the initial
   * value only — once the field is on screen it belongs to whoever is typing.
   */
  const [hostKey, setHostKey] = useState(() => recallHostKey())
  /**
   * Prefilled from `?code=` when somebody followed a meeting link.
   *
   * TopBar's "Copy link" builds exactly that URL, so without this the link
   * drops people on an empty field and they retype a code they were just sent.
   * Read once, as the initial value, rather than in an effect — the field is
   * theirs from the first render, and an effect would overwrite whatever they
   * had already started typing.
   */
  const [code, setCode] = useState(() => {
    try {
      return normalise(new URLSearchParams(window.location.search).get('code') ?? '')
    } catch {
      return ''
    }
  })
  /**
   * The code the host wants to read out, kept apart from `code` above — that
   * one is what a participant types to get in, and sharing one field between
   * the two modes means switching tabs carries the wrong value across.
   */
  const [hostCode, setHostCode] = useState('')
  const [rooms, setRooms] = useState<SavedRoom[]>(() => loadRooms())
  const [newRoomName, setNewRoomName] = useState('')
  const [roomBusy, setRoomBusy] = useState(false)
  const [roomMessage, setRoomMessage] = useState('')
  /** Whether the code being looked up is a meeting room, for the hint. */
  const [isRoomPreview, setIsRoomPreview] = useState(false)

  /**
   * Which build this actually is.
   *
   * Shown because "did the update install?" turned out to be unanswerable from
   * inside the app — a .dmg that was downloaded but never dragged over the old
   * one looks exactly like one that was, and three releases went by before
   * anybody noticed the desktop app had not changed.
   */
  const [build, setBuild] = useState('')
  useEffect(() => {
    window.bell
      .appInfo()
      .then((info) => setBuild(info.version))
      .catch(() => undefined)
  }, [])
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
    setIsRoomPreview(false)
    if (mode !== 'join' || !isFullCode(code) || !config) return

    const controller = new AbortController()
    lookupRef.current = controller
    setChecking(true)
    const timer = window.setTimeout(async () => {
      const found = await lookupMeeting(config.tokenEndpoint, code, controller.signal, 'preview')
      // A real class: they are about to join it, so start opening the way.
      if (found) warmMediaServer(found.url)
      if (!controller.signal.aborted) {
        setPreview(found ? found.className : null)
        setIsRoomPreview(Boolean(found?.meetingRoom))
        setChecking(false)
      }
    }, code.length === 6 ? 80 : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [code, mode, config])

  // Both guard on `connecting`: these are also wired to Enter, which auto-
  // repeats while held, and each call opens a class or a connection.
  function startHosting() {
    if (connecting) return
    const name = className.trim() || config?.defaultClassName || 'Booking reading class'
    localStorage.setItem(REMEMBER_KEY, JSON.stringify({ className: name }))
    // An empty code means "you pick one" — the server generates it and answers
    // 409 if the one the host asked for is already running a class.
    onJoin({
      kind: 'host',
      className: name,
      hostKey: hostKey.trim(),
      code: isFullCode(hostCode) ? hostCode : undefined,
    })
  }

  /** Open one of the host's meeting rooms: same code as always. */
  function startRoom(room: SavedRoom) {
    if (connecting) return
    onJoin({ kind: 'host', className: room.name, hostKey: hostKey.trim(), code: room.code })
  }

  async function makeRoom() {
    if (roomBusy || !config) return
    const name = newRoomName.trim() || className.trim() || 'Meeting room'
    setRoomBusy(true)
    setRoomMessage('')
    try {
      const made = await createRoom(config.tokenEndpoint, {
        name,
        // The desktop app carries its key; the website asks for it above.
        hostKey: hostKey.trim() || config.hostKey,
      })
      const next = [{ code: made.code, name: made.name }, ...rooms]
      setRooms(next)
      saveRooms(next)
      setNewRoomName('')
      setRoomMessage(`“${made.name}” is ${prettyRoom(made.code)}. Share that code once — it works every day.`)
    } catch (err) {
      setRoomMessage(err instanceof Error ? err.message : 'The room could not be created.')
    } finally {
      setRoomBusy(false)
    }
  }

  function removeRoom(code: string) {
    const next = rooms.filter((r) => r.code !== code)
    setRooms(next)
    saveRooms(next)
  }

  function copyRoom(room: SavedRoom) {
    void navigator.clipboard?.writeText(inviteText(room.code, room.name)).catch(() => undefined)
    setRoomMessage(`Copied ${prettyRoom(room.code)} — students join with it under “Join a class”.`)
  }

  /**
   * Whether this build has to ask for the host key.
   *
   * The desktop app carries it in its config, set once by whoever installs
   * Zpot, so a host has nothing to type: they name the class and Zpot hands
   * back the code. The field only appears when the build has no key of its own
   * — the website, where a password shipped inside a page is not a password.
   *
   * The key itself is never skipped: `useBellRoom` sends
   * `intent.hostKey || config.hostKey`, so the server checks it either way.
   */
  const needsHostKey = !config?.hostKey

  function joinByCode() {
    if (connecting || !isFullCode(code)) return
    onJoin({ kind: 'joinee', code })
  }

  return (
    <section className="lobby">
      <div className="lobby-card">
        <div className="wordmark">
          <Logo className="wordmark-icon" />
          <div>
            <h1>Zpot</h1>
            <p>Meetings with the host's workspace at the centre.</p>
          </div>
        </div>

        <UpdateBanner />

        <div className="whoami">
          <div>
            <strong>{profile.name}</strong>
            <span>{profile.email}</span>
          </div>
          <button className="link" onClick={onSignOut}>
            Sign out
          </button>
        </div>

        {/* Desktop only: a website saves each recording through the browser's
            own save dialog, so there is no standing folder to show. */}
        {!isBrowser && recordingsFolder && (
          <div className="whoami">
            <div>
              <strong>Recordings</strong>
              <span>{recordingsFolder}</span>
            </div>
            <button className="link" onClick={onChangeRecordingsFolder}>
              Change
            </button>
          </div>
        )}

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
                maxLength={8}
                autoFocus
              />
              <p className={preview ? 'field-hint found' : 'field-hint'}>
                {checking || (isFullCode(code) && !config)
                  ? 'Checking…'
                  : preview
                    ? isRoomPreview
                      ? `“${preview}” — a meeting room. Join any time; if the host is not there yet, you wait inside.`
                      : `“${preview}”`
                    : code.length === 8
                      ? 'No meeting room with that code.'
                      : code.length === 6
                        ? 'No class with that code. A meeting room code has eight characters.'
                        : 'Six characters for a class, eight for a meeting room — from whoever is hosting.'}
              </p>
            </div>

            <button
              className="role-btn primary wide"
              disabled={!isFullCode(code) || connecting}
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
                onKeyDown={(e) => e.key === 'Enter' && startHosting()}
              />
            </div>

            {needsHostKey && (
              <div className="field">
                <label htmlFor="hostkey">Host key</label>
                <input
                  id="hostkey"
                  type="password"
                  value={hostKey}
                  onChange={(e) => setHostKey(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && startHosting()}
                  placeholder="Set by whoever runs the Zpot server"
                  autoComplete="off"
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="hostcode">Meeting code</label>
              <input
                id="hostcode"
                className="codebox"
                value={hostCode}
                onChange={(e) => setHostCode(normalise(e.target.value))}
                onKeyDown={(e) => e.key === 'Enter' && startHosting()}
                placeholder="Optional"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="field-hint">
                {hostCode.length === 0
                  ? 'Six characters, easy to read out — or leave it empty and Zpot picks a code for you. Or type a meeting room code to open that room.'
                  : hostCode.length === 6
                    ? `Your class will be ${hostCode}, unless another class is already using it.`
                    : hostCode.length === 8
                      ? `Opens meeting room ${prettyRoom(hostCode)} — students may already be waiting inside.`
                      : hostCode.length < 6
                        ? `Six characters — ${6 - hostCode.length} to go.`
                        : 'A meeting room code has eight characters.'}
              </span>
            </div>

            <button className="role-btn primary wide" disabled={connecting} onClick={startHosting}>
              <strong>{connecting ? 'Opening…' : 'Start the class'}</strong>
              <span>
                {hostCode.length === 6
                  ? `Participants join with ${hostCode}`
                  : hostCode.length === 8
                    ? `Participants join with ${prettyRoom(hostCode)}, as always`
                    : 'Zpot gives you a six-character code to read out to the class'}
              </span>
            </button>

            {/*
              Meeting rooms: a code made once and used every day. Students can
              join one before the host and wait inside; the host opens it with
              the same code each time. See handleCreateRoom on the server.
            */}
            <div className="rooms">
              <h3>Your meeting rooms</h3>
              {rooms.length === 0 ? (
                <p className="field-hint">
                  A meeting room keeps the same code every day — share it once. Students can join
                  before you and wait.
                </p>
              ) : (
                <ul className="room-list">
                  {rooms.map((room) => (
                    <li key={room.code}>
                      <div className="room-id">
                        <strong>{room.name}</strong>
                        <span className="room-code">{prettyRoom(room.code)}</span>
                      </div>
                      <button className="btn accent" disabled={connecting} onClick={() => startRoom(room)}>
                        Start
                      </button>
                      <button className="btn" onClick={() => copyRoom(room)}>
                        Copy
                      </button>
                      <button
                        className="link"
                        onClick={() => removeRoom(room.code)}
                        title="Forget this room on this computer. The code keeps working for anyone who has it."
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="room-new">
                <input
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void makeRoom()}
                  placeholder="Name, e.g. Grade 5 reading"
                  aria-label="New meeting room name"
                  autoComplete="off"
                />
                <button className="btn" disabled={roomBusy || !config} onClick={() => void makeRoom()}>
                  {roomBusy ? 'Creating…' : 'Create meeting room'}
                </button>
              </div>
              {roomMessage && <p className="field-hint found">{roomMessage}</p>}
            </div>
          </>
        )}

        {notice && !error && <p className="lobby-info">{notice}</p>}
        {error && <p className="lobby-error">{error}</p>}

        <p className="lobby-note">
          {isBrowser ? (
            <>
              Your browser will ask before it shares anything. A PDF opens straight into
              the workspace; a website has to be a tab you pick.
            </>
          ) : (
            <>
              Hosting needs Screen Recording permission, which macOS only grants from System
              Settings. Zpot will tell you if it is missing.
            </>
          )}
          {build && <> · Zpot {build}</>}
          {config && <> · Server: {config.tokenEndpoint}</>}
        </p>
      </div>
    </section>
  )
}
