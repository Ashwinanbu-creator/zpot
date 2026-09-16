import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ConnectionState,
  DisconnectReason,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  AudioPresets,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  type LocalTrackPublication,
  type RemoteTrackPublication,
} from 'livekit-client'

import { createMeeting, endMeeting as endMeetingApi, fetchRoster, joinMeeting } from '../lib/api'
import type {
  BellConfig,
  ChatMessage,
  JoinIntent,
  MeetingSession,
  PersonView,
  Profile,
  Role,
  RosterEntry,
} from '../types'

export type RoomStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'

/**
 * Above this headcount, participants arrive muted.
 *
 * Not politeness — arithmetic. Every open mic is an uplink, a decode and a
 * stream the SFU has to consider for the active-speaker calculation. In a class
 * of a hundred, ninety-nine of those carry nothing but room noise, and the one
 * voice that matters competes with all of them. Muting on arrival removes the
 * load and the cross-talk in the same move; unmuting is instant because the mic
 * track is kept alive (see stopMicTrackOnMute).
 */
const MUTE_ON_JOIN_ABOVE = 8

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function errText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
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
  }
}

export function useBellRoom(config: BellConfig | null) {
  const roomRef = useRef<Room | null>(null)
  /** Per-class secret from the create response; authorises roster reads. */
  const hostSecretRef = useRef<string>('')
  const rosterRef = useRef<Map<string, RosterEntry>>(new Map())
  /** Synchronous re-entrancy guard — see join(). */
  const joiningRef = useRef(false)
  /** So a broken roster is reported once, not on every participant join. */
  const rosterWarnedRef = useRef(false)
  /** True while this client is the one ending the class — see Disconnected. */
  const endingRef = useRef(false)
  /**
   * identity -> when they last had the floor. In a 90-person class only a
   * handful of people can get a live video tile, and "spoke most recently" is a
   * far better rule for who that should be than alphabetical order.
   */
  const lastSpokeRef = useRef<Map<string, number>>(new Map())

  const [status, setStatus] = useState<RoomStatus>('idle')
  const [error, setError] = useState<string | null>(null)

  const [role, setRole] = useState<Role>('joinee')
  const [meeting, setMeeting] = useState<MeetingSession | null>(null)
  const [localIdentity, setLocalIdentity] = useState('')

  const [people, setPeople] = useState<PersonView[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [ending, setEnding] = useState(false)
  /** Shown back in the lobby after the host closes the class. */
  const [endedMessage, setEndedMessage] = useState<string | null>(null)

  /** The host's composited workspace, as seen by a joinee. */
  const [workspaceTrack, setWorkspaceTrack] = useState<Track | null>(null)
  /** Camera tracks by identity, for the filmstrip and the speaker tile. */
  const [cameraTracks, setCameraTracks] = useState<Record<string, Track>>({})
  /** Our own camera, for the self-view in the corner. */
  const [localCameraTrack, setLocalCameraTrack] = useState<Track | null>(null)

  const refreshPeople = useCallback(() => {
    const room = roomRef.current
    if (!room) return
    const speaking = new Set(room.activeSpeakers.map((p) => p.identity))
    const roster = rosterRef.current
    const lastSpoke = lastSpokeRef.current
    const now = Date.now()
    for (const id of speaking) lastSpoke.set(id, now)

    const list: PersonView[] = [
      toPersonView(room.localParticipant, true, speaking, roster, lastSpoke),
      ...Array.from(room.remoteParticipants.values()).map((p) =>
        toPersonView(p, false, speaking, roster, lastSpoke),
      ),
    ]
    // Host first, then everyone else alphabetically — stable ordering matters
    // when 45 tiles are on screen and people are looking for a specific name.
    list.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'host' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    setPeople(list)
    setMicOn(room.localParticipant.isMicrophoneEnabled)
    setCamOn(room.localParticipant.isCameraEnabled)
  }, [])

  const pushSystem = useCallback((text: string) => {
    setMessages((prev) => [
      ...prev,
      {
        id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        from: 'Bell',
        fromIdentity: '',
        role: 'joinee',
        text,
        at: Date.now(),
        system: true,
      },
    ])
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
      setMessages([])
      rosterRef.current = new Map()

      let session: MeetingSession
      try {
        session =
          intent.kind === 'host'
            ? await createMeeting(config.tokenEndpoint, {
                className: intent.className,
                hostKey: intent.hostKey,
                profile,
              })
            : await joinMeeting(config.tokenEndpoint, { code: intent.code, profile })
      } catch (err) {
        joiningRef.current = false
        setStatus('error')
        setError(errText(err))
        throw err
      }

      hostSecretRef.current = session.hostSecret ?? ''
      rosterWarnedRef.current = false

      try {
        const room = new Room({
          adaptiveStream: true,
          // Only forward layers somebody is actually watching. At a hundred
          // people this is the difference between a usable class and a fan.
          dynacast: true,
          videoCaptureDefaults: {
            resolution: { width: 640, height: 360, frameRate: 24 },
          },
          audioCaptureDefaults: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          publishDefaults: {
            videoSimulcastLayers: [],
            // Speech, not music: 24kbps mono. A smaller packet is a packet that
            // clears a congested link sooner, and voice is what people notice.
            audioPreset: AudioPresets.speech,
            // Skip transmitting during silence. In a class of a hundred, almost
            // everyone is silent almost always.
            dtx: true,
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

        await room.connect(session.url || config.livekitUrl, session.token)

        setMeeting(session)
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
      const headcount = room.remoteParticipants.size + 1
      const arriveMuted = intent.kind !== 'host' && headcount > MUTE_ON_JOIN_ABOVE

      try {
        await room.localParticipant.setMicrophoneEnabled(!arriveMuted)
        if (arriveMuted) {
          pushSystem(
            `You joined muted — there are already ${headcount} people here. Unmute when you want to speak.`,
          )
        }
      } catch (err) {
        pushSystem(`Your microphone could not be opened: ${errText(err)}`)
      }
      // The host's camera is published through the composited workspace track,
      // so the host does not also publish a raw camera feed — it would be a
      // second copy of the same face on everyone's downlink.
      if (intent.kind !== 'host') {
        try {
          await room.localParticipant.setCameraEnabled(true)
        } catch (err) {
          pushSystem(`Your camera could not be opened: ${errText(err)}`)
        }
      }
      refreshPeople()
      if (intent.kind === 'host') refreshRoster()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, refreshPeople, pushSystem, refreshRoster],
  )

  const leave = useCallback(async () => {
    const room = roomRef.current
    roomRef.current = null
    joiningRef.current = false
    hostSecretRef.current = ''
    rosterRef.current = new Map()
    lastSpokeRef.current = new Map()
    setStatus('idle')
    setPeople([])
    setMessages([])
    setMeeting(null)
    setWorkspaceTrack(null)
    setCameraTracks({})
    setLocalCameraTrack(null)
    await room?.disconnect()
  }, [])

  /* ---------------------------------------------------------------- *
   * Events
   * ---------------------------------------------------------------- */

  function wireRoomEvents(room: Room) {
    const onChange = () => refreshPeople()

    room
      .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
        pushSystem(`${p.name || p.identity} joined.`)
        refreshPeople()
        // A new arrival means a new roster row with their email on it.
        refreshRoster()
      })
      .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
        pushSystem(`${p.name || p.identity} left.`)
        setCameraTracks((prev) => {
          const next = { ...prev }
          delete next[p.identity]
          return next
        })
        refreshPeople()
      })
      .on(RoomEvent.TrackMuted, onChange)
      .on(RoomEvent.TrackUnmuted, onChange)
      .on(RoomEvent.ParticipantMetadataChanged, onChange)

      .on(RoomEvent.LocalTrackPublished, (pub: LocalTrackPublication) => {
        if (pub.source === Track.Source.Camera && pub.track) setLocalCameraTrack(pub.track)
        refreshPeople()
      })
      .on(RoomEvent.LocalTrackUnpublished, (pub: LocalTrackPublication) => {
        if (pub.source === Track.Source.Camera) setLocalCameraTrack(null)
        refreshPeople()
      })

      .on(
        RoomEvent.TrackSubscribed,
        (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
          if (track.kind === Track.Kind.Audio) {
            // livekit-client does not play remote audio for you. Attaching with
            // no argument creates a detached <audio> element and starts it —
            // without this, everybody joins to silence.
            track.attach()
            return refreshPeople()
          }
          if (track.kind !== Track.Kind.Video) return refreshPeople()
          if (pub.source === Track.Source.ScreenShare && roleOf(participant) === 'host') {
            setWorkspaceTrack(track)
          } else if (pub.source === Track.Source.Camera) {
            setCameraTracks((prev) => ({ ...prev, [participant.identity]: track }))
          }
          refreshPeople()
        },
      )
      .on(
        RoomEvent.TrackUnsubscribed,
        (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
          if (track.kind === Track.Kind.Audio) {
            track.detach().forEach((el) => el.remove())
            return refreshPeople()
          }
          if (pub.source === Track.Source.ScreenShare) {
            setWorkspaceTrack((cur) => (cur === track ? null : cur))
          } else if (pub.source === Track.Source.Camera) {
            setCameraTracks((prev) => {
              const next = { ...prev }
              if (next[participant.identity] === track) delete next[participant.identity]
              return next
            })
          }
          refreshPeople()
        },
      )

      .on(RoomEvent.ActiveSpeakersChanged, () => refreshPeople())

      .on(RoomEvent.DataReceived, (payload: Uint8Array, participant?: RemoteParticipant) => {
        try {
          const raw = JSON.parse(decoder.decode(payload)) as Partial<ChatMessage> & { kind?: string }
          if (raw.kind !== 'chat' || typeof raw.text !== 'string') return
          const incoming: ChatMessage = {
            id: raw.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            from: raw.from ?? participant?.name ?? participant?.identity ?? 'Someone',
            fromIdentity: participant?.identity ?? '',
            role: raw.role === 'host' ? 'host' : 'joinee',
            text: raw.text,
            at: raw.at ?? Date.now(),
          }
          setMessages((prev) => [...prev, incoming])
        } catch {
          /* not a Bell chat packet */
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
        setLocalCameraTrack(null)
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
          if (!endingRef.current) setEndedMessage('The host ended the class.')
        }
      })
  }

  /* ---------------------------------------------------------------- *
   * Actions
   * ---------------------------------------------------------------- */

  const sendChat = useCallback(async (text: string) => {
    const room = roomRef.current
    const trimmed = text.trim()
    if (!room || !trimmed) return

    const message: ChatMessage = {
      id: `${room.localParticipant.identity}-${Date.now()}`,
      from: room.localParticipant.name || room.localParticipant.identity,
      fromIdentity: room.localParticipant.identity,
      role: roleOf(room.localParticipant),
      text: trimmed,
      at: Date.now(),
    }
    // Echo locally first — a chat box that waits for a server round trip feels
    // broken even when it isn't.
    setMessages((prev) => [...prev, message])
    await room.localParticipant.publishData(
      encoder.encode(JSON.stringify({ kind: 'chat', ...message })),
      { reliable: true },
    )
  }, [])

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
      setEndedMessage('You ended the class.')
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
  }, [])

  const toggleCam = useCallback(async () => {
    const room = roomRef.current
    if (!room) return
    const next = !room.localParticipant.isCameraEnabled
    await room.localParticipant.setCameraEnabled(next)
    setCamOn(next)
  }, [])

  const publishWorkspace = useCallback(
    async (track: MediaStreamTrack, bitrate: number, fps: number) => {
      const room = roomRef.current
      if (!room) throw new Error('Not connected.')
      return room.localParticipant.publishTrack(track, {
        name: 'bell-workspace',
        source: Track.Source.ScreenShare,
        // One backup layer, not full simulcast. With a hundred people somebody
        // is always on bad Wi-Fi, and without a lower layer to fall back to
        // their picture simply freezes — the SFU has nothing smaller to send.
        // The cost is a second encode on the host; the benefit is that a weak
        // connection degrades instead of stopping.
        simulcast: true,
        screenShareSimulcastLayers: [ScreenSharePresets.h360fps15],
        // Text stays sharp; frame rate gives way first under pressure. A
        // readable page at 12fps beats a smooth blur nobody can read.
        degradationPreference: 'maintain-resolution',
        videoEncoding: { maxBitrate: bitrate, maxFramerate: fps },
      })
    },
    [],
  )

  const unpublishWorkspace = useCallback(async () => {
    const room = roomRef.current
    if (!room) return
    const pub = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)
    if (pub?.track) await room.localParticipant.unpublishTrack(pub.track)
  }, [])

  /* ---------------------------------------------------------------- *
   * Derived
   * ---------------------------------------------------------------- */

  /**
   * The loudest person who is not the host. The host's own voice would win
   * almost every sample, and pinning the host's face in the corner of the host's
   * own workspace is not information anyone needs.
   */
  const activeSpeaker = useMemo(() => {
    const candidates = people.filter((p) => p.role !== 'host' && p.speaking && p.micOn)
    if (candidates.length === 0) return null
    return candidates.reduce((best, p) => (p.audioLevel > best.audioLevel ? p : best))
  }, [people])

  const localPerson = useMemo(() => people.find((p) => p.isLocal) ?? null, [people])

  useEffect(() => {
    // A live meeting must survive the window closing without a clean leave.
    const onUnload = () => roomRef.current?.disconnect()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      roomRef.current?.disconnect()
    }
  }, [])

  return {
    status,
    error,
    role,
    meeting,
    className: meeting?.className ?? '',
    code: meeting?.code ?? '',
    localIdentity,
    localPerson,
    people,
    messages,
    activeSpeaker,
    workspaceTrack,
    cameraTracks,
    localCameraTrack,
    micOn,
    camOn,
    audioBlocked,
    ending,
    endedMessage,
    join,
    leave,
    endMeeting,
    enableAudio,
    sendChat,
    toggleMic,
    toggleCam,
    publishWorkspace,
    unpublishWorkspace,
    refreshRoster,
    pushSystem,
  }
}

export type BellRoom = ReturnType<typeof useBellRoom>
