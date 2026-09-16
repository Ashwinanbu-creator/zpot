import { useEffect, useRef, useState } from 'react'

import { ControlBar } from '../components/ControlBar'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { TopBar } from '../components/TopBar'
import { VideoTile } from '../components/VideoTile'
import { Logo } from '../components/Logo'
import type { BellRoom } from '../hooks/useBellRoom'

type Props = {
  room: BellRoom
  startedAt: number
  onLeave: () => void
}

/**
 * The participant's screen.
 *
 * Left 75%: the host's workspace — just the page they are showing, with the
 * host keyed in bottom-right. The host's tab bar and address field are outside
 * the captured area and never reach here, which is the point: participants
 * watch the class, they do not watch it being driven.
 *
 * Right 25%: chat and the register. Bottom-left: your own camera, with a pill
 * beside it telling you how many other people are here.
 */
export function JoineeScreen({ room, startedAt, onLeave }: Props) {
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  const stageRef = useRef<HTMLDivElement>(null)

  const others = Math.max(0, room.people.length - 1)
  const speaker = room.activeSpeaker
  const me = room.localPerson
  const host = room.people.find((person) => person.role === 'host')
  const stageTrack = room.workspaceTrack ?? (host ? room.cameraTracks[host.identity] : null)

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

  return (
    <section className="meeting">
      <TopBar
        className={room.className}
        code={room.code}
        role="joinee"
        status={room.status}
        startedAt={startedAt}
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
                  <strong>Waiting for the host</strong>
                  <span>
                    {room.className
                      ? `“${room.className}” is open. The workspace appears here the moment the host starts sharing — chat is already live.`
                      : 'The workspace appears here the moment the host starts sharing. Chat is already live.'}
                  </span>
                </div>
              </div>
            )}

            {/* whoever is speaking, top-right — same corner as the host sees */}
            <div
              className={`float speaker-tile${speaker && !speaker.isLocal ? ' speaking' : ' gone'}`}
            >
              {speaker && !speaker.isLocal && (
                <>
                  <VideoTile
                    track={room.cameraTracks[speaker.identity] ?? null}
                    name={speaker.name}
                  />
                  <span className="label accent">{speaker.name}</span>
                </>
              )}
            </div>

            {/* your own camera, bottom-left */}
            <div className="float self-cam">
              <VideoTile
                track={room.localCameraTrack}
                name={me?.name ?? 'You'}
                mirror
                className={room.camOn ? '' : 'hidden-video'}
              />
              <span className="label">You</span>
            </div>

            <button className="count-pill" onClick={() => setPanelTab('people')}>
              You <b>+ {others}</b> {others === 1 ? 'other' : 'others'}
            </button>
          </div>
        </div>

        <SidePanel
          tab={panelTab}
          onTab={setPanelTab}
          messages={room.messages}
          localIdentity={room.localIdentity}
          people={room.people}
          showEmails={false}
          onSend={room.sendChat}
          onReact={room.sendReaction}
          reactions={room.reactions}
        />
      </div>

      <ControlBar
        role="joinee"
        micOn={room.micOn}
        camOn={room.camOn}
        onToggleMic={room.toggleMic}
        onToggleCam={room.toggleCam}
        onLeave={onLeave}
        onShowPeople={() => setPanelTab('people')}
      />

      {room.audioBlocked && (
        <button className="audio-unblock" onClick={room.enableAudio}>
          Sound is blocked — click to hear the room
        </button>
      )}
    </section>
  )
}
