import { Track } from 'livekit-client'
import type { LocalVideoTrack } from 'livekit-client'

import { DEFAULT_CHROMA, type ChromaSettings } from './chromaKey'

/**
 * Green screen off, as a default.
 *
 * DEFAULT_CHROMA has `enabled: true` because on the desktop it describes a
 * *preview* keyer that costs nothing to leave on. Here it decides what the
 * class receives, so it has to be opt-in — a host who never asked for a green
 * screen must not have one applied to their published camera.
 */
const NO_CHROMA: ChromaSettings = { ...DEFAULT_CHROMA, enabled: false }
import {
  BackgroundTransformer,
  DEFAULT_BACKGROUND,
  type BackgroundSettings,
} from './videoBackground'

/** Spelled once: the processor wants the kind alongside the track. */
const VIDEO_KIND = Track.Kind.Video

/**
 * Backgrounds: blur what is behind you, or put a picture there.
 *
 * ## Why this is applied to the published track, and not drawn locally
 *
 * The point of the feature is that the *class* sees a tidy background, not
 * that you do. So the effect goes on the LiveKit camera track through
 * `setProcessor`, which rewrites the frames before they are encoded. Everyone
 * downstream — participants, the host's register, a recording — gets the
 * processed picture, because there is only one picture.
 *
 * ## What does the separating
 *
 * Two ways, and the choice is the host's, not the code's. Automatic uses
 * MediaPipe's selfie segmentation and needs nothing but a camera. Green screen
 * keys by colour: exact where the model guesses, and the reason anybody hangs
 * a green sheet behind them. Both feed the same compositor — see
 * `videoBackground.ts`, which is Zpot's own rather than the library's, because
 * the library's hard 0.5 mask threshold cut people's hands off.
 *
 * ## Why the module is loaded late
 *
 * The segmenter pulls in MediaPipe's vision runtime, and its WASM is around
 * 9 MB. Importing it at the top of the app would make every participant pay
 * for it on the way into a class most of them will never use it in, so it is
 * fetched the first time somebody opens the Background menu and cached from
 * then on.
 */

type Processors = typeof import('@livekit/track-processors')

let modulePromise: Promise<Processors> | null = null

function processors(): Promise<Processors> {
  modulePromise ??= import('@livekit/track-processors')
  return modulePromise
}

export type BackgroundChoice =
  | { mode: 'none' }
  | { mode: 'blur' }
  /**
   * The picked file itself, not a link to it.
   *
   * This used to be an object URL, fetched whenever the effect was rebuilt —
   * and object URLs were revoked whenever the control bar was. So a picture
   * that applied fine failed later with "fetch failed": the camera went off and
   * on, or the green screen was touched, the effect was rebuilt, and the link
   * it fetched no longer led anywhere. Holding the file means there is nothing
   * to fetch and nothing to expire. `name` is what the UI shows.
   */
  | { mode: 'image'; image: Blob; name: string }

/**
 * Whether this browser can run the effect at all.
 *
 * Safari and Firefox have no insertable streams, so the frames cannot be
 * rewritten on their way out. Asked once and remembered: the answer cannot
 * change while the page is open, and the question costs a module load.
 */
let supported: boolean | null = null

export async function backgroundSupported(): Promise<boolean> {
  if (supported !== null) return supported
  try {
    const lib = await processors()
    supported = lib.ProcessorWrapper.isSupported
  } catch {
    // The module could not be fetched. Offline, or a network that blocks the
    // CDN — either way the honest answer is no.
    supported = false
  }
  return supported
}

function toSettings(
  choice: Exclude<BackgroundChoice, { mode: 'none' }>,
  chroma: ChromaSettings,
): BackgroundSettings {
  return {
    ...DEFAULT_BACKGROUND,
    fill: choice.mode === 'blur' ? { kind: 'blur' } : { kind: 'image', image: choice.image },
    separation: chroma.enabled ? 'chroma' : 'auto',
    chroma,
  }
}

type Wrapper = Awaited<ReturnType<typeof makeWrapper>>

async function makeWrapper(settings: BackgroundSettings) {
  const lib = await processors()
  const transformer = new BackgroundTransformer(settings)
  // The wrapper is the library's, and that is all we take from it: it owns the
  // insertable-streams plumbing that turns a transform into a MediaStreamTrack.
  return new lib.ProcessorWrapper(transformer as never, 'bell-background')
}

/**
 * The processor currently attached, and what it was built for.
 *
 * A processor belongs to the track it was installed on, and turning the camera
 * off and on again gives LiveKit a brand new track — so "is the effect already
 * running" is a question about the pair, not about the effect.
 */
let wrapper: Wrapper | null = null
let boundTo: LocalVideoTrack | null = null

/**
 * Put `choice` on `track`, replacing whatever was there.
 *
 * When the pipeline is already running on this track, the settings are updated
 * in place: rebuilding drops frames, and what the class sees is the camera
 * blinking every time you nudge a slider.
 */
export async function applyBackground(
  track: LocalVideoTrack,
  choice: BackgroundChoice,
  chroma: ChromaSettings = NO_CHROMA,
): Promise<void> {
  if (choice.mode === 'none') {
    if (boundTo === track && wrapper) await track.stopProcessor()
    wrapper = null
    boundTo = null
    return
  }

  const settings = toSettings(choice, chroma)

  if (wrapper && boundTo === track) {
    await wrapper.updateTransformerOptions(settings as never)
    return
  }

  wrapper = await makeWrapper(settings)
  boundTo = track
  await track.setProcessor(wrapper)
}

/**
 * Forget the processor without touching a track.
 *
 * For leaving a class: the track is being torn down by LiveKit anyway, and
 * calling stopProcessor on a track that is already gone throws.
 */
export function forgetBackground(): void {
  wrapper = null
  boundTo = null
}

/* ------------------------------------------------------------------ *
 * The desktop host, who has no LiveKit camera track
 *
 * Everyone else publishes an ordinary camera track and the effect rides on it.
 * The desktop host does not: their camera is a raw getUserMedia stream that is
 * chroma-keyed and composited into the workspace, so there is no published
 * track to put a processor on.
 *
 * The same processor runs standalone, though — given a MediaStreamTrack it
 * hands back a processed one. That is all this needs, because the host's whole
 * pipeline reads from a single <video> element: point that element at the
 * processed track and the rest is none the wiser.
 * ------------------------------------------------------------------ */

export type RawEffect = {
  track: MediaStreamTrack
  stop: () => Promise<void>
}

export async function processRawTrack(
  track: MediaStreamTrack,
  choice: Exclude<BackgroundChoice, { mode: 'none' }>,
  chroma: ChromaSettings = NO_CHROMA,
): Promise<RawEffect> {
  const wrap = await makeWrapper(toSettings(choice, chroma))

  // A <video> of its own: the wrapper may use the element as a frame source on
  // browsers without insertable streams, and handing it the element we are
  // about to point at its own output would be a loop.
  const element = document.createElement('video')
  element.muted = true
  element.playsInline = true
  element.autoplay = true

  await wrap.init({ kind: VIDEO_KIND, track, element })
  const processed = wrap.processedTrack
  if (!processed) {
    await wrap.destroy()
    throw new Error('The background effect produced no video.')
  }
  return {
    track: processed,
    stop: async () => {
      try {
        await wrap.destroy()
      } catch {
        /* already gone */
      }
      element.srcObject = null
    },
  }
}

/** A label for the button, so the control says what it is doing. */
export function backgroundLabel(choice: BackgroundChoice): string {
  if (choice.mode === 'blur') return 'Blurred'
  if (choice.mode === 'image') return choice.name
  return 'Background'
}
