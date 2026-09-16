import { useCallback, useEffect, useRef, useState } from 'react'

import { ControlBar } from '../components/ControlBar'
import { ParticipantStrip } from '../components/ParticipantStrip'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { TopBar } from '../components/TopBar'
import { VideoTile } from '../components/VideoTile'
import { Workspace } from '../components/Workspace'
import { ChromaKeyer, DEFAULT_CHROMA, type ChromaSettings } from '../lib/chromaKey'
import { WorkspaceCompositor } from '../lib/compositor'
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
 * Left 75%: the workspace. The tab bar and address field along the top are the
 * host's controls and are NOT shared — only the page area below them is
 * captured, so the class sees the Google results or the PDF, not the machinery
 * for driving them. The host, keyed off their green screen, stands bottom-right
 * inside that area; whoever is speaking is pinned top-right.
 *
 * Right 25%: chat and the register, as tabs. The register must live here rather
 * than float over the workspace — see SidePanel for why that is a correctness
 * requirement and not a layout choice.
 */
export function HostScreen({ room, config, startedAt }: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const camMountRef = useRef<HTMLDivElement>(null)

  const [chroma, setChroma] = useState<ChromaSettings>(DEFAULT_CHROMA)
  const [camOn, setCamOn] = useState(true)
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  /**
   * Focus mode. Hiding the strip and the speaker tile gives the workspace the
   * whole stage — and because the compositor reads the captured rect live, the
   * outgoing track grows and sharpens at the same moment, rather than needing a
   * renegotiation.
   */
  const [peopleHidden, setPeopleHidden] = useState(false)
  const [sharing, setSharing] = useState<'idle' | 'starting' | 'live' | 'blocked'>('idle')
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmEnd, setConfirmEnd] = useState(false)
  /** "Bell", or "Electron" when running from npm run dev. */
  const [permissionName, setPermissionName] = useState('Bell')

  useEffect(() => {
    window.bell
      .appInfo()
      .then((info) => setPermissionName(info.permissionName))
      .catch(() => undefined)
  }, [])

  const camera = useLocalCamera(camOn)
  const keyerRef = useRef<ChromaKeyer | null>(null)
  const compositorRef = useRef<WorkspaceCompositor | null>(null)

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

  /* ---------------- workspace capture + publish ---------------- */

  const startingRef = useRef(false)
  /** Flipped by the unmount cleanup so an in-flight start can abandon itself. */
  const goneRef = useRef(false)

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
    // app — with its capture and rAF loop still going.
    let compositor: WorkspaceCompositor | null = null

    try {
      const permission = await window.bell.screenPermission()
      if (permission !== 'granted') {
        setSharing('blocked')
        return
      }

      // Clear any publication left over from a capture that died; otherwise
      // joinees can end up subscribed to a frozen track.
      await room.unpublishWorkspace().catch(() => undefined)

      compositor = new WorkspaceCompositor({
        // The page area only — never the tab bar or address field above it.
        getRect: () => frameRef.current?.getBoundingClientRect() ?? null,
        fps: config.workspaceFps,
      })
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
      // Check again: publishing takes a moment too, and End class unmounts us.
      if (goneRef.current) {
        compositor.stop()
        return
      }
      compositorRef.current = compositor
      setSharing('live')
      setNotice(null)
    } catch (err) {
      compositor?.stop()
      setSharing('idle')
      setNotice(
        err instanceof Error
          ? `Could not start sharing the workspace: ${err.message}`
          : 'Could not start sharing the workspace.',
      )
    } finally {
      startingRef.current = false
    }
  }, [config.workspaceBitrate, config.workspaceFps, room])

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

  /** Drawn inside the captured page area, so the class sees them too. */
  const overlay = (
    <>
      {/* whoever is speaking, top-right — never the host */}
      <div className={`float speaker-tile${speaker && !peopleHidden ? ' speaking' : ' gone'}`}>
        {speaker && !peopleHidden && (
          <>
            <VideoTile track={room.cameraTracks[speaker.identity] ?? null} name={speaker.name} />
            <span className="label accent">{speaker.name}</span>
          </>
        )}
      </div>

      {/* the host, keyed off the green screen, bottom-right */}
      <div className={`float host-cam${chroma.enabled ? ' keyed' : ' solid'}`}>
        <div className="keyed-mount" ref={camMountRef} />
        {!camOn && (
          <div className="cam-off">
            <VideoTile name={room.localPerson?.name ?? 'Host'} />
          </div>
        )}
        <span className="label">You · Host</span>
      </div>
    </>
  )

  return (
    <section className="meeting">
      <TopBar
        className={room.className}
        code={room.code}
        role="host"
        status={room.status}
        startedAt={startedAt}
      />

      <div className="body">
        <div className={`stage host${peopleHidden ? ' focused' : ''}`}>
          <div className="workspace">
            <Workspace
              engines={config.searchEngines}
              onStatus={setNotice}
              frameRef={frameRef}
              overlay={overlay}
            />

            {sharing !== 'live' && (
              <div className="ws-banner">
                {sharing === 'blocked' ? (
                  <>
                    <strong>Bell needs Screen Recording permission</strong>
                    <span>
                      Open System Settings › Privacy &amp; Security › Screen &amp; System Audio
                      Recording, and switch on <b>{permissionName}</b>
                      {permissionName === 'Electron' && (
                        <> — that is the name to look for while running from the terminal, not Bell</>
                      )}
                      . Then quit the app completely and start it again; macOS only applies this on
                      a fresh launch.
                    </span>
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
                    <strong>The workspace is not being shared</strong>
                    <button className="btn accent" onClick={startSharing}>
                      Resume sharing
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {!peopleHidden && (
            <ParticipantStrip
              people={room.people}
              cameraTracks={room.cameraTracks}
              onShowAll={() => {
                room.refreshRoster()
                setPanelTab('people')
              }}
            />
          )}
        </div>

        <SidePanel
          tab={panelTab}
          onTab={setPanelTab}
          messages={room.messages}
          localIdentity={room.localIdentity}
          people={room.people}
          showEmails
          onSend={room.sendChat}
        />
      </div>

      <ControlBar
        role="host"
        micOn={room.micOn}
        camOn={camOn}
        onToggleMic={room.toggleMic}
        onToggleCam={() => setCamOn((v) => !v)}
        onLeave={() => setConfirmEnd(true)}
        ending={room.ending}
        onShowPeople={() => {
          // Pull fresh emails at the moment they are about to be looked at.
          room.refreshRoster()
          setPanelTab('people')
        }}
        chroma={chroma}
        onChroma={(patch) => setChroma((c) => ({ ...c, ...patch }))}
        peopleHidden={peopleHidden}
        onTogglePeopleHidden={() => setPeopleHidden((v) => !v)}
      />

      {confirmEnd && (
        <div className="confirm" role="dialog" aria-label="End the class">
          <div className="confirm-card">
            <strong>End “{room.className}” for everyone?</strong>
            <p>
              All {room.people.length} {room.people.length === 1 ? 'person' : 'people'} will be
              disconnected, and the code {room.code} will stop working.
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
