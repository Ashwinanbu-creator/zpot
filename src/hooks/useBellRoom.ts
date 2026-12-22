import { watchMeetingNetwork } from '../lib/networkStats'
import { maskProfanity } from '../lib/profanity'
import { savedChroma, savedToChoice } from '../lib/defaultBackground'
import { chime, settingsStore } from '../lib/settings'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioPresets,
  ConnectionState,
  DisconnectReason,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type RemoteTrackPublication,
} from 'livekit-client'

import {
  createMeeting,
  endMeeting as endMeetingApi,
  fetchRoster,
  joinMeeting,
  removePerson,
  setAdmin,
  setMuted,
} from '../lib/api'
import {
  applyBackground,
  backgroundSupported,
  forgetBackground,
  type BackgroundChoice,
} from '../lib/background'
import { DEFAULT_CHROMA, sampleKeyColorFromTrack, type ChromaSettings } from '../lib/chromaKey'
import { recallHostKey, rememberHostKey } from '../lib/platform'
import { CHAT_FILE_TOPIC, MAX_CHAT_FILE_BYTES, decode, encode, type FilmCueWire } from '../lib/protocol'
import { rememberMediaServer, warmMediaServer } from '../lib/warmMediaServer'
import type {
  BellConfig,
  CaptionLine,
  ChatAttachment,
  ChatMessage,
  ClassState,
  JoinIntent,
  MeetingSession,
  PersonView,
  Profile,
  Reaction,
  Role,
  RosterEntry,
  SessionMode,
} from '../types'
import { IDLE_CLASS_STATE } from '../types'
import { roomKeyFor } from '../lib/workspaceStore'

export type RoomStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'

/**
 * Everyone in a Zpot class may speak and show their camera whenever they like.
 *
 * People arrive muted and with the camera off — arriving *live* is how a class
 * starts in chaos — but the microphone and camera buttons are theirs from the
 * first second. There is nothing to ask for and nobody to ask.
 *
 * What that costs at the top of the range: a thousand people who may publish is
 * cheap, since most of a class stays muted, but a thousand who actually unmute
 * is a thousand uplinks and 999 of them carrying room noise. LiveKit's adaptive
 * subscription keeps any one machine from drowning in it; keeping a big class
 * quiet is a teacher's job, not a permission's.
 */

/**
 * Above this headcount, arrivals and departures stop being announced in chat.
 *
 * In a class of twelve, "Priya joined" is useful. In a class of a thousand it is
 * a thousand messages that bury every real one, and a state update per message
 * for a list nobody can read at that speed.
 */
const ANNOUNCE_JOINS_UPTO = 25

/**
 * How often the participant list is rebuilt, at most.
 *
 * Every rebuild walks every participant and re-sorts. Active speakers alone
 * change several times a second, and at a thousand people an unthrottled rebuild
 * means tens of thousands of object allocations a second on the machine that is
 * also compositing and encoding the class. Coalescing to four times a second is
 * imperceptible on screen and the difference between a smooth class and a fan.
 */
const REFRESH_MS = 250

/** How long a floating reaction lives before it is dropped. */
const REACTION_TTL_MS = 4500

/** How long a caption stays on screen once nothing newer has arrived. */
const CAPTION_TTL_MS = 12_000
/** Lines visible at once. Captions are a band, not a transcript view. */
const CAPTION_MAX = 4
/**
 * Settled lines kept for the transcript file. An hour of continuous speech is
 * roughly a thousand; this is generous and still bounded, so a class left
 * running overnight cannot grow without limit.
 */
const TRANSCRIPT_MAX = 8000

/**
 * How many chat rows are kept.
 *
 * The log used to be unbounded, which in a two-hour class is a list that only
 * grows and is re-spread on every message, every reaction and every delete.
 * Five hundred is far more than anybody scrolls back through, and dropping from
 * the head means the rows people are actually reading are the ones kept.
 */
const MESSAGES_MAX = 500

/** Keep downloaded chat files bounded: each one may be up to 10 MB. */
const CACHED_CHAT_FILES_MAX = 30

/** SVG stays a downloadable file; displaying active markup from chat is unsafe. */
const SAFE_CHAT_IMAGE = /^image\/(?:png|jpe?g|gif|webp|avif)$/i

function attachmentKey(identity: string, id: string) {
  return `${identity}\u0000${id}`
}

function clearAttachmentCache(cache: Map<string, ChatAttachment>) {
  for (const attachment of cache.values()) {
    if (attachment.url) URL.revokeObjectURL(attachment.url)
  }
  cache.clear()
}

/**
 * How many recent deletes are remembered, to close one race.
 *
 * A delete and the message it refers to travel the same channel but not
 * necessarily from the same publisher, so the delete can land first. Without
 * this the message would arrive afterwards and undo the deletion.
 */
const DELETES_REMEMBERED = 200

/**
 * How many distinct emoji one message can carry.
 *
 * Enforced on every receiver, not trusted from the sender. The picker offers
 * the whole emoji set now, so without this cap one client could add a hundred
 * keys to somebody else's message and make the row grow on every screen.
 */
const MAX_EMOJI_PER_MSG = 8

/** Add or remove one person's emoji, dropping the key when nobody is left on it. */
function withReaction(
  current: Record<string, string[]> | undefined,
  emoji: string,
  who: string,
  on: boolean,
): Record<string, string[]> | undefined {
  const next = { ...(current ?? {}) }
  const list = next[emoji] ?? []
  if (on) {
    if (list.includes(who)) return current
    // Adding to an emoji already on the message is always allowed; opening a
    // ninth is not.
    if (list.length === 0 && Object.keys(next).length >= MAX_EMOJI_PER_MSG) return current
    next[emoji] = [...list, who]
  } else {
    const without = list.filter((identity) => identity !== who)
    if (without.length === list.length) return current
    // An empty key would render as a chip with a count of nothing.
    if (without.length === 0) delete next[emoji]
    else next[emoji] = without
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/** Every append goes through here, so the cap cannot be forgotten at one site. */
function appended(prev: ChatMessage[], next: ChatMessage): ChatMessage[] {
  const list = [...prev, next]
  return list.length > MESSAGES_MAX ? list.slice(list.length - MESSAGES_MAX) : list
}

/** While recording, the host republishes the clock this often. */
const STATE_HEARTBEAT_MS = 5000

/**
 * How long the speaker tile stays up after someone stops talking.
 *
 * The SFU drops a person from `activeSpeakers` the moment they go quiet, which
 * is correct as a measurement and useless as a display: a student who answers
 * "yes" is on screen for a third of a second, which is long enough to catch the
 * movement and not long enough to read the name. Holding the tile means the
 * class can look up *after* hearing something and still see who said it.
 *
 * Someone else speaking replaces the tile immediately — the hold only decides
 * how long an empty stage keeps the last face, never who wins a live one.
 */
const SPEAKER_HOLD_MS = 4000

function errText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Whether the SFU says this person is an admin.
 *
 * Read from LiveKit *attributes*, not metadata: attributes merge, so the token
 * service can set this flag without having to rewrite (and risk losing) the
 * role blob. Either way only a holder of the LiveKit API secret can write
 * them, which is what makes the badge worth drawing.
 */
function adminOf(p: Participant): boolean {
  return p.attributes?.admin === '1'
}

/**
 * Whether the SFU will accept a microphone track from this participant.
 *
 * An empty `canPublishSources` means "every source" when `canPublish` is true,
 * which is the default everyone joins with — so an empty list is permission,
 * not the absence of it. Getting that backwards would tell every host their own
 * microphone had been muted.
 */
function canPublishMic(p: Participant): boolean {
  const permissions = p.permissions
  if (!permissions) return true
  if (!permissions.canPublish) return false
  const sources = permissions.canPublishSources
  if (!sources || sources.length === 0) return true
  // TrackSource.MICROPHONE from @livekit/protocol, compared numerically:
  // livekit-client does not re-export that enum, and importing it directly
  // would mean depending on a package Zpot never declared.
  return sources.some((source) => Number(source) === 2)
}

function roleOf(p: Participant): Role {
  try {
    if (p.metadata) {
      const meta = JSON.parse(p.metadata) as { role?: Role }
      if (meta.role === 'host') return 'host'
    }
  } catch {
    /* metadata is not ours — treat as joinee */
  }
  return 'joinee'
}

function toPersonView(
  p: Participant,
  isLocal: boolean,
  speaking: Set<string>,
  roster: Map<string, RosterEntry>,
  lastSpoke: Map<string, number>,
  hiddenSelves: Set<string>,
  hands: Map<string, number>,
): PersonView {
  return {
    identity: p.identity,
    name: p.name || p.identity,
    // Populated only when the roster fetch succeeded, which only the host can do.
    email: roster.get(p.identity)?.email,
    role: roleOf(p),
    isLocal,
    micOn: p.isMicrophoneEnabled,
    camOn: p.isCameraEnabled,
    speaking: speaking.has(p.identity),
    audioLevel: p.audioLevel,
    lastSpokeAt: lastSpoke.get(p.identity) ?? 0,
    micAllowed: canPublishMic(p),
    selfHidden: hiddenSelves.has(p.identity),
    // When they raised it, or 0. A timestamp rather than a flag so the host can
    // take them in the order they asked — "who was first" is the only thing a
    // raised hand is really for.
    handRaisedAt: hands.get(p.identity) ?? 0,
    admin: adminOf(p),
  }
}

export function useBellRoom(config: BellConfig | null) {
  const roomRef = useRef<Room | null>(null)
  /** Per-class secret from the create response; authorises roster reads. */
  const serverModeRef = useRef(false)
  const modeRef = useRef<SessionMode>('class')
  const hostSecretRef = useRef<string>('')
  const rosterRef = useRef<Map<string, RosterEntry>>(new Map())
  /** Synchronous re-entrancy guard — see join(). */
  const joiningRef = useRef(false)
  /** So a broken roster is reported once, not on every participant join. */
  const rosterWarnedRef = useRef(false)
  /** True while this client is the one ending the class — see Disconnected. */
  const endingRef = useRef(false)
  /**
   * identity -> when they last had the floor. In a big class only a handful of
   * people can get a live video tile, and "spoke most recently" is a far better
   * rule for who that should be than alphabetical order.
   */
  const lastSpokeRef = useRef<Map<string, number>>(new Map())
  /** Coalesces participant-list rebuilds; see REFRESH_MS. */
  const refreshTimerRef = useRef(0)
  /** Monotonic, so two sends in one millisecond cannot share an id. */
  const seqRef = useRef(0)
  /** msgId -> who deleted it, and with what authority. See DELETES_REMEMBERED. */
  const deletedRef = useRef<
    Map<string, { by: string; as: 'sender' | 'host' | 'admin' | 'none' }>
  >(new Map())
  /** Received and locally-sent files, keyed by their SFU-stamped sender and stream id. */
  const attachmentCacheRef = useRef<Map<string, ChatAttachment>>(new Map())
  /** Last known answer to "may I open my microphone", to notice a change. */
  const micAllowedRef = useRef(true)
  /**
   * Identities who asked not to be shown to the other students.
   *
   * A ref for the refresh path plus a counter for the memo below: the derived
   * camera map has to recompute when this changes, and a Set mutated in place
   * cannot be a dependency.
   */
  const hiddenSelvesRef = useRef<Set<string>>(new Set())
  /** identity -> when their hand went up. Absent means it is down. */
  const handsRef = useRef<Map<string, number>>(new Map())
  /**
   * Who in the room is reading subtitles.
   *
   * While this is non-empty everybody captions their own speech, so that the
   * people reading have something to translate. While it is empty nothing runs
   * — no recogniser, and on most browsers no audio leaving the machine.
   */
  const subtitleReadersRef = useRef<Set<string>>(new Set())
  const [subtitlesWanted, setSubtitlesWanted] = useState(false)
  const handUpRef = useRef(0)
  const [hiddenVersion, setHiddenVersion] = useState(0)
  /** Whether *we* are hidden, so it can be re-announced to a late joiner. */
  const selfHiddenRef = useRef(false)
  /**
   * An admin's granted secret, if the host gave us one.
   *
   * A ref and never state: it is a credential, not something to render, and
   * putting it in state would put it in a React tree somebody can inspect.
   */
  const adminSecretRef = useRef('')

  const [status, setStatus] = useState<RoomStatus>('idle')
  const [error, setError] = useState<string | null>(null)

  const [role, setRole] = useState<Role>('joinee')
  const [meeting, setMeeting] = useState<MeetingSession | null>(null)
  const [localIdentity, setLocalIdentity] = useState('')

  const [people, setPeople] = useState<PersonView[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [reactions, setReactions] = useState<Reaction[]>([])
  const [captions, setCaptions] = useState<CaptionLine[]>([])
  /** Watch party: film subtitle lines from the host, by id, sent ahead of time. */
  const [filmCues, setFilmCues] = useState<FilmCueWire[]>([])
  /** Watch party: the host's film clock, stamped with when it arrived here. */
  const [filmClock, setFilmClock] = useState<{ t: number; playing: boolean; rx: number } | null>(null)
  const [micOn, setMicOn] = useState(false)
  const [camOn, setCamOn] = useState(false)
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [ending, setEnding] = useState(false)
  /** What the host has switched on. Mirrored to everyone over the data channel. */
  const [classState, setClassState] = useState<ClassState>(IDLE_CLASS_STATE)
  /** Shown back in the lobby after the host closes the class. */
  const [endedMessage, setEndedMessage] = useState<string | null>(null)

  /** The host's composited workspace, as seen by a joinee. */
  const [workspaceTrack, setWorkspaceTrack] = useState<Track | null>(null)
  /** Camera tracks by identity, for the filmstrip and the speaker tile. */
  const [cameraTracks, setCameraTracks] = useState<Record<string, Track>>({})
  /** Anybody's screen share, by identity — a meeting lets everyone share. */
  const [screenTracks, setScreenTracks] = useState<Record<string, Track>>({})
  /** Our own camera, for the self-view in the corner. */
  const [localCameraTrack, setLocalCameraTrack] = useState<Track | null>(null)
  /**
   * What is behind you: nothing, blurred, or a picture.
   *
   * Everybody's, not the host's alone — a participant taking a class from a
   * kitchen has the same reason to want it as the person teaching.
   */
  const [background, setBackgroundState] = useState<BackgroundChoice>({ mode: 'none' })
  /** null until the first look; see backgroundSupported(). */
  const [backgroundOk, setBackgroundOk] = useState<boolean | null>(null)
  const [backgroundBusy, setBackgroundBusy] = useState(false)
  /**
   * How you are told apart from your room: by colour, or automatically.
   *
   * Off by default and deliberately so — this is applied to the track the
   * class receives, not to a preview, so a host who never hung a green sheet
   * must not have one keyed out of their picture.
   */
  const [chroma, setChromaState] = useState<ChromaSettings>({
    ...DEFAULT_CHROMA,
    enabled: false,
  })
  /**
   * Bumped whenever an audio track appears or disappears. The recorder watches
   * this to keep its mix in step with who is actually in the room, without the
   * hook needing to know a recorder exists.
   */
  const [audioEpoch, setAudioEpoch] = useState(0)

  const rememberAttachment = useCallback((identity: string, attachment: ChatAttachment) => {
    const cache = attachmentCacheRef.current
    const key = attachmentKey(identity, attachment.id)
    const replaced = cache.get(key)
    if (replaced?.url) URL.revokeObjectURL(replaced.url)
    cache.delete(key)
    cache.set(key, attachment)

    while (cache.size > CACHED_CHAT_FILES_MAX) {
      const oldest = cache.entries().next().value as [string, ChatAttachment] | undefined
      if (!oldest) break
      cache.delete(oldest[0])
      if (oldest[1].url) URL.revokeObjectURL(oldest[1].url)
    }

    setMessages((prev) =>
      prev.map((message) =>
        message.fromIdentity === identity && message.attachment?.id === attachment.id
          ? { ...message, attachment }
          : message,
      ),
    )
  }, [])

  /** Settled caption lines, for the transcript written beside a recording. */
  const transcriptRef = useRef<CaptionLine[]>([])
  /**
   * How many lines have been dropped off the front of the log.
   *
   * The log is bounded, so its indices shift when it is trimmed. A reader that
   * remembered "I have consumed the first N" would silently re-read lines after
   * the first trim; adding this back makes the reader's position absolute and
   * the trimming invisible to it.
   */
  const transcriptDroppedRef = useRef(0)
  const [transcriptVersion, setTranscriptVersion] = useState(0)

  const refreshPeople = useCallback(() => {
    const room = roomRef.current
    if (!room) return
    const speaking = new Set(room.activeSpeakers.map((p) => p.identity))
    const roster = rosterRef.current
    const lastSpoke = lastSpokeRef.current
    const hiddenSelves = hiddenSelvesRef.current

    const list: PersonView[] = [
      toPersonView(room.localParticipant, true, speaking, roster, lastSpoke, hiddenSelves, handsRef.current),
      ...Array.from(room.remoteParticipants.values()).map((p) =>
        toPersonView(p, false, speaking, roster, lastSpoke, hiddenSelves, handsRef.current),
      ),
    ]
    // Host first, then everyone else alphabetically. Stable ordering matters
    // when somebody is scanning the list for one name.
    list.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'host' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    setPeople(list)
    setMicOn(room.localParticipant.isMicrophoneEnabled)
    setCamOn(room.localParticipant.isCameraEnabled)
  }, [])

  /** Rebuild soon, but no more often than REFRESH_MS. */
  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current) return
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = 0
      refreshPeople()
    }, REFRESH_MS)
  }, [refreshPeople])

  const pushSystem = useCallback((text: string) => {
    setMessages((prev) =>
      appended(prev, {
        id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        from: 'Zpot',
        fromIdentity: '',
        role: 'joinee',
        text,
        at: Date.now(),
        system: true,
      }),
    )
  }, [])

  /* ---------------------------------------------------------------- *
   * Roster (host only)
   * ---------------------------------------------------------------- */

  const refreshRoster = useCallback(async () => {
    const room = roomRef.current
    if (!config || !room || !hostSecretRef.current) return
    try {
      const entries = await fetchRoster(config.tokenEndpoint, {
        room: room.name,
        hostSecret: hostSecretRef.current,
      })
      rosterRef.current = new Map(entries.map((e) => [e.identity, e]))
      rosterWarnedRef.current = false
      refreshPeople()
    } catch (err) {
      // Not fatal — the class runs fine without emails. But say so once, or a
      // misconfigured server looks identical to a class where nobody has one.
      if (!rosterWarnedRef.current) {
        rosterWarnedRef.current = true
        pushSystem(`Participant details could not be loaded: ${errText(err)}`)
      }
    }
  }, [config, refreshPeople, pushSystem])

  /* ---------------------------------------------------------------- *
   * Sending
   * ---------------------------------------------------------------- */

  const publish = useCallback(
    async (packet: Parameters<typeof encode>[0], reliable = true) => {
      const room = roomRef.current
      if (!room) return
      try {
        await room.localParticipant.publishData(encode(packet), { reliable })
      } catch {
        // A dropped packet is not worth interrupting a class over. Chat echoes
        // locally first, captions are superseded within a second, and class
        // state is republished on a heartbeat.
      }
    },
    [],
  )

  /**
   * Host -> everyone: what is switched on right now.
   *
   * Data messages are not replayed to late arrivals, so this is also called
   * whenever somebody joins. Without that, a participant who arrives ten minutes
   * into a recorded class is never told it is being recorded.
   */
  const broadcastState = useCallback(
    (state: ClassState) => {
      void publish({ kind: 'state', ...state }, true)
    },
    [publish],
  )

  /* ---------------------------------------------------------------- *
   * Join / leave
   * ---------------------------------------------------------------- */

  const join = useCallback(
    async (intent: JoinIntent, profile: Profile) => {
      if (!config) throw new Error('Configuration has not loaded yet.')
      // Must be synchronous: roomRef is not set until after the token round
      // trip, and Enter auto-repeats. Without this, holding the key in the lobby
      // opens a new class — and a new connection — about thirty times a second.
      if (joiningRef.current || roomRef.current) return
      joiningRef.current = true

      setStatus('connecting')
      setError(null)
      setEndedMessage(null)
      endingRef.current = false
      clearAttachmentCache(attachmentCacheRef.current)
      setMessages([])
      deletedRef.current = new Map()
      setReactions([])
      setCaptions([])
      setClassState(IDLE_CLASS_STATE)
      transcriptRef.current = []
      transcriptDroppedRef.current = 0
      rosterRef.current = new Map()

      // Starts now, finishes while the token request below is in flight.
      warmMediaServer(config.livekitUrl)

      let session: MeetingSession
      try {
        session =
          intent.kind === 'host'
            ? await createMeeting(config.tokenEndpoint, {
                className: intent.className,
                // The desktop build carries the key in its config; the browser
                // build has the host type it, because a password shipped inside
                // a website is not a password.
                hostKey: intent.hostKey || recallHostKey() || config.hostKey,
                code: intent.code,
                roomKey: roomKeyFor(intent.code),
                profile,
                mode: intent.mode,
              })
            : await joinMeeting(config.tokenEndpoint, { code: intent.code, profile })
      } catch (err) {
        joiningRef.current = false
        setStatus('error')
        setError(errText(err))
        throw err
      }

      // A 2.x server neither stores nor returns the mode. The host knows what
      // it asked for; guests learn it from the host's 'mode' packet.
      serverModeRef.current = !!session.mode
      if (!session.mode && intent.kind === 'host') session = { ...session, mode: intent.mode ?? 'class' }
      modeRef.current = (session.mode ?? 'class') as SessionMode
      hostSecretRef.current = session.hostSecret ?? ''
      rosterWarnedRef.current = false

      // The server accepted this key, so it is worth keeping: the next class
      // prefills instead of asking. Deliberately after the await rather than at
      // the point it was typed — a rejected key must not be remembered.
      if (intent.kind === 'host' && intent.hostKey) rememberHostKey(intent.hostKey)

      try {
        const room = new Room({
          /**
           * Two defaults had to go.
           *
           * `pixelDensity` defaults to 1 unless the display ratio is strictly
           * greater than 2 — a Retina Mac is exactly 2 — so a client asked the
           * SFU for the CSS size of its video element, around 1080x600, for a
           * surface with four times that many real pixels. 'screen' asks for
           * what the display can actually resolve, which is what keeps a
           * viewer on the top layer instead of a soft one.
           *
           * `pauseVideoInBackground` defaults to true: a participant whose
           * window is hidden has their subscription paused, and on return the
           * decoder waits for the next keyframe — a freeze, then a smear.
           * That is the glitch a viewer notices most, so it is off.
           */
          adaptiveStream: { pixelDensity: 'screen', pauseVideoInBackground: false },
          // Only forward layers somebody is actually watching. At a thousand
          // people this is the difference between a usable class and a fan.
          dynacast: true,
          videoCaptureDefaults: {
            resolution: { width: 640, height: 360, frameRate: 24 },
            ...(settingsStore.get().camId ? { deviceId: settingsStore.get().camId } : {}),
          },
          audioCaptureDefaults: {
            ...(settingsStore.get().micId ? { deviceId: settingsStore.get().micId } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            // A bare value is `ideal`, not `exact`, so this is a preference —
            // hence forceStereo below, which is the part that binds.
            channelCount: 1,
          },
          publishDefaults: {
            videoSimulcastLayers: [],
            /**
             * 32 kbps mono Opus, up from the 24 kbps of AudioPresets.speech.
             *
             * 24 kbps is enough to be understood and not enough to be
             * comfortable for an hour: sibilants smear and a room's reverb
             * turns to gravel. The extra 8 kbps per speaker is nothing next to
             * the video, and this is the one stream nobody can look away from.
             */
            audioPreset: { maxBitrate: 32_000 },
            /**
             * Never publish stereo, whatever the device claims.
             *
             * LiveKit treats a device reporting two channels as stereo input,
             * which would split the ceiling above across two channels and halve
             * what each one gets. A classroom microphone has nothing to say in
             * stereo.
             */
            forceStereo: false,
            /**
             * Skip transmitting during silence — for the class, but not for the
             * host.
             *
             * In a class of a thousand almost everyone is silent almost always,
             * so DTX is most of the saving. The host is the exception: they
             * talk all lesson, and every pause makes the receiver re-prime its
             * jitter buffer, which costs the first consonant of the next
             * sentence. One continuous uplink is a fair price for the one voice
             * everybody is listening to.
             */
            dtx: intent.kind !== 'host',
            // Redundant audio encoding — lost packets are reconstructed instead
            // of heard as a gap. Cheap insurance on home Wi-Fi.
            red: true,
            // Keep the mic track alive while muted so unmuting is instant
            // rather than a device-open round trip mid-sentence.
            stopMicTrackOnMute: false,
          },
        })
        roomRef.current = room
        wireRoomEvents(room)
        registerChatFileHandler(room)

        await room.connect(session.url || config.livekitUrl, session.token)
        rememberMediaServer(session.url)

        setMeeting(session)
        // Start from the grant we actually arrived with, so a watch-party
        // viewer (no microphone by design) is not told a moderator muted them.
        micAllowedRef.current = canPublishMic(room.localParticipant)
        setRole(roleOf(room.localParticipant))
        setLocalIdentity(room.localParticipant.identity)
        setStatus('connected')
        setAudioBlocked(!room.canPlaybackAudio)
        refreshPeople()
        pushSystem(
          intent.kind === 'host'
            ? `“${session.className}” is open. Share the code ${session.code} to let people in.`
            : `You joined “${session.className}”.`,
        )
      } catch (err) {
        roomRef.current?.disconnect()
        roomRef.current = null
        joiningRef.current = false
        setStatus('error')
        setError(errText(err))
        throw err
      } finally {
        joiningRef.current = false
      }

      // Opening the devices is a *separate* failure domain. If another app is
      // holding the webcam, the right outcome is joining without video — not
      // being thrown out of a meeting we are already connected to.
      const room = roomRef.current
      if (!room) return

      const prefs = settingsStore.get()
      if (prefs.speakerId) {
        room.switchActiveDevice('audiooutput', prefs.speakerId).catch(() => undefined)
      }
      if (intent.kind === 'host') {
        if (prefs.startMicOn) {
          try {
            await room.localParticipant.setMicrophoneEnabled(true)
          } catch (err) {
            pushSystem(`Your microphone could not be opened: ${errText(err)}`)
          }
        } else {
          pushSystem('Your microphone starts muted (Settings → Audio). Unmute when you are ready.')
        }
        // The host's camera is published through the composited workspace track,
        // so the host does not also publish a raw camera feed — it would be a
        // second copy of the same face on everyone's downlink.
      } else {
        if (session.mode === 'meeting' && prefs.joinCamOnInMeeting) {
          room.localParticipant.setCameraEnabled(true).catch(() => undefined)
        }
        // Everyone may speak, so the only thing worth saying is that the
        // microphone starts closed. Arriving live is how a class starts in
        // chaos; arriving muted with a button that works is not.
        pushSystem(
          session.mode === 'watch'
            ? 'Enjoy the show. Chat and reactions are open — press Talk to speak, and turn your camera on if you like.'
            : 'You are in. Your microphone and camera are yours — unmute whenever you like.',
        )
      }
      // Start with the background chosen in Settings → Video & effects.
      void savedToChoice().then(async (choice) => {
        if (choice.mode === 'none' || !(await backgroundSupported())) return
        setChromaState(savedChroma())
        setBackgroundState(choice)
      })
      refreshPeople()
      if (intent.kind === 'host') {
        refreshRoster()
        void publish({ kind: 'mode', mode: modeRef.current }, true)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, refreshPeople, pushSystem, refreshRoster],
  )

  const leave = useCallback(async () => {
    const room = roomRef.current
    roomRef.current = null
    joiningRef.current = false
    hostSecretRef.current = ''
    adminSecretRef.current = ''
    rosterRef.current = new Map()
    lastSpokeRef.current = new Map()
    transcriptRef.current = []
    window.clearTimeout(refreshTimerRef.current)
    refreshTimerRef.current = 0
    setStatus('idle')
    setPeople([])
    setMessages([])
    clearAttachmentCache(attachmentCacheRef.current)
    deletedRef.current = new Map()
    hiddenSelvesRef.current = new Set()
    handsRef.current = new Map()
    subtitleReadersRef.current = new Set()
    setSubtitlesWanted(false)
    handUpRef.current = 0
    selfHiddenRef.current = false
    setReactions([])
    setCaptions([])
    setFilmCues([])
    setFilmClock(null)
    setClassState(IDLE_CLASS_STATE)
    setMeeting(null)
    setWorkspaceTrack(null)
    setCameraTracks({})
    setScreenTracks({})
    setLocalCameraTrack(null)
    await room?.disconnect()
  }, [])

  /* ---------------------------------------------------------------- *
   * Events
   * ---------------------------------------------------------------- */

  function wireRoomEvents(room: Room) {
    const onChange = () => scheduleRefresh()
    const isHost = () => roleOf(room.localParticipant) === 'host'

    room
      .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
        if (room.remoteParticipants.size + 1 <= ANNOUNCE_JOINS_UPTO) {
          pushSystem(`${p.name || p.identity} joined.`)
          if (settingsStore.get().joinSound) chime('join')
        }
        scheduleRefresh()
        if (isHost()) {
          void publish({ kind: 'mode', mode: modeRef.current }, true)
          // A new arrival means a new roster row with their email on it — and
          // somebody who has not been told whether the class is being recorded.
          refreshRoster()
          broadcastState(classStateRef.current)
        }
        // Data is not replayed, so somebody who hid themselves before this
        // person arrived has to say so again or they would show up on the new
        // screen.
        if (selfHiddenRef.current) {
          void publish({ kind: 'selfhide', on: true }, true)
        }
        // Same reason: a reader who switched subtitles on before this person
        // arrived would get nothing from them, because the new arrival has no
        // idea anybody is reading.
        if (readingSubtitlesRef.current) {
          void publish({ kind: 'subtitles', wants: true, at: Date.now() }, true)
        }
        // Same reasoning: a hand raised before this person arrived is invisible
        // to them until it is said again.
        if (handUpRef.current) {
          void publish({ kind: 'hand', on: true, at: handUpRef.current }, true)
        }
      })
      .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
        if (room.remoteParticipants.size + 1 <= ANNOUNCE_JOINS_UPTO) {
          pushSystem(`${p.name || p.identity} left.`)
        }
        if (hiddenSelvesRef.current.delete(p.identity)) setHiddenVersion((n) => n + 1)
        // A hand belonging to somebody who has gone would sit in the queue for
        // the rest of the class.
        if (handsRef.current.delete(p.identity)) setHiddenVersion((n) => n + 1)
        // A reader who has gone should not keep everyone else's recogniser on.
        if (subtitleReadersRef.current.delete(p.identity)) {
          setSubtitlesWanted(subtitleReadersRef.current.size > 0)
        }
        setCameraTracks((prev) => {
          if (!prev[p.identity]) return prev
          const next = { ...prev }
          delete next[p.identity]
          return next
        })
        scheduleRefresh()
      })
      .on(RoomEvent.TrackMuted, onChange)
      .on(RoomEvent.TrackUnmuted, onChange)
      .on(RoomEvent.ParticipantMetadataChanged, onChange)
      // The admin badge rides in attributes, so the register redraws when the
      // host appoints somebody.
      .on(RoomEvent.ParticipantAttributesChanged, onChange)
      /**
       * Somebody's publish grant changed — for us, that is a moderator muting
       * or unmuting us. The microphone button has to follow, and the person
       * deserves to be told why it moved: LiveKit's own mute event carries no
       * actor, and this is the only signal there is.
       */
      .on(RoomEvent.ParticipantPermissionsChanged, () => {
        // No publishing at all is a watch-party audience, not a moderator's mute.
        if (room.localParticipant.permissions?.canPublish === false) {
          micAllowedRef.current = false
          return
        }
        const allowed = canPublishMic(room.localParticipant)
        const had = micAllowedRef.current
        micAllowedRef.current = allowed
        if (had && !allowed) {
          pushSystem('A moderator turned your microphone off.')
        } else if (!had && allowed) {
          // Deliberately not "turned back on". The SFU will accept their
          // microphone again, but nobody can switch on somebody else's
          // microphone — LiveKit refuses remote unmute — so the last tap is
          // theirs and the wording has to say so.
          pushSystem('A moderator allowed your microphone again — unmute when you are ready.')
        }
        scheduleRefresh()
      })

      .on(RoomEvent.LocalTrackPublished, (pub: LocalTrackPublication) => {
        if (pub.source === Track.Source.Camera && pub.track) setLocalCameraTrack(pub.track)
        if (pub.source === Track.Source.Microphone) setAudioEpoch((n) => n + 1)
        scheduleRefresh()
      })
      .on(RoomEvent.LocalTrackUnpublished, (pub: LocalTrackPublication) => {
        if (pub.source === Track.Source.Camera) setLocalCameraTrack(null)
        if (pub.source === Track.Source.Microphone) setAudioEpoch((n) => n + 1)
        scheduleRefresh()
      })

      .on(
        RoomEvent.TrackSubscribed,
        (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
          if (track.kind === Track.Kind.Audio) {
            // livekit-client does not play remote audio for you. Attaching with
            // no argument creates a detached <audio> element and starts it —
            // without this, everybody joins to silence.
            track.attach()
            setAudioEpoch((n) => n + 1)
            return scheduleRefresh()
          }
          if (track.kind !== Track.Kind.Video) return scheduleRefresh()
          if (pub.source === Track.Source.ScreenShare) {
            setScreenTracks((prev) => ({ ...prev, [participant.identity]: track }))
          }
          if (pub.source === Track.Source.ScreenShare && roleOf(participant) === 'host') {
            setWorkspaceTrack(track)
          } else if (pub.source === Track.Source.Camera) {
            setCameraTracks((prev) => ({ ...prev, [participant.identity]: track }))
          }
          scheduleRefresh()
        },
      )
      .on(
        RoomEvent.TrackUnsubscribed,
        (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
          if (track.kind === Track.Kind.Audio) {
            track.detach().forEach((el) => el.remove())
            setAudioEpoch((n) => n + 1)
            return scheduleRefresh()
          }
          if (pub.source === Track.Source.ScreenShare) {
            setWorkspaceTrack((cur) => (cur === track ? null : cur))
            setScreenTracks((prev) => {
              const next = { ...prev }
              if (next[participant.identity] === track) delete next[participant.identity]
              return next
            })
          } else if (pub.source === Track.Source.Camera) {
            setCameraTracks((prev) => {
              const next = { ...prev }
              if (next[participant.identity] === track) delete next[participant.identity]
              return next
            })
          }
          scheduleRefresh()
        },
      )

      .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        // Recorded immediately rather than inside the throttled rebuild: the
        // whole point of "who spoke most recently" is catching the person who
        // said one short thing, and a 250ms window would miss them.
        const now = Date.now()
        for (const speaker of speakers) lastSpokeRef.current.set(speaker.identity, now)
        scheduleRefresh()
      })

      .on(RoomEvent.DataReceived, (payload: Uint8Array, participant?: RemoteParticipant) => {
        const packet = decode(payload)
        if (!packet) return
        // Identity always comes from the SFU, never from the packet body — a
        // client can claim anything it likes about who it is.
        const fromIdentity = participant?.identity ?? ''
        const fromName = participant?.name || participant?.identity || 'Someone'
        const senderIsHost = participant ? roleOf(participant) === 'host' : false
        /**
         * An admin the host appointed, as the SFU reports them.
         *
         * Read from attributes exactly like the badge in the register, which
         * is what makes it safe to act on: only a holder of the LiveKit API
         * secret can write them, so a client cannot promote itself by sending
         * a packet that says it is an admin.
         */
        const senderIsAdmin = participant ? adminOf(participant) : false

        switch (packet.kind) {
          case 'chat': {
            if (!fromIdentity) return
            if (settingsStore.get().chatSound) chime('chat')
            setMessages((prev) => {
              // A hostile client can repeat an id; an honest one cannot. Either
              // way a duplicate would make `findIndex` ambiguous for the action
              // packets below, so it is dropped here.
              if (prev.some((m) => m.fromIdentity === fromIdentity && m.id === packet.id)) {
                return prev
              }
              const message: ChatMessage = {
                ...packet,
                fromIdentity,
                role: senderIsHost ? 'host' : 'joinee',
              }
              if (packet.attachment) {
                const received = attachmentCacheRef.current.get(
                  attachmentKey(fromIdentity, packet.attachment.id),
                )
                if (received) message.attachment = received
              }
              // The delete may have overtaken the message it refers to — both
              // ride the same channel but not necessarily from the same
              // publisher. Without this the row would come back from the dead.
              const pending = deletedRef.current.get(packet.id)
              const allowed =
                pending &&
                (pending.by === fromIdentity || pending.as === 'host' || pending.as === 'admin')
              if (pending && allowed) {
                message.text = ''
                message.deletedBy =
                  pending.by === fromIdentity ? 'sender' : pending.as === 'admin' ? 'admin' : 'host'
              }
              return appended(prev, message)
            })
            return
          }

          /**
           * Authorised against the STORED row, not against anything in the
           * packet: `mine` compares the message's own SFU-stamped author to the
           * SFU-stamped sender of this packet. A participant can therefore only
           * blank their own row, and only the host can blank somebody else's.
           * There is no field here for an attacker to fill in.
           */
          case 'delete': {
            if (!fromIdentity) return
            deletedRef.current.set(packet.msgId, {
              by: fromIdentity,
              as: senderIsHost ? 'host' : senderIsAdmin ? 'admin' : 'none',
            })
            if (deletedRef.current.size > DELETES_REMEMBERED) {
              const oldest = deletedRef.current.keys().next().value
              if (oldest !== undefined) deletedRef.current.delete(oldest)
            }
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== packet.msgId || m.system || m.deletedBy) return m
                const mine = m.fromIdentity === fromIdentity
                if (!mine && !senderIsHost && !senderIsAdmin) return m
                return {
                  ...m,
                  text: '',
                  deletedBy: mine ? 'sender' : senderIsHost ? 'host' : 'admin',
                }
              }),
            )
            return
          }

          /**
           * "You are an admin, here is your secret."
           *
           * Only the token service can send this: it goes through the SFU to a
           * single destination identity, and a participant cannot address one.
           * Even so, the packet itself confers nothing — it is a hint that the
           * server will accept moderation calls carrying this secret. Every
           * decision is still made server-side, so a client that invents one
           * gains exactly nothing.
           */
          case 'selfhide': {
            if (!fromIdentity) return
            if (packet.on) hiddenSelvesRef.current.add(fromIdentity)
            else hiddenSelvesRef.current.delete(fromIdentity)
            setHiddenVersion((n) => n + 1)
            scheduleRefresh()
            return
          }

          /**
           * A hand, up or down.
           *
           * Keyed on the SFU-stamped sender, never on anything in the packet, so
           * nobody can raise or lower somebody else's hand.
           */
          case 'subtitles': {
            if (!fromIdentity) return
            if (packet.wants) subtitleReadersRef.current.add(fromIdentity)
            else subtitleReadersRef.current.delete(fromIdentity)
            setSubtitlesWanted(subtitleReadersRef.current.size > 0)
            return
          }

          case 'hand': {
            if (!fromIdentity) return
            if (packet.on) {
              if (!handsRef.current.has(fromIdentity)) {
                handsRef.current.set(fromIdentity, packet.at || Date.now())
                /**
                 * Say so in chat as well as on their tile.
                 *
                 * A badge on a face only works for somebody looking at the
                 * faces, and the host is usually reading chat or teaching. A
                 * line here is the one thing that reaches them wherever they
                 * are. Local only — nothing is published, so the student is not
                 * announced twice on everybody else's screen.
                 */
                pushSystem(`${fromName} raised their hand.`)
              }
            } else {
              handsRef.current.delete(fromIdentity)
            }
            setHiddenVersion((n) => n + 1)
            scheduleRefresh()
            return
          }

          case 'mod-grant':
            adminSecretRef.current = packet.secret
            pushSystem('The host made you an admin. You can mute or remove people.')
            return

          /**
           * The reactor is always `fromIdentity`, so nobody can react on
           * somebody else's behalf. The emoji was checked against the allowlist
           * in `decode`, which is what bounds a row to five keys.
           */
          case 'msgreact': {
            if (!fromIdentity) return
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== packet.msgId || m.system) return m
                return { ...m, reactions: withReaction(m.reactions, packet.emoji, fromIdentity, packet.on) }
              }),
            )
            return
          }

          case 'reaction': {
            const reaction: Reaction = {
              id: packet.id,
              emoji: packet.emoji,
              from: fromName,
              at: packet.at,
            }
            setReactions((prev) => [...prev, reaction])
            window.setTimeout(
              () => setReactions((prev) => prev.filter((r) => r.id !== reaction.id)),
              REACTION_TTL_MS,
            )
            return
          }

          case 'caption':
            addCaption({
              id: packet.id,
              fromIdentity,
              from: fromName,
              text: packet.text,
              final: packet.final,
              /**
               * Stamped on arrival, deliberately — not `packet.at`.
               *
               * The TTL sweep compares this against our own clock. Taking the
               * sender's meant that one participant with a slow clock had
               * every caption they sent filtered out the instant it landed, on
               * every other machine in the class: they saw their own words
               * fine and nobody else saw anything, with no error anywhere.
               */
              at: Date.now(),
              lang: packet.lang,
            })
            return

          case 'filmcue':
            if (!senderIsHost) return
            setFilmCues((prev) => {
              const map = new Map(prev.map((c) => [c.id, c]))
              for (const c of packet.cues) map.set(c.id, { ...c, text: maskProfanity(c.text) })
              // Keep a film's worth, oldest out first.
              return [...map.values()].sort((x, y) => x.start - y.start).slice(-1500)
            })
            return

          case 'filmclock':
            if (!senderIsHost) return
            setFilmClock({ t: packet.t, playing: packet.playing, rx: performance.now() })
            return

          case 'mode':
            if (!senderIsHost || serverModeRef.current) return
            modeRef.current = packet.mode
            setMeeting((m) => (m && m.mode !== packet.mode ? { ...m, mode: packet.mode } : m))
            return

          case 'state':
            // Only the host decides this. Anyone else claiming the class is
            // paused is ignored outright.
            if (!senderIsHost) return
            setClassState({
              paused: packet.paused,
              recording: packet.recording,
              recordedMs: packet.recordedMs,
              captions: packet.captions,
            })
            return
        }
      })

      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        // Chromium can refuse to start audio without a user gesture. Surface it
        // rather than leaving people wondering why the room is silent.
        setAudioBlocked(!room.canPlaybackAudio)
      })

      .on(RoomEvent.ConnectionStateChanged, (state: ConnectionState) => {
        if (state === ConnectionState.Reconnecting) setStatus('reconnecting')
        else if (state === ConnectionState.Connected) setStatus('connected')
      })

      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        roomRef.current = null
        setStatus('idle')
        setPeople([])
        setWorkspaceTrack(null)
        setCameraTracks({})
        setScreenTracks({})
        setLocalCameraTrack(null)
        // The track the effect was bound to is going away with the room.
        forgetBackground()
        if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
          setError('You were signed in from another window.')
          setStatus('error')
        } else if (
          reason === DisconnectReason.ROOM_DELETED ||
          reason === DisconnectReason.ROOM_CLOSED
        ) {
          // This is how a participant finds out the host pressed End. The host
          // gets it too — the SFU pushes it the instant deleteRoom runs, often
          // before their own HTTP call resolves — so don't tell the host that
          // somebody else closed their class.
          if (!endingRef.current) setEndedMessage(modeRef.current === 'class' ? 'The host ended the class.' : modeRef.current === 'watch' ? 'The watch party has ended.' : 'The meeting has ended.')
        } else if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
          // Without this branch, being removed looks exactly like pressing
          // Leave: the class simply vanishes with no explanation.
          setEndedMessage('You were removed from the session.')
        }
      })
  }

  function registerChatFileHandler(room: Room) {
    room.registerByteStreamHandler(CHAT_FILE_TOPIC, (reader, { identity }) => {
      void (async () => {
        const chunks: Uint8Array[] = []
        let bytes = 0
        const controller = new AbortController()
        try {
          for await (const chunk of reader.withAbortSignal(controller.signal)) {
            bytes += chunk.byteLength
            if (bytes > MAX_CHAT_FILE_BYTES) {
              controller.abort()
              return
            }
            chunks.push(chunk)
          }

          const info = reader.info
          if (!identity || !info.id || !info.name || bytes !== (info.size ?? bytes)) return
          const mimeType = info.mimeType || 'application/octet-stream'
          const blobParts = chunks.map((chunk) => new Uint8Array(chunk).buffer)
          const url = URL.createObjectURL(new Blob(blobParts, { type: mimeType }))
          rememberAttachment(identity, {
            id: info.id,
            name: info.name.slice(0, 160),
            mimeType,
            size: bytes,
            kind: SAFE_CHAT_IMAGE.test(mimeType) ? 'image' : 'file',
            url,
          })
        } catch {
          // A sender leaving mid-transfer is expected; no broken row is added.
        }
      })()
    })
  }

  /* ---------------------------------------------------------------- *
   * Captions
   * ---------------------------------------------------------------- */

  /**
   * Fold one line into the caption band.
   *
   * A speaker has at most one unsettled line at a time — the engine revises its
   * guess as the sentence goes on, and stacking every revision would turn one
   * spoken sentence into a wall of near-duplicates. Settled lines are kept, both
   * on screen for a while and in the transcript for good.
   */
  const addCaption = useCallback((line: CaptionLine) => {
    if (line.final && line.text.trim()) {
      const log = transcriptRef.current
      log.push(line)
      if (log.length > TRANSCRIPT_MAX) {
        const excess = log.length - TRANSCRIPT_MAX
        log.splice(0, excess)
        transcriptDroppedRef.current += excess
      }
      setTranscriptVersion((n) => n + 1)
    }
    setCaptions((prev) => {
      const next = prev.filter((l) => !(l.fromIdentity === line.fromIdentity && !l.final))
      if (line.text.trim()) next.push(line)
      const cutoff = Date.now() - CAPTION_TTL_MS
      return next.filter((l) => l.at >= cutoff).slice(-CAPTION_MAX)
    })
  }, [])

  /** Watch party host: send film subtitle lines ahead of time (in small batches). */
  const sendFilmCues = useCallback(
    (cues: FilmCueWire[]) => {
      for (let i = 0; i < cues.length; i += 20) {
        const batch = cues.slice(i, i + 20).map((c) => ({ ...c, text: maskProfanity(c.text) }))
        void publish({ kind: 'filmcue', cues: batch }, true)
      }
    },
    [publish],
  )
  /** Watch party host: where the film is. Lossy; it repeats twice a second. */
  const sendFilmClock = useCallback(
    (t: number, playing: boolean) => {
      void publish({ kind: 'filmclock', t, playing, at: Date.now() }, false)
    },
    [publish],
  )

  /** Broadcast one line of our own speech, and show it to ourselves too. */
  const sendCaption = useCallback(
    (raw: string, final: boolean, lang?: string) => {
      const room = roomRef.current
      if (!room) return
      // Bad words become stars before the line leaves this machine.
      const text = maskProfanity(raw)
      const line: CaptionLine = {
        id: `${room.localParticipant.identity}-${final ? 'f' : 'i'}-${Date.now()}`,
        fromIdentity: room.localParticipant.identity,
        from: room.localParticipant.name || room.localParticipant.identity,
        text,
        final,
        at: Date.now(),
        lang,
      }
      addCaption(line)
      // Interim lines go lossy: they are superseded within a few hundred
      // milliseconds, so retransmitting one is pure cost. Final lines are the
      // transcript and go reliably.
      void publish(
        { kind: 'caption', id: line.id, from: line.from, text, final, at: line.at, lang },
        final,
      )
    },
    [addCaption, publish],
  )

  // Captions age out on their own, not only when something new arrives —
  // otherwise the last thing anyone said sits on screen through the silence
  // that follows it.
  useEffect(() => {
    if (captions.length === 0) return
    const id = window.setInterval(() => {
      const cutoff = Date.now() - CAPTION_TTL_MS
      setCaptions((prev) => {
        const kept = prev.filter((l) => l.at >= cutoff)
        return kept.length === prev.length ? prev : kept
      })
    }, 2000)
    return () => window.clearInterval(id)
  }, [captions.length])

  /* ---------------------------------------------------------------- *
   * Actions
   * ---------------------------------------------------------------- */

  const sendChat = useCallback(
    async (text: string) => {
      const room = roomRef.current
      const trimmed = text.trim()
      if (!room || !trimmed) return

      const message: ChatMessage = {
        /**
         * Identity, then a counter — not a timestamp.
         *
         * The identity prefix is what makes the id globally unique, so a
         * `delete` naming an id can only ever match the row its sender owns.
         * The counter closes the same-millisecond collision that `Date.now()`
         * allowed on a double Enter or a paste-and-send, and is immune to a
         * clock that steps backwards.
         */
        id: `${room.localParticipant.identity}-${(seqRef.current++).toString(36)}`,
        from: room.localParticipant.name || room.localParticipant.identity,
        fromIdentity: room.localParticipant.identity,
        role: roleOf(room.localParticipant),
        text: trimmed,
        at: Date.now(),
      }
      // Echo locally first — a chat box that waits for a server round trip feels
      // broken even when it isn't.
      setMessages((prev) => appended(prev, message))
      await publish({ kind: 'chat', ...message }, true)
    },
    [publish],
  )

  const sendAttachment = useCallback(
    async (file: File, onProgress?: (progress: number) => void) => {
      const room = roomRef.current
      if (!room) throw new Error('Join a class before sending a file.')
      if (file.size === 0) throw new Error('This file is empty.')
      if (file.size > MAX_CHAT_FILE_BYTES) throw new Error('Files must be 10 MB or smaller.')

      const mimeType = file.type || 'application/octet-stream'
      const { id } = await room.localParticipant.sendFile(file, {
        topic: CHAT_FILE_TOPIC,
        mimeType,
        onProgress,
      })
      if (roomRef.current !== room) return

      const attachment: ChatAttachment = {
        id,
        name: file.name.slice(0, 160) || 'Attachment',
        mimeType,
        size: file.size,
        kind: SAFE_CHAT_IMAGE.test(mimeType) ? 'image' : 'file',
        url: URL.createObjectURL(file),
      }
      rememberAttachment(room.localParticipant.identity, attachment)

      const message: ChatMessage = {
        id: `${room.localParticipant.identity}-${(seqRef.current++).toString(36)}`,
        from: room.localParticipant.name || room.localParticipant.identity,
        fromIdentity: room.localParticipant.identity,
        role: roleOf(room.localParticipant),
        text: '',
        attachment,
        at: Date.now(),
      }
      setMessages((prev) => appended(prev, message))
      const { url: _localUrl, ...wireAttachment } = attachment
      await publish({ kind: 'chat', ...message, attachment: wireAttachment }, true)
    },
    [publish, rememberAttachment],
  )

  /**
   * Take a message down: your own, or anyone's if you moderate the class.
   *
   * Moderating means the host, or an admin the host appointed — the same two
   * people who can already mute somebody or remove them from the room. Taking
   * a message down is the smaller of those powers, and an admin who can end
   * somebody's participation but not delete what they wrote is an odd shape.
   *
   * Guarded locally as well as on every receiver, so the button cannot be made
   * to do something the packet would be refused for. System rows are Zpot's own
   * and belong to nobody, so they are never deletable.
   */
  const deleteMessage = useCallback(
    async (message: ChatMessage) => {
      const room = roomRef.current
      if (!room || message.system) return
      const me = room.localParticipant
      const mine = message.fromIdentity === me.identity
      const host = roleOf(me) === 'host'
      const admin = adminOf(me)
      if (!mine && !host && !admin) return
      const as: 'sender' | 'host' | 'admin' = mine ? 'sender' : host ? 'host' : 'admin'
      setMessages((prev) =>
        prev.map((m) => (m.id === message.id ? { ...m, text: '', deletedBy: as } : m)),
      )
      await publish({ kind: 'delete', msgId: message.id, at: Date.now() }, true)
    },
    [publish],
  )

  /**
   * Stick an emoji to a message, or take yours off it again.
   *
   * Applied locally first because LiveKit does not deliver a packet back to its
   * own sender, and sent reliably — a lost reaction is a count that stays wrong
   * for the rest of the class, unlike a floating reaction which is gone in four
   * seconds either way.
   */
  const reactToMessage = useCallback(
    async (message: ChatMessage, emoji: string) => {
      const room = roomRef.current
      if (!room || message.system) return
      const me = room.localParticipant.identity
      const on = !(message.reactions?.[emoji] ?? []).includes(me)
      setMessages((prev) =>
        prev.map((m) =>
          m.id === message.id ? { ...m, reactions: withReaction(m.reactions, emoji, me, on) } : m,
        ),
      )
      await publish({ kind: 'msgreact', msgId: message.id, emoji, on, at: Date.now() }, true)
    },
    [publish],
  )

  const sendReaction = useCallback(
    (emoji: string) => {
      const room = roomRef.current
      if (!room) return
      const reaction: Reaction = {
        id: `${room.localParticipant.identity}-${Date.now()}`,
        emoji,
        from: room.localParticipant.name || 'You',
        at: Date.now(),
      }
      setReactions((prev) => [...prev, reaction])
      window.setTimeout(
        () => setReactions((prev) => prev.filter((r) => r.id !== reaction.id)),
        REACTION_TTL_MS,
      )
      void publish({ kind: 'reaction', ...reaction }, false)
    },
    [publish],
  )

  /**
   * Ask the other students not to show your camera. The host still sees you.
   *
   * Applied locally as well as published, because LiveKit does not deliver a
   * packet back to its own sender and the register should mark you as hidden
   * straight away.
   */
  const setSelfHidden = useCallback(
    async (on: boolean) => {
      const room = roomRef.current
      if (!room) return
      selfHiddenRef.current = on
      if (on) hiddenSelvesRef.current.add(room.localParticipant.identity)
      else hiddenSelvesRef.current.delete(room.localParticipant.identity)
      setHiddenVersion((n) => n + 1)
      refreshPeople()
      await publish({ kind: 'selfhide', on }, true)
    },
    [publish, refreshPeople],
  )

  /**
   * Put your hand up, or take it down.
   *
   * Nothing here asks permission or changes what anybody may publish — it is a
   * message, exactly like chat. The teacher decides what to do about it.
   */
  const raiseHand = useCallback(
    async (on: boolean) => {
      const room = roomRef.current
      if (!room) return
      const at = on ? Date.now() : 0
      handUpRef.current = at
      if (on) handsRef.current.set(room.localParticipant.identity, at)
      else handsRef.current.delete(room.localParticipant.identity)
      setHiddenVersion((n) => n + 1)
      refreshPeople()
      await publish({ kind: 'hand', on, at }, true)
    },
    [publish, refreshPeople],
  )

  /**
   * Tell the room whether we are reading subtitles.
   *
   * Sent reliably, and kept in a ref so it can be repeated to anybody who
   * joins later — data packets are not replayed, so a reader who switched
   * subtitles on before you arrived would otherwise be invisible and nobody
   * would caption for them.
   */
  const readingSubtitlesRef = useRef(false)

  const announceSubtitles = useCallback(
    async (wants: boolean) => {
      readingSubtitlesRef.current = wants
      await publish({ kind: 'subtitles', wants, at: Date.now() }, true)
    },
    [publish],
  )

  /**
   * Whichever secret authorises us to moderate, if either does.
   *
   * The host holds the per-class secret from creation; an admin holds the one
   * the server sent them. Empty means this client has no business calling the
   * moderation endpoints, and the buttons are not offered.
   */
  const moderatorSecret = useCallback(
    () => hostSecretRef.current || adminSecretRef.current,
    [],
  )

  /** Host only: appoint or dismiss an admin. */
  const setAdminFor = useCallback(
    async (identity: string, admin: boolean) => {
      const room = roomRef.current
      if (!config || !room || !hostSecretRef.current) return
      try {
        await setAdmin(config.tokenEndpoint, {
          room: room.name,
          hostSecret: hostSecretRef.current,
          identity,
          admin,
        })
      } catch (err) {
        pushSystem(`That could not be changed: ${errText(err)}`)
      }
    },
    [config, pushSystem],
  )

  /**
   * Mute or unmute somebody else.
   *
   * Goes through the token service, which narrows their grant on the SFU. Doing
   * it over the data channel would be a request a modified client could ignore;
   * a narrowed grant is refused by the server whatever the client wants.
   */
  const setMutedFor = useCallback(
    async (identity: string, muted: boolean) => {
      const room = roomRef.current
      const secret = moderatorSecret()
      if (!config || !room || !secret) return
      try {
        await setMuted(config.tokenEndpoint, {
          room: room.name,
          hostSecret: secret,
          identity,
          muted,
        })
      } catch (err) {
        pushSystem(`That could not be changed: ${errText(err)}`)
      }
    },
    [config, moderatorSecret, pushSystem],
  )

  /**
   * Warn when a second Zpot is open on this machine.
   *
   * Testing means opening a host in one window and a participant in another,
   * and the result is a feedback loop that sounds like a Zpot bug and is not:
   * the second window plays your voice through the speakers, your microphone
   * picks it up, and it goes round again. A browser's echo canceller only
   * cancels what its *own* audio context played, so it cannot help across two
   * windows — let alone across the desktop app and a browser tab.
   *
   * BroadcastChannel reaches other tabs of the same origin only, so this
   * catches the browser-to-browser case. Desktop-to-browser is invisible to it,
   * which is why the message names headphones rather than promising detection.
   */
  useEffect(() => {
    if (status !== 'connected') return
    let channel: BroadcastChannel
    try {
      channel = new BroadcastChannel('bell.presence')
    } catch {
      return
    }
    let warned = false
    const warn = () => {
      if (warned) return
      warned = true
      pushSystem(
        'Another Zpot window is in a class on this machine. Use headphones, or ' +
          'mute one of them — otherwise everyone hears an echo of you.',
      )
    }
    channel.onmessage = (event) => {
      if (event.data === 'here') {
        // Answer, so the window that was already open learns about us too.
        channel.postMessage('also-here')
        warn()
      } else if (event.data === 'also-here') {
        warn()
      }
    }
    channel.postMessage('here')
    return () => channel.close()
  }, [status, pushSystem])

  /**
   * Quiet the room.
   *
   * Sequential rather than Promise.all: forty simultaneous calls to the token
   * service, each of which makes two SFU calls of its own, is a burst that
   * achieves nothing a short queue would not. A failure part-way leaves the
   * people already muted muted, which is the right half to keep.
   *
   * Reads micAllowed, not micOn — somebody who muted themselves needs no
   * muting, and the point is to take away permission from whoever still has it.
   */
  const muteEveryone = useCallback(
    async (muted: boolean) => {
      const targets = people.filter(
        (p) => p.role !== 'host' && !p.isLocal && p.micAllowed !== !muted,
      )
      for (const person of targets) {
        try {
          await setMutedFor(person.identity, muted)
        } catch {
          /* Already gone, or the server refused. Carry on with the rest. */
        }
      }
    },
    [people, setMutedFor],
  )

  /** Remove somebody from the class, and deny their email a rejoin. */
  const removeFromClass = useCallback(
    async (identity: string, name: string) => {
      const room = roomRef.current
      const secret = moderatorSecret()
      if (!config || !room || !secret) return
      try {
        const result = await removePerson(config.tokenEndpoint, {
          room: room.name,
          hostSecret: secret,
          identity,
        })
        pushSystem(
          result.banned
            ? `${name} was removed from the class and cannot rejoin with the same email.`
            : `${name} was removed from the class.`,
        )
      } catch (err) {
        pushSystem(`${name} could not be removed: ${errText(err)}`)
      }
    },
    [config, moderatorSecret, pushSystem],
  )

  /**
   * Host only. Ends the class for everyone, then leaves.
   *
   * The server deletes the LiveKit room, which disconnects every participant,
   * and forgets the join code so nobody can walk back in. If the server call
   * fails we deliberately stay connected rather than leaving quietly — a host
   * who thinks they ended a class that is still running is the worse outcome.
   */
  const endMeeting = useCallback(async () => {
    const room = roomRef.current
    if (!config || !room || !hostSecretRef.current) return
    setEnding(true)
    endingRef.current = true
    try {
      await endMeetingApi(config.tokenEndpoint, {
        room: room.name,
        hostSecret: hostSecretRef.current,
      })
      // You pressed End yourself: nothing to tell you.
      setEndedMessage(null)
      await leave()
    } catch (err) {
      endingRef.current = false
      pushSystem(`The class could not be ended: ${errText(err)}`)
      throw err
    } finally {
      setEnding(false)
    }
  }, [config, leave, pushSystem])

  /** Called from a click, so Chromium will let the audio elements start. */
  const enableAudio = useCallback(async () => {
    const room = roomRef.current
    if (!room) return
    try {
      await room.startAudio()
      setAudioBlocked(!room.canPlaybackAudio)
    } catch {
      /* the browser refused again — the button stays up */
    }
  }, [])

  const toggleMic = useCallback(async () => {
    const room = roomRef.current
    if (!room) return
    const next = !room.localParticipant.isMicrophoneEnabled
    await room.localParticipant.setMicrophoneEnabled(next)
    setMicOn(next)
  }, [pushSystem])

  const toggleCam = useCallback(async () => {
    const room = roomRef.current
    if (!room) return
    const next = !room.localParticipant.isCameraEnabled
    await room.localParticipant.setCameraEnabled(next)
    setCamOn(next)
  }, [pushSystem])

  /* ---------------- the background ---------------- */

  /**
   * Keep the effect attached to whichever camera track is currently live.
   *
   * Driven by the track rather than by the button, and that is the whole
   * design. Turning the camera off unpublishes the track and turning it back
   * on creates a *new* one, so an effect installed when the button was pressed
   * would quietly stop applying the first time somebody went off camera. This
   * runs again whenever either the track or the choice changes, which covers
   * both, and it also means the choice can be made while the camera is off:
   * it simply takes hold when the camera comes back.
   */
  useEffect(() => {
    const track = localCameraTrack as LocalVideoTrack | null
    /**
     * Not while the camera is off.
     *
     * Turning the camera off stops its track, and this effect used to run
     * against the stopped one anyway: the processor cannot be built on an ended
     * track ("Input track cannot be ended"), so the background was dropped and
     * the host told it had failed — for switching their camera off. It is
     * applied again, from the same choice, when the camera comes back on.
     */
    if (!track || !camOn || track.mediaStreamTrack?.readyState === 'ended') return
    let cancelled = false
    setBackgroundBusy(true)
    void (async () => {
      try {
        await applyBackground(track, background, chroma)
      } catch (err) {
        if (cancelled) return
        // Falling back to no background rather than leaving the button lit
        // over a camera that is still showing the room behind you.
        setBackgroundState({ mode: 'none' })
        pushSystem(`Your background could not be applied: ${errText(err)}`)
      } finally {
        if (!cancelled) setBackgroundBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [localCameraTrack, camOn, background, chroma, pushSystem])

  /**
   * Ask, once, whether this browser can do it at all.
   *
   * Called when the menu is opened rather than on the way into a class: the
   * answer costs a module load, and most people never open the menu.
   */
  const checkBackgroundSupport = useCallback(async () => {
    const ok = await backgroundSupported()
    setBackgroundOk(ok)
    return ok
  }, [])

  /**
   * Turn the green screen on or off, or tune it.
   *
   * Enabling it with nothing behind you to put in its place would key you onto
   * black, so the first time it goes on it takes blur with it. The Background
   * menu then reads Blur, which is the truth rather than a hidden state.
   */
  /** The host chose the key colour by hand; automatic detection leaves it alone. */
  const keyByHandRef = useRef(false)
  const setChroma = useCallback((patch: Partial<ChromaSettings>) => {
    if (patch.keyColor) keyByHandRef.current = true
    setChromaState((prev) => ({ ...prev, ...patch }))
    if (patch.enabled) {
      setBackgroundState((prev) => (prev.mode === 'none' ? { mode: 'blur' } : prev))
    }
  }, [])

  /**
   * Key on the backdrop that is actually there — see HostScreen's autoKey for
   * why. Read from the raw camera, never the processed one, which by then shows
   * the replacement background where the cloth was.
   */
  const autoKeyChroma = useCallback(async () => {
    const raw = (localCameraTrack as LocalVideoTrack | null)?.mediaStreamTrack
    if (!raw) return
    const found = await sampleKeyColorFromTrack(raw)
    if (found) {
      keyByHandRef.current = false
      setChromaState((prev) => ({ ...prev, keyColor: found }))
    } else {
      pushSystem('Could not find the backdrop at the edges of your camera. Stand to one side and try Detect again.')
    }
  }, [localCameraTrack, pushSystem])
  useEffect(() => {
    if (!chroma.enabled || keyByHandRef.current || !localCameraTrack) return
    void autoKeyChroma()
    // Once per switch-on or new camera, not on every tweak of the sliders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chroma.enabled, localCameraTrack])

  /** Choose a background. Takes effect now if the camera is on, later if not. */
  const setBackground = useCallback(
    async (choice: BackgroundChoice) => {
      if (choice.mode !== 'none' && !(await checkBackgroundSupport())) {
        pushSystem(
          'This browser cannot change the background — it has no way to rewrite video ' +
            'frames before they are sent. Chrome, Edge or the Zpot desktop app can.',
        )
        return false
      }
      setBackgroundState(choice)
      return true
    },
    [checkBackgroundSupport, pushSystem],
  )

  /**
   * Mute or unmute self. Returns whether the microphone ended up where asked.
   *
   * It reports the publication's real state rather than echoing the argument,
   * because the old version swallowed the error and then said it had worked:
   * a host whose microphone was held by another app saw an open mic button and
   * talked to a silent class. Resuming from a break reads this answer.
   */
  const setMic = useCallback(
    async (on: boolean) => {
      const room = roomRef.current
      if (!room) return false
      try {
        await room.localParticipant.setMicrophoneEnabled(on)
      } catch (err) {
        setMicOn(room.localParticipant.isMicrophoneEnabled)
        pushSystem(`Your microphone could not be ${on ? 'turned on' : 'muted'}: ${errText(err)}`)
        return false
      }
      const actual = room.localParticipant.isMicrophoneEnabled
      setMicOn(actual)
      return actual === on
    },
    [pushSystem],
  )

  const publishWorkspace = useCallback(
    async (track: MediaStreamTrack, bitrate: number, fps: number, opts: { motion?: boolean } = {}) => {
      const room = roomRef.current
      if (!room) throw new Error('Not connected.')
      if (opts.motion) {
        /**
         * Film, not a page. A watch party wants every frame on time and gives
         * up sharpness first, the opposite trade from a class workspace.
         */
        track.contentHint = 'motion'
        return room.localParticipant.publishTrack(track, {
          name: 'bell-movie',
          source: Track.Source.ScreenShare,
          simulcast: true,
          screenShareSimulcastLayers: [ScreenSharePresets.h360fps15, ScreenSharePresets.h720fps30],
          degradationPreference: 'maintain-framerate',
          screenShareEncoding: { maxBitrate: bitrate, maxFramerate: fps },
        })
      }
      return room.localParticipant.publishTrack(track, {
        name: 'bell-workspace',
        source: Track.Source.ScreenShare,
        /**
         * Three rungs, not two.
         *
         * With a single backup layer livekit-client emits only q and f, so a
         * viewer whose bandwidth estimate dips falls from 1080p straight to
         * 640x360 — a third of the resolution, and unreadable for body text.
         * A 720p rung in the middle means a weak connection loses sharpness
         * gradually instead of collapsing. The cost is a third encode on the
         * host.
         */
        simulcast: true,
        screenShareSimulcastLayers: [ScreenSharePresets.h360fps15, ScreenSharePresets.h720fps15],
        // Text stays sharp; frame rate gives way first under pressure. A
        // readable page at 12fps beats a smooth blur nobody can read.
        degradationPreference: 'maintain-resolution',
        /**
         * `screenShareEncoding`, NOT `videoEncoding`.
         *
         * This is not a style choice. livekit-client's computeVideoEncodings
         * opens with `let videoEncoding = options.videoEncoding; if
         * (isScreenShare) { videoEncoding = options.screenShareEncoding }` —
         * so for a ScreenShare-source track, anything passed as
         * `videoEncoding` is discarded and the library default applies:
         * ScreenSharePresets.h1080fps15, i.e. 2.5 Mbps at 15 fps. Zpot spent
         * its life publishing the class at half the frame rate it thought it
         * had configured, which is exactly what made scrolled text blocky.
         */
        screenShareEncoding: { maxBitrate: bitrate, maxFramerate: fps },
      })
    },
    [],
  )

  /**
   * The sound of whatever the host is showing.
   *
   * Separate from the microphone and from the picture. A teacher who plays a
   * video in the workspace was, until now, the only person who could hear it:
   * the web host asked the browser for video and explicitly `audio: false`, and
   * the desktop host captured the sound but handed it only to the recorder. The
   * class watched a silent film.
   *
   * Published as ScreenShareAudio so it arrives as its own thing — receivers
   * already attach and play any audio track, so nothing downstream had to
   * change. `dtx: false` because discontinuous transmission is tuned for
   * speech: it treats the quiet parts of music as silence and cuts them.
   */
  const publishWorkspaceAudio = useCallback(async (track: MediaStreamTrack) => {
    const room = roomRef.current
    if (!room) return
    return room.localParticipant.publishTrack(track, {
      name: 'bell-workspace-audio',
      source: Track.Source.ScreenShareAudio,
      audioPreset: AudioPresets.musicHighQualityStereo,
      dtx: false,
      red: false,
    })
  }, [])

  const unpublishWorkspace = useCallback(async () => {
    const room = roomRef.current
    if (!room) return
    const pub = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)
    if (pub?.track) await room.localParticipant.unpublishTrack(pub.track)
    // The sound goes with the picture, or the class keeps hearing a video
    // nobody can see any more.
    const audio = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)
    if (audio?.track) await room.localParticipant.unpublishTrack(audio.track)
  }, [])

  /**
   * Every voice currently in the room, as raw tracks — the host's microphone
   * plus everyone the SFU is sending us. This is what the recorder mixes.
   */
  const getAudioTracks = useCallback((): MediaStreamTrack[] => {
    const room = roomRef.current
    if (!room) return []
    const tracks: MediaStreamTrack[] = []
    const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track
      ?.mediaStreamTrack
    if (mic) tracks.push(mic)
    for (const participant of room.remoteParticipants.values()) {
      for (const pub of participant.audioTrackPublications.values()) {
        const track = pub.track?.mediaStreamTrack
        if (track) tracks.push(track)
      }
    }
    return tracks
  }, [])

  /* ---------------------------------------------------------------- *
   * Class state (host writes, everyone reads)
   * ---------------------------------------------------------------- */

  /**
   * Mirrors of state that event handlers need to read.
   *
   * `wireRoomEvents` closes over its variables once, at connect time, so
   * reading `classState` directly in a handler would see whatever it was when
   * the class opened — always the idle values.
   */
  const classStateRef = useRef<ClassState>(IDLE_CLASS_STATE)
  useEffect(() => {
    classStateRef.current = classState
  }, [classState])

  /** Host: change what is switched on and tell everyone in one move. */
  const updateClassState = useCallback(
    (patch: Partial<ClassState>) => {
      setClassState((prev) => {
        const next = { ...prev, ...patch }
        classStateRef.current = next
        broadcastState(next)
        return next
      })
    },
    [broadcastState],
  )

  // While recording, repeat the state on a slow heartbeat. It carries the
  // recording clock, and it is also the cheapest way to make sure a packet lost
  // during a reconnect does not leave somebody with a stale "not recording".
  useEffect(() => {
    if (role !== 'host' || !classState.recording) return
    const id = window.setInterval(() => {
      broadcastState(classStateRef.current)
    }, STATE_HEARTBEAT_MS)
    return () => window.clearInterval(id)
  }, [role, classState.recording, broadcastState])

  /* ---------------------------------------------------------------- *
   * Derived
   * ---------------------------------------------------------------- */

  /**
   * The loudest person who is not the host. The host's own voice would win
   * almost every sample, and pinning the host's face in the corner of the host's
   * own workspace is not information anyone needs.
   */
  const [heldSpeaker, setHeldSpeaker] = useState<string | null>(null)
  const heldSpeakerRef = useRef<string | null>(null)
  heldSpeakerRef.current = heldSpeaker
  const holdTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    const live = people.filter((p) => p.role !== 'host' && p.speaking && p.micOn)

    if (live.length > 0) {
      // Someone is talking now: they take the tile, and any pending expiry is
      // cancelled rather than left to fire over the top of them.
      const loudest = live.reduce((best, p) => (p.audioLevel > best.audioLevel ? p : best))
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = undefined
      setHeldSpeaker(loudest.identity)
      return
    }

    // The room emptied — a class ended, or we left. Nothing to hold on to.
    if (people.length === 0) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = undefined
      setHeldSpeaker(null)
      return
    }

    // Quiet, with somebody still on the tile: start the clock, once. Not
    // restarted on every roster refresh, or a busy room would keep pushing the
    // expiry out and the last speaker would never leave the corner.
    if (heldSpeakerRef.current && holdTimerRef.current === undefined) {
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = undefined
        setHeldSpeaker(null)
      }, SPEAKER_HOLD_MS)
    }
  }, [people])

  useEffect(() => () => window.clearTimeout(holdTimerRef.current), [])

  /**
   * Held by identity rather than by value, so the tile keeps showing this
   * person as they are *now* — their camera coming on, or their name settling
   * once the roster arrives — instead of a snapshot from the moment they spoke.
   * If they leave or mute, the lookup misses and the tile clears early, which
   * is right: there is nobody to point at any more.
   */
  const activeSpeaker = useMemo(() => {
    if (!heldSpeaker) return null
    const person = people.find((p) => p.identity === heldSpeaker)
    return person && person.role !== 'host' && person.micOn ? person : null
  }, [people, heldSpeaker])

  const localPerson = useMemo(() => people.find((p) => p.isLocal) ?? null, [people])

  /**
   * The cameras this viewer may draw.
   *
   * Filtering here rather than in each tile means the strip, the register and
   * the speaker tile all honour a hidden student without knowing the rule
   * exists — and there is exactly one place to read to find out who sees whom.
   * The host's copy is unfiltered: being visible to the teacher is the point.
   */
  const visibleCameraTracks = useMemo(() => {
    if (role === 'host' || hiddenSelvesRef.current.size === 0) return cameraTracks
    const next: Record<string, Track> = {}
    for (const [identity, track] of Object.entries(cameraTracks)) {
      if (!hiddenSelvesRef.current.has(identity)) next[identity] = track
    }
    return next
    // hiddenVersion is the dependency that matters: the Set is mutated in place.
  }, [cameraTracks, role, hiddenVersion])

  useEffect(() => {
    // A live meeting must survive the window closing without a clean leave.
    const onUnload = () => roomRef.current?.disconnect()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      window.clearTimeout(refreshTimerRef.current)
      roomRef.current?.disconnect()
      clearAttachmentCache(attachmentCacheRef.current)
    }
  }, [])

  useEffect(() => {
    const activeRoom = roomRef.current
    if (status === 'connected' && activeRoom) return watchMeetingNetwork(activeRoom)
  }, [status])

  return {
    status,
    error,
    role,
    meeting,
    className: meeting?.className ?? '',
    code: meeting?.code ?? '',
    /** A 2.x server only runs classes, so no mode means a class. */
    mode: (meeting?.mode ?? 'class') as SessionMode,
    screenTracks,
    localIdentity,
    localPerson,
    people,
    messages,
    reactions,
    captions,
    filmCues,
    filmClock,
    /** Settled lines, for the transcript. Read with `transcriptVersion`. */
    transcript: transcriptRef,
    transcriptDropped: transcriptDroppedRef,
    transcriptVersion,
    activeSpeaker,
    workspaceTrack,
    cameraTracks: visibleCameraTracks,
    localCameraTrack,
    background,
    /** null until asked; see checkBackgroundSupport. */
    backgroundOk,
    backgroundBusy,
    setBackground,
    checkBackgroundSupport,
    chroma,
    setChroma,
    autoKeyChroma,
    micOn,
    camOn,
    classState,
    audioBlocked,
    audioEpoch,
    ending,
    endedMessage,
    join,
    leave,
    endMeeting,
    enableAudio,
    setSelfHidden,
    raiseHand,
    /** True while anybody in the room is reading subtitles. */
    subtitlesWanted,
    announceSubtitles,
    muteEveryone,
    setAdminFor,
    setMutedFor,
    removeFromClass,
    sendChat,
    sendAttachment,
    deleteMessage,
    reactToMessage,
    sendReaction,
    sendCaption,
    sendFilmCues,
    sendFilmClock,
    updateClassState,
    toggleMic,
    toggleCam,
    setMic,
    publishWorkspace,
    publishWorkspaceAudio,
    unpublishWorkspace,
    getAudioTracks,
    refreshRoster,
    pushSystem,
  }
}

export type BellRoom = ReturnType<typeof useBellRoom>
