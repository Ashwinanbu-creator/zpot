import { useEffect, useState, type RefObject } from 'react'
import { MaximizeIcon, MinimizeIcon, PauseIcon, PlayIcon, VolumeIcon, VolumeOffIcon } from './Icons'

const fmt = (s: number) => {
  if (!Number.isFinite(s)) return '0:00'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(Math.floor(s % 60)).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/**
 * The film's control bar: play, time, seek, volume and full screen in fixed
 * places (the browser's own bar cannot take Zpot's full screen).
 */
export function FilmControls({ video, isFull, onFull }: { video: RefObject<HTMLVideoElement>; isFull: boolean; onFull: () => void }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const v = video.current
    if (!v) return
    const up = () => tick((n) => n + 1)
    const evs = ['timeupdate', 'play', 'pause', 'durationchange', 'volumechange', 'loadedmetadata', 'seeked']
    evs.forEach((e) => v.addEventListener(e, up))
    return () => evs.forEach((e) => v.removeEventListener(e, up))
  }, [video])
  const v = video.current
  const t = v?.currentTime ?? 0
  const d = v?.duration ?? 0
  const playing = !!v && !v.paused
  const muted = !!v && (v.muted || v.volume === 0)
  const toggle = () => (v ? (v.paused ? void v.play() : v.pause()) : undefined)

  return (
    <div className="fc" onDoubleClick={(e) => e.stopPropagation()}>
      <input
        className="fc-seek"
        type="range"
        min={0}
        max={d || 0}
        step={0.1}
        value={t}
        onChange={(e) => v && (v.currentTime = Number(e.target.value))}
        style={{ ['--p' as string]: `${d ? (t / d) * 100 : 0}%` }}
        aria-label="Seek"
      />
      <div className="fc-row">
        <button className="fc-btn" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <PauseIcon className="ico" /> : <PlayIcon className="ico" />}
        </button>
        <span className="fc-time">
          {fmt(t)} / {fmt(d)}
        </span>
        <span className="fc-gap" />
        <div className="fc-vol">
          <button className="fc-btn" onClick={() => v && (v.muted = !v.muted)} aria-label={muted ? 'Unmute' : 'Mute'}>
            {muted ? <VolumeOffIcon className="ico" /> : <VolumeIcon className="ico" />}
          </button>
          <input
            className="fc-volume"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : v?.volume ?? 1}
            onChange={(e) => {
              if (!v) return
              v.volume = Number(e.target.value)
              v.muted = v.volume === 0
            }}
            aria-label="Volume"
          />
        </div>
        <button className="fc-btn" onClick={onFull} aria-label={isFull ? 'Exit full screen' : 'Full screen'} title={isFull ? 'Exit full screen' : 'Full screen'}>
          {isFull ? <MinimizeIcon className="ico" /> : <MaximizeIcon className="ico" />}
        </button>
      </div>
    </div>
  )
}
