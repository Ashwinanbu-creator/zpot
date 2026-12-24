import { inviteText } from '../lib/invite'
import { WaitingGame } from '../games/WaitingGame'
import { useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import type { Track } from 'livekit-client'

import { CaptionBar } from '../components/CaptionBar'
import type { PanelTab } from '../components/SidePanel'
import { MeetingNotesPanel } from '../apps/MeetingPanels'
import { Avatar, VideoTile } from '../components/VideoTile'
import { ThemeToggle } from '../components/ThemeToggle'
import { AnimatedEmoji } from '../components/AnimatedEmoji'
import { useSharePicker } from '../components/SharePicker'
import {
  CamIcon,
  CloseIcon,
  CopyIcon,
  LinkIcon,
  MessageIcon,
  MoreIcon,
  SendIcon,
  CamOffIcon,
  CaptionIcon,
  HandIcon,
  HangUpIcon,
  HideIcon,
  ImageIcon,
  MicIcon,
  MicOffIcon,
  NotesIcon,
  ReactionIcon,
  ScreenShareIcon,
  ShowIcon,
  UsersIcon,
  PinIcon,
  RecordIcon,
  StopIcon,
} from '../components/Icons'
import { FitGrid, LayoutMenu, useFocusSpeaker, useMeetingLayout } from '../components/MeetingLayout'
import { useCaptions } from '../hooks/useCaptions'
import { useSubtitles } from '../hooks/useSubtitles'
import { SUBTITLE_LANGUAGES } from '../lib/translate'
import type { BellRoom } from '../hooks/useBellRoom'
import type { BellConfig, ChatMessage, PersonView } from '../types'
import { ClassRecorder, recordingSupported, type RecorderState } from '../lib/recorder'
import { MAX_CLIP_MINUTES, PreRecorder } from '../lib/preRecorder'
import { MeetingCanvas } from '../lib/meetingCanvas'
import { canRecord, isBrowser } from '../lib/platform'

function floatSpot(id: string) {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return Math.abs(h)
}

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉', '🔥', '🙏']

type Props = {
  room: BellRoom
  config: BellConfig
  startedAt: number
  onLeave: () => void
}

/**
 * Zpot 3 — an ordinary meeting.
 *
 * Everybody is equal: cameras in a grid, anybody may talk and anybody may
 * share their screen. No green screen and no workspace — the class tools stay
 * in Class mode. When someone shares, their screen takes the stage and the
 * faces move to a strip beside it.
 *
 * "Hide me" takes your own tile off your own screen only; everybody else still
 * sees you. The camera button is how you stop being seen.
 */
export function MeetingScreen({ room, config, startedAt, onLeave }: Props) {
  const isHost = room.role === 'host'
  const hostHere = room.people.some((p) => p.role === 'host')
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  const [panelOpen, setPanelOpen] = useState(true)
  const [hideMe, setHideMe] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [reactOpen, setReactOpen] = useState(false)
  const [bgOpen, setBgOpen] = useState(false)

  /* ---------------- screen share ---------------- */
  const picker = useSharePicker()
  const [myScreen, setMyScreen] = useState<MediaStream | null>(null)
  const myScreenRef = useRef<MediaStream | null>(null)

  async function stopShare() {
    const stream = myScreenRef.current
    myScreenRef.current = null
    setMyScreen(null)
    stream?.getTracks().forEach((t) => t.stop())
    await room.unpublishWorkspace().catch(() => undefined)
  }

  async function startShare() {
    if (myScreenRef.current) return stopShare()
    const stream = await picker.pick()
    if (!stream) return
    const [video] = stream.getVideoTracks()
    if (!video) return
    video.contentHint = 'detail'
    video.addEventListener('ended', () => void stopShare())
    try {
      await room.publishWorkspace(video, 3_000_000, 15)
      const [audio] = stream.getAudioTracks()
      if (audio) await room.publishWorkspaceAudio(audio).catch(() => undefined)
      myScreenRef.current = stream
      setMyScreen(stream)
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop())
      setNotice(
        err instanceof Error && /permission|not allowed/i.test(err.message)
          ? 'The server did not allow screen sharing in this meeting.'
          : 'Your screen could not be shared.',
      )
    }
  }

  useEffect(
    () => () => {
      myScreenRef.current?.getTracks().forEach((t) => t.stop())
    },
    [],
  )

  /* ---------------- captions ---------------- */
  const [captionsOn, setCaptionsOn] = useState(false)
  const [subtitleLang, setSubtitleLang] = useState('')
  const subtitles = useSubtitles(room.captions, subtitleLang)
  const { announceSubtitles, sendCaption } = room
  useEffect(() => {
    void announceSubtitles(captionsOn)
    return () => {
      void announceSubtitles(false)
    }
  }, [captionsOn, announceSubtitles])
  const captions = useCaptions({
    enabled: room.micOn && (captionsOn || room.subtitlesWanted),
    defaultLang: config.captionsLang,
    onLine: sendCaption,
  })

  /* ---------------- recording & precorder ----------------
   * A meeting has no workspace canvas, so MeetingCanvas draws the call stage
   * (tiles, shared screen, names) into one track. The file goes to the same
   * place class recordings do: the recordings folder on the Mac, a file the
   * person picks on the web. */
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<MeetingCanvas | null>(null)
  const meetingCanvas = () => {
    if (!canvasRef.current) {
      canvasRef.current = new MeetingCanvas({
        stage: () => stageRef.current,
        localScreen: () => myScreenRef.current,
        fps: 24,
      })
    }
    return canvasRef.current
  }
  const recordable = canRecord && recordingSupported()
  const { audioEpoch, getAudioTracks } = room
  const recorderRef = useRef<ClassRecorder | null>(null)
  const [recState, setRecState] = useState<RecorderState>('idle')
  const [recMs, setRecMs] = useState(0)
  const [flashMsg, setFlashMsg] = useState<string | null>(null)
  const flash = (text: string) => {
    setFlashMsg(text)
    window.setTimeout(() => setFlashMsg((cur) => (cur === text ? null : cur)), 2600)
  }

  useEffect(() => {
    if (recState === 'idle') return
    recorderRef.current?.syncAudio(getAudioTracks())
  }, [audioEpoch, recState, getAudioTracks])

  useEffect(() => {
    if (recState !== 'recording') return
    const id = window.setInterval(() => setRecMs(recorderRef.current?.elapsedMs ?? 0), 1000)
    return () => window.clearInterval(id)
  }, [recState])

  const stopRecording = async () => {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    setRecState('idle')
    setRecMs(0)
    const result = await recorder.stop(null).catch(() => null)
    if (result) {
      room.pushSystem(`The recording has been saved as ${result.path.split(/[\\/]/).pop() ?? result.path}.`)
      flash('Recording saved')
    }
  }

  const startRecording = async () => {
    if (recorderRef.current) return
    const recorder = new ClassRecorder({
      video: meetingCanvas().capture(),
      ownsVideo: true,
      fps: 24,
      onError: (message) => {
        setNotice(message)
        void stopRecording()
      },
    })
    try {
      recorderRef.current = recorder
      await recorder.start({ className: room.className, code: room.code, kind: 'meeting' }, getAudioTracks())
      setRecState('recording')
      setRecMs(0)
      // Everyone in the call is told, not just the person pressing the button.
      void room.sendChat('\u{1F534} Started recording this meeting').catch(() => undefined)
      flash('Recording started')
    } catch (err) {
      recorderRef.current = null
      setRecState('idle')
      await recorder.cancel().catch(() => undefined)
      setNotice(err instanceof Error ? `Recording could not start: ${err.message}` : 'Recording could not start.')
    }
  }

  const toggleRecording = () => void (recState === 'idle' ? startRecording() : stopRecording())

  const preRef = useRef<PreRecorder | null>(null)
  const [precorderOn, setPrecorderOn] = useState(false)
  useEffect(() => {
    if (!precorderOn) return
    preRef.current?.syncAudio(getAudioTracks())
  }, [audioEpoch, precorderOn, getAudioTracks])

  const togglePrecorder = async () => {
    if (preRef.current) {
      preRef.current.stop()
      preRef.current = null
      precorderTrackRef.current?.stop()
      precorderTrackRef.current = null
      setPrecorderOn(false)
      flash('Precorder off')
      return
    }
    const track = meetingCanvas().capture()
    const pre = new PreRecorder({
      video: track,
      fps: 24,
      onError: (message) => {
        setNotice(message)
        preRef.current = null
        track.stop()
        setPrecorderOn(false)
      },
    })
    try {
      await pre.start(getAudioTracks())
      preRef.current = pre
      precorderTrackRef.current = track
      setPrecorderOn(true)
      const mod = isBrowser && !navigator.platform.startsWith('Mac') ? 'Ctrl+' : '\u2318'
      flash(`Precorder on — F8 saves the last minute, ${mod}2 to ${mod}${MAX_CLIP_MINUTES} for more`)
    } catch (err) {
      pre.stop()
      track.stop()
      setNotice(err instanceof Error ? err.message : 'The precorder could not start.')
    }
  }
  const precorderTrackRef = useRef<MediaStreamTrack | null>(null)

  const saveClipRef = useRef<(minutes: number) => void>(() => undefined)
  saveClipRef.current = (minutes: number) => {
    const pre = preRef.current
    if (!pre) {
      setNotice('The precorder is off — turn it on in More to be able to save the last few minutes.')
      return
    }
    pre
      .saveLast(minutes, { className: room.className, code: room.code })
      .then((saved) => flash(saved ? `Saved ${Math.round(saved.seconds / 60) || 1} min` : 'Nothing buffered yet'))
      .catch((err) => setNotice(err instanceof Error ? err.message : 'That clip could not be saved.'))
  }

  // The Mac app's Clip menu (F8, \u23182…9) arrives here; the web listens itself.
  useEffect(() => window.bell.recording.onSaveClip((minutes) => saveClipRef.current(minutes)), [])
  useEffect(() => {
    if (!isBrowser) return
    function onKey(event: KeyboardEvent) {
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

  // Leaving mid-recording still leaves a playable file.
  useEffect(
    () => () => {
      const recorder = recorderRef.current
      recorderRef.current = null
      if (recorder && recorder.state !== 'idle') recorder.stop(null).catch(() => undefined)
      preRef.current?.stop()
      preRef.current = null
      precorderTrackRef.current?.stop()
      canvasRef.current?.stop()
    },
    [],
  )
  const recClock = (() => {
    const t = Math.floor(recMs / 1000)
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
  })()

  /* ---------------- host camera ----------------
   * In a class the host's face rides inside the workspace picture; in a
   * meeting it is an ordinary camera like everybody else's, so the host
   * arrives with the microphone on (useBellRoom) and opens the camera here. */
  const openedCamRef = useRef(false)
  useEffect(() => {
    if (!isHost || openedCamRef.current || room.camOn) return
    openedCamRef.current = true
    void room.toggleCam().catch(() => setNotice('Your camera could not be opened.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost])

  /* ---------------- stage ---------------- */
  const sharer = useMemo(() => {
    if (myScreen) return { identity: room.localIdentity, name: 'You', track: null as Track | null, local: true }
    const entry = Object.entries(room.screenTracks)[0]
    if (!entry) return null
    const person = room.people.find((p) => p.identity === entry[0])
    return { identity: entry[0], name: person?.name ?? 'Someone', track: entry[1], local: false }
  }, [myScreen, room.screenTracks, room.people, room.localIdentity])

  const tiles = room.people.filter((p) => !(p.isLocal && hideMe))
  const speakingId = room.activeSpeaker?.identity

  const trackOf = (p: PersonView) => (p.isLocal ? room.localCameraTrack : room.cameraTracks[p.identity] ?? null)

  const meetingRef = useMemo(() => ({ code: room.code, name: room.className }), [room.code, room.className])

  const lay = useMeetingLayout()
  const focus = useFocusSpeaker(tiles, speakingId)
  const pinnedPerson = tiles.find((p) => p.identity === lay.pinned) ?? null
  // Two people: the ones chosen, topped up with whoever is talking and the next person.
  const pairPeople = (() => {
    const chosen = lay.pair.map((id) => tiles.find((p) => p.identity === id)).filter((p): p is PersonView => !!p)
    for (const p of [focus, ...tiles]) if (p && chosen.length < 2 && !chosen.includes(p)) chosen.push(p)
    return chosen
  })()
  const pin = (id: string) => {
    if (lay.pinned === id && lay.layout === 'pin') {
      lay.setPinned(null)
      lay.setLayout('grid')
    } else {
      lay.setPinned(id)
      lay.setLayout('pin')
    }
  }
  const tile = (p: PersonView, opts: { big?: boolean; style?: React.CSSProperties } = {}) => (
    <PersonTile
      key={p.identity}
      person={p}
      track={trackOf(p)}
      speaking={p.identity === speakingId}
      big={opts.big}
      style={opts.style}
      pinned={lay.layout === 'pin' && lay.pinned === p.identity}
      onPin={tiles.length > 1 ? () => pin(p.identity) : undefined}
    />
  )
  // Speaker / pin: one large person, everyone else in a strip underneath.
  const mainPerson = lay.layout === 'pin' ? pinnedPerson ?? focus : focus

  const [panel, setPanel] = useState<null | 'chat' | 'people' | 'notes'>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [endOpen, setEndOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const elapsed = useElapsed(startedAt)
  const handUp = (room.localPerson?.handRaisedAt ?? 0) > 0
  const unread = useUnread(room.messages, panel === 'chat')
  const toggle = (p: 'chat' | 'people' | 'notes') => setPanel((cur) => (cur === p ? null : p))
  const closePops = () => {
    setMoreOpen(false)
    setReactOpen(false)
    setEndOpen(false)
  }
  void panelTab
  void setPanelTab
  void panelOpen
  void setPanelOpen
  void bgOpen
  void setBgOpen
  void confirmEnd
  void setConfirmEnd

  const copyInvite = () => {
    void navigator.clipboard?.writeText(inviteText(room.code, room.className))
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => undefined)
  }

  return (
    <section className={`call${panel ? ' with-panel' : ''}`} onClick={(e) => {
      if (!(e.target as HTMLElement).closest('.call-pop, .call-pop-anchor')) closePops()
    }}>
      <div className="call-stage" ref={stageRef}>
        {/* top overlay: what this call is, nothing else */}
        <header className="call-top">
          <div className="call-title">
            <strong>{room.className}</strong>
            <span>
              <i className="call-dot" /> {elapsed}
            </span>
          </div>
          <div className="call-top-right">
          {recState !== 'idle' && (
            <button className="call-chip rec" onClick={toggleRecording} title="Stop recording">
              <i className="call-rec-dot" /> REC {recClock}
            </button>
          )}
          {precorderOn && (
            <button className="call-chip pre" onClick={() => saveClipRef.current(1)} title="Save the last minute (F8)">
              <RecordIcon className="ico" /> Save last min
            </button>
          )}
          {!sharer && tiles.length > 1 && (
            <LayoutMenu
              layout={lay.layout}
              onLayout={lay.setLayout}
              people={tiles}
              pinned={lay.pinned}
              onPin={(id) => lay.setPinned(id)}
              pair={lay.pair}
              onPair={lay.setPair}
            />
          )}
          <ThemeToggle className="on-call" />
          <button className="call-chip" onClick={copyInvite} title="Copy the invite">
            <LinkIcon className="ico" />
            {copied ? 'Invite copied' : room.code.length === 8 ? `${room.code.slice(0, 4)}-${room.code.slice(4)}` : room.code}
          </button>
          </div>
        </header>

        <div className="w3-floats" aria-live="polite">
          {room.reactions.map((r) => (
            <div key={r.id} className="w3-float" style={{ left: `${10 + (floatSpot(r.id) % 80)}%` }}>
              <AnimatedEmoji emoji={r.emoji} size={56} />
              <small>{r.from}</small>
            </div>
          ))}
        </div>

        {sharer ? (
          <div className="call-share">
            <div className="call-share-main">
              {sharer.local ? (
                <div className="call-self-share">
                  <ScreenShareIcon className="ico" />
                  <strong>You are sharing your screen</strong>
                  <button className="call-pill danger" onClick={() => void stopShare()}>
                    Stop sharing
                  </button>
                </div>
              ) : (
                <VideoTile track={sharer.track} name={`${sharer.name}'s screen`} className="stage-video" />
              )}
            </div>
            <div className="call-strip">
              {tiles.map((p) => (
                <PersonTile key={p.identity} person={p} track={trackOf(p)} speaking={p.identity === speakingId} />
              ))}
            </div>
          </div>
        ) : lay.layout === 'spotlight' && focus && room.people.length > 1 ? (
          <div className="call-spot">{tile(focus, { big: true })}</div>
        ) : (lay.layout === 'speaker' || lay.layout === 'pin') && mainPerson && tiles.length > 1 ? (
          <div className="call-focus">
            <FitGrid count={1} className="call-focus-main">
              {(st) => tile(mainPerson, { big: true, style: st })}
            </FitGrid>
            <div className="call-focus-strip">
              {tiles.filter((p) => p !== mainPerson).map((p) => tile(p))}
            </div>
          </div>
        ) : lay.layout === 'pair' && pairPeople.length === 2 ? (
          <FitGrid count={2}>{(st) => pairPeople.map((p) => tile(p, { style: st }))}</FitGrid>
        ) : tiles.length <= 2 && room.people.length <= 2 ? (
          /* One-to-one: the other person fills the screen, you float in a corner — like a phone call. */
          <div className="call-duo">
            {(() => {
              const other = room.people.find((p) => !p.isLocal)
              const me = room.people.find((p) => p.isLocal)
              return (
                <>
                  {other ? (
                    <PersonTile person={other} track={trackOf(other)} speaking={other.identity === speakingId} big onPin={() => pin(other.identity)} />
                  ) : (
                    <div className="call-waiting">
                      <div className="call-waiting-ring">{me && <Avatar name={me.name} />}</div>
                      <strong>Waiting for others to join</strong>
                      <span>Share the code so people can join.</span>
                      <button className="call-pill" onClick={copyInvite}>
                        <CopyIcon className="ico" /> {copied ? 'Copied' : 'Copy invite'}
                      </button>
                    </div>
                  )}
                  {me && !hideMe && (other || me.camOn) && (
                    <div className={`call-self${other ? '' : ' solo'}`}>
                      <PersonTile person={me} track={trackOf(me)} speaking={me.identity === speakingId} onPin={other ? () => pin(me.identity) : undefined} />
                    </div>
                  )}
                </>
              )
            })()}
          </div>
        ) : (
          <FitGrid count={tiles.length}>{(st) => tiles.map((p) => tile(p, { style: st }))}</FitGrid>
        )}

        <CaptionBar
          line={subtitles.line}
          on={captionsOn}
          notice={subtitles.notice ?? captions.notice}
          spokenLanguage={captions.spokenLanguage} unavailable={captions.unavailable}
        />

        {/* the call bar */}
        <div className="call-bar" role="toolbar" aria-label="Call controls">
          <CallBtn on={room.micOn} off={!room.micOn} label={room.micOn ? 'Mute' : 'Unmute'} onClick={() => void room.toggleMic()}>
            {room.micOn ? <MicIcon className="ico" /> : <MicOffIcon className="ico" />}
          </CallBtn>
          <CallBtn on={room.camOn} off={!room.camOn} label={room.camOn ? 'Stop video' : 'Start video'} onClick={() => void room.toggleCam()}>
            {room.camOn ? <CamIcon className="ico" /> : <CamOffIcon className="ico" />}
          </CallBtn>
          {/* Hides your own tile on your screen only — everyone else still sees you. */}
          <CallBtn active={hideMe} label={hideMe ? 'Show me' : 'Hide me (only on your screen)'} onClick={() => setHideMe((v) => !v)}>
            {hideMe ? <ShowIcon className="ico" /> : <HideIcon className="ico" />}
          </CallBtn>
          <CallBtn active={!!myScreen} label={myScreen ? 'Stop sharing' : 'Share screen'} onClick={() => void startShare()}>
            <ScreenShareIcon className="ico" />
          </CallBtn>
          <div className="call-pop-anchor">
            <CallBtn active={reactOpen} label="React" onClick={() => { setMoreOpen(false); setReactOpen((v) => !v) }}>
              <ReactionIcon className="ico" />
            </CallBtn>
            {reactOpen && (
              <div className="call-pop call-react">
                {QUICK_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    className="ae-host"
                    title={`React ${emoji}`}
                    onClick={() => {
                      room.sendReaction(emoji)
                      setReactOpen(false)
                    }}
                  >
                    <AnimatedEmoji emoji={emoji} size={32} play={false} />
                  </button>
                ))}
              </div>
            )}
          </div>
          <CallBtn active={panel === 'chat'} label="Chat" onClick={() => toggle('chat')} badge={unread}>
            <MessageIcon className="ico" />
          </CallBtn>
          <CallBtn active={panel === 'people'} label={`People (${room.people.length})`} onClick={() => toggle('people')}>
            <UsersIcon className="ico" />
          </CallBtn>
          <div className="call-pop-anchor">
            <CallBtn active={moreOpen} label="More" onClick={() => { setReactOpen(false); setMoreOpen((v) => !v) }}>
              <MoreIcon className="ico" />
            </CallBtn>
            {moreOpen && (
              <div className="call-pop call-menu">
                <button onClick={() => void room.raiseHand(!handUp)}>
                  <HandIcon className="ico" /> {handUp ? 'Lower hand' : 'Raise hand'}
                </button>
                <button onClick={() => setCaptionsOn((v) => !v)}>
                  <CaptionIcon className="ico" /> {captionsOn ? 'Turn off captions' : 'Turn on captions'}
                </button>
                {captionsOn && (
                  <label className="call-menu-sub">
                    Translate to
                    <select value={subtitleLang} onChange={(e) => setSubtitleLang(e.target.value)}>
                      {SUBTITLE_LANGUAGES.map((l) => (
                        <option key={l.tag} value={l.tag}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  disabled={room.backgroundOk === false}
                  onClick={() => {
                    void room.checkBackgroundSupport()
                    void room.setBackground(room.background.mode === 'blur' ? { mode: 'none' } : { mode: 'blur' })
                  }}
                >
                  <ImageIcon className="ico" /> {room.background.mode === 'blur' ? 'Remove background blur' : 'Blur my background'}
                </button>
                {recordable && (
                  <>
                    <button onClick={() => { setMoreOpen(false); toggleRecording() }}>
                      {recState === 'idle' ? <RecordIcon className="ico" /> : <StopIcon className="ico" />}
                      {recState === 'idle' ? 'Start recording' : `Stop recording · ${recClock}`}
                    </button>
                    <button onClick={() => { setMoreOpen(false); void togglePrecorder() }}>
                      <RecordIcon className="ico" /> {precorderOn ? 'Turn off precorder' : 'Turn on precorder'}
                    </button>
                    {precorderOn && (
                      <button onClick={() => { setMoreOpen(false); saveClipRef.current(1) }}>
                        <RecordIcon className="ico" /> Save the last minute
                      </button>
                    )}
                  </>
                )}
                <button onClick={() => { setMoreOpen(false); toggle('notes') }}>
                  <NotesIcon className="ico" /> Meeting notes
                </button>
              </div>
            )}
          </div>
          <div className="call-pop-anchor">
            <button
              className="call-end"
              disabled={room.ending}
              onClick={() => (isHost ? setEndOpen((v) => !v) : onLeave())}
              title={isHost ? 'End call' : 'Leave call'}
              aria-label={isHost ? 'End call' : 'Leave call'}
            >
              <HangUpIcon className="ico" />
            </button>
            {endOpen && (
              <div className="call-pop call-endmenu">
                <button className="danger" onClick={() => { setEndOpen(false); void stopShare().finally(() => room.endMeeting()) }}>
                  End meeting for all
                </button>
                <button onClick={() => { setEndOpen(false); void stopShare().finally(onLeave) }}>Leave meeting</button>
              </div>
            )}
          </div>
        </div>
      </div>

      {panel && (
        <aside className="call-panel">
          <div className="call-panel-head">
            <strong>{panel === 'chat' ? 'Chat' : panel === 'people' ? `People · ${room.people.length}` : 'Meeting notes'}</strong>
            <button className="call-x" onClick={() => setPanel(null)} aria-label="Close">
              <CloseIcon className="ico" />
            </button>
          </div>
          {panel === 'chat' && <CallChat room={room} />}
          {panel === 'people' && (
            <ul className="call-people">
              {room.people.map((p) => (
                <li key={p.identity}>
                  <Avatar name={p.name} />
                  <span>
                    {p.isLocal ? `${p.name} (you)` : p.name}
                    {p.role === 'host' && <small>Organizer</small>}
                  </span>
                  {p.handRaisedAt > 0 && <HandIcon className="ico xs" />}
                  {p.micOn ? <MicIcon className="ico xs" /> : <MicOffIcon className="ico xs muted" />}
                  {tiles.length > 1 && tiles.some((t) => t.identity === p.identity) && (() => {
                    const on = lay.layout === 'pin' && lay.pinned === p.identity
                    return (
                      <button
                        className={`call-people-pin${on ? ' on' : ''}`}
                        onClick={() => pin(p.identity)}
                        aria-label={on ? `Unpin ${p.name}` : `Pin ${p.name}`}
                        aria-pressed={on}
                        title={on ? 'Unpin' : 'Pin to the main view'}
                      >
                        <PinIcon className="ico xs" /> {on ? 'Pinned' : 'Pin'}
                      </button>
                    )
                  })()}
                </li>
              ))}
            </ul>
          )}
          {panel === 'notes' && (
            <div className="call-notes">
              <MeetingNotesPanel meeting={meetingRef} />
            </div>
          )}
        </aside>
      )}

      {picker.element}

      {room.audioBlocked && (
        <button className="audio-unblock" onClick={room.enableAudio}>
          Sound is blocked — click to hear the call
        </button>
      )}

      {flashMsg && !notice && <div className="toast show">{flashMsg}</div>}
      {notice && (
        <div className="toast show" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}
      <WaitingGame waiting={!isHost && !hostHere} floating />
    </section>
  )
}

function useElapsed(startedAt: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const t = Math.max(0, Math.floor((now - startedAt) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(t / 3600)
  return h ? `${h}:${pad(Math.floor((t % 3600) / 60))}:${pad(t % 60)}` : `${pad(Math.floor(t / 60))}:${pad(t % 60)}`
}

function useUnread(messages: ChatMessage[], open: boolean) {
  const seen = useRef(messages.length)
  if (open) seen.current = messages.length
  return Math.max(0, messages.filter((m) => !m.system).length - messages.slice(0, seen.current).filter((m) => !m.system).length)
}

export function CallChat({ room }: { room: BellRoom }) {
  const [text, setText] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const msgs = room.messages.filter((m) => !m.deletedBy)
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [msgs.length])
  const send = () => {
    if (!text.trim()) return
    void room.sendChat(text)
    setText('')
  }
  return (
    <div className="call-chat">
      <div className="call-chat-list" ref={listRef}>
        {msgs.length === 0 && <p className="call-empty">Messages are visible to everyone in the call.</p>}
        {msgs.map((m) =>
          m.system ? (
            <p key={m.id} className="call-sys">
              {m.text}
            </p>
          ) : (
            <div key={m.id} className={`call-msg${m.fromIdentity === room.localIdentity ? ' me' : ''}`}>
              {m.fromIdentity !== room.localIdentity && <small>{m.from}</small>}
              <span>{m.text || (m.attachment ? 'Shared a file' : '')}</span>
              <time>{new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
            </div>
          ),
        )}
      </div>
      <form
        className="call-compose"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Send a message" maxLength={2000} />
        <button type="submit" disabled={!text.trim()} aria-label="Send">
          <SendIcon className="ico" />
        </button>
      </form>
    </div>
  )
}

function CallBtn({
  on,
  off,
  active,
  label,
  badge,
  onClick,
  children,
}: {
  on?: boolean
  off?: boolean
  active?: boolean
  label: string
  badge?: number
  onClick: () => void
  children: React.ReactNode
}) {
  void on
  return (
    <button
      className={`call-btn${off ? ' off' : ''}${active ? ' active' : ''}`}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active || undefined}
    >
      {children}
      {!!badge && <i className="call-badge">{badge > 9 ? '9+' : badge}</i>}
    </button>
  )
}

function DockBtn({
  on,
  danger,
  accent,
  label,
  onClick,
  children,
}: {
  on?: boolean
  danger?: boolean
  accent?: boolean
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      className={`m3-btn${on ? ' on' : ''}${danger ? ' danger' : ''}${accent ? ' accent' : ''}`}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={on}
    >
      {children}
    </button>
  )
}

function PersonTile({
  person,
  track,
  speaking,
  big,
  style,
  pinned,
  onPin,
}: {
  person: PersonView
  track: Track | null
  speaking: boolean
  big?: boolean
  style?: React.CSSProperties
  pinned?: boolean
  onPin?: () => void
}) {
  const showVideo = person.camOn && track
  return (
    <div className={`m3-tile call-tile${speaking ? ' speaking' : ''}${big ? ' big' : ''}${pinned ? ' pinned' : ''}`} style={style}>
      {onPin && (
        <button className="m3-tile-pin" onClick={onPin} aria-label={pinned ? `Unpin ${person.name}` : `Pin ${person.name}`} title={pinned ? 'Unpin' : 'Pin'}>
          <PinIcon className="ico xs" />
        </button>
      )}
      {showVideo ? (
        <VideoTile track={track} name={person.name} mirror={person.isLocal} muted />
      ) : (
        <div className="m3-tile-avatar">
          <Avatar name={person.name} />
        </div>
      )}
      <span className="m3-tile-name">
        {!person.micOn && <MicOffIcon className="ico xs muted" />}
        {person.isLocal ? `${person.name} (you)` : person.name}
        {person.handRaisedAt > 0 && <HandIcon className="ico xs" />}
      </span>
    </div>
  )
}
