import { WaitingGame } from '../games/WaitingGame'
import { useEffect, useMemo, useRef, useState } from 'react'

import { CaptionBar } from '../components/CaptionBar'
import { ControlBar } from '../components/ControlBar'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { TopBar } from '../components/TopBar'
import { VideoTile } from '../components/VideoTile'
import { SpeakerTile } from '../components/SpeakerTile'
import { Logo } from '../components/Logo'
import { useCaptions } from '../hooks/useCaptions'
import { useSubtitles } from '../hooks/useSubtitles'
import { SUBTITLE_LANGUAGES } from '../lib/translate'
import type { BellRoom } from '../hooks/useBellRoom'
import type { BellConfig } from '../types'
import { ClassRecorder, recordingSupported, type RecorderState } from '../lib/recorder'

type Props = {
  room: BellRoom
  config: BellConfig
  startedAt: number
  onLeave: () => void
}

/**
 * The participant's screen.
 *
 * Left ~75%: the host's workspace — just the page they are showing, with the
 * host keyed in bottom-right — and the caption band beneath it. The host's tab
 * bar and address field are outside the captured area and never reach here,
 * which is the point: participants watch the class, they do not watch it being
 * driven.
 *
 * Right ~25%: chat, the register, and your own controls. Across the foot:
 * everyone in the class.
 *
 * The microphone and camera are this person's own from the moment they arrive —
 * they start closed, and nobody has to be asked to open them.
 */
export function JoineeScreen({ room, config, startedAt, onLeave }: Props) {
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  /**
   * "Hide me", and it means only that.
   *
   * Local state, published nowhere: it removes your own tile from your own
   * view of the workspace. The host and every other participant still see you,
   * because your camera track is untouched — the only thing that changes is
   * whether this browser draws it for you.
   */
  const [selfHidden, setSelfHidden] = useState(false)
  /**
   * Theatre mode: the chat column folds away and the workspace takes the
   * window.
   *
   * Participant-only on purpose. The host's panel is the one place their
   * register of names and email addresses lives, and it is private precisely
   * because it sits outside the captured rectangle — collapsing it there, and
   * floating controls over the workspace, would put both into the picture the
   * class receives.
   */
  const [panelHidden, setPanelHidden] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)

  const speaker = room.activeSpeaker
  const me = room.localPerson
  const host = room.people.find((person) => person.role === 'host')
  const stageTrack = room.workspaceTrack ?? (host ? room.cameraTracks[host.identity] : null)

  /**
   * A participant may record the class for themselves: what they see (the
   * host's workspace) and everyone's voices, saved to this computer. The class
   * is told in chat — nobody gets recorded without knowing.
   */
  const recorderRef = useRef<ClassRecorder | null>(null)
  const [recorderState, setRecorderState] = useState<RecorderState>('idle')
  const { getAudioTracks, audioEpoch } = room
  useEffect(() => {
    if (recorderState !== 'idle') recorderRef.current?.syncAudio(getAudioTracks())
  }, [audioEpoch, recorderState, getAudioTracks])
  const stopMyRecording = async () => {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    setRecorderState('idle')
    try {
      const result = await recorder.stop(null)
      if (result) room.pushSystem(`Your recording is saved: ${result.path.split(/[\\/]/).pop() ?? result.path}`)
      void room.sendChat('⏹ I stopped recording this class.')
    } catch (err) {
      room.pushSystem(err instanceof Error ? `The recording could not be saved: ${err.message}` : 'The recording could not be saved.')
    }
  }
  const startMyRecording = async () => {
    const source = room.workspaceTrack ?? (host ? room.cameraTracks[host.identity] : null)
    const video = source?.mediaStreamTrack
    if (!video) {
      room.pushSystem('There is nothing to record yet — recording starts once the host is sharing.')
      return
    }
    const recorder = new ClassRecorder({
      video: video.clone(),
      ownsVideo: true,
      fps: 30,
      onError: (message) => {
        room.pushSystem(message)
        void stopMyRecording()
      },
    })
    recorderRef.current = recorder
    try {
      await recorder.start({ className: room.className, code: room.code }, getAudioTracks())
      setRecorderState('recording')
      void room.sendChat('⏺ I am recording this class.')
    } catch (err) {
      recorderRef.current = null
      setRecorderState('idle')
      await recorder.cancel().catch(() => undefined)
      room.pushSystem(err instanceof Error ? `Recording could not start: ${err.message}` : 'Recording could not start.')
    }
  }
  // Leaving the class closes the file rather than abandoning it.
  useEffect(() => () => void recorderRef.current?.stop(null).catch(() => undefined), [])

  // Double-click the workspace to go full-bleed — people read slides this way.
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    let full = false
    const onDouble = () => {
      full = !full
      window.bell.setFullscreen(full)
    }
    el.addEventListener('dblclick', onDouble)
    return () => el.removeEventListener('dblclick', onDouble)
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
  /** So the host switching captions on cannot override a local decision to hide them. */
  const followedHostRef = useRef(false)

  const hostWantsCaptions = room.classState.captions
  useEffect(() => {
    if (!hostWantsCaptions || followedHostRef.current) return
    followedHostRef.current = true
    setCaptionsOn(true)
  }, [hostWantsCaptions])

  const { sendCaption } = room
  // See HostScreen: hiding the band is a display choice and must not stop the
  // class from seeing what you said. Closing your microphone is what does that.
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

  const controls = (
    <ControlBar
      horizontal={panelHidden}
      handRaised={(me?.handRaisedAt ?? 0) > 0}
      onToggleHand={() => {
        void room.raiseHand(!((me?.handRaisedAt ?? 0) > 0))
      }}
      onReaction={room.sendReaction}
        role="joinee"
        micOn={room.micOn}
        camOn={room.camOn}
        onToggleMic={room.toggleMic}
        onToggleCam={room.toggleCam}
        captionsOn={captionsOn}
        onToggleCaptions={() => {
          // Once someone has decided for themselves, stop following the
          // host's switch — having captions reappear after you hid them
          // is worse than never having had them.
          followedHostRef.current = true
          setCaptionsOn((v) => !v)
        }}
              subtitleLang={subtitleLang}
              onSubtitleLang={setSubtitleLang}
              subtitleLanguages={SUBTITLE_LANGUAGES}
        background={room.background}
        onBackground={(choice) => {
          void room.setBackground(choice)
        }}
        onBackgroundOpen={() => {
          void room.checkBackgroundSupport()
        }}
        backgroundOk={room.backgroundOk}
        backgroundBusy={room.backgroundBusy}
        classPaused={room.classState.paused}
        selfHidden={selfHidden}
        onToggleSelfHidden={() => setSelfHidden((v) => !v)}
        canRecord={recordingSupported()}
        recorder={recorderState}
        onToggleRecording={() => void (recorderState === 'idle' ? startMyRecording() : stopMyRecording())}
        onLeave={onLeave}
      />
  )

  return (
    <section className={`meeting${panelHidden ? ' panel-hidden' : ''}`}>
      <TopBar
        className={room.className}
        code={room.code}
        role="joinee"
        sidebarOpen={!panelHidden}
        onToggleSidebar={() => setPanelHidden((v) => !v)}
        status={room.status}
        startedAt={startedAt}
        recording={room.classState.recording || recorderState !== 'idle'}
        paused={room.classState.paused}
      />

      <div className="body">
        <div className="stage">
          <div className="workspace viewer" ref={stageRef}>
            {stageTrack ? (
              <VideoTile
                track={stageTrack}
                name={room.workspaceTrack ? 'Host workspace' : host?.name || 'Host'}
                muted={false}
                className="stage-video"
              />
            ) : (
              <div className="ws-empty">
                <div className="box">
                  <Logo className="waiting-mark" />
                  <strong>
                    {room.classState.paused ? 'The class is paused' : 'Waiting for the host'}
                  </strong>
                  <span>
                    {room.classState.paused
                      ? 'Your host has stepped away for a moment. Chat is still live.'
                      : room.className
                        ? `“${room.className}” is open. The workspace appears here the moment the host starts sharing — chat is already live.`
                        : 'The workspace appears here the moment the host starts sharing. Chat is already live.'}
                  </span>
                  <WaitingGame waiting={!host && !room.classState.paused} />
                </div>
              </div>
            )}

            {/*
              Whoever is speaking — but only while there is no workspace.

              Once the host shares, the speaker tile and the host's camera are
              already *in the picture*: they float over the host's workspace,
              and both the desktop capture (Zpot's own window, cropped to the
              workspace) and the web capture (Element Capture of the same area)
              take them with it. Drawing them again here put a second copy of
              each on top of the first — the doubled tile people reported — and
              the copy here could not match the size the host had dragged theirs
              to. So the host's copy is the only one, and every participant sees
              the speaker exactly as large as the host chose.

              Before anything is shared there is nothing to carry them, so the
              speaker tile is drawn here then, and only then.
            */}
            {!room.workspaceTrack && (
              <SpeakerTile
                name={speaker && !speaker.isLocal ? speaker.name : null}
                track={
                  speaker && !speaker.isLocal ? room.cameraTracks[speaker.identity] ?? null : null
                }
              />
            )}

            {/* Your own camera, bottom-left.
                Hidden here and nowhere else: "Hide me" takes your tile off your
                own screen so the workspace is not crowded by your own face. The
                host and everybody else go on seeing you exactly as before —
                this publishes nothing and tells nobody. Somebody who wants to
                actually stop being seen has the Camera button. */}
            <div className={`float self-cam${selfHidden ? ' self-hidden' : ''}`} aria-hidden={selfHidden}>
              <VideoTile
                track={room.localCameraTrack}
                name={me?.name ?? 'You'}
                mirror
                className={room.camOn ? '' : 'hidden-video'}
              />
              <span className="label">You</span>
            </div>

          </div>

          <CaptionBar
            line={subtitles.line}
            on={captionsOn}
            notice={subtitles.notice ?? captions.notice}
            unavailable={captions.unavailable}
          />
        </div>

        {!panelHidden && (
        <SidePanel
            banner={
              /*
                Raise hand, full width, directly under the message box.
  
                Deliberately a message rather than a request for permission —
                everybody in a Zpot class may already unmute. This is for the
                student who would rather not talk over the teacher, which is most
                of them: it says "I have something" and leaves the timing to the
                person running the lesson.
              */
              <button
                className={`hand-capsule${(me?.handRaisedAt ?? 0) > 0 ? ' on' : ''}`}
                onClick={() => {
                  void room.raiseHand(!((me?.handRaisedAt ?? 0) > 0))
                }}
                aria-pressed={(me?.handRaisedAt ?? 0) > 0}
                title={
                  (me?.handRaisedAt ?? 0) > 0
                    ? 'Put your hand down'
                    : 'Let the host know you have something to say'
                }
              >
                <span className="hand-emoji" aria-hidden="true">🖐️</span>
                {(me?.handRaisedAt ?? 0) > 0 ? 'Hand up — tap to lower' : 'Raise hand'}
              </button>
            }
            tab={panelTab}
            onTab={setPanelTab}
            workspace={{ code: room.code, name: room.className }}
            messages={room.messages}
            localIdentity={room.localIdentity}
            people={room.people}
            showEmails={false}
            cameraTracks={room.cameraTracks}
            localCameraTrack={room.localCameraTrack}
            localRole={room.role}
            canModerate={room.role === 'host' || (room.localPerson?.admin ?? false)}
            canPopOut={room.role === 'host'}
            canAppointAdmins={room.role === 'host'}
            onSetAdmin={room.setAdminFor}
            onSetMuted={room.setMutedFor}
            onRemovePerson={room.removeFromClass}
            onSend={room.sendChat}
            onSendAttachment={room.sendAttachment}
            onMsgReact={room.reactToMessage}
            onDelete={room.deleteMessage}
            onReact={room.sendReaction}
            reactions={room.reactions}
            controls={controls}
          />
  
        )}


        {/* Collapsed: the controls float over the workspace instead. */}
        {panelHidden && <div className="floating-controls">{controls}</div>}
      </div>

      {room.audioBlocked && (
        <button className="audio-unblock" onClick={room.enableAudio}>
          Sound is blocked — click to hear the room
        </button>
      )}
    </section>
  )
}
