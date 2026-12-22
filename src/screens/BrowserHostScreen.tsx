import { listenForShortcut } from '../lib/shortcuts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Track } from 'livekit-client'
import { BrowserWorkspace, type OpenPdf } from '../components/BrowserWorkspace'
import { CaptionBar } from '../components/CaptionBar'
import { ControlBar } from '../components/ControlBar'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { TopBar } from '../components/TopBar'
import { VideoTile } from '../components/VideoTile'
import { SpeakerTile } from '../components/SpeakerTile'
import { toWebVtt, type TranscriptLine } from '../lib/captions'
import { WorkspaceCompositor } from '../lib/compositor'
import { MAX_CLIP_MINUTES, PreRecorder } from '../lib/preRecorder'
import { canRecord } from '../lib/platform'
import { ConfinementError, canCaptureElement, captureElement } from '../lib/regionCapture'
import { WorkspaceAudio } from '../lib/workspaceAudio'
import { ClassRecorder, recordingSupported, type RecorderState } from '../lib/recorder'
import { useCaptions } from '../hooks/useCaptions'
import { useSubtitles } from '../hooks/useSubtitles'
import { SUBTITLE_LANGUAGES } from '../lib/translate'
import type { BellRoom } from '../hooks/useBellRoom'
import type { BellConfig } from '../types'

/**
 * Hosting from a browser.
 *
 * The embedded workspace — the live browser and PDF reader with the host keyed
 * over them — is a desktop feature, because it needs a `<webview>` and a window
 * capture the page has no way to ask for. Here the host shares a tab or window
 * through `getDisplayMedia` and the class watches that instead.
 *
 * The consequences run through the rest of this screen. There is no compositor,
 * so pausing cannot swap the picture for a break card; instead the share is
 * withdrawn and restored, which puts every participant back on the "the class is
 * paused" card they already have. And recording captures the shared track as the
 * browser handed it over — it is whatever the host picked in the browser's own
 * picker, not a rectangle Zpot chose, which is worth the host knowing before
 * they start.
 */
export function BrowserHostScreen({ room, config, startedAt }: {
  room: BellRoom; config: BellConfig; startedAt: number
}) {
  const [tab, setTab] = useState<PanelTab>('chat')
  const [screen, setScreen] = useState<Track | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  /**
   * The sound of videos opened in the workspace, for the class.
   *
   * For the class's whole life, not one share: a video routed through this mix
   * plays nowhere else, so closing it between shares would mute the host's own
   * video. YouTube and other sites cannot be heard this way in a browser — they
   * are frames of another origin, and a frame's sound cannot be taken apart from
   * the tab's, which carries every participant too. Those are shared as their
   * own tab instead. See src/lib/workspaceAudio.ts.
   */
  const mixerRef = useRef<WorkspaceAudio | null>(null)
  /** Every video on the stage, so a mixer made later still routes them. See HostScreen. */
  const elementsRef = useRef(new Set<HTMLMediaElement>())
  useEffect(() => {
    const mixer = new WorkspaceAudio()
    mixerRef.current = mixer
    for (const el of elementsRef.current) mixer.addElement(el)
    return () => {
      mixer.close()
      if (mixerRef.current === mixer) mixerRef.current = null
    }
  }, [])
  const onMediaElement = useCallback((element: HTMLMediaElement, present: boolean) => {
    if (present) {
      elementsRef.current.add(element)
      mixerRef.current?.addElement(element)
    } else {
      elementsRef.current.delete(element)
      mixerRef.current?.removeElement(element)
    }
  }, [])
  /**
   * A message that takes itself away.
   *
   * Confirmations were going through setNotice, which only clears on a click —
   * so "Precorder on" sat over the workspace until the host noticed it and
   * dismissed it, mid-lesson. Anything that merely confirms what somebody just
   * did should be gone before they look for a way to close it. Errors keep
   * using setNotice, because an error nobody read is an error that did not
   * happen as far as the host is concerned.
   */
  const flashTimer = useRef(0)
  const flash = useCallback((message: string, ms = 1000) => {
    setNotice(message)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(
      () => setNotice((current) => (current === message ? '' : current)),
      ms,
    )
  }, [])
  useEffect(() => () => window.clearTimeout(flashTimer.current), [])
  const [confirmEnd, setConfirmEnd] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const busyRef = useRef(false)
  const goneRef = useRef(false)
  const canShare = !!navigator.mediaDevices?.getDisplayMedia

  useEffect(() => {
    goneRef.current = false
    return () => {
      goneRef.current = true
      streamRef.current?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  const stopSharing = useCallback(async () => {
    // Before the tracks: the compositor holds a rAF loop reading the source, and
    // stopping the source first leaves it drawing a dead video for a frame or two.
    compositorRef.current?.stop()
    compositorRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setScreen(null)
    await room.unpublishWorkspace()
  }, [room])

  /**
   * Choose what the class watches, or swap it for something else.
   *
   * There is no "stop" here on purpose. A class watching nothing is not a state
   * worth a button, and the browser already offers its own Stop sharing bar for
   * the times it is wanted. "Change screen" is the action a teacher actually
   * takes mid-lesson.
   *
   * The new source is acquired BEFORE the old one is let go: the picker can be
   * cancelled, and a host who changes their mind should be left sharing what
   * they were already sharing rather than nothing at all.
   */
  async function shareScreen() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setNotice('')
    try {
      /**
       * The picker cannot be skipped, so it is made to arrive already answered.
       *
       * Every share is a fresh picker and always will be: a page that could
       * capture a screen without one would be indefensible, and no browser
       * offers a way around it. What a page *can* do is say which surface it
       * wants and what it wants with it, and Chrome then opens on that with
       * the switches already set. The host's job becomes one click on the
       * thing they want to show.
       *
       * - `displaySurface: 'browser'` opens on the tab list rather than on
       *   Entire screen, because what a teacher shares is nearly always a tab.
       * - `systemAudio: 'include'` and the audio constraint are what tick
       *   "share tab audio" for them. Without it a video played to the class
       *   is silent and the host is the only person who ever hears it.
       * - `selfBrowserSurface: 'exclude'` hides Zpot's own tab from the list.
       *   Sharing it would capture the class's own voices — every participant
       *   played through an <audio> element on this page — and send them back
       *   round, so the one choice that cannot work is simply not offered.
       * - `surfaceSwitching: 'include'` lets the host move to a different tab
       *   mid-class from Chrome's own bar, without coming back here at all.
       *
       * The three processing flags are off because echo cancellation, gain
       * control and noise suppression are tuned for a voice on a microphone;
       * applied to music they duck the quiet passages and pump the loud ones.
       */
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser' },
        audio: {
          autoGainControl: false,
          echoCancellation: false,
          noiseSuppression: false,
        },
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        // No "Entire screen" tab in the picker. It is the surface most likely
        // to carry the class's own audio back into the room, and the least
        // likely to be what a teacher meant.
        monitorTypeSurfaces: 'exclude',
      } as DisplayMediaStreamOptions)
      // Only now is the previous share given up.
      if (streamRef.current) {
        compositorRef.current?.stop()
        compositorRef.current = null
        streamRef.current.getTracks().forEach((t) => t.stop())
        streamRef.current = null
        await room.unpublishWorkspace().catch(() => undefined)
      }
      if (goneRef.current) { stream.getTracks().forEach((track) => track.stop()); return }
      streamRef.current = stream
      const sourceTrack = stream.getVideoTracks()[0]
      sourceTrack.contentHint = 'detail'
      sourceTrack.addEventListener('ended', () => {
        stopSharing().catch(() => setNotice('Sharing stopped. Please try sharing again.'))
      }, { once: true })
      // Composited, not published raw: the shared tab is the background and the
      // keyed host is drawn over it, so the class gets one picture with the
      // teacher in front of the page.
      const track = await publishComposited(stream, 'tab')
      const publication = await room.publishWorkspace(track, config.workspaceBitrate, config.workspaceFps)
      if (goneRef.current || track.readyState === 'ended') {
        await stopSharing()
        return
      }
      // The sound of what is being shared, when the browser gave us any.
      /**
       * Sound is sent only from a *tab*, and that rule is not cosmetic.
       *
       * A tab's audio is that tab's audio, and Zpot's own tab is excluded from
       * the picker, so what is captured cannot contain the class. A window or
       * a whole display is different: on macOS "system audio" is everything
       * the machine is playing, which includes every participant coming out of
       * the speakers. Publishing that sends the room its own sound back, it
       * arrives, plays, and is captured again — a loop that gets louder and
       * rougher and does not stop when everybody mutes, because nobody's
       * microphone was ever in it.
       *
       * So the surface is checked after the fact rather than hoped for:
       * `displaySurface` is what the host actually picked, not what was asked
       * for, and anything other than a tab loses its audio here.
       */
      const shareAudio = stream.getAudioTracks()[0]
      const surface = (sourceTrack.getSettings() as { displaySurface?: string }).displaySurface
      if (shareAudio && surface === 'browser') {
        await room.publishWorkspaceAudio(shareAudio).catch(() => {
          setNotice('The picture is shared, but its sound could not be sent.')
        })
      } else if (shareAudio) {
        shareAudio.stop()
        setNotice(
          'Sharing without sound: only a browser tab can be shared with its audio. ' +
            'Sharing a window or a whole screen would send the class its own sound back.',
        )
      }
      setScreen(publication.track ?? null)
    } catch (err) {
      await stopSharing().catch(() => undefined)
      setNotice(err instanceof Error ? err.message : 'Screen sharing could not start.')
    } finally {
      busyRef.current = false
      if (!goneRef.current) setBusy(false)
    }
  }

  /* ---------------- the host, drawn into the workspace ---------------- */

  /**
   * The camera goes INTO the published picture, not alongside it.
   *
   * This is how the desktop build has always worked, and it is what the web
   * build did before 1.4.0. Moving the host to a separate track that
   * participants drew themselves looked cleaner and was not: a camera track
   * only reaches a viewer if their client subscribes to it, and Zpot's tiles
   * only subscribe once they are visible, which they never were. The host
   * pressed "Hide me" and left the class.
   *
   * Compositing removes that whole class of failure. The host is part of the
   * screen share every participant already receives, so there is nothing to
   * subscribe to, nothing to go missing, and no difference between what the
   * host sees and what the class sees. It also makes the green screen real
   * again: keying happens before the encode, which is the only point at which
   * transparency still exists — WebRTC itself carries no alpha channel.
   */
  /**
   * The host's own corner shows the track they are publishing. Nothing else.
   *
   * It used to show a second capture of the same camera, keyed against a green
   * screen. That cost a whole extra getUserMedia on a machine that usually has
   * one camera, and two readers of one camera fight: frames stall and the
   * picture blinks black. It also showed the host something the class never
   * received, because on this screen the keyed canvas was never composited into
   * anything — what went out was always the plain camera track.
   *
   * So: one capture, and the preview is literally the outgoing picture. If the
   * background looks right here, it is right for everyone. Replacing what is
   * behind you is the Background control's job now, and unlike the keyer it
   * happens on the track the class actually receives.
   */

  /**
   * Hide the host's own tile, and nothing else.
   *
   * Local, and announced to the class only so participants know whether to draw
   * the host themselves — see the toggle below.
   */
  const [selfHidden, setSelfHidden] = useState(false)

  const compositorRef = useRef<WorkspaceCompositor | null>(null)
  /**
   * Which capture is feeding the compositor.
   *
   * Kept even though the camera is no longer drawn on top, because the two
   * paths still differ elsewhere: 'element' is confined to the workspace by
   * Element Capture, 'tab' is whatever the host picked in the browser's picker.
   */
  const sourceKindRef = useRef<'element' | 'tab'>('element')

  /**
   * Wrap a raw capture in the compositor, and publish that instead.
   *
   * This is what puts the host in front of the workspace rather than beside it,
   * and it is the same class the desktop build uses — it just takes the capture
   * as an argument here, because a browser has already shown the host a picker
   * and must not be sent back to it.
   */
  const publishComposited = useCallback(
    async (source: MediaStream, kind: 'element' | 'tab') => {
      sourceKindRef.current = kind
      const compositor = new WorkspaceCompositor({
        source,
        fps: config.workspaceFps,
        // No getRect: the capture is already exactly the region to publish.
        /**
         * The camera is not drawn into the published picture.
         *
         * Participants render the host's camera themselves from the track they
         * already receive — see JoineeScreen.
         */
      })
      compositor.onended = () => {
        compositorRef.current = null
        stopSharing().catch(() => undefined)
      }
      const track = await compositor.start()
      compositorRef.current = compositor
      return track
    },
    [config.workspaceFps, stopSharing],
  )

    /**
   * The element the class sees.
   *
   * Held as a ref rather than state because the capture reads it once, at the
   * moment sharing starts; re-rendering on every assignment would buy nothing.
   */
  const frameRef = useRef<HTMLDivElement | null>(null)
  const setFrame = useCallback((el: HTMLDivElement | null) => {
    frameRef.current = el
  }, [])

  /**
   * Publish the workspace itself — used when a PDF is open.
   *
   * This is the browser's nearest thing to what the desktop build does: capture
   * our own tab and confine it to the workspace element, so the tab row, the
   * chat column and the register are outside the picture rather than merely
   * behind something. captureElement refuses rather than publishing an
   * unconfined tab, so a failure here costs a share, not everybody's email
   * address.
   */
  const shareWorkspace = useCallback(async () => {
    if (busyRef.current) return
    const el = frameRef.current
    if (!el) return
    busyRef.current = true
    setBusy(true)
    setNotice('')
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop())
        streamRef.current = null
        await room.unpublishWorkspace()
      }
      const captured = await captureElement(el, config.workspaceFps)
      if (goneRef.current) { captured.stop(); return }
      captured.contentHint = 'detail'
      const sourceStream = new MediaStream([captured])
      streamRef.current = sourceStream
      // 'element': the keyed canvas lives inside the captured element already,
      // so the compositor must not draw it a second time.
      const track = await publishComposited(sourceStream, 'element')
      captured.addEventListener('ended', () => {
        stopSharing().catch(() => setNotice('Sharing stopped. Open the PDF again to resume.'))
      }, { once: true })
      const publication = await room.publishWorkspace(
        track, config.workspaceBitrate, config.workspaceFps,
      )
      if (goneRef.current || track.readyState === 'ended') { await stopSharing(); return }
      // The workspace's own videos, with the picture. A clone, because
      // unpublishing stops the track it is handed and the mix outlives a share.
      if (mixerRef.current) {
        await room.publishWorkspaceAudio(mixerRef.current.track.clone()).catch(() => {
          setNotice('The workspace is shared, but its sound could not be sent to the class.')
        })
      }
      setScreen(publication.track ?? null)
    } catch (err) {
      await stopSharing().catch(() => undefined)
      // A refusal to confine is the one message worth showing verbatim: it
      // explains why nothing is being shared, which is otherwise baffling.
      setNotice(
        err instanceof ConfinementError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'The workspace could not be shared.',
      )
    } finally {
      busyRef.current = false
      if (!goneRef.current) setBusy(false)
    }
  }, [config.workspaceBitrate, config.workspaceFps, room, stopSharing])

  /**
   * A PDF was opened or closed in the workspace.
   *
   * Opening one starts the confined capture without the host asking, because
   * "open a PDF" plainly means "show the class this PDF" — making them press
   * Share afterwards is a step that exists only because of how this is built.
   */
  const onPdfOpen = useCallback((pdf: OpenPdf | null) => {
    if (!pdf || !canCaptureElement()) return
    // Let React paint the PDF before the frame is captured, or the first
    // seconds of the share are of an empty box.
    requestAnimationFrame(() => { void shareWorkspace() })
  }, [shareWorkspace])

  // See HostScreen: `room` is a new object every render, so effects take the
  // stable pieces off it rather than the whole thing.
  const { audioEpoch, getAudioTracks, transcript, transcriptDropped, transcriptVersion } = room

  /* ---------------- the precorder ---------------- */

  const preRef = useRef<PreRecorder | null>(null)
  const [precorderOn, setPrecorderOn] = useState(false)

  // The mix has to follow who is in the room, or a clip saved after somebody
  // joined would be missing their voice.
  useEffect(() => {
    if (!precorderOn) return
    preRef.current?.syncAudio(getAudioTracks())
  }, [audioEpoch, precorderOn, getAudioTracks])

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
      setNotice('Put something on screen first — the precorder keeps what the class can see.')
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
      await pre.start(getAudioTracks())
      preRef.current = pre
      setPrecorderOn(true)
      flash(
        `Precorder on — F8 for 1 min, ${
          navigator.platform.startsWith('Mac') ? '\u2318' : 'Ctrl+'
        }2 to ${navigator.platform.startsWith('Mac') ? '\u2318' : 'Ctrl+'}${MAX_CLIP_MINUTES} for more`,
      )
    } catch (err) {
      pre.stop()
      setNotice(err instanceof Error ? err.message : 'The precorder could not start.')
    }
  }, [config.workspaceFps, getAudioTracks, flash])

  /**
   * The hotkeys.
   *
   * The desktop build gets these from the application menu. A page has to
   * listen for them, and it must save inside the keypress: the browser only
   * opens a save dialog during a real user gesture, so deferring the work would
   * lose the clip to a blocked picker.
   */
  const saveClipRef = useRef<(minutes: number) => void>(() => undefined)
  saveClipRef.current = (minutes: number) => {
    const pre = preRef.current
    if (!pre) {
      setNotice('The precorder is off — turn it on to save the last few minutes.')
      return
    }
    pre
      .saveLast(minutes, { className: room.className, code: room.code })
      .then((saved) => {
        if (!saved) {
          flash('Nothing buffered yet')
          return
        }
        // What was actually captured, not what was asked for: early in a class
        // there may be less in the buffer than the hotkey requested, and
        // claiming otherwise would be a lie about the file on disk.
        flash(`Saved ${Math.round(saved.seconds / 60) || 1} min`)
      })
      .catch((err) => setNotice(err instanceof Error ? err.message : 'That clip could not be saved.'))
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      // Never while somebody is typing a message.
      const el = event.target as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (event.key === 'F8') {
        event.preventDefault()
        saveClipRef.current(1)
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      const n = Number(event.key)
      if (Number.isInteger(n) && n >= 2 && n <= MAX_CLIP_MINUTES) {
        event.preventDefault()
        saveClipRef.current(n)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A precorder left running would hold its buffer for as long as the tab lives.
  useEffect(() => () => {
    preRef.current?.stop()
    preRef.current = null
  }, [])

  function report(action: () => Promise<void>) {
    action().catch((err) => setNotice(err instanceof Error ? err.message : 'Please try again.'))
  }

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
  // See HostScreen: produced whenever the mic is open and somebody wants them.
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

  /* ---------------- recording ---------------- */

  const recorderRef = useRef<ClassRecorder | null>(null)
  const [recorderState, setRecorderState] = useState<RecorderState>('idle')
  const [recordedMs, setRecordedMs] = useState(0)
  const transcriptLinesRef = useRef<TranscriptLine[]>([])
  const consumedRef = useRef(0)
  const recordable = canRecord && recordingSupported()

  useEffect(() => {
    const recorder = recorderRef.current
    if (!recorder || recorderState === 'idle') return
    recorder.syncAudio(getAudioTracks())
  }, [audioEpoch, recorderState, getAudioTracks])

  useEffect(() => {
    const recorder = recorderRef.current
    if (!recorder || recorderState === 'idle') return
    const log = transcript.current
    const dropped = transcriptDropped.current
    for (let i = Math.max(0, consumedRef.current - dropped); i < log.length; i++) {
      transcriptLinesRef.current.push({
        offsetMs: recorder.offsetFor(log[i].at),
        from: log[i].from,
        text: log[i].text,
      })
    }
    consumedRef.current = dropped + log.length
  }, [transcriptVersion, recorderState, transcript, transcriptDropped])

  useEffect(() => {
    if (recorderState !== 'recording') return
    const id = window.setInterval(() => setRecordedMs(recorderRef.current?.elapsedMs ?? 0), 1000)
    return () => window.clearInterval(id)
  }, [recorderState])

  const stopRecording = useCallback(async () => {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    setRecorderState('idle')
    setRecordedMs(0)
    room.updateClassState({ recording: false, recordedMs: 0 })
    const result = await recorder
      .stop(toWebVtt(transcriptLinesRef.current) || null)
      .catch(() => null)
    transcriptLinesRef.current = []
    if (result) room.pushSystem(`The recording has been saved as ${result.path}.`)
    if (result) flash('Recording saved')
  }, [room, flash])

  async function startRecording() {
    const stream = streamRef.current
    if (!stream) {
      setNotice('Share a screen first — the recording is the shared picture.')
      return
    }
    if (recorderRef.current) return
    const video = stream.getVideoTracks()[0]
    const recorder = new ClassRecorder({
      // The live screen share, which the class is still watching. Stopping the
      // recording must not stop this.
      video,
      ownsVideo: false,
      fps: config.workspaceFps,
      onError: (message) => {
        setNotice(message)
        stopRecording()
      },
    })
    try {
      transcriptLinesRef.current = []
      consumedRef.current = room.transcriptDropped.current + room.transcript.current.length
      recorderRef.current = recorder
      await recorder.start({ className: room.className, code: room.code }, room.getAudioTracks())
      setRecorderState('recording')
      setRecordedMs(0)
      room.updateClassState({ recording: true, recordedMs: 0 })
      room.pushSystem('Recording started.')
      flash('Recording started')
    } catch (err) {
      recorderRef.current = null
      setRecorderState('idle')
      await recorder.cancel().catch(() => undefined)
      setNotice(err instanceof Error ? err.message : 'Recording could not start.')
    }
  }

  useEffect(() => listenForShortcut('KeyV', () => {
    if (recorderState === 'idle') void startRecording()
    else void stopRecording()
  }))
  useEffect(() => listenForShortcut('KeyC', () => saveClipRef.current(1)), [])

  // A class that ends while recording must still leave a playable file.
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current
      recorderRef.current = null
      if (recorder && recorder.state !== 'idle') {
        recorder.stop(toWebVtt(transcriptLinesRef.current) || null).catch(() => undefined)
      }
    }
  }, [])

  /* ---------------- pausing ---------------- */

  const micBeforePauseRef = useRef(true)

  async function togglePause() {
    const next = !room.classState.paused
    if (next) {
      micBeforePauseRef.current = room.micOn
      await room.setMic(false)
      // No compositor to swap the picture, so withdraw it instead.
      if (streamRef.current) await room.unpublishWorkspace().catch(() => undefined)
      const recorder = recorderRef.current
      if (recorder?.state === 'recording') {
        recorder.pause()
        setRecorderState('paused')
      }
    } else {
      if (micBeforePauseRef.current) await room.setMic(true)
      const track = streamRef.current?.getVideoTracks()[0]
      if (track && track.readyState === 'live') {
        await room
          .publishWorkspace(track, config.workspaceBitrate, config.workspaceFps)
          .catch(() => setNotice('Sharing did not come back. Share the screen again.'))
      }
      const recorder = recorderRef.current
      if (recorder?.state === 'paused') {
        recorder.resume()
        setRecorderState('recording')
      }
    }
    room.updateClassState({ paused: next })
  }

  // Excludes the host, in useBellRoom: the host's voice would win nearly every
  // sample and pinning their own face over their own workspace tells them
  // nothing they do not know.
  const speaker = room.activeSpeaker

  return <section className="meeting host-meeting browser-host">
    <TopBar
        peopleDetached={peopleDetached}
        onRestorePeople={() => setPeopleDetached(false)} className={room.className} code={room.code} role="host" status={room.status}
      startedAt={startedAt} recording={recorderState !== 'idle'} paused={room.classState.paused}
      /*
        Sharing the workspace, not asking which screen.

        The browser will always put a picker in front of this — no page may
        capture a screen without one, and that is not negotiable. What *is*
        negotiable is how much of a decision it asks for: `preferCurrentTab`
        inside shareWorkspace reduces it to a single entry, already selected,
        with no audio switch to consider. One click, and the host never has to
        understand the difference between a tab, a window and a display.

        It also crops to the workspace itself, so the chat and the register —
        which carry everybody's name and email — never leave this machine.
      */
      onShareScreen={
        canShare
          ? () => { void (canCaptureElement() ? shareWorkspace() : shareScreen()) }
          : undefined
      }
      onStopSharing={screen ? () => { void stopSharing() } : undefined}
      sharing={Boolean(screen)} shareBusy={busy} />
    <div className="body">
      <div className="stage host">
        <div className="workspace">
          <BrowserWorkspace
            engines={config.searchEngines}
            frameRef={setFrame}
            busy={busy}
            sharing={Boolean(screen)}
            onPdfOpen={onPdfOpen}
            onShareTab={() => { void shareScreen() }}
            onMediaElement={onMediaElement}
            onStatus={setNotice}
            onShareWorkspace={
              canCaptureElement() ? () => { void shareWorkspace() } : undefined
            }
          />

          {/*
            The tiles sit beside the workspace, not inside it.

            `.workspace` positions them; `.ws-frame` is what Element Capture
            publishes. Keeping them out of the frame means the host's own
            preview — and "Hide me", which is a CSS rule on it — cannot change
            the picture the class receives. Participants draw the host from the
            camera track they already have.
          */}
              {/* Whoever is speaking, top-right — never the host. Same markup
                  and classes as the desktop build, so one stylesheet dresses
                  both and the two screens stay recognisably the same room. */}
              <SpeakerTile
                name={speaker?.name ?? null}
                track={speaker ? room.cameraTracks[speaker.identity] ?? null : null}
                resizable
              />

              {/* The host, keyed off the green screen, bottom-right. The same
                  markup and classes as the desktop build, so one stylesheet
                  dresses both.

                  The track here is the one LiveKit publishes — the same one the
                  class receives. Previously this showed a separate capture fed
                  through the keyer, which meant the host could be looking at a
                  working preview while nothing was reaching anybody. */}
              <div
                className={`float host-cam solid${selfHidden ? ' self-hidden' : ''}`}
                aria-hidden={selfHidden}
              >
                <VideoTile track={room.localCameraTrack} name={room.localPerson?.name ?? 'Host'} mirror />
                {!room.camOn && (
                  <div className="cam-off">
                    <VideoTile name={room.localPerson?.name ?? 'Host'} />
                  </div>
                )}
                {/* The class reads this label — it is part of the shared picture — so it
            names the host rather than saying "You" to forty people. */}
        <span className="label">{room.localPerson?.name ?? 'Host'} · Host</span>
              </div>
            
          {!canShare && (
            <div className="browser-sharing">
              <span>
                This browser supports camera and voice hosting. Use a desktop browser to
                share your screen.
              </span>
            </div>
          )}
        </div>
        <CaptionBar line={subtitles.line} on={captionsOn} notice={subtitles.notice ?? captions.notice}
          unavailable={captions.unavailable} />
      </div>
      <SidePanel tab={tab}
        onTab={(next) => {
          if (next === 'people') report(room.refreshRoster)
          setTab(next)
        }}
        messages={room.messages} localIdentity={room.localIdentity}
        cameraTracks={room.cameraTracks} localCameraTrack={room.localCameraTrack}
        people={room.people} showEmails localRole={room.role} onSend={room.sendChat}
        onSendAttachment={room.sendAttachment}
        canModerate={room.role === 'host' || (room.localPerson?.admin ?? false)}
          canPopOut={room.role === 'host'}
          peopleDetached={peopleDetached}
          onPeopleDetached={setPeopleDetached}
        canAppointAdmins={room.role === 'host'}
        onSetAdmin={room.setAdminFor} onSetMuted={room.setMutedFor}
        onRemovePerson={room.removeFromClass}
        onMuteAll={(muted) => report(() => room.muteEveryone(muted))}
        onMsgReact={room.reactToMessage} onDelete={room.deleteMessage}
        onReact={room.sendReaction}
        reactions={room.reactions}
        controls={
          <ControlBar role="host" micOn={room.micOn} camOn={room.camOn}
            onToggleMic={() => report(room.toggleMic)} onToggleCam={() => report(room.toggleCam)}
            background={room.background}
            onBackground={(choice) => {
              void room.setBackground(choice)
            }}
            onBackgroundOpen={() => {
              void room.checkBackgroundSupport()
            }}
            backgroundOk={room.backgroundOk}
            backgroundBusy={room.backgroundBusy}
            /*
              Green screen, and on this screen it is real.
              It used to key a second, private capture that the class never
              received. Now it chooses how the background effect separates you
              — by colour instead of by guessing — and that runs on the track
              everybody is watching.
            */
            chroma={room.chroma}
            onChroma={room.setChroma}
            onAutoKey={() => { void room.autoKeyChroma() }}
            selfHidden={selfHidden}
            onToggleSelfHidden={() => setSelfHidden((v) => !v)}
            precorderOn={precorderOn}
            onTogglePrecorder={() => report(togglePrecorder)}
            captionsOn={captionsOn}
            onToggleCaptions={() => {
              const next = !captionsOn
              setCaptionsOn(next)
              room.updateClassState({ captions: next })
            }}
              subtitleLang={subtitleLang}
              onSubtitleLang={setSubtitleLang}
              subtitleLanguages={SUBTITLE_LANGUAGES}
            canRecord={recordable}
            recorder={recorderState}
            onToggleRecording={() => (recorderState === 'idle' ? startRecording() : stopRecording())}
            onToggleRecordingPause={() => {
              const recorder = recorderRef.current
              if (!recorder) return
              if (recorder.state === 'recording') { recorder.pause(); setRecorderState('paused') }
              else if (recorder.state === 'paused') { recorder.resume(); setRecorderState('recording') }
            }}
            classPaused={room.classState.paused}
            onTogglePause={() => report(togglePause)}
            onLeave={() => setConfirmEnd(true)}
            ending={room.ending} />
        } />
    </div>

    {confirmEnd && <div className="confirm"><div className="confirm-card">
      <strong>End this class for everyone?</strong>
      <p>Everyone will be disconnected and this meeting code will close.</p>
      <div className="banner-actions">
        <button className="btn" onClick={() => setConfirmEnd(false)}>Keep going</button>
        <button className="btn danger" disabled={room.ending} onClick={() => report(async () => {
          await room.endMeeting(); setConfirmEnd(false)
        })}>{room.ending ? 'Ending…' : 'End class'}</button>
      </div>
    </div></div>}
    {room.audioBlocked && <button className="audio-unblock" onClick={room.enableAudio}>Tap to hear the room</button>}
    {notice && <div role="alert" className="toast show" onClick={() => setNotice('')}>{notice}</div>}
  </section>
}
