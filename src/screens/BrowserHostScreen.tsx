import { useEffect, useRef, useState } from 'react'
import type { Track } from 'livekit-client'
import { ControlBar } from '../components/ControlBar'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { TopBar } from '../components/TopBar'
import { VideoTile } from '../components/VideoTile'
import { ParticipantStrip } from '../components/ParticipantStrip'
import type { BellRoom } from '../hooks/useBellRoom'
import type { BellConfig } from '../types'

export function BrowserHostScreen({ room, config, startedAt }: {
  room: BellRoom; config: BellConfig; startedAt: number
}) {
  const [tab, setTab] = useState<PanelTab>('chat')
  const [screen, setScreen] = useState<Track | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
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

  async function stopSharing() {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setScreen(null)
    await room.unpublishWorkspace()
  }

  async function toggleSharing() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setNotice('')
    try {
      if (streamRef.current) return await stopSharing()
      // Called directly from the click: browsers require a user gesture.
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      if (goneRef.current) { stream.getTracks().forEach((track) => track.stop()); return }
      streamRef.current = stream
      const track = stream.getVideoTracks()[0]
      track.contentHint = 'detail'
      track.addEventListener('ended', () => {
        stopSharing().catch(() => setNotice('Sharing stopped. Please try sharing again.'))
      }, { once: true })
      const publication = await room.publishWorkspace(track, config.workspaceBitrate, config.workspaceFps)
      if (goneRef.current || track.readyState === 'ended') {
        await stopSharing()
        return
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

  function report(action: () => Promise<void>) {
    action().catch((err) => setNotice(err instanceof Error ? err.message : 'Please try again.'))
  }

  return <section className="meeting browser-host">
    <TopBar className={room.className} code={room.code} role="host" status={room.status} startedAt={startedAt} />
    <div className="body">
      <div className="stage host">
        <div className="workspace viewer">
          {screen || room.localCameraTrack
            ? <VideoTile track={screen ?? room.localCameraTrack} name="You · Host" muted className="stage-video" />
            : <div className="ws-empty"><div className="box"><strong>Your class is open</strong><span>Turn on your camera or share a screen. Microphone and chat can be used independently.</span></div></div>}
          <div className="browser-sharing">
            {canShare ? <button className="btn accent" disabled={busy} onClick={toggleSharing}>
              {busy ? 'Please wait…' : screen ? 'Stop sharing' : 'Share screen'}
            </button> : <span>This browser supports camera and voice hosting. Use a desktop browser to share your screen.</span>}
            {canShare && !screen && <span>Choose the tab or window you want everyone to see.</span>}
          </div>
        </div>
        <ParticipantStrip people={room.people} cameraTracks={room.cameraTracks} />
      </div>
      <SidePanel tab={tab} onTab={setTab} messages={room.messages} localIdentity={room.localIdentity}
        people={room.people} showEmails onSend={room.sendChat} onReact={room.sendReaction} reactions={room.reactions} />
    </div>
    <ControlBar role="host" micOn={room.micOn} camOn={room.camOn}
      onToggleMic={() => report(room.toggleMic)} onToggleCam={() => report(room.toggleCam)}
      onLeave={() => setConfirmEnd(true)} ending={room.ending}
      onShowPeople={() => { setTab('people'); report(room.refreshRoster) }} />
    {confirmEnd && <div className="confirm"><div className="confirm-card">
      <strong>End this class for everyone?</strong>
      <p>Everyone will be disconnected and this meeting code will close.</p>
      <button className="btn" onClick={() => setConfirmEnd(false)}>Keep going</button>
      <button className="btn danger" disabled={room.ending} onClick={() => report(async () => {
        await room.endMeeting(); setConfirmEnd(false)
      })}>{room.ending ? 'Ending…' : 'End class'}</button>
    </div></div>}
    {room.audioBlocked && <button className="audio-unblock" onClick={room.enableAudio}>Tap to hear the room</button>}
    {notice && <div role="alert" className="toast show" onClick={() => setNotice('')}>{notice}</div>}
  </section>
}
