import { WaitingGame } from '../games/WaitingGame'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { PanelTab } from '../components/SidePanel'
import { Avatar, VideoTile } from '../components/VideoTile'
import { FilmControls } from '../components/FilmControls'
import { useSharePicker } from '../components/SharePicker'
import { FilmIcon, HangUpIcon, ScreenShareIcon, SubtitlesIcon, MicIcon, MicOffIcon, MessageIcon, CloseIcon, MaximizeIcon, MinimizeIcon, CamIcon, CamOffIcon, PeopleIcon, ChevronLeftIcon, ChevronRightIcon } from '../components/Icons'
import { useSubtitles } from '../hooks/useSubtitles'
import { useFilmSubtitles } from '../hooks/useFilmSubtitles'
import { FilmReader, filmReaderSupported } from '../lib/filmReader'
import type { FilmCueWire } from '../lib/protocol'
import { SUBTITLE_LANGUAGES, scriptLanguage } from '../lib/translate'
import { LocalCaptionEngine, localCaptionsSupported } from '../lib/localCaptions'
import { CallChat, QUICK_REACTIONS } from './MeetingScreen'
import { AnimatedEmoji } from '../components/AnimatedEmoji'
import { ThemeToggle } from '../components/ThemeToggle'
import type { BellRoom } from '../hooks/useBellRoom'
import type { BellConfig } from '../types'

type Props = {
  room: BellRoom
  config: BellConfig
  startedAt: number
  onLeave: () => void
}

type Cue = { start: number; end: number; text: string }

/**
 * Zpot 3 — a watch party.
 *
 * The host plays a film; everybody else is an audience. Viewers cannot open a
 * microphone or camera at all — the token service issues them none — so the
 * only sound is the film, and the room talks in chat and reactions.
 *
 * Latency: the film goes through the media server once, as a motion-tuned
 * 30 fps stream (frame rate is kept and sharpness gives way under pressure),
 * with music-grade stereo audio and no speech processing. Subtitles are sent
 * as text over the data channel, a few dozen bytes per line, and drawn by
 * each viewer — so they stay crisp at any video quality and can be translated
 * on each viewer's own machine.
 */
export function WatchScreen({ room, startedAt, onLeave }: Props) {
  const isHost = room.role === 'host'
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  const [panelOpen, setPanelOpen] = useState(true)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [subsOn, setSubsOn] = useState(true)
  const [subLang, setSubLang] = useState('')

  /* ---------------- host: the film ---------------- */
  const videoRef = useRef<HTMLVideoElement>(null)
  const [film, setFilm] = useState<{ name: string; url: string } | null>(null)
  const [cues, setCues] = useState<Cue[]>([])
  const [subName, setSubName] = useState('')
  const [screen, setScreen] = useState<MediaStream | null>(null)
  const [live, setLive] = useState(false)
  /** The film's own sound: the only thing film subtitles ever listen to. */
  const [filmAudio, setFilmAudio] = useState<MediaStreamTrack | null>(null)
  /** What language the film is in. 'auto' lets Whisper decide per sentence. */
  const [filmLang, setFilmLang] = useState('auto')
  const picker = useSharePicker()
  const fileRef = useRef<HTMLInputElement>(null)
  const subRef = useRef<HTMLInputElement>(null)

  // The host is a projectionist first: microphone closed on arrival, open it to talk.
  useEffect(() => {
    if (isHost) void room.setMic(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost])

  const stopAll = useCallback(async () => {
    setLive(false)
    setFilmAudio(null)
    await room.unpublishWorkspace().catch(() => undefined)
  }, [room])

  async function publishStream(stream: MediaStream) {
    const [video] = stream.getVideoTracks()
    if (!video) throw new Error('No picture to send.')
    await room.unpublishWorkspace().catch(() => undefined)
    await room.publishWorkspace(video, 5_000_000, 30, { motion: true })
    const [audio] = stream.getAudioTracks()
    setFilmAudio(audio ?? null)
    if (audio) await room.publishWorkspaceAudio(audio).catch(() => setNotice('The film is playing without sound for the audience.'))
    setLive(true)
  }

  function onPickFilm(file: File | undefined) {
    if (!file) return
    screen?.getTracks().forEach((t) => t.stop())
    setScreen(null)
    if (film) URL.revokeObjectURL(film.url)
    setFilm({ name: file.name, url: URL.createObjectURL(file) })
  }

  async function onPickSubs(file: File | undefined) {
    if (!file) return
    try {
      const parsed = parseSubtitles(await file.text())
      setCues(parsed)
      setSubName(file.name)
      if (parsed.length === 0) setNotice('No subtitles found in that file.')
    } catch {
      setNotice('That subtitle file could not be read.')
    }
  }

  // Publish once the film is loaded and starts. captureStream follows the element.
  useEffect(() => {
    const el = videoRef.current
    if (!el || !film) return
    let published = false
    const onPlay = async () => {
      if (published) return
      published = true
      try {
        const stream = (el as HTMLVideoElement & { captureStream(): MediaStream }).captureStream()
        await publishStream(stream)
      } catch (err) {
        published = false
        setNotice(err instanceof Error ? err.message : 'The film could not be sent.')
      }
    }
    el.addEventListener('playing', onPlay)
    return () => el.removeEventListener('playing', onPlay)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [film])

  async function shareScreen() {
    const stream = await picker.pick()
    if (!stream) return
    if (film) {
      videoRef.current?.pause()
      URL.revokeObjectURL(film.url)
      setFilm(null)
    }
    screen?.getTracks().forEach((t) => t.stop())
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      setScreen(null)
      void stopAll()
    })
    setScreen(stream)
    try {
      await publishStream(stream)
    } catch {
      setNotice('Your screen could not be shared.')
    }
  }

  /**
   * Subtitles made from the film's sound, on the host's desktop app.
   *
   * Whisper hears only the film (or the shared screen's sound), never a
   * microphone, so people talking in the party are not subtitled. The lines go
   * to the whole room and each viewer translates them into their own language.
   * A loaded subtitle file is exact, so it wins and Whisper stays off.
   */
  const { announceSubtitles } = room
  useEffect(() => {
    void announceSubtitles(subsOn)
    return () => void announceSubtitles(false)
  }, [subsOn, announceSubtitles])
  const { sendCaption, sendFilmCues, sendFilmClock } = room
  const filmSubsWanted = isHost && (subsOn || room.subtitlesWanted) && cues.length === 0

  /**
   * A film file: subtitles are read *ahead* of the picture (filmReader.ts) and
   * every line is sent to the room before it is due, so each viewer translates
   * it in time and sees it the moment it is spoken.
   */
  const [aheadCues, setAheadCues] = useState<FilmCueWire[]>([])
  const filmUrl = film?.url ?? null
  useEffect(() => setAheadCues([]), [filmUrl, filmLang])
  useEffect(() => {
    if (!filmSubsWanted || !filmUrl) return
    if (!filmReaderSupported()) {
      setNotice('Subtitles from the film are made by the Zpot desktop app. Host from the app, or add a subtitle file.')
      return
    }
    const reader = new FilmReader({
      src: filmUrl,
      lang: filmLang,
      onCue: (cue) =>
        setAheadCues((prev) => {
          const kept = prev.filter((c) => c.end <= cue.start + 0.05 || c.start >= cue.end - 0.05)
          return [...kept, cue].sort((x, y) => x.start - y.start)
        }),
      onTrouble: (reason) => setNotice(`Film subtitles stopped: ${reason}`),
    })
    let tick = 0
    void reader.start().then(
      () => {
        tick = window.setInterval(() => {
          const v = videoRef.current
          if (v) reader.sync(v.currentTime)
        }, 200)
      },
      (err: unknown) => setNotice(`Film subtitles stopped: ${err instanceof Error ? err.message : String(err)}`),
    )
    return () => {
      window.clearInterval(tick)
      reader.stop()
    }
  }, [filmSubsWanted, filmUrl, filmLang])

  /** The lines in play: a loaded subtitle file wins over reading the sound. */
  const hostCues = useMemo<FilmCueWire[]>(() => {
    if (cues.length === 0) return aheadCues
    return cues.map((c, i) => ({
      id: `srt-${i}`,
      start: c.start,
      end: c.end,
      text: c.text,
      lang: filmLang === 'auto' ? scriptLanguage(c.text) : filmLang.split('-')[0],
    }))
  }, [cues, aheadCues, filmLang])

  // Host: send the film clock, and each line a minute before it is due.
  const sentCues = useRef(new Set<string>())
  const audience = room.people.length
  useEffect(() => {
    sentCues.current = new Set() // somebody new needs the upcoming lines too
  }, [audience, hostCues === aheadCues])
  const hostCuesRef = useRef(hostCues)
  hostCuesRef.current = hostCues
  useEffect(() => {
    if (!isHost || !filmUrl) return
    const id = window.setInterval(() => {
      const v = videoRef.current
      if (!v) return
      sendFilmClock(v.currentTime, !v.paused)
      const t = v.currentTime
      const due = hostCuesRef.current.filter((c) => c.end > t - 1 && c.start < t + 60 && !sentCues.current.has(c.id))
      if (!due.length) return
      due.forEach((c) => sentCues.current.add(c.id))
      sendFilmCues(due)
    }, 500)
    return () => window.clearInterval(id)
  }, [isHost, filmUrl, sendFilmClock, sendFilmCues])

  /**
   * A shared screen has no file to read ahead, so its sound is captioned live.
   */
  useEffect(() => {
    if (!filmSubsWanted || film || !filmAudio || filmAudio.readyState === 'ended') return
    if (!localCaptionsSupported()) {
      setNotice('Subtitles from the film are made by the Zpot desktop app. Host from the app, or add a subtitle file.')
      return
    }
    const engine = new LocalCaptionEngine({
      lang: filmLang,
      track: filmAudio,
      mode: 'film',
      onResult: (text, final) => sendCaption(text, final, filmLang === 'auto' ? scriptLanguage(text) : filmLang.split('-')[0]),
      onTrouble: () => undefined,
      onUnavailable: (reason) => setNotice(`Film subtitles stopped: ${reason}`),
    })
    engine.start()
    return () => engine.stop()
  }, [filmSubsWanted, film, filmAudio, filmLang, sendCaption])

  useEffect(
    () => () => {
      screen?.getTracks().forEach((t) => t.stop())
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  /* ---------------- everyone: subtitles ---------------- */
  const host = room.people.find((p) => p.role === 'host')
  const hostLines = useMemo(
    () => room.captions.filter((c) => (host ? c.fromIdentity === host.identity : true)),
    [room.captions, host],
  )
  const subtitles = useSubtitles(hostLines, subLang)
  const { filmClock } = room
  const filmNow = useCallback((): number | null => {
    if (isHost) return videoRef.current ? videoRef.current.currentTime : null
    if (!filmClock) return null
    // The picture reaches viewers a fraction of a second after the host's clock.
    return filmClock.t + (filmClock.playing ? (performance.now() - filmClock.rx) / 1000 - 0.25 : 0)
  }, [isHost, filmClock])
  const filmLine = useFilmSubtitles(isHost ? hostCues : room.filmCues, filmNow, subLang)
  const subText = filmLine || (subtitles.line?.text ?? '')


  /* ---------------- full screen ----------------
   * The whole cinema (film + chat) goes full screen, not the bare <video>, so
   * chat, reactions and the microphone stay one click away on the right. If
   * the video's own full-screen button is used, the request is moved here.
   */
  const bodyRef = useRef<HTMLDivElement>(null)
  const [isFull, setIsFull] = useState(false)
  const [fsChat, setFsChat] = useState(false)
  const [fsReact, setFsReact] = useState(false)
  const [idle, setIdle] = useState(false)
  const [paused, setPaused] = useState(true)
  const idleTimer = useRef<number>()
  const goFull = useCallback(() => {
    const el = bodyRef.current
    if (!el) return
    if (document.fullscreenElement === el) void document.exitFullscreen()
    else
      void el.requestFullscreen?.().catch(() => {
        // Last resort: at least make the window full screen.
        window.bell?.setFullscreen?.(true)
      })
  }, [])
  useEffect(() => {
    const on = () => {
      const fs = document.fullscreenElement
      if (fs && fs !== bodyRef.current && bodyRef.current?.contains(fs)) {
        // The <video>'s own button: move full screen up to the cinema.
        void document.exitFullscreen().then(() => bodyRef.current?.requestFullscreen().catch(() => undefined))
        return
      }
      const full = fs === bodyRef.current
      setIsFull(full)
      if (!full) {
        setFsChat(false)
        setFsReact(false)
      }
    }
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  const wake = useCallback(() => {
    setIdle(false)
    window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => {
      setIdle(true)
      setFsReact(false)
    }, 3000)
  }, [])
  useEffect(() => {
    wake()
    return () => window.clearTimeout(idleTimer.current)
  }, [isFull, wake])
  const me = room.people.find((p) => p.isLocal)
  const canTalk = isHost || !!me?.micAllowed
  // Who is talking right now — shown over the film so everyone knows whose voice it is.
  const talkers = room.people.filter((p) => p.micOn && p.speaking).slice(0, 3)
  const camTrackOf = (p: { isLocal: boolean; identity: string }) => (p.isLocal ? room.localCameraTrack : room.cameraTracks[p.identity] ?? null)
  // People strip under the film: five boxes at a time, arrows for the rest.
  const [peopleOpen, setPeopleOpen] = useState(false)
  const [peoplePage, setPeoplePage] = useState(0)
  const PER_PAGE = 5
  const pages = Math.max(1, Math.ceil(room.people.length / PER_PAGE))
  const page = Math.min(peoplePage, pages - 1)
  const shown = room.people.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE)
  const showChat = isFull ? fsChat : panelOpen

  /**
   * The bar fits its space instead of wrapping: wide shows everything; medium
   * turns buttons into icons and folds the emojis behind one button; narrow
   * also tucks the subtitle languages into a small panel.
   */
  const stageRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<'wide' | 'medium' | 'narrow'>('wide')
  const [dockPop, setDockPop] = useState<null | 'react' | 'subs'>(null)
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      const need = isHost ? [1560, 860] : [1060, 640]
      setFit(w >= need[0] ? 'wide' : w >= need[1] ? 'medium' : 'narrow')
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [isHost])
  useEffect(() => setDockPop(null), [fit])
  useEffect(() => {
    if (!dockPop) return
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.m3-pop-anchor')) setDockPop(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [dockPop])

  const filmLangSelect = (
    <select className="m3-lang" value={filmLang} onChange={(e) => setFilmLang(e.target.value)} aria-label="Language spoken in the film" title="Language spoken in the film">
      <option value="auto">Film: detect language</option>
      <option value="ta">Film: Tamil</option>
      <option value="en">Film: English</option>
      <option value="hi">Film: Hindi</option>
      <option value="te">Film: Telugu</option>
      <option value="ml">Film: Malayalam</option>
      <option value="kn">Film: Kannada</option>
    </select>
  )
  const subLangSelect = (
    <select className="m3-lang" value={subLang} onChange={(e) => setSubLang(e.target.value)} aria-label="Subtitle language" title="Subtitle language">
      {SUBTITLE_LANGUAGES.map((l) => (
        <option key={l.tag} value={l.tag}>
          {l.label}
        </option>
      ))}
    </select>
  )

  const meetingRef = useMemo(() => ({ code: room.code, name: room.className }), [room.code, room.className])

  return (
    <section className={`meeting w3 cinema${panelOpen ? '' : ' panel-hidden'}`}>
      <header className="w3-head">
        <div className="call-title">
          <strong>{room.className}</strong>
          <span>
            <i className="w3-tag">Watch party</i> {room.people.length} watching
          </span>
        </div>
        <div className="call-top-right">
        <ThemeToggle className="on-call" />
        <button
          className="call-chip"
          title="Copy the invite"
          onClick={() =>
            void navigator.clipboard?.writeText(
              `Join my Zpot watch party "${room.className}" with code ${room.code.length === 8 ? `${room.code.slice(0, 4)}-${room.code.slice(4)}` : room.code}`,
            )
          }
        >
          {room.code.length === 8 ? `${room.code.slice(0, 4)}-${room.code.slice(4)}` : room.code}
        </button>
        </div>
      </header>
      <div
        ref={bodyRef}
        className={`body${isFull ? ' w3-full' : ''}${idle && !(isHost && film && paused) ? (isFull ? ' w3-idle' : ' w3-calm') : ''}`}
        onMouseMove={wake}
        onPointerDown={wake}
      >
        <div className="stage w3-stage" ref={stageRef}>
          <div className="w3-screen" onDoubleClick={(e) => !(e.target as HTMLElement).closest('button, .w3-rail') && goFull()}>
            {isHost ? (
              film ? (
                <>
                  <video ref={videoRef} src={film.url} className="w3-video" onClick={() => { const v = videoRef.current; if (v) v.paused ? void v.play() : v.pause() }} onPlay={() => setPaused(false)} onPause={() => setPaused(true)} />
                  <FilmControls video={videoRef} isFull={isFull} onFull={goFull} />
                </>
              ) : screen ? (
                <VideoTile stream={screen} name="Your screen" muted className="w3-video" />
              ) : (
                <div className="w3-pick">
                  <FilmIcon className="ico big" />
                  <strong>What are we watching?</strong>
                  <span>Play a video file from this computer, or share a screen or window (a streaming site, for example).</span>
                  <div className="banner-actions">
                    <button className="btn accent" onClick={() => fileRef.current?.click()}>
                      Choose a video file
                    </button>
                    <button className="btn" onClick={() => void shareScreen()}>
                      Share a screen or window
                    </button>
                  </div>
                </div>
              )
            ) : room.workspaceTrack ? (
              <VideoTile track={room.workspaceTrack} name="The film" muted={false} className="w3-video" />
            ) : (
              <div className="w3-pick">
                <FilmIcon className="ico big" />
                <strong>The show starts soon</strong>
                <span>{host ? `${host.name} is choosing what to play.` : 'Waiting for the host.'} Chat is open.</span>
                <WaitingGame waiting={!host && room.role !== 'host'} />
              </div>
            )}

            {subsOn && subText && (
              <div className="w3-sub">
                <span>{subText}</span>
              </div>
            )}

            {!(isHost && film) && (room.workspaceTrack || screen) && (
              <button className="w3-fs-btn" onClick={goFull} title={isFull ? 'Exit full screen' : 'Full screen'} aria-label={isFull ? 'Exit full screen' : 'Full screen'}>
                {isFull ? <MinimizeIcon className="ico" /> : <MaximizeIcon className="ico" />}
              </button>
            )}

            {isFull && (
              <div className="w3-rail" role="toolbar" aria-label="Chat, reactions and microphone">
                <div className="w3-rail-item">
                  <button className={`w3-rail-btn${fsChat ? ' on' : ''}`} onClick={() => setFsChat((v) => !v)} aria-label="Chat">
                    <MessageIcon className="ico" />
                  </button>
                  <small>Chat</small>
                </div>
                <div className="w3-rail-item w3-rail-react">
                  <button className={`w3-rail-btn${fsReact ? ' on' : ''}`} onClick={() => setFsReact((v) => !v)} aria-label="Reactions">
                    <span aria-hidden>😊</span>
                  </button>
                  <small>React</small>
                  {fsReact && (
                    <div className="w3-rail-pop">
                      {QUICK_REACTIONS.map((emoji) => (
                        <button key={emoji} className="ae-host" onClick={() => room.sendReaction(emoji)} title={`React ${emoji}`}>
                          <AnimatedEmoji emoji={emoji} size={28} play={false} />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="w3-rail-item">
                <button
                  className={`w3-rail-btn${room.micOn ? ' on' : ' muted'}`}
                  onClick={() => void room.toggleMic()}
                  disabled={!canTalk}
                  title={!canTalk ? 'Talking is turned off for you' : undefined}
                  aria-label={room.micOn ? 'Mute' : 'Talk live'}
                >
                  {room.micOn ? <MicIcon className="ico" /> : <MicOffIcon className="ico" />}
                </button>
                <small>{room.micOn ? 'Mute' : 'Talk'}</small>
                </div>
              </div>
            )}

            {talkers.length > 0 && (
              <aside className="w3-talkers" aria-live="polite">
                {talkers.map((p) => {
                  const track = p.camOn ? camTrackOf(p) : null
                  const name = p.isLocal ? 'You' : p.name
                  return track ? (
                    <div key={p.identity} className="w3-talker-cam">
                      <VideoTile track={track} name={name} mirror={p.isLocal} muted />
                      <span className="w3-talker w3-talker-tag">
                        <MicIcon className="ico" />
                        <span className="w3-talker-name">{name}</span>
                        <span className="w3-wave" aria-hidden><i /><i /><i /></span>
                      </span>
                    </div>
                  ) : (
                    <div key={p.identity} className="w3-talker">
                      <MicIcon className="ico" />
                      <span className="w3-talker-name">{name}</span>
                      <span className="w3-wave" aria-hidden><i /><i /><i /></span>
                    </div>
                  )
                })}
              </aside>
            )}
            <div className="w3-floats" aria-live="polite">
              {room.reactions.map((r) => (
                <div key={r.id} className="w3-float" style={{ left: `${10 + (hash(r.id) % 80)}%` }}>
                  <AnimatedEmoji emoji={r.emoji} size={64} />
                  <small>{r.from}</small>
                </div>
              ))}
            </div>
          </div>

          {peopleOpen && !isFull && (
            <div className="w3-people" role="list" aria-label="People watching">
              {pages > 1 && (
                <button className="w3-people-arrow" onClick={() => setPeoplePage(Math.max(0, page - 1))} disabled={page === 0} aria-label="Previous people">
                  <ChevronLeftIcon className="ico" />
                </button>
              )}
              {shown.map((p) => {
                const track = p.camOn ? camTrackOf(p) : null
                return (
                  <div key={p.identity} role="listitem" className={`w3-person${p.speaking && p.micOn ? ' speaking' : ''}`}>
                    {track ? <VideoTile track={track} name={p.name} mirror={p.isLocal} muted /> : <div className="w3-person-avatar"><Avatar name={p.name} small /></div>}
                    <span className="w3-person-name">
                      {p.micOn ? (p.speaking ? <span className="w3-wave" aria-hidden><i /><i /><i /></span> : null) : <MicOffIcon className="ico xs" />}
                      {p.isLocal ? 'You' : p.name}
                    </span>
                  </div>
                )
              })}
              {pages > 1 && (
                <button className="w3-people-arrow" onClick={() => setPeoplePage(Math.min(pages - 1, page + 1))} disabled={page >= pages - 1} aria-label="More people">
                  <ChevronRightIcon className="ico" />
                </button>
              )}
            </div>
          )}

          <div className={`m3-dock w3-dock fit-${fit}`} role="toolbar" aria-label="Watch party controls">
            {isHost && (
              <>
                <button className="btn" onClick={() => fileRef.current?.click()} title={film ? 'Change film' : 'Play a video file'} aria-label={film ? 'Change film' : 'Video file'}>
                  <FilmIcon className="ico" /> <span className="lbl">{film ? 'Change film' : 'Video file'}</span>
                </button>
                <button className="btn" onClick={() => subRef.current?.click()} title="Load a .srt or .vtt subtitle file" aria-label={subName ? 'Change subtitle file' : 'Add a subtitle file'} disabled={!film}>
                  <SubtitlesIcon className="ico" /> <span className="lbl">{subName ? 'Change subtitles' : 'Add subtitles'}</span>
                </button>
                <button className="btn" onClick={() => void shareScreen()} title="Share a screen or window" aria-label="Share a screen">
                  <ScreenShareIcon className="ico" /> <span className="lbl">Screen</span>
                </button>
                <button className={`m3-btn${room.micOn ? ' on' : ' danger'}`} onClick={() => void room.toggleMic()} title={room.micOn ? 'Mute' : 'Talk to the audience'}>
                  {room.micOn ? <MicIcon className="ico" /> : <MicOffIcon className="ico" />}
                </button>
                <span className={`w3-live${live ? ' on' : ''}`} title={live ? 'Live to everyone' : 'Not playing'}>
                  <i aria-hidden>●</i>
                  <span className="lbl">{live ? 'Live to everyone' : 'Not playing'}</span>
                </span>
                <span className="m3-sep" />
              </>
            )}
            {!isHost && (
              <button className={`m3-btn${room.micOn ? ' on' : ' danger'}`} onClick={() => void room.toggleMic()} disabled={!canTalk} title={room.micOn ? 'Mute' : 'Talk'} aria-label={room.micOn ? 'Mute' : 'Talk'}>
                {room.micOn ? <MicIcon className="ico" /> : <MicOffIcon className="ico" />}
              </button>
            )}
            <button className={`m3-btn${room.camOn ? ' on' : ''}`} onClick={() => void room.toggleCam()} disabled={!canTalk} title={room.camOn ? 'Turn camera off' : 'Turn camera on'} aria-label={room.camOn ? 'Turn camera off' : 'Turn camera on'}>
              {room.camOn ? <CamIcon className="ico" /> : <CamOffIcon className="ico" />}
            </button>
            <button className={`m3-btn${peopleOpen ? ' on accent' : ''}`} onClick={() => setPeopleOpen((v) => !v)} title={peopleOpen ? 'Hide people' : 'Show people'} aria-label="People" aria-pressed={peopleOpen}>
              <PeopleIcon className="ico" />
            </button>
            <span className="m3-sep" />
            {fit === 'wide' ? (
              <div className="w3-quick">
                {QUICK_REACTIONS.map((emoji) => (
                  <button key={emoji} className="ae-host" onClick={() => room.sendReaction(emoji)} title={`React ${emoji}`}>
                    <AnimatedEmoji emoji={emoji} size={28} play={false} />
                  </button>
                ))}
              </div>
            ) : (
              <div className="m3-pop-anchor">
                <button className={`m3-btn${dockPop === 'react' ? ' on' : ''}`} onClick={() => setDockPop((v) => (v === 'react' ? null : 'react'))} title="Reactions" aria-label="Reactions">
                  <span className="w3-react-ico" aria-hidden>😊</span>
                </button>
                {dockPop === 'react' && (
                  <div className="m3-pop w3-dock-pop row">
                    {QUICK_REACTIONS.map((emoji) => (
                      <button key={emoji} className="ae-host" onClick={() => room.sendReaction(emoji)} title={`React ${emoji}`}>
                        <AnimatedEmoji emoji={emoji} size={28} play={false} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <span className="m3-sep" />
            {fit === 'narrow' ? (
              <div className="m3-pop-anchor">
                <button className={`m3-btn${subsOn ? ' on accent' : ''}`} onClick={() => setDockPop((v) => (v === 'subs' ? null : 'subs'))} title="Subtitles" aria-label="Subtitles">
                  <SubtitlesIcon className="ico" />
                </button>
                {dockPop === 'subs' && (
                  <div className="m3-pop w3-dock-pop col">
                    <label className="w3-pop-row">
                      <span>Subtitles</span>
                      <input type="checkbox" checked={subsOn} onChange={(e) => setSubsOn(e.target.checked)} />
                    </label>
                    {subsOn && isHost && cues.length === 0 && filmLangSelect}
                    {subsOn && subLangSelect}
                  </div>
                )}
              </div>
            ) : (
              <>
                <button className={`m3-btn${subsOn ? ' on accent' : ''}`} onClick={() => setSubsOn((v) => !v)} title="Subtitles">
                  <SubtitlesIcon className="ico" />
                </button>
                {subsOn && isHost && cues.length === 0 && filmLangSelect}
                {subsOn && subLangSelect}
              </>
            )}
            <button className="m3-btn" onClick={() => setPanelOpen((v) => !v)} title="Chat" aria-label="Chat">
              <MessageIcon className="ico" />
            </button>
            <button className="m3-leave" onClick={() => (isHost ? setConfirmEnd(true) : onLeave())} disabled={room.ending} title={isHost ? 'End party' : 'Leave'}>
              <HangUpIcon className="ico" />
              <span className="lbl-end">{isHost ? 'End party' : 'Leave'}</span>
            </button>
          </div>
        </div>

        {showChat && (
          <aside className="call-panel">
            <div className="call-panel-head">
              <strong>Live chat · {room.people.length}</strong>
              <button className="call-x" onClick={() => (isFull ? setFsChat(false) : setPanelOpen(false))} aria-label="Close chat">
                <CloseIcon className="ico" />
              </button>
            </div>
            <CallChat room={room} />
          </aside>
        )}
      </div>

      <input ref={fileRef} type="file" accept="video/*,.mkv,.mov,.m4v" hidden onChange={(e) => onPickFilm(e.target.files?.[0])} />
      <input ref={subRef} type="file" accept=".srt,.vtt,text/vtt" hidden onChange={(e) => void onPickSubs(e.target.files?.[0])} />

      {confirmEnd && (
        <div className="confirm" role="dialog" aria-label="End the watch party">
          <div className="confirm-card">
            <strong>End the watch party for everyone?</strong>
            <p>All {room.people.length} people will be disconnected.</p>
            <div className="banner-actions">
              <button className="btn" onClick={() => setConfirmEnd(false)}>
                Keep watching
              </button>
              <button
                className="btn danger"
                onClick={() => {
                  setConfirmEnd(false)
                  void stopAll().finally(() => room.endMeeting())
                }}
              >
                End it
              </button>
            </div>
          </div>
        </div>
      )}

      {picker.element}

      {room.audioBlocked && (
        <button className="audio-unblock" onClick={room.enableAudio}>
          Sound is blocked — click to hear the film
        </button>
      )}
      {notice && (
        <div className="toast show" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}
    </section>
  )
}

function hash(id: string) {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h
}

/** SRT or WebVTT to cues. Tolerant of BOMs, CRLF, cue settings and styling tags. */
export function parseSubtitles(text: string): Cue[] {
  const toSec = (t: string) => {
    const m = t.trim().replace(',', '.').match(/(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)/)
    if (!m) return NaN
    return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3])
  }
  const blocks = text.replace(/^﻿/, '').replace(/\r/g, '').split(/\n{2,}/)
  const cues: Cue[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const timeIdx = lines.findIndex((l) => l.includes('-->'))
    if (timeIdx < 0) continue
    const [a, b] = lines[timeIdx].split('-->')
    const start = toSec(a)
    const end = toSec(b.trim().split(/\s+/)[0])
    if (Number.isNaN(start) || Number.isNaN(end)) continue
    const body = lines
      .slice(timeIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\{\\[^}]+\}/g, '')
      .trim()
    if (body) cues.push({ start, end, text: body })
  }
  return cues.sort((x, y) => x.start - y.start)
}
