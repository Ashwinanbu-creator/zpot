import { useEffect, useRef, useState } from 'react'
import { EmojiPicker } from './EmojiPicker'
import { useMobileWeb } from '../lib/mobile'
import type { BackgroundChoice } from '../lib/background'
import type { ChromaSettings } from '../lib/chromaKey'
import type { Role } from '../types'
import type { RecorderState } from '../lib/recorder'
import {
  ScreenShareIcon,
  CamIcon,
  CamOffIcon,
  CaptionIcon,
  CloseIcon,
  MenuIcon,
  ExpandIcon,
  GreenScreenIcon,
  HangUpIcon,
  ImageIcon,
  HideIcon,
  ReactionIcon,
  MicIcon,
  MicOffIcon,
  PauseIcon,
  PlayIcon,
  RecordIcon,
  ReplayIcon,
  StopIcon,
} from './Icons'

type Props = {
  role: Role
  micOn: boolean
  camOn: boolean
  onToggleMic: () => void
  onToggleCam: () => void

  captionsOn: boolean
  onToggleCaptions: () => void
  /**
   * The language this person wants to *read* the class in.
   *
   * There is deliberately no matching control for the language they *speak*:
   * the recogniser detects that per sentence, so a class that moves between
   * Tamil and English inside a minute is subtitled correctly without anybody
   * reaching for a menu mid-lesson. Empty means no translation. Chosen per
   * viewer and applied on their own machine, so one participant reading in
   * Tamil changes nothing for anybody else.
   */
  subtitleLang?: string
  onSubtitleLang?: (tag: string) => void
  subtitleLanguages?: readonly { tag: string; label: string }[]

  /* ---- the background, for everybody ---- */
  /**
   * Blur what is behind you, or put a picture there.
   *
   * Not a host-only control on purpose: a participant taking a class from a
   * kitchen has the same reason to want it as the person teaching, and the
   * effect is applied to the published track either way, so it is the class
   * that sees the result.
   */
  background?: BackgroundChoice
  onBackground?: (choice: BackgroundChoice) => void
  /** Opening the menu is what triggers the one-time support check. */
  onBackgroundOpen?: () => void
  /** null until that check has run; false means this browser cannot do it. */
  backgroundOk?: boolean | null
  backgroundBusy?: boolean

  /* ---- host only ---- */
  chroma?: ChromaSettings
  onChroma?: (patch: Partial<ChromaSettings>) => void
  /** Read the backdrop's colour off the camera and key on that. */
  onAutoKey?: () => void
  /** Hide only the host's local camera preview; the outgoing composite keeps it. */
  selfHidden?: boolean
  onToggleSelfHidden?: () => void
  /** Participant only: ask to speak without interrupting. */
  handRaised?: boolean
  onToggleHand?: () => void
  /** Zpot 3 class host: share a whole screen or another app's window. */
  onShareScreen?: () => void
  onStopSharing?: () => void
  screenSharing?: boolean
  /**
   * Throw an emoji across the class.
   *
   * It lives here as well as in the side panel because of where the controls
   * go when the panel is folded away: a participant watching full-screen has
   * no panel to reach into, and reacting is the one thing they do most.
   */
  onReaction?: (emoji: string) => void

  /** Whether this build can write a recording at all. */
  canRecord?: boolean
  /**
   * The precorder: keeps the recent past in memory so the host can save a
   * moment after it has happened. See PreRecorder.
   */
  precorderOn?: boolean
  onTogglePrecorder?: () => void
  recorder?: RecorderState
  onToggleRecording?: () => void
  onToggleRecordingPause?: () => void

  classPaused?: boolean
  onTogglePause?: () => void

  /**
   * Leaving. Host: ends the class for everyone. Participant: just leaves.
   *
   * It lives here, last in the grid and the only red thing in the column,
   * rather than across the foot of the window. Two reasons: a control is easier
   * to find when every control is in one place, and putting the irreversible
   * one at the end of the run means a hand reaching for Pause never lands on it.
   */
  onLeave?: () => void
  ending?: boolean
  /**
   * Lay the buttons out in a single row instead of the side column's grid.
   *
   * Used when the panel is collapsed and the controls float over the stage:
   * the same buttons, turned on their side, because a 4-wide grid stacked in
   * the middle of a full-screen workspace would cover the thing being taught.
   */
  horizontal?: boolean

}

/**
 * The control group, docked at the foot of the side column.
 *
 * It used to be a bar across the whole window that slid up when the pointer
 * neared the bottom edge. It is parked here now because the bottom of the
 * window belongs to the class — the participant strip and End class — and
 * because a host reaching for Pause in the middle of a lesson should not have
 * to summon the control first.
 *
 * Living inside `.side` also keeps it out of the captured rectangle, which is
 * what stops the green-screen sliders from being broadcast to the class along
 * with the workspace.
 */
export function ControlBar({
  role,
  micOn,
  camOn,
  onToggleMic,
  onToggleCam,
  captionsOn,
  onToggleCaptions,
  subtitleLang,
  onSubtitleLang,
  subtitleLanguages,
  background,
  onBackground,
  onBackgroundOpen,
  backgroundOk,
  backgroundBusy,
  chroma,
  onChroma,
  onAutoKey,
  selfHidden,
  onToggleSelfHidden,
  canRecord,
  precorderOn,
  onTogglePrecorder,
  recorder = 'idle',
  onToggleRecording,
  onToggleRecordingPause,
  classPaused,
  onTogglePause,
  onLeave,
  ending,
  horizontal,
  handRaised,
  onToggleHand,
  onShareScreen,
  onStopSharing,
  screenSharing,
  onReaction,
}: Props) {
  /**
   * Which popover is open, if any — the green-screen sliders or the caption
   * language list. One piece of state rather than a boolean each, because only
   * one may be open at a time and this makes that true by construction instead
   * of by two effects racing to close each other.
   */
  const [openPop, setOpenPop] = useState<'tune' | 'lang' | 'bg' | 'react' | null>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const bgFileRef = useRef<HTMLInputElement>(null)
  // Close on any click outside, so a popover never sits open over the chat the
  // host is trying to read.
  useEffect(() => {
    if (!openPop) return
    const close = () => setOpenPop(null)
    const onDown = (e: MouseEvent) => {
      if (!popRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openPop])

  const phone = useMobileWeb()
  const [moreOpen, setMoreOpen] = useState(false)
  const isHost = role === 'host'
  const recording = recorder !== 'idle'
  /**
   * The language control only appears when it would do something: captions on,
   * and somewhere to send the choice. A control that changes nothing is worse
   * than no control.
   */
  const canPickSubtitle = captionsOn && !!onSubtitleLang && !!subtitleLanguages?.length

  const micCam = (
    <>
        <button
          className={`ctl${micOn ? ' on' : ' off'}`}
          onClick={onToggleMic}
          title={micOn ? 'Mute yourself' : 'Unmute yourself'}
        >
          {micOn ? <MicIcon /> : <MicOffIcon />}
          {micOn ? 'Mic' : 'Unmute'}
        </button>

        <button
          className={`ctl${camOn ? ' on' : ' off'}`}
          onClick={onToggleCam}
          title="Turn your camera on or off"
        >
          {camOn ? <CamIcon /> : <CamOffIcon />}
          Camera
        </button>

    </>
  )
  const reactBtn = (
    <>
        {onReaction && (
          <div className="ctl-pop" ref={openPop === 'react' ? popRef : undefined}>
            <button
              className={`ctl${openPop === 'react' ? ' on' : ''}`}
              onClick={() => setOpenPop((p) => (p === 'react' ? null : 'react'))}
              aria-expanded={openPop === 'react'}
              title="Send a reaction everyone can see"
            >
              <ReactionIcon />
              React
            </button>
            {openPop === 'react' && (
              <div className="react-menu">
                <EmojiPicker
                  placement="up"
                  onClose={() => setOpenPop(null)}
                  onPick={(emoji) => {
                    onReaction(emoji)
                    setOpenPop(null)
                  }}
                />
              </div>
            )}
          </div>
        )}

    </>
  )
  const extras = (
    <>
        {onShareScreen && (
          <button
            className={`ctl${screenSharing ? ' on' : ''}`}
            onClick={screenSharing && onStopSharing ? onStopSharing : onShareScreen}
            title={screenSharing ? 'Stop sharing and go back to your workspace' : 'Share a screen or another window'}
          >
            <ScreenShareIcon />
            {screenSharing ? 'Stop share' : 'Share'}
          </button>
        )}

        {/*
          Background, next to Camera because that is what it changes.

          The effect rides on the published track, so what this menu decides is
          what the class sees — there is no separate "preview" version of you.
        */}
        <div className="ctl-pop" ref={openPop === 'bg' ? popRef : undefined}>
          <button
            className={`ctl${background && background.mode !== 'none' ? ' on' : ''}`}
            onClick={() => {
              setOpenPop((p) => (p === 'bg' ? null : 'bg'))
              onBackgroundOpen?.()
            }}
            aria-expanded={openPop === 'bg'}
            title="Blur what is behind you, or put a picture there"
          >
            <ImageIcon />
            Background
          </button>

          {openPop === 'bg' && (
            <div className="lang-menu bg-menu" role="menu" aria-label="Background">
              <p className="lang-note">Behind you</p>

              <button
                role="menuitemradio"
                aria-checked={!background || background.mode === 'none'}
                className={`lang-choice${!background || background.mode === 'none' ? ' on' : ''}`}
                onClick={() => {
                  onBackground?.({ mode: 'none' })
                  setOpenPop(null)
                }}
              >
                None
              </button>

              <button
                role="menuitemradio"
                aria-checked={background?.mode === 'blur'}
                className={`lang-choice${background?.mode === 'blur' ? ' on' : ''}`}
                onClick={() => {
                  onBackground?.({ mode: 'blur' })
                  setOpenPop(null)
                }}
              >
                Blur
              </button>

              <button
                role="menuitem"
                className={`lang-choice${background?.mode === 'image' ? ' on' : ''}`}
                onClick={() => bgFileRef.current?.click()}
                title="Choose a picture from this computer"
              >
                {background?.mode === 'image' ? `Insert — ${background.name}` : 'Insert image…'}
              </button>

              {backgroundBusy && <p className="bg-note">Applying…</p>}
              {backgroundOk === false && (
                <p className="bg-note warn">
                  This browser cannot change the background. Chrome, Edge or the Zpot desktop
                  app can.
                </p>
              )}
            </div>
          )}

          {/* The picture never leaves this computer: the file itself is kept and
              drawn into the outgoing frames here. Nothing is uploaded. */}
          <input
            ref={bgFileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              // Reset first: picking the same file twice fires no change event
              // otherwise, and it looks like the picker is broken.
              e.target.value = ''
              if (!file) return
              onBackground?.({ mode: 'image', image: file, name: file.name })
              setOpenPop(null)
            }}
          />
        </div>

        <div className="ctl-pop" ref={openPop === 'lang' ? popRef : undefined}>
          <button
            className={`ctl${captionsOn ? ' on' : ''}`}
            onClick={onToggleCaptions}
            title="Show or hide the subtitle band. Your own speech is subtitled for the class whenever your microphone is open."
          >
            <CaptionIcon />
            Subtitles
          </button>

          {canPickSubtitle && (
            <button
              className="ctl-tune"
              onClick={() => setOpenPop((p) => (p === 'lang' ? null : 'lang'))}
              aria-expanded={openPop === 'lang'}
              title="Which language you read the class in"
            >
              {/* The chosen reading language, which is now the only thing this
                  menu sets. Two letters, because the chip is 20px. */}
              {subtitleLang ? subtitleLang.slice(0, 2).toUpperCase() : 'Lang'}
            </button>
          )}

          {openPop === 'lang' && canPickSubtitle && (
            <div className="lang-menu subtitle-menu" role="menu" aria-label="Subtitle languages">
              {canPickSubtitle && (
                <>
                  {/* The one most people want: what language they read in. */}
                  <p className="lang-note">Show subtitles in</p>
                  {subtitleLanguages?.map((l) => (
                    <button
                      key={`s-${l.tag}`}
                      role="menuitemradio"
                      aria-checked={l.tag === (subtitleLang ?? '')}
                      className={`lang-choice${l.tag === (subtitleLang ?? '') ? ' on' : ''}`}
                      onClick={() => {
                        onSubtitleLang?.(l.tag)
                        setOpenPop(null)
                      }}
                    >
                      {l.label}
                    </button>
                  ))}
                </>
              )}

            </div>
          )}
        </div>

        {isHost && onTogglePause && (
          <button
            className={`ctl${classPaused ? ' on' : ''}`}
            onClick={onTogglePause}
            title={
              classPaused
                ? 'Resume — the class sees your workspace again'
                : 'Take a break: the class sees a paused card instead of your screen, your mic ' +
                  'mutes, and any recording pauses'
            }
          >
            {classPaused ? <PlayIcon /> : <PauseIcon />}
            {classPaused ? 'Resume' : 'Pause class'}
          </button>
        )}

        {canRecord && onToggleRecording && (
          <button
            className={`ctl${recording ? ' rec' : ''}`}
            onClick={onToggleRecording}
            title={
              recording
                ? 'Stop recording and save the file'
                : isHost
                  ? 'Record the shared workspace to this computer'
                  : 'Record this class to this computer — everyone is told in chat'
            }
          >
            {recording ? <StopIcon /> : <RecordIcon />}
            {recording ? 'Stop' : 'Record'}
          </button>
        )}

        {/*
          The precorder, distinct from Record.

          Record starts keeping everything from now on; this keeps the last few
          minutes in memory so a moment already past can still be saved. The
          hotkeys do the saving — F8 for one minute, ⌘2 to ⌘9 for that many —
          so this button only arms and disarms it.
        */}
        {isHost && canRecord && onTogglePrecorder && (
          <button
            className={`ctl${precorderOn ? ' on' : ''}`}
            onClick={onTogglePrecorder}
            title={
              precorderOn
                ? 'Precorder on — press F8 for the last minute, ⌘2 to ⌘9 for that many minutes'
                : 'Keep the last few minutes in memory, so you can save a moment after it happens'
            }
          >
            <ReplayIcon />
            {precorderOn ? 'Precorder on' : 'Precorder'}
          </button>
        )}

        {isHost && recording && onToggleRecordingPause && (
          <button
            className={`ctl${recorder === 'paused' ? ' on' : ''}`}
            onClick={onToggleRecordingPause}
            title={
              recorder === 'paused'
                ? 'Carry on recording into the same file'
                : 'Pause the recording — the class carries on'
            }
          >
            {recorder === 'paused' ? <PlayIcon /> : <PauseIcon />}
            {recorder === 'paused' ? 'Resume rec' : 'Pause rec'}
          </button>
        )}

        {isHost && chroma && onChroma && (
          <div className="ctl-pop" ref={openPop === 'tune' ? popRef : undefined}>
            <button
              className={`ctl${chroma.enabled ? ' on' : ''}`}
              onClick={() => onChroma({ enabled: !chroma.enabled })}
              onContextMenu={(e) => {
                e.preventDefault()
                setOpenPop((p) => (p === 'tune' ? null : 'tune'))
              }}
              title="Separate yourself by colour instead of automatically — for a real green screen behind you. Right-click to tune."
            >
              <GreenScreenIcon />
              Green screen
            </button>

            {chroma.enabled && (
              <button
                className="ctl-tune"
                onClick={() => setOpenPop((p) => (p === 'tune' ? null : 'tune'))}
                aria-expanded={openPop === 'tune'}
                title="Tune the key"
              >
                Tune
              </button>
            )}

            {openPop === 'tune' && chroma.enabled && (
              <div className="gs-tools" role="group" aria-label="Green screen settings">
                <label>
                  Key
                  <input
                    type="color"
                    value={chroma.keyColor}
                    onChange={(e) => onChroma({ keyColor: e.target.value })}
                    title="Pick the exact colour of your backdrop"
                  />
                </label>
                {onAutoKey && (
                  <button
                    type="button"
                    className="gs-detect"
                    onClick={onAutoKey}
                    title="Read your backdrop's colour from the camera. Stand to one side of the frame for the best reading."
                  >
                    Detect backdrop
                  </button>
                )}
                <label>
                  Tolerance
                  <input
                    type="range"
                    min={0.04}
                    max={0.45}
                    step={0.005}
                    value={chroma.similarity}
                    onChange={(e) => onChroma({ similarity: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Edge
                  <input
                    type="range"
                    min={0}
                    max={0.3}
                    step={0.005}
                    value={chroma.smoothness}
                    onChange={(e) => onChroma({ smoothness: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Spill
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={chroma.spill}
                    onChange={(e) => onChroma({ spill: Number(e.target.value) })}
                  />
                </label>
              </div>
            )}
          </div>
        )}


        {/*
          One label, two meanings, because the two roles need different things.

          Both are about the person's own screen, and neither changes what
          anybody else sees. The host's camera is keyed into the shared
          workspace by the compositor, so the class keeps seeing them; a
          participant's camera track carries on exactly as before, so the host
          and the other students keep seeing them too. This only decides whether
          this browser draws your own face back at you.

          Somebody who wants to genuinely stop being seen has the Camera button.
        */}
        {onToggleSelfHidden && (
          <button
            className={`ctl${selfHidden ? ' on' : ''}`}
            onClick={onToggleSelfHidden}
            title={
              isHost
                ? selfHidden
                  ? 'Show your camera on this screen again'
                  : 'Hide your camera on this screen only — the class still sees you'
                : selfHidden
                  ? 'Show your camera on this screen again'
                  : 'Take your own tile off this screen. Everyone else still sees you.'
            }
          >
            {selfHidden ? <ExpandIcon /> : <HideIcon />}
            {selfHidden ? 'Show me' : 'Hide me'}
          </button>
        )}

        {horizontal && onToggleHand && (
          <button
            className={`ctl hand${handRaised ? ' on' : ''}`}
            onClick={onToggleHand}
            aria-pressed={handRaised}
            title={handRaised ? 'Put your hand down' : 'Let the host know you have something to say'}
          >
            <span className="hand-emoji" aria-hidden="true">🖐️</span>
            {handRaised ? 'Hand up' : 'Raise hand'}
          </button>
        )}

    </>
  )
  const leaveBtn = (
    <>
        {onLeave && (
          <button
            className="ctl hangup"
            onClick={onLeave}
            disabled={ending}
            title={isHost ? 'End the class for everyone' : 'Leave the class'}
          >
            <HangUpIcon />
            {isHost ? (ending ? 'Ending…' : 'End class') : 'Leave'}
          </button>
        )}
    </>
  )

  if (phone) {
    /* Phones: one thumb-sized row, everything else behind the menu button. */
    return (
      <div className="controls phone-controls">
        {classPaused && !isHost && (
          <div className="rec-status held">
            <PauseIcon className="ico xs" />
            <span>The class is paused</span>
          </div>
        )}
        <div className="ctl-grid ctl-row">
          {micCam}
          {reactBtn}
          <button
            className={`ctl${moreOpen ? ' on' : ''}`}
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            aria-haspopup="dialog"
            title="More controls"
          >
            <MenuIcon />
            Menu
          </button>
          {leaveBtn}
        </div>
        {moreOpen && (
          <>
            <div className="phone-sheet-scrim" onClick={() => setMoreOpen(false)} />
            <div className="phone-sheet" role="dialog" aria-label="More controls">
              <div className="phone-sheet-head">
                <strong>More</strong>
                <button className="phone-sheet-x" onClick={() => setMoreOpen(false)} aria-label="Close">
                  <CloseIcon />
                </button>
              </div>
              <div className="ctl-grid">
                {extras}
                {!horizontal && onToggleHand && (
                  <button
                    className={`ctl hand${handRaised ? ' on' : ''}`}
                    onClick={() => { onToggleHand(); setMoreOpen(false) }}
                    aria-pressed={handRaised}
                    title={handRaised ? 'Put your hand down' : 'Let the host know you have something to say'}
                  >
                    <span className="hand-emoji" aria-hidden="true">🖐️</span>
                    {handRaised ? 'Hand up' : 'Raise hand'}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div className={`controls${horizontal ? ' horizontal' : ''}`}>
      {classPaused && !isHost && (
        <div className="rec-status held">
          <PauseIcon className="ico xs" />
          <span>The class is paused</span>
        </div>
      )}

      <div className="ctl-grid">
        {micCam}
        {reactBtn}
        {extras}
        {leaveBtn}
      </div>
    </div>
  )
}
