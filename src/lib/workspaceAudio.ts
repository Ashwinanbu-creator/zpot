/**
 * The sound of the host's workspace, as one track the class can hear.
 *
 * ## What was wrong before
 *
 * The desktop app asked for the audio of *one frame*: whichever tab was active
 * at the moment sharing started. A teacher then searches, clicks a YouTube
 * result, and the tab navigates to another site — which puts the page in a new
 * frame. The capture went on listening to the old one, which no longer existed,
 * and the class heard nothing. Switching tabs did the same. The web app never
 * sent workspace sound at all, because capturing Zpot's own tab would also
 * capture every participant's voice and send the room its own sound back.
 *
 * ## What this does instead
 *
 * It mixes sources that carry the workspace's sound and nothing else:
 *
 * - **Desktop tabs**, each captured as a tab (`getMediaSourceId` plus a
 *   `chromeMediaSource: 'tab'` capture). A tab capture follows its tab through
 *   navigations — measured: a 440 Hz page captured, the tab navigated to a
 *   different site playing 880 Hz, and the capture carried 880 Hz without being
 *   touched. Every open tab is captured, so a video left playing in a
 *   background tab is still heard by the class, as it is by the host.
 * - **Media elements** — a photo-and-video tab's <video>, on the web build,
 *   tapped with `createMediaElementSource`.
 *
 * None of them is Zpot's own window, so participants' voices are never in it
 * and there is no loop.
 *
 * ## Why the host hears it through here
 *
 * Capturing a tab *diverts* its sound: measured through the microphone, a tone
 * playing out of the speakers fell from −52 dB to −79 dB the moment the tab was
 * captured, and came back when the capture stopped. A media element tapped by
 * WebAudio stops playing on its own as well. So the mix is played to the host
 * as well as sent, or a teacher would start a video and hear nothing. This
 * playback is Zpot's window, which is not captured, so it cannot feed back.
 */
export class WorkspaceAudio {
  private context = new AudioContext({ sampleRate: 48_000 })
  /** Everything meets here. */
  private bus = this.context.createGain()
  /** The class's copy. Zeroed during a break; the host's copy is not. */
  private send = this.context.createGain()
  private destination = this.context.createMediaStreamDestination()
  private tabs = new Map<number, { stream: MediaStream; node: MediaStreamAudioSourceNode }>()
  /** In flight, so a tab reported twice while its capture opens is captured once. */
  private opening = new Set<number>()
  private elements = new Map<HTMLMediaElement, MediaElementAudioSourceNode>()
  private closed = false

  constructor() {
    this.bus.connect(this.send)
    this.send.connect(this.destination)
    // The host's own speakers. See "Why the host hears it through here".
    this.bus.connect(this.context.destination)
    void this.context.resume().catch(() => undefined)
  }

  /** The class's track. One for the whole class, whatever opens and closes. */
  get track(): MediaStreamTrack {
    return this.destination.stream.getAudioTracks()[0]
  }

  /** A break: the class hears nothing, the host still hears their own page. */
  setSendMuted(muted: boolean) {
    this.send.gain.value = muted ? 0 : 1
  }

  /**
   * Start hearing a desktop workspace tab. Safe to call again for the same tab —
   * it is called on every page load, since that is when the tab is known to be
   * attached — and a no-op on the web build, which has no tabs to capture.
   */
  async addTab(webContentsId: number) {
    if (this.closed || this.tabs.has(webContentsId) || this.opening.has(webContentsId)) return
    const sourceId = await window.bell.workspaceAudioSource?.(webContentsId).catch(() => null)
    if (!sourceId) return
    this.opening.add(webContentsId)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // Chromium's tab capture, which Electron exposes for a WebContents.
        audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: sourceId } },
        video: false,
      } as unknown as MediaStreamConstraints)
      if (this.closed) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const node = this.context.createMediaStreamSource(stream)
      node.connect(this.bus)
      this.tabs.set(webContentsId, { stream, node })
      // A tab that is closed ends its capture; forget it then.
      stream.getAudioTracks()[0]?.addEventListener('ended', () => this.removeTab(webContentsId))
    } catch (err) {
      console.warn('[bell] could not capture a workspace tab’s sound:', err)
    } finally {
      this.opening.delete(webContentsId)
    }
  }

  removeTab(webContentsId: number) {
    const entry = this.tabs.get(webContentsId)
    if (!entry) return
    this.tabs.delete(webContentsId)
    entry.node.disconnect()
    entry.stream.getTracks().forEach((t) => t.stop())
  }

  /**
   * Hear a <video> or <audio> element in the page.
   *
   * WebAudio allows one source node per element for the element's whole life,
   * so this keeps it and reconnects rather than creating another.
   */
  addElement(element: HTMLMediaElement) {
    if (this.closed) return
    let node = this.elements.get(element)
    if (!node) {
      try {
        node = this.context.createMediaElementSource(element)
      } catch (err) {
        console.warn('[bell] could not route that video’s sound:', err)
        return
      }
      this.elements.set(element, node)
      /**
       * Wake the mix when the video starts.
       *
       * Chrome creates an AudioContext suspended until the page has had a
       * click, and this one is made when the class opens. Once an element is
       * routed through it, a suspended context means the host presses play and
       * hears nothing. Pressing play is a click, so resuming here always works.
       */
      element.addEventListener('play', () => void this.context.resume().catch(() => undefined))
    }
    node.connect(this.bus)
  }

  removeElement(element: HTMLMediaElement) {
    this.elements.get(element)?.disconnect()
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const id of [...this.tabs.keys()]) this.removeTab(id)
    for (const node of this.elements.values()) node.disconnect()
    this.track?.stop()
    void this.context.close().catch(() => undefined)
  }
}
