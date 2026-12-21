/**
 * Everyone's voice, summed into one track for a file.
 *
 * Shared by the class recorder and the pre-recorder, which both need the same
 * mix and would otherwise each carry their own copy of the two decisions below
 * — and drift apart the first time one of them is fixed.
 */
export class AudioMixer {
  private context: AudioContext | null = null
  private destination: MediaStreamAudioDestinationNode | null = null
  /** Voices meet here, not at the destination. See ensure(). */
  private bus: GainNode | null = null
  /** Source nodes by track, so a departing participant can be unhooked. */
  private sources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>()

  /**
   * Build the graph.
   *
   * Two things are deliberate. The sample rate is pinned to 48 kHz instead of
   * inheriting the output device's: a bare `new AudioContext()` follows
   * whatever is selected for playback, so plugging in headphones mid-class
   * could hand the file a 44.1 kHz graph resampled from 48 kHz capture, and
   * the recording would carry that resample for the rest of the lesson.
   *
   * And voices meet at a gain bus at 0.7 rather than at the destination
   * directly. WebAudio sums its inputs: two people at a normal level already
   * reach past full scale, and the destination clips hard rather than
   * compressing, so a moment of two people agreeing turned to crackle in the
   * saved file. 0.7 leaves about 3 dB of headroom, which is enough for the
   * three or four voices a class actually overlaps.
   */
  private ensure(): AudioNode {
    if (!this.destination || !this.bus) {
      const context = new AudioContext({ sampleRate: 48000, latencyHint: 'playback' })
      this.context = context
      this.destination = context.createMediaStreamDestination()
      this.bus = context.createGain()
      this.bus.gain.value = 0.7
      this.bus.connect(this.destination)
    }
    return this.bus
  }

  /**
   * An AudioContext created without a user gesture starts suspended, and a
   * suspended graph silently produces no samples at all — an hour of perfect
   * video with no sound on it.
   */
  async resume(): Promise<void> {
    this.ensure()
    if (this.context?.state === 'suspended') {
      await this.context.resume().catch(() => undefined)
    }
  }

  /**
   * Add somebody's voice. Safe to call with a track already in the mix.
   *
   * A MediaStreamAudioSourceNode needs a stream, not a track, so each track is
   * wrapped in a stream of its own — that also keeps them independently
   * removable when the person leaves.
   */
  add(track: MediaStreamTrack): void {
    if (this.sources.has(track) || track.kind !== 'audio') return
    const bus = this.ensure()
    const context = this.context
    if (!context) return
    try {
      const source = context.createMediaStreamSource(new MediaStream([track]))
      source.connect(bus)
      this.sources.set(track, source)
    } catch {
      // An ended track cannot be wired up. Not worth interrupting a recording.
    }
  }

  remove(track: MediaStreamTrack): void {
    const source = this.sources.get(track)
    if (!source) return
    try {
      source.disconnect()
    } catch {
      /* already gone */
    }
    this.sources.delete(track)
  }

  /** Match the mix to who is actually in the room right now. */
  sync(tracks: MediaStreamTrack[]): void {
    const wanted = new Set(tracks)
    for (const track of this.sources.keys()) {
      if (!wanted.has(track)) this.remove(track)
    }
    for (const track of tracks) this.add(track)
  }

  /** The mixed audio, ready to hand to a MediaRecorder. */
  tracks(): MediaStreamTrack[] {
    this.ensure()
    return this.destination?.stream.getAudioTracks() ?? []
  }

  close(): void {
    for (const track of [...this.sources.keys()]) this.remove(track)
    this.bus = null
    this.destination = null
    this.context?.close().catch(() => undefined)
    this.context = null
  }
}
