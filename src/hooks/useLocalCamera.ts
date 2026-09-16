import { useEffect, useRef, useState } from 'react'

/**
 * A raw getUserMedia camera stream, kept outside LiveKit on purpose.
 *
 * The host's camera is never published as its own track — it is keyed against
 * the green screen and composited into the workspace, so what leaves the Mac is
 * one picture, not two. That means the host needs direct access to the camera
 * frames, which this hook provides.
 */
export function useLocalCamera(enabled: boolean, deviceId?: string) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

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

  return { video: videoRef.current, stream, error, ready }
}
