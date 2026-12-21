import { useId } from 'react'
import face from '../assets/mascot/AI-face.png'
import eyes from '../assets/mascot/AI-eyes.png'
import band from '../assets/mascot/AI-band.png'
import tail from '../assets/mascot/AI-tail.png'

/**
 * The MEZY assistant mascot, carried over from MEZY unchanged: it blinks,
 * glances side to side, its cheeks glow and the headband tail swings.
 * Coordinates are the artwork's pixels ÷ 15 (a 100 × 100 viewBox).
 */
const M = {
  bandCenterY: 34.97,
  bandScaleY: 2.4,
  tail: { x: 76.67, y: 35.33 },
  tailScale: 1.9,
  eyesCenterY: 53.4,
  blush: [
    { x: 33.4, y: 67 },
    { x: 68.6, y: 67.2 },
  ],
  lookX: 4,
}

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function Anim({ type, values, keyTimes, dur, spline }: { type: string; values: string; keyTimes: string; dur: string; spline?: boolean }) {
  if (still()) return null
  const n = values.split(';').length - 1
  return (
    <animateTransform
      attributeName="transform"
      type={type}
      values={values}
      keyTimes={keyTimes}
      dur={dur}
      repeatCount="indefinite"
      {...(spline ? { calcMode: 'spline', keySplines: new Array(n).fill('0.45 0 0.55 1').join(';') } : {})}
    />
  )
}

export type MascotMood = 'normal' | 'happy' | 'sad'

export function Mascot({ className = '', mood = 'normal' }: { className?: string; mood?: MascotMood }) {
  const id = useId().replace(/:/g, '')
  const mask = `mz-face-${id}`
  const grad = `mz-blush-${id}`
  const L = M.lookX
  const Img = ({ href }: { href: string }) => <image href={href} x="0" y="0" width="100" height="100" />
  return (
    <svg className={`mezy-mascot ${className}`} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
          <Img href={face} />
        </mask>
        <radialGradient id={grad}>
          <stop offset="0" stopColor="#ff79b8" stopOpacity="0.95" />
          <stop offset="0.35" stopColor="#ff8cc4" stopOpacity="0.7" />
          <stop offset="0.7" stopColor="#ffb3d6" stopOpacity="0.22" />
          <stop offset="1" stopColor="#ffd6ea" stopOpacity="0" />
        </radialGradient>
      </defs>
      <Img href={face} />
      <g mask={`url(#${mask})`}>
        {!still() && (
          <animate attributeName="opacity" values="0.8;1;0.8" dur="3.2s" repeatCount="indefinite" calcMode="spline" keyTimes="0;0.5;1" keySplines="0.45 0 0.55 1;0.45 0 0.55 1" />
        )}
        {M.blush.map((b) => (
          <ellipse key={b.x} cx={b.x} cy={b.y} rx="12" ry="6.6" fill={`url(#${grad})`} />
        ))}
      </g>
      {mood !== 'normal' && <MoodFace mood={mood} />}
      <g transform={`translate(0 ${M.eyesCenterY})`} style={mood !== 'normal' ? { display: 'none' } : undefined}>
        <g>
          <Anim type="scale" values="1 1;1 1;1 0.08;1 1;1 1;1 0.08;1 1" keyTimes="0;0.44;0.46;0.48;0.92;0.94;1" dur="6s" />
          <g transform={`translate(0 ${-M.eyesCenterY})`}>
            <g>
              <Anim
                type="translate"
                values={`0 0;0 0;${L} 0;${L} 0;0 0;0 0;${-L} 0;${-L} 0;0 0;0 0`}
                keyTimes="0;0.08;0.16;0.3;0.38;0.5;0.58;0.72;0.8;1"
                dur="6s"
                spline
              />
              <Img href={eyes} />
            </g>
          </g>
        </g>
      </g>
      <g mask={`url(#${mask})`}>
        <g transform={`translate(0 ${M.bandCenterY}) scale(1 ${M.bandScaleY}) translate(0 ${-M.bandCenterY})`}>
          <Img href={band} />
        </g>
      </g>
      <g transform={`translate(${M.tail.x} ${M.tail.y}) scale(${M.tailScale})`}>
        <g>
          <Anim type="rotate" values="-8;12;-8" keyTimes="0;0.5;1" dur="1.5s" spline />
          <g>
            <Anim type="skewX" values="9;-11;9" keyTimes="0;0.5;1" dur="1.05s" spline />
            <image href={tail} x={-M.tail.x} y={-M.tail.y} width="100" height="100" />
          </g>
        </g>
      </g>
    </svg>
  )
}

/** Drawn eyes and mouth for the game: a big smile, or a sad face with a tear. */
function MoodFace({ mood }: { mood: 'happy' | 'sad' }) {
  const ink = '#1d1d1f'
  if (mood === 'happy')
    return (
      <g fill="none" stroke={ink} strokeWidth="3.4" strokeLinecap="round">
        <path d="M30.5 55.5q5.5-7 11 0" />
        <path d="M58.5 55.5q5.5-7 11 0" />
        <path d="M43 62.5q7 7.5 14 0" strokeWidth="3" />
      </g>
    )
  return (
    <g>
      <g fill="none" stroke={ink} strokeWidth="3" strokeLinecap="round">
        <path d="M31 50.5l9 -3" />
        <path d="M69 50.5l-9 -3" />
        <path d="M44 66q6-5 12 0" />
      </g>
      <ellipse cx="36" cy="55.5" rx="3.2" ry="3.8" fill={ink} />
      <ellipse cx="64" cy="55.5" rx="3.2" ry="3.8" fill={ink} />
      <path d="M33.5 60.5q-2.2 4.2 0 6q2.2-1.8 0-6z" fill="#60a5fa" />
    </g>
  )
}
