import { useEffect, useRef, useState } from 'react'
import type { ChromaSettings } from '../lib/chromaKey'
import {
  CamIcon,
  CamOffIcon,
  ExpandIcon,
  GreenScreenIcon,
  HideIcon,
  MicIcon,
  MicOffIcon,
  PeopleIcon,
  ShowIcon,
} from './Icons'

/** How close to the bottom of the window the pointer must get, in pixels. */
const REVEAL_ZONE = 80

type Props = {
  role: 'host' | 'joinee'
  micOn: boolean
  camOn: boolean
  onToggleMic: () => void
  onToggleCam: () => void
  /** Host: ends the class for everyone. Participant: just leaves. */
  onLeave: () => void
  ending?: boolean
  onShowPeople: () => void
  chroma?: ChromaSettings
  onChroma?: (patch: Partial<ChromaSettings>) => void
  /** Host only: collapse the filmstrip and speaker tile so the workspace fills. */
  peopleHidden?: boolean
  onTogglePeopleHidden?: () => void
  /** Host only: take the host's own tile off the host's screen. The class keeps seeing them. */
  selfHidden?: boolean
  onToggleSelfHidden?: () => void
}

export function ControlBar({
  role,
  micOn,
  camOn,
  onToggleMic,
  onToggleCam,
  onLeave,
  ending,
  onShowPeople,
  chroma,
  onChroma,
  peopleHidden,
  onTogglePeopleHidden,
  selfHidden,
  onToggleSelfHidden,
}: Props) {
  const barRef = useRef<HTMLElement | null>(null)
  const [shown, setShown] = useState(false)
  // Set while a control is being dragged — the chroma sliders are the reason.
  // Without it the bar slides away mid-drag the moment the pointer strays
  // above the reveal zone, and the drag is lost with it.
  const draggingRef = useRef(false)


  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (draggingRef.current) return
      const bar = barRef.current
      if (!bar) return
      const box = bar.getBoundingClientRect()
      // Only react to the pointer within the bar's own column. Reaching for the
      // chat box, which lives past its right edge, must not summon the bar.
      const inColumn = e.clientX >= box.left && e.clientX <= box.right
      const nearBottom = e.clientY >= window.innerHeight - REVEAL_ZONE
      setShown(inColumn && (nearBottom || e.clientY >= box.top))
    }
    const onUp = () => {
      draggingRef.current = false
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  return (
    <footer
      ref={barRef}
      className={`controls${shown ? ' shown' : ''}`}
      onPointerDown={() => {
        draggingRef.current = true
      }}
      // Keyboard users never move a pointer into the zone, so reveal on focus.
      onFocusCapture={() => setShown(true)}
    >
      <button className={`ctl${micOn ? ' on' : ' off'}`} onClick={onToggleMic}>
        {micOn ? <MicIcon /> : <MicOffIcon />}
        {micOn ? 'Mic' : 'Unmute'}
      </button>

      <button className={`ctl${camOn ? ' on' : ' off'}`} onClick={onToggleCam}>
        {camOn ? <CamIcon /> : <CamOffIcon />}
        Camera
      </button>

      {role === 'host' && chroma && onChroma && (
        <>
          <button
            className={`ctl${chroma.enabled ? ' on' : ''}`}
            onClick={() => onChroma({ enabled: !chroma.enabled })}
            title="Key out the green screen behind you"
          >
            <GreenScreenIcon />
            Green screen
          </button>

          {chroma.enabled && (
            <div className="gs-tools">
              <label>
                Key
                <input
                  type="color"
                  value={chroma.keyColor}
                  onChange={(e) => onChroma({ keyColor: e.target.value })}
                  title="Pick the exact colour of your backdrop"
                />
              </label>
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
        </>
      )}

      {role === 'host' && onToggleSelfHidden && (
        <button
          className={`ctl${selfHidden ? ' on' : ''}`}
          onClick={onToggleSelfHidden}
          title={
            selfHidden
              ? 'Show yourself on your own screen again'
              : 'Hide your own tile from your screen only — the class still sees you'
          }
        >
          {selfHidden ? <ShowIcon /> : <HideIcon />}
          {selfHidden ? 'Show me' : 'Hide me'}
        </button>
      )}

      {role === 'host' && onTogglePeopleHidden && (
        <button
          className={`ctl${peopleHidden ? ' on' : ''}`}
          onClick={onTogglePeopleHidden}
          title={
            peopleHidden
              ? 'Bring the participant strip back'
              : 'Hide everyone and give the whole stage to your workspace'
          }
        >
          {peopleHidden ? <ExpandIcon /> : <HideIcon />}
          {peopleHidden ? 'Show people' : 'Hide people'}
        </button>
      )}

      <button className="ctl" onClick={onShowPeople}>
        <PeopleIcon />
        People
      </button>

      {/* The host does not "leave" a class — leaving would strand everyone in a
          room with no workspace. The only exit is ending it for everyone. */}
      <button className="ctl leave" onClick={onLeave} disabled={ending}>
        {role === 'host' ? (ending ? 'Ending…' : 'End class') : 'Leave'}
      </button>
    </footer>
  )
}
