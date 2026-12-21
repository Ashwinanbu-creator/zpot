import { useEffect, useRef, useState } from 'react'

import { processRawTrack, type BackgroundChoice, type RawEffect } from '../lib/background'

/**
 * A raw getUserMedia camera stream, kept outside LiveKit on purpose.
 *
 * The host's camera is never published as its own track — it is keyed against
 * the green screen and composited into the workspace, so what leaves the Mac is
 * one picture, not two. That means the host needs direct access to the camera
 * frames, which this hook provides.
 */
export function useLocalCamera(
  enabled: boolean,
  deviceId?: string,
  background: BackgroundChoice = { mode: 'none' },
) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  /** Reported separately: a background that fails must not read as "no camera". */
  const [backgroundError, setBackgroundError] = useState<string | null>(null)

  if (!videoRef.current && typeof document !== 'undefined') {
    const el = document.createElement('video')
    el.muted = true
    el.playsInline = true
    el.autoplay = true
    videoRef.current = el
  }

  useEffect(() => {
    let cancelled = false
    let active: MediaStream | null = null

    async function open() {
      if (!enabled) return
      try {
        setError(null)
        const media = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          },
          audio: false,
        })
        if (cancelled) {
          media.getTracks().forEach((t) => t.stop())
          return
        }
        active = media
        const el = videoRef.current
        if (el) {
          el.srcObject = media
          await el.play().catch(() => undefined)
        }
        setStream(media)
        setReady(true)
      } catch (err) {
        if (cancelled) return
        const name = err instanceof Error ? err.name : ''
        setError(
          name === 'NotAllowedError'
            ? 'Camera access was denied. Allow it in System Settings › Privacy & Security › Camera.'
            : name === 'NotFoundError'
              ? 'No camera was found on this Mac.'
              : err instanceof Error
                ? err.message
                : String(err),
        )
        setReady(false)
      }
    }

    open()

    return () => {
      cancelled = true
      active?.getTracks().forEach((t) => t.stop())
      if (videoRef.current) videoRef.current.srcObject = null
      setStream(null)
      setReady(false)
    }
  }, [enabled, deviceId])

  /**
   * Swap what the <video> element is playing: the camera, or the camera with
   * its background rewritten.
   *
   * Everything downstream — the chroma keyer, the compositor, the preview —
   * reads that one element and never learns which of the two it is holding.
   * That is the point: the effect slots into the middle of the host's pipeline
   * without the pipeline having to know it exists.
   */
  useEffect(() => {
    const el = videoRef.current
    const raw = stream?.getVideoTracks()[0]
    /**
     * Never on a camera that is off.
     *
     * Switching the camera off stops its track a moment before the stream is
     * cleared, and this effect could run in that gap — building the background
     * on a stopped track, which fails ("Input track cannot be ended"). The
     * failure path then discarded the host's chosen picture, so turning the
     * camera off and on lost the background with an error. The choice is kept
     * and applied again to the new track when the camera comes back.
     */
    if (!el || !stream || !raw || !enabled || raw.readyState === 'ended') return

    let cancelled = false
    let effect: RawEffect | null = null

    void (async () => {
      if (background.mode === 'none') {
        setBackgroundError(null)
        el.srcObject = stream
        await el.play().catch(() => undefined)
        return
      }
      try {
        const made = await processRawTrack(raw, background)
        if (cancelled) {
          await made.stop()
          return
        }
        effect = made
        setBackgroundError(null)
        el.srcObject = new MediaStream([made.track])
        await el.play().catch(() => undefined)
      } catch (err) {
        if (cancelled) return
        // Back to the plain camera rather than a frozen or black rectangle:
        // being seen in your own room beats not being seen at all.
        setBackgroundError(err instanceof Error ? err.message : String(err))
        el.srcObject = stream
        await el.play().catch(() => undefined)
      }
    })()

    return () => {
      cancelled = true
      void effect?.stop()
    }
  }, [stream, background, enabled])

  return { video: videoRef.current, stream, error, ready, backgroundError }
}
