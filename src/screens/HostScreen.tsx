import { listenForShortcut } from '../lib/shortcuts'
import { savedToChoice } from '../lib/defaultBackground'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { CaptionBar } from '../components/CaptionBar'
import { ControlBar } from '../components/ControlBar'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { TopBar } from '../components/TopBar'
import { VideoTile } from '../components/VideoTile'
import { SpeakerTile } from '../components/SpeakerTile'
import { Workspace } from '../components/Workspace'
import { useSharePicker } from '../components/SharePicker'
import { ScreenShareIcon } from '../components/Icons'
import { toWebVtt, type TranscriptLine } from '../lib/captions'
import { ChromaKeyer, DEFAULT_CHROMA, sampleKeyColor, type ChromaSettings } from '../lib/chromaKey'
import { WorkspaceCompositor } from '../lib/compositor'
import { WorkspaceAudio } from '../lib/workspaceAudio'
import { canRecord } from '../lib/platform'
import { ClassRecorder, recordingSupported, type RecorderState } from '../lib/recorder'
import { MAX_CLIP_MINUTES, PreRecorder } from '../lib/preRecorder'
import { useCaptions } from '../hooks/useCaptions'
import { useSubtitles } from '../hooks/useSubtitles'
import { SUBTITLE_LANGUAGES } from '../lib/translate'
import { backgroundSupported, type BackgroundChoice } from '../lib/background'
import { useLocalCamera } from '../hooks/useLocalCamera'
import type { BellRoom } from '../hooks/useBellRoom'
import type { BellConfig } from '../types'

type Props = {
  room: BellRoom
  config: BellConfig
  startedAt: number
}

/**
 * The host's screen.
 *
 * Left ~75%: the workspace, with the live caption band beneath it. The tab bar
 * and address field along the top are the host's controls and are NOT shared —
 * only the page area below them is captured, so the class sees the Google
 * results or the PDF, not the machinery for driving them. The host, keyed off
 * their green screen, stands bottom-right inside that area; whoever is speaking
 * is pinned top-right.
 *
 * Right ~25%: chat and the register as tabs, with the control group docked
 * beneath them. Across the foot of the window: everyone in the class, and End.
 *
 * Every one of those regions is outside the captured rectangle, which is what
 * makes the register, the recording clock and the green-screen sliders the
 * host's own business rather than something broadcast to the room.
 */
export function HostScreen({ room, config, startedAt }: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const camMountRef = useRef<HTMLDivElement>(null)

  const [chroma, setChroma] = useState<ChromaSettings>(DEFAULT_CHROMA)
  const [camOn, setCamOn] = useState(true)
  const [selfHidden, setSelfHidden] = useState(false)
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  /**
   * Focus mode. Hiding the speaker tile gives the workspace the whole stage —
   * and because the compositor reads the captured rect live, the outgoing track
   * grows and sharpens at the same moment, rather than needing a renegotiation.
   */
  const [sharing, setSharing] = useState<'idle' | 'starting' | 'live' | 'blocked'>('idle')
  /** Whatever macOS said when the capture refused to start, shown on the card. */
  const [startFailure, setStartFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  /**
   * Notices that clear themselves.
   *
   * The toast below only went away on a click, so a message sat over the
   * workspace until the host noticed it and dismissed it — mid-lesson, on the
   * screen the class is watching. Errors keep the old behaviour, because an
   * error nobody read is one that, as far as the host knows, never happened.
   *
   * The same helper exists on the browser host screen, for the same reason.
   */
  const flashTimer = useRef(0)
  const flash = useCallback((message: string, ms = 2000) => {
    setNotice(message)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setNotice(null), ms)
  }, [])
  useEffect(() => () => window.clearTimeout(flashTimer.current), [])
  const [confirmEnd, setConfirmEnd] = useState(false)
  /** "Zpot", or "Electron" when running from npm run dev. */
  const [permissionName, setPermissionName] = useState('Zpot')

  useEffect(() => {
    window.bell
      .appInfo()
      .then((info) => setPermissionName(info.permissionName))
      .catch(() => undefined)
  }, [])

  /**
   * The host's background, held here rather than in the room hook.
   *
   * On this screen the camera is not a published LiveKit track — it is a raw
   * stream that gets keyed and composited into the workspace — so the effect
   * is applied where that stream is opened instead of on a track that does not
   * exist. The control in the side column is the same one everybody else has.
   */
  const [background, setBackground] = useState<BackgroundChoice>({ mode: 'none' })
  /** null until the menu has been opened once; see backgroundSupported(). */
  const [backgroundOk, setBackgroundOk] = useState<boolean | null>(null)

  const camera = useLocalCamera(camOn, undefined, background)
  // Start with the background chosen in Settings → Video & effects.
  useEffect(() => {
    void savedToChoice().then(async (choice) => {
      if (choice.mode !== 'none' && (await backgroundSupported())) setBackground(choice)
    })
  }, [])

  // A background that could not be applied is worth saying out loud: the host
  // would otherwise believe the class cannot see their room when it can.
  useEffect(() => {
    if (camera.backgroundError) {
      setNotice(`Your background could not be applied: ${camera.backgroundError}`)
      setBackground({ mode: 'none' })
    }
  }, [camera.backgroundError])
  const keyerRef = useRef<ChromaKeyer | null>(null)
  const compositorRef = useRef<WorkspaceCompositor | null>(null)
  /**
   * The workspace's sound, for the whole class rather than one share.
   *
   * It outlives any single share on purpose: once a tab's sound is captured it
   * plays only through this mix, so closing it between shares would leave the
   * host's own tabs silent. See src/lib/workspaceAudio.ts.
   */
  const mixerRef = useRef<WorkspaceAudio | null>(null)
  /** Every workspace tab that exists, so a mixer made later still hears them all. */
  const tabsRef = useRef(new Set<number>())
  /**
   * Made and closed by the same effect.
   *
   * It used to be made lazily in a ref and closed on unmount. React mounts a
   * screen, unmounts it and mounts it again in development to catch exactly
   * that: the cleanup closed the mixer and the ref went on handing back the
   * closed one, so the class heard nothing. Owning it here survives that, and
   * any real remount, because a new mixer picks up every tab already open.
   */
  useEffect(() => {
    const mixer = new WorkspaceAudio()
    mixerRef.current = mixer
    for (const id of tabsRef.current) void mixer.addTab(id)
    return () => {
      mixer.close()
      if (mixerRef.current === mixer) mixerRef.current = null
    }
  }, [])
  const onTabAudio = useCallback((webContentsId: number, present: boolean) => {
    if (present) {
      tabsRef.current.add(webContentsId)
      void mixerRef.current?.addTab(webContentsId)
    } else {
      tabsRef.current.delete(webContentsId)
      mixerRef.current?.removeTab(webContentsId)
    }
  }, [])
  const selfHiddenRef = useRef(false)
  const camOnRef = useRef(true)

  selfHiddenRef.current = selfHidden
  camOnRef.current = camOn

  /* ---------------- chroma keyer ---------------- */

  // Built once and kept. Rebuilding it on every camera toggle would leak a
  // WebGL2 context each time, and Chromium force-loses contexts once about a
  // dozen are live — the keyed canvas would go black mid-class.
  useEffect(() => {
    const video = camera.video
    const mount = camMountRef.current
    if (!video || !mount) return

    let keyer: ChromaKeyer
    try {
      keyer = new ChromaKeyer(video, 960, 540)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Green screen is unavailable on this Mac.')
      return
    }
    keyer.update(chroma)
    keyer.canvas.className = 'keyed-canvas'
    mount.appendChild(keyer.canvas)
    keyer.start()
    keyerRef.current = keyer

    return () => {
      keyer.destroy()
      keyer.canvas.remove()
      keyerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.video])

  useEffect(() => {
    keyerRef.current?.update(chroma)
  }, [chroma])

  /**
   * Key on the backdrop that is actually there.
   *
   * The default "digital green" rarely matches a real cloth; on a light,
   * yellowish one it keyed out nothing at all (measured: 100% of the backdrop
   * left on screen). So the colour is read off the camera when the green screen
   * is turned on — and again on request — unless the host picked one by hand,
   * which is then respected.
   */
  const keyByHandRef = useRef(false)
  /**
   * `asked` is true only when the host pressed Detect. The automatic check at
   * the start of every class stays silent when there is no coloured backdrop:
   * most hosts sit in front of a plain wall and never asked for a green screen.
   */
  const autoKey = useCallback((asked = true) => {
    const video = camera.video
    if (!video?.videoWidth) return
    const found = sampleKeyColor(video, video.videoWidth, video.videoHeight)
    if (found) {
      keyByHandRef.current = false
      setChroma((c) => ({ ...c, keyColor: found }))
    } else if (asked) {
      setNotice('Could not find the backdrop at the edges of your camera. Stand to one side and try again.')
    }
  }, [camera.video])
  useEffect(() => {
    if (!chroma.enabled || keyByHandRef.current || !camera.video) return
    // After the camera's exposure has settled.
    const timer = window.setTimeout(() => autoKey(false), 1200)
    return () => window.clearTimeout(timer)
  }, [chroma.enabled, camera.video, autoKey])

  /* ---------------- workspace capture + publish ---------------- */

  const startingRef = useRef(false)
  /** Flipped by the unmount cleanup so an in-flight start can abandon itself. */
  const goneRef = useRef(false)
  /** Read inside startSharing, which must not be rebuilt when the class pauses. */
  const pausedRef = useRef(false)
  const { className } = room

  const startSharing = useCallback(async () => {
    // The guard has to be synchronous: there are three awaits below, and React's
    // StrictMode double-mount (plus an impatient double-click on Resume) would
    // otherwise open two captures and publish two screen-share tracks.
    if (startingRef.current || compositorRef.current) return
    startingRef.current = true
    setSharing('starting')

    // Declared outside the try so every failure path can stop it. Ending the
    // class mid-handshake makes publishWorkspace throw, and a compositor left
    // running keeps macOS's screen-recording indicator lit for the life of the
    // app — with its capture and draw loop still going.
    let compositor: WorkspaceCompositor | null = null

    try {
      // Clear any publication left over from a capture that died; otherwise
      // joinees can end up subscribed to a frozen track.
      await room.unpublishWorkspace().catch(() => undefined)

      /**
       * Size the canvas to the region we are about to share, at its real device
       * pixels, instead of the 1920x1080 default.
       *
       * The default meant two resamples in a row: a ~2160x1488 Retina crop was
       * squeezed by ~0.73 into a 16:9 canvas — spending about a fifth of the
       * bitrate on black pillarbox — and then stretched back up by the viewer.
       * Text does not survive that round trip; the averaged-away stems cannot
       * be recovered by any bitrate.
       *
       * Measured once, here, and never again while the track is live: changing
       * a canvas mid-stream reconfigures the encoder and forces a keyframe, so
       * a host dragging their window edge would glitch the whole class. Later
       * layout changes are absorbed by the letterbox instead, which is a bar
       * rather than a stutter.
       */
      const frame = frameRef.current?.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      // Snapped to a multiple of 16 because encoders prefer it, and capped so a
      // host on a 6K display does not hand their Mac a 4x encode.
      const toDevicePixels = (css: number, max: number) =>
        Math.min(max, Math.max(640, Math.round((css * dpr) / 16) * 16))

      compositor = new WorkspaceCompositor({
        width: frame ? toDevicePixels(frame.width, 2560) : 1920,
        height: frame ? toDevicePixels(frame.height, 1440) : 1080,
        // The page area only — never the tab bar or address field above it.
        getRect: () => frameRef.current?.getBoundingClientRect() ?? null,
        // "Hide me" hides the host's preview on the host's own screen only.
        // Hiding it there also takes it out of the captured window, so it is
        // drawn back in here — same place, same size — and the class always
        // sees their host.
        getCameraOverlay: () => {
          if (!selfHiddenRef.current || !camOnRef.current) return null
          const el = document.querySelector('.host-cam')
          const source = keyerRef.current?.canvas
          if (!el || !source) return null
          return { source, rect: el.getBoundingClientRect(), label: `${room.localPerson?.name ?? 'Host'} · Host` }
        },
        fps: config.workspaceFps,
      })
      // Restarting a capture during a break must not put the host's screen back
      // on the wire because the new compositor has not been told yet.
      if (pausedRef.current) {
        compositor.setPaused({ title: 'Class paused', detail: `${className} — back shortly` })
      }
      compositor.onended = () => {
        compositorRef.current = null
        room.unpublishWorkspace().catch(() => undefined)
        setSharing('idle')
        setNotice('Sharing stopped. Everyone lost the workspace — press Resume to bring it back.')
      }

      const track = await compositor.start()
      // Leaving during the capture handshake used to strand the stream: cleanup
      // found a null ref, and this compositor kept drawing with macOS's screen
      // recording indicator lit long after the class ended.
      if (goneRef.current) {
        compositor.stop()
        return
      }
      await room.publishWorkspace(track, config.workspaceBitrate, config.workspaceFps)
      /**
       * And its sound — every workspace tab, captured per tab.
       *
       * This used to publish the audio of the one frame that was active when
       * sharing began, which went silent as soon as that tab navigated (a
       * YouTube result) or the host switched tabs. The mix follows the tabs
       * instead; see src/lib/workspaceAudio.ts. A clone, because unpublishing
       * stops the track it is given and the mix has to outlive this share.
       */
      const mixer = mixerRef.current
      if (mixer) {
        mixer.setSendMuted(pausedRef.current)
        await room.publishWorkspaceAudio(mixer.track.clone()).catch(() => {
          setNotice('The workspace is shared, but its sound could not be sent to the class.')
        })
      }
      // Check again: publishing takes a moment too, and End class unmounts us.
      if (goneRef.current) {
        compositor.stop()
        return
      }
      compositorRef.current = compositor
      setSharing('live')
      setStartFailure(null)
      setNotice(null)
    } catch (err) {
      compositor?.stop()
      const name = err instanceof DOMException ? err.name : ''
      const message = err instanceof Error ? err.message : String(err)
      /**
       * A capture that refuses to start is a permission problem until proved
       * otherwise, so this opens the card that can actually fix it.
       *
       * Electron's cached permission status is no help: it reports "granted"
       * from a stale TCC entry after a rebuild changes the binary's signature,
       * which is exactly when capture starts failing. The capture attempt is
       * the only authoritative check, and "Error starting capture" is what
       * macOS says when the grant no longer applies to this build.
       *
       * The one thing not worth guessing at is the reason itself, so whatever
       * macOS said is carried onto the card rather than replaced by a guess.
       */
      setSharing('blocked')
      setStartFailure(message || null)
      setNotice(null)
      if (!(name === 'NotAllowedError' || name === 'AbortError')) {
        console.error('[bell] workspace capture failed:', err)
      }
    } finally {
      startingRef.current = false
    }
  }, [config.workspaceBitrate, config.workspaceFps, room, className])

  /* ---------------- Zpot 3: a whole screen or any window ----------------
   *
   * The class normally watches the workspace. Here the host can swap it for
   * an entire display or another app's window (PowerPoint, an IDE, a
   * whiteboard), and swap back. Same publication slot, so participants just
   * see the picture change.
   */
  const picker = useSharePicker()
  const [screenShare, setScreenShare] = useState<MediaStream | null>(null)
  const screenShareRef = useRef<MediaStream | null>(null)

  const stopScreenShare = useCallback(async (resumeWorkspace: boolean) => {
    const stream = screenShareRef.current
    screenShareRef.current = null
    setScreenShare(null)
    stream?.getTracks().forEach((t) => t.stop())
    if (resumeWorkspace && !goneRef.current) {
      await room.unpublishWorkspace().catch(() => undefined)
      await startSharing()
    }
  }, [room, startSharing])

  const shareWholeScreen = useCallback(async () => {
    const stream = await picker.pick()
    if (!stream) return
    const [video] = stream.getVideoTracks()
    if (!video) return
    video.contentHint = 'detail'
    video.addEventListener('ended', () => void stopScreenShare(true))
    const compositor = compositorRef.current
    if (compositor) {
      compositor.onended = null
      compositor.stop()
      compositorRef.current = null
    }
    try {
      await room.unpublishWorkspace().catch(() => undefined)
      await room.publishWorkspace(video, config.workspaceBitrate, config.workspaceFps)
      const [audio] = stream.getAudioTracks()
      if (audio) await room.publishWorkspaceAudio(audio).catch(() => undefined)
      screenShareRef.current?.getTracks().forEach((t) => t.stop())
      screenShareRef.current = stream
      setScreenShare(stream)
      setSharing('live')
      flash('The class now sees your screen.')
    } catch {
      stream.getTracks().forEach((t) => t.stop())
      setNotice('That screen could not be shared. Going back to the workspace.')
      void startSharing()
    }
  }, [picker, room, config.workspaceBitrate, config.workspaceFps, stopScreenShare, startSharing, flash])

  useEffect(
    () => () => {
      screenShareRef.current?.getTracks().forEach((t) => t.stop())
    },
    [],
  )

  // Mount-only. HostScreen stays mounted through a reconnect, and tying this to
  // room.status would tear the capture down on every Wi-Fi blip — freezing the
  // workspace for everyone, with the UI still claiming it was live.
  useEffect(() => {
    goneRef.current = false
    startSharing()
    return () => {
      goneRef.current = true
      compositorRef.current?.stop()
      compositorRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------------- captions ---------------- */

  const [captionsOn, setCaptionsOn] = useState(false)
  /**
   * The language this person reads the class in.
   *
   * Theirs alone: the translation runs on this machine, so choosing Tamil
   * changes what *they* see and nothing about what anybody else sees or what
   * the host said.
   */
  const [subtitleLang, setSubtitleLang] = useState('')
  /**
   * The register, dragged out into its own window.
   *
   * Here rather than in the side panel because once it is out, the panel is
   * showing chat alone and has nowhere to put the control that brings it back
   * — that lives in the title bar.
   */
  const [peopleDetached, setPeopleDetached] = useState(false)
  // Everyone else's speech, never your own: you know what you just said.
  const othersCaptions = useMemo(
    () => room.captions.filter((c) => c.fromIdentity !== room.localIdentity),
    [room.captions, room.localIdentity],
  )
  const subtitles = useSubtitles(othersCaptions, subtitleLang)

  /**
   * Tell the room when this person starts or stops reading.
   *
   * Reading means the band is on — with or without a translation, because a
   * subtitle in the original language still needs somebody to be captioning.
   */
  const { announceSubtitles } = room
  useEffect(() => {
    void announceSubtitles(captionsOn)
    return () => {
      void announceSubtitles(false)
    }
  }, [captionsOn, announceSubtitles])
  const { sendCaption } = room
  /**
   * Producing captions is not the same thing as showing them.
   *
   * The engine used to be tied to the local band's visibility, so someone who
   * hid the band to reclaim screen space stopped being captioned for the whole
   * class — and a participant who never pressed the button was never captioned
   * at all. It now runs whenever our microphone is open AND somebody has asked
   * for captions, ours or the host's. The mic is the honest signal for "there
   * is speech to transcribe"; the class switch is what makes a speaker's words
   * reach the people reading them.
   *
   * It is still gated on somebody wanting captions, because the recogniser
   * reaches a network speech service: with nobody reading, that would be a
   * classroom's audio leaving the building for nothing.
   */
  const captions = useCaptions({
    /**
     * Your own speech is recognised while your microphone is open and somebody
     * — you, the host, or any participant — is reading subtitles.
     *
     * `room.subtitlesWanted` is the part that makes translation work both
     * ways: a participant who turns subtitles on is asking everyone else to
     * caption, so what the host says and what the other students say both
     * arrive as text they can have translated. Nobody's recogniser runs when
     * nobody is reading.
     */
    enabled:
      room.micOn && (captionsOn || room.classState.captions || room.subtitlesWanted),
    defaultLang: config.captionsLang,
    onLine: sendCaption,
  })

  function toggleCaptions() {
    const next = !captionsOn
    setCaptionsOn(next)
    // Tell the class, so participants get captions on by default rather than
    // having to discover the button for themselves.
    room.updateClassState({ captions: next })
  }

  /* ---------------- recording ---------------- */

  const recorderRef = useRef<ClassRecorder | null>(null)
  const [recorderState, setRecorderState] = useState<RecorderState>('idle')
  const [recordedMs, setRecordedMs] = useState(0)
  const [saved, setSaved] = useState<{ path: string; name: string } | null>(null)
  const transcriptLinesRef = useRef<TranscriptLine[]>([])
  /** Absolute index into the hook's caption log; see transcriptDropped. */
  const consumedRef = useRef(0)
  const lastBroadcastRef = useRef(0)

  const recordable = canRecord && recordingSupported()
  // Pulled out because `room` itself is a new object on every render: an effect
  // that depends on it runs on every render, which for the audio graph would
  // mean rewalking every track in the class several times a second.
  const {
    audioEpoch,
    getAudioTracks,
    transcript,
    transcriptDropped,
    transcriptVersion,
    updateClassState,
    pushSystem,
  } = room

  /**
   * Everything a recording should hear: every voice in the room, plus the
   * sound of whatever is being shared.
   *
   * The second half is what makes a recorded lesson watchable — a video played
   * on the shared page is silent in the file without it. Where that audio comes
   * from depends on the platform, and it is often absent, so it is appended
   * rather than required. See the capture handler in electron/main.ts.
   */
  const recordingAudio = useCallback(
    () => [...getAudioTracks(), ...(mixerRef.current ? [mixerRef.current.track] : [])],
    [getAudioTracks],
  )

  // Keep the recorder's mix in step with who is in the room.
  useEffect(() => {
    const recorder = recorderRef.current
    if (!recorder || recorderState === 'idle') return
    recorder.syncAudio(recordingAudio())
    // `sharing` matters as much as audioEpoch: stopping and resuming the share
    // makes a new compositor with a new audio track, and without this the mix
    // would keep the dead one and never pick up the new.
  }, [audioEpoch, recorderState, recordingAudio, sharing])

  /* ---------------- the precorder ---------------- */

  const preRef = useRef<PreRecorder | null>(null)
  const [precorderOn, setPrecorderOn] = useState(false)

  // Same as the recorder: the mix has to follow who is in the room, or a clip
  // saved after somebody joined would be missing their voice.
  useEffect(() => {
    if (!precorderOn) return
    preRef.current?.syncAudio(recordingAudio())
  }, [audioEpoch, precorderOn, recordingAudio, sharing])

  const togglePrecorder = useCallback(async () => {
    if (preRef.current) {
      preRef.current.stop()
      preRef.current = null
      setPrecorderOn(false)
      flash('Precorder off')
      return
    }
    const compositor = compositorRef.current
    if (!compositor) {
      setNotice('Share your workspace first — the precorder keeps what the class can see.')
      return
    }
    const pre = new PreRecorder({
      video: compositor.captureForRecording(config.workspaceFps),
      fps: config.workspaceFps,
      onError: (message) => {
        setNotice(message)
        preRef.current = null
        setPrecorderOn(false)
      },
    })
    try {
      await pre.start(recordingAudio())
      preRef.current = pre
      setPrecorderOn(true)
      flash(`Precorder on — F8 for 1 min, ⌘2 to ⌘${MAX_CLIP_MINUTES} for more`, 3200)
    } catch (err) {
      pre.stop()
      setNotice(err instanceof Error ? err.message : 'The precorder could not start.')
    }
  }, [config.workspaceFps, getAudioTracks, pushSystem])

  /**
   * The hotkeys, arriving from the menu in the main process.
   *
   * Through a ref so remounting cannot stack subscriptions — one keypress
   * saving four copies of the same clip would be a peculiar bug to chase.
   */
  const saveClip = useRef<(minutes: number) => void>(() => undefined)
  saveClip.current = (minutes: number) => {
    const pre = preRef.current
    if (!pre) {
      setNotice('The precorder is off — turn it on to be able to save the last few minutes.')
      return
    }
    pre
      .saveLast(minutes, { className: room.className, code: room.code })
      .then((saved) => {
        if (!saved) {
          flash('Nothing buffered yet', 2000)
          return
        }
        // What was actually captured, not what the hotkey asked for: early in a
        // class there may be less in the buffer, and saying otherwise would be
        // a lie about the file on disk.
        flash(`Saved ${Math.round(saved.seconds / 60) || 1} min`, 1600)
      })
      .catch((err) => setNotice(err instanceof Error ? err.message : 'That clip could not be saved.'))
  }

  useEffect(() => {
    return window.bell.recording.onSaveClip((minutes) => saveClip.current(minutes))
  }, [])

  // A precorder left running after the class ends would hold its memory and
  // keep an encode alive for nothing.
  useEffect(() => {
    return () => {
      preRef.current?.stop()
      preRef.current = null
    }
  }, [])

  // Collect settled captions as they arrive, timestamped against the recording
  // rather than the wall clock, so pauses do not push the subtitles out of sync.
  useEffect(() => {
    const recorder = recorderRef.current
    if (!recorder || recorderState === 'idle') return
    const log = transcript.current
    const dropped = transcriptDropped.current
    const from = Math.max(0, consumedRef.current - dropped)
    for (let i = from; i < log.length; i++) {
      const line = log[i]
      transcriptLinesRef.current.push({
        offsetMs: recorder.offsetFor(line.at),
        from: line.from,
        text: line.text,
      })
    }
    consumedRef.current = dropped + log.length
  }, [transcriptVersion, recorderState, transcript, transcriptDropped])

  // The host's own recording clock. Participants only get a "Recording" chip,
  // so this never has to be in sync across the room — which is just as well,
  // because broadcasting a clock once a second to a thousand people would be a
  // thousand packets a second to save nobody any confusion.
  useEffect(() => {
    if (recorderState !== 'recording') return
    const id = window.setInterval(() => {
      const recorder = recorderRef.current
      if (!recorder) return
      const ms = recorder.elapsedMs
      setRecordedMs(ms)
      if (ms - lastBroadcastRef.current >= 5000) {
        lastBroadcastRef.current = ms
        updateClassState({ recordedMs: ms })
      }
    }, 1000)
    return () => window.clearInterval(id)
    // Deliberately not `room`: it is a fresh object on every render, and listing
    // it would clear and rebuild this interval faster than it can ever fire —
    // leaving the recording clock frozen at zero for the whole class.
  }, [recorderState, updateClassState])

  const stopRecording = useCallback(async () => {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    setRecorderState('idle')
    updateClassState({ recording: false, recordedMs: 0 })
    try {
      const vtt = toWebVtt(transcriptLinesRef.current)
      const result = await recorder.stop(vtt || null)
      transcriptLinesRef.current = []
      if (result) {
        setSaved({ path: result.path, name: result.path.split(/[\\/]/).pop() ?? result.path })
        pushSystem('The recording has been saved.')
      }
    } catch (err) {
      setNotice(
        err instanceof Error ? `The recording could not be closed: ${err.message}` : String(err),
      )
    }
    setRecordedMs(0)
  }, [updateClassState, pushSystem])

  const startRecording = useCallback(async () => {
    const compositor = compositorRef.current
    if (!compositor) {
      setNotice(
        'Start sharing the workspace before recording — the recording is the shared area, and ' +
          'there is nothing to record until it is live.',
      )
      return
    }
    if (recorderRef.current) return

    const recorder = new ClassRecorder({
      // A capture of our own, off the same canvas the class is watching. The
      // recorder owns it and closes it when it stops.
      video: compositor.captureForRecording(config.workspaceFps),
      ownsVideo: true,
      fps: config.workspaceFps,
      onError: (message) => {
        setNotice(message)
        stopRecording()
      },
    })

    try {
      transcriptLinesRef.current = []
      consumedRef.current = room.transcriptDropped.current + room.transcript.current.length
      lastBroadcastRef.current = 0
      recorderRef.current = recorder
      const target = await recorder.start(
        { className: room.className, code: room.code },
        recordingAudio(),
      )
      setRecorderState('recording')
      setRecordedMs(0)
      setSaved(null)
      room.updateClassState({ recording: true, recordedMs: 0 })
      // Everyone is told, in chat as well as by the chip in the title bar.
      // Recording a room full of people without saying so is not something to
      // leave to the host remembering to mention it.
      room.pushSystem(`Recording started. Saving to ${target.folder || target.name}.`)
      // A break in progress means the recorder should already be holding.
      if (pausedRef.current) {
        recorder.pause()
        setRecorderState('paused')
      }
    } catch (err) {
      recorderRef.current = null
      setRecorderState('idle')
      await recorder.cancel().catch(() => undefined)
      setNotice(
        err instanceof Error ? `Recording could not start: ${err.message}` : 'Recording could not start.',
      )
    }
  }, [config.workspaceFps, room, stopRecording])

  function toggleRecording() {
    if (recorderState === 'idle') startRecording()
    else stopRecording()
  }

  function toggleRecordingPause() {
    const recorder = recorderRef.current
    if (!recorder) return
    if (recorder.state === 'recording') {
      recorder.pause()
      setRecorderState('paused')
    } else if (recorder.state === 'paused') {
      recorder.resume()
      setRecorderState('recording')
    }
  }

  useEffect(() => listenForShortcut('KeyV', toggleRecording), [recorderState, startRecording, stopRecording])
  useEffect(() => listenForShortcut('KeyC', () => saveClip.current(1)), [])

  /* ---------------- pausing the class ---------------- */

  /** What the host's microphone was doing before the break. */
  const micBeforePauseRef = useRef(true)

  async function togglePause() {
    const next = !room.classState.paused
    pausedRef.current = next

    compositorRef.current?.setPaused(
      next ? { title: 'Class paused', detail: `${room.className} — back shortly` } : null,
    )
    // The class hears nothing from the workspace during a break either.
    mixerRef.current?.setSendMuted(next)

    if (next) {
      micBeforePauseRef.current = room.micOn
      await room.setMic(false)
      // The break is not part of the lesson, so it is not part of the file.
      const recorder = recorderRef.current
      if (recorder?.state === 'recording') {
        recorder.pause()
        setRecorderState('paused')
      }
    } else {
      // Restore rather than unmute unconditionally: a host who was muted before
      // the break should not come back live by surprise.
      if (micBeforePauseRef.current) await room.setMic(true)
      const recorder = recorderRef.current
      if (recorder?.state === 'paused') {
        recorder.resume()
        setRecorderState('recording')
      }
    }

    room.updateClassState({ paused: next })
  }

  // Ending the class while recording must still leave a playable file.
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current
      recorderRef.current = null
      if (recorder && recorder.state !== 'idle') {
        recorder.stop(toWebVtt(transcriptLinesRef.current) || null).catch(() => undefined)
      }
    }
  }, [])

  /* ---------------- ending ---------------- */

  async function reallyEnd() {
    setConfirmEnd(false)
    try {
      await room.endMeeting()
    } catch {
      /* reported into chat by the hook; stay in the class */
    }
  }

  const speaker = room.activeSpeaker
  const paused = room.classState.paused

  /** Drawn inside the captured page area, so the class sees them too. */
  const overlay = (
    <>
      {/* whoever is speaking, top-right — never the host */}
      <SpeakerTile
        name={speaker?.name ?? null}
        track={speaker ? room.cameraTracks[speaker.identity] ?? null : null}
        resizable
      />

      {/* the host, keyed off the green screen, bottom-right */}
      <div
        className={`float host-cam${chroma.enabled ? ' keyed' : ' solid'}${selfHidden ? ' self-hidden' : ''}`}
        aria-hidden={selfHidden}
      >
        <div className="keyed-mount" ref={camMountRef} />
        {!camOn && (
          <div className="cam-off">
            <VideoTile name={room.localPerson?.name ?? 'Host'} />
          </div>
        )}
        {/* The class reads this label — it is part of the shared picture — so it
            names the host rather than saying "You" to forty people. */}
        <span className="label">{room.localPerson?.name ?? 'Host'} · Host</span>
      </div>
    </>
  )

  return (
    <section className="meeting host-meeting">
      <TopBar
        peopleDetached={peopleDetached}
        onRestorePeople={() => setPeopleDetached(false)}
        className={room.className}
        code={room.code}
        role="host"
        status={room.status}
        startedAt={startedAt}
        recording={recorderState !== 'idle'}
        paused={paused}
      />

      <div className="body">
        <div className="stage host">
          <div className="workspace">
            <Workspace
              engines={config.searchEngines}
              onStatus={setNotice}
              frameRef={frameRef}
              overlay={overlay}
              onTabAudio={onTabAudio}
            />

            {/* The host keeps their own live view during a break — that is the
                point of a break — so this says plainly what the class is seeing
                instead. Without it, nothing on this screen changes and the host
                has no way to tell the break is actually in effect. */}
            {paused && (
              <div className="pause-flag">
                <strong>The class is paused</strong>
                <span>
                  Everyone sees a break card, not your screen. Your microphone is muted
                  {recorderState === 'paused' ? ' and the recording is holding' : ''}.
                </span>
                <button className="btn accent" onClick={togglePause}>
                  Resume the class
                </button>
              </div>
            )}

            {screenShare && (
              <div className="c3-screen">
                <video
                  autoPlay
                  muted
                  playsInline
                  ref={(el) => {
                    if (el && el.srcObject !== screenShare) el.srcObject = screenShare
                  }}
                />
                <div className="c3-screen-bar">
                  <ScreenShareIcon className="ico" />
                  <span>
                    The class sees <b>{screenShare.getVideoTracks()[0]?.label || 'your screen'}</b>, not the workspace.
                  </span>
                  <button className="btn" onClick={() => void shareWholeScreen()}>
                    Switch
                  </button>
                  <button className="btn accent" onClick={() => void stopScreenShare(true)}>
                    Back to workspace
                  </button>
                </div>
              </div>
            )}

            {sharing !== 'live' && !screenShare && (
              <div className="ws-banner">
                {sharing === 'blocked' ? (
                  <>
                    <strong>Zpot needs Screen Recording permission</strong>
                    <span>
                      Open System Settings › Privacy &amp; Security › Screen &amp; System Audio
                      Recording, and switch on <b>{permissionName}</b>
                      {permissionName === 'Electron' && (
                        <> — that is the name to look for while running from the terminal, not Zpot</>
                      )}
                      . Then quit the app completely and start it again; macOS only applies this on
                      a fresh launch.
                    </span>
                    {startFailure && (
                      <span className="ws-why">
                        macOS said: “{startFailure}”. Every rebuild of Zpot counts as a new app to
                        macOS, so a grant made against an earlier build no longer applies.
                      </span>
                    )}
                    <div className="banner-actions">
                      <button className="btn accent" onClick={() => window.bell.openScreenSettings()}>
                        Open System Settings
                      </button>
                      <button className="btn" onClick={startSharing}>
                        I've granted it — retry
                      </button>
                    </div>
                  </>
                ) : sharing === 'starting' ? (
                  <span>Starting the shared workspace…</span>
                ) : (
                  <>
                    <strong>Nobody can see your workspace</strong>
                    {/*
                      Said plainly, because the old wording — "the workspace is
                      not being shared" — described a state without saying what
                      it cost, and a host reading it mid-lesson has no idea
                      whether ninety people are staring at a blank stage. They
                      are.

                      The Screen Recording link is here as well as on the
                      permission card: on a Mac that is the cause nine times out
                      of ten, and every rebuild of Zpot revokes it, so an
                      apparently working grant is worth a second look.
                    */}
                    <span>
                      They are looking at a waiting screen until you start sharing. Chat, voice and
                      your camera are unaffected.
                    </span>
                    <div className="banner-actions">
                      <button className="btn accent" onClick={startSharing}>
                        Start sharing
                      </button>
                      <button className="btn" onClick={() => window.bell.openScreenSettings()}>
                        Screen Recording settings
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <CaptionBar
            line={subtitles.line}
            on={captionsOn}
            notice={subtitles.notice ?? captions.notice}
            unavailable={captions.unavailable}
          />
        </div>

        <SidePanel
          workspace={{ code: room.code, name: room.className }}
          tab={panelTab}
          onTab={(next) => {
            // Pull fresh emails at the moment they are about to be looked at.
            // This used to hang off a People button in the control column; the
            // tab is the only way in now, so the refresh belongs here.
            if (next === 'people') room.refreshRoster()
            setPanelTab(next)
          }}
          messages={room.messages}
          localIdentity={room.localIdentity}
          people={room.people}
          cameraTracks={room.cameraTracks}
          localCameraTrack={room.localCameraTrack}
          showEmails
          localRole={room.role}
          canModerate={room.role === 'host' || (room.localPerson?.admin ?? false)}
          canPopOut={room.role === 'host'}
          peopleDetached={peopleDetached}
          onPeopleDetached={setPeopleDetached}
          canAppointAdmins={room.role === 'host'}
          onSetAdmin={room.setAdminFor}
          onSetMuted={room.setMutedFor}
          onRemovePerson={room.removeFromClass}
          onMuteAll={(muted) => { void room.muteEveryone(muted) }}
          onSend={room.sendChat}
          onSendAttachment={room.sendAttachment}
          onMsgReact={room.reactToMessage}
          onDelete={room.deleteMessage}
          onReact={room.sendReaction}
          reactions={room.reactions}
          controls={
            <ControlBar
              role="host"
              onShareScreen={() => void shareWholeScreen()}
              onStopSharing={() => void stopScreenShare(true)}
              screenSharing={!!screenShare}
              micOn={room.micOn}
              camOn={camOn}
              onToggleMic={room.toggleMic}
              onToggleCam={() => setCamOn((v) => !v)}
              captionsOn={captionsOn}
              onToggleCaptions={toggleCaptions}
              subtitleLang={subtitleLang}
              onSubtitleLang={setSubtitleLang}
              subtitleLanguages={SUBTITLE_LANGUAGES}
              background={background}
              onBackground={(choice) => {
                if (choice.mode === 'none') {
                  setBackground(choice)
                  return
                }
                void backgroundSupported().then((ok) => {
                  setBackgroundOk(ok)
                  if (ok) setBackground(choice)
                  else setNotice('This Mac cannot run the background effect.')
                })
              }}
              onBackgroundOpen={() => {
                void backgroundSupported().then(setBackgroundOk)
              }}
              backgroundOk={backgroundOk}
              chroma={chroma}
              onChroma={(patch) => {
                if (patch.keyColor) keyByHandRef.current = true
                setChroma((c) => ({ ...c, ...patch }))
              }}
              onAutoKey={() => autoKey(true)}
              selfHidden={selfHidden}
              onToggleSelfHidden={() => setSelfHidden((v) => !v)}
              onLeave={() => setConfirmEnd(true)}
              ending={room.ending}
              canRecord={recordable}
              precorderOn={precorderOn}
              onTogglePrecorder={() => void togglePrecorder()}
              recorder={recorderState}
              onToggleRecording={toggleRecording}
              onToggleRecordingPause={toggleRecordingPause}
              classPaused={paused}
              onTogglePause={togglePause}
            />
          }
        />
      </div>



      {picker.element}

      {confirmEnd && (
        <div className="confirm" role="dialog" aria-label="End the class">
          <div className="confirm-card">
            <strong>End “{room.className}” for everyone?</strong>
            <p>
              All {room.people.length} {room.people.length === 1 ? 'person' : 'people'} will be
              disconnected, and the code {room.code} will stop working.
              {recorderState !== 'idle' && ' The recording will be saved first.'}
            </p>
            <div className="banner-actions">
              <button className="btn" onClick={() => setConfirmEnd(false)}>
                Keep going
              </button>
              <button className="btn danger" onClick={reallyEnd}>
                End the class
              </button>
            </div>
          </div>
        </div>
      )}

      {saved && (
        <div className="saved-card" role="status">
          <div>
            <strong>Recording saved</strong>
            <span>{saved.name}</span>
          </div>
          <div className="banner-actions">
            <button className="btn accent" onClick={() => window.bell.recording.reveal(saved.path)}>
              Show it
            </button>
            <button className="btn" onClick={() => setSaved(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {room.audioBlocked && (
        <button className="audio-unblock" onClick={room.enableAudio}>
          Sound is blocked — click to hear the room
        </button>
      )}

      {(notice || camera.error) && (
        <div className="toast show" onClick={() => setNotice(null)}>
          {notice ?? camera.error}
        </div>
      )}
    </section>
  )
}
