/**
 * Capturing one element of our own page, and nothing else.
 *
 * The desktop build publishes the workspace by capturing Zpot's window and
 * cropping to the workspace's live DOMRect, so the tab bar, the chat column and
 * the register of names and email addresses are outside the picture by
 * construction rather than by being drawn underneath something. A website
 * cannot capture a window — but Chromium gives it two ways to do the same job
 * on its own tab:
 *
 * - **Element Capture** (`RestrictionTarget` + `restrictTo`) captures the
 *   element's own rendering. Anything drawn *over* it — a notification, a
 *   dialog, another window — is not in the frames at all.
 * - **Region Capture** (`CropTarget` + `cropTo`) crops the tab's capture to the
 *   element's rectangle. Cheaper and older, but it is a crop of the screen, so
 *   something floating over that rectangle would appear.
 *
 * Element Capture is tried first for that reason, Region Capture second.
 *
 * WHEN BOTH FAIL, THE SHARE IS ABANDONED. That is the whole point of this file.
 * A self-capture that could not be confined is a capture of the entire Zpot
 * tab, register included — the one outcome the host-only roster exists to
 * prevent. Falling back to "share everything" would quietly turn a privacy
 * guarantee into a privacy incident, so the caller gets an error and the host
 * is told to share a tab by hand instead.
 */

type Restrictable = MediaStreamTrack & {
  restrictTo?: (target: unknown) => Promise<void>
  cropTo?: (target: unknown) => Promise<void>
}

declare global {
  interface Window {
    RestrictionTarget?: { fromElement(el: Element): Promise<unknown> }
    CropTarget?: { fromElement(el: Element): Promise<unknown> }
  }
}

export class ConfinementError extends Error {}

/** Whether this browser can confine a self-capture to one element at all. */
export function canCaptureElement(): boolean {
  if (typeof window === 'undefined') return false
  if (!navigator.mediaDevices?.getDisplayMedia) return false
  return Boolean(window.RestrictionTarget || window.CropTarget)
}

/**
 * Capture this tab, confined to `el`.
 *
 * Resolves with a track carrying that element and nothing else, or throws. The
 * track is stopped before throwing, so a failure never leaves an unconfined
 * capture of the page running.
 */
export async function captureElement(
  el: HTMLElement,
  fps: number,
): Promise<MediaStreamTrack> {
  if (!canCaptureElement()) {
    throw new ConfinementError(
      'This browser cannot share a single part of the page. Share a tab instead.',
    )
  }

  const stream = await navigator.mediaDevices.getDisplayMedia({
    // Ask for this tab, so the host is not made to hunt for Zpot in a picker
    // in order to share Zpot.
    preferCurrentTab: true,
    /**
     * One entry in the picker, and no audio row in it.
     *
     * `preferCurrentTab` reduces the choice to this tab; `systemAudio:
     * 'exclude'` removes the "Share with system audio" switch entirely rather
     * than leaving it there to be toggled. It has to be off — see the note on
     * `audio` below — so offering it would be offering a mistake.
     */
    systemAudio: 'exclude',
    video: { frameRate: fps },
    /**
     * Silent on purpose, and it must stay that way.
     *
     * This captures *this* tab, and this tab is playing the whole class: every
     * remote voice is an <audio> element on this page. Capturing that and
     * publishing it would send the room its own sound back, half a second late,
     * for ever. The sound of a shared *other* tab is published from
     * BrowserHostScreen's screen-share path, where there is no such loop.
     */
    audio: false,
  } as DisplayMediaStreamOptions)

  const track = stream.getVideoTracks()[0] as Restrictable | undefined
  if (!track) throw new ConfinementError('The browser returned no video to share.')

  const stopAll = () => stream.getTracks().forEach((t) => t.stop())

  /**
   * The host may have picked a different surface in the picker.
   *
   * `preferCurrentTab` is a preference, not a promise: Chrome still shows the
   * picker and the host can choose another tab, a window, or the whole screen.
   * Restricting to an element of *our* document only means anything on a
   * surface that is not this tab, so confinement would silently do nothing and
   * we would publish that surface whole.
   */
  const settings = track.getSettings() as MediaTrackSettings & { displaySurface?: string }
  if (settings.displaySurface && settings.displaySurface !== 'browser') {
    stopAll()
    throw new ConfinementError(
      'That shares your whole screen or window. Choose this Zpot tab to share just the workspace.',
    )
  }

  try {
    if (window.RestrictionTarget && typeof track.restrictTo === 'function') {
      await track.restrictTo(await window.RestrictionTarget.fromElement(el))
      return track
    }
  } catch {
    /* Fall through: the element may not be eligible for Element Capture. */
  }

  try {
    if (window.CropTarget && typeof track.cropTo === 'function') {
      await track.cropTo(await window.CropTarget.fromElement(el))
      return track
    }
  } catch {
    /* Fall through to the refusal below. */
  }

  // Neither worked. Publishing now would broadcast the whole tab.
  stopAll()
  throw new ConfinementError(
    'Zpot could not limit the picture to the workspace, so it did not start sharing — ' +
      'the class would have seen the participant list. Share a tab instead.',
  )
}
