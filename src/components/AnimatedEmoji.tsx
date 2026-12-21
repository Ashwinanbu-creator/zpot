import { useState } from 'react'

/**
 * Animated emoji, the way chat apps do it: Google's Noto Animated Emoji
 * (CC BY 4.0, https://googlefonts.github.io/noto-emoji-animation/) served as
 * animated WebP. Offline, or for an emoji Google has no animation for, the
 * plain character is shown instead, so nothing ever breaks.
 *
 * `play` false shows the still character until hover (`.ae-host:hover`),
 * which is how pickers behave: the emoji comes alive under your pointer.
 */
export function emojiCode(emoji: string): string {
  return Array.from(emoji)
    .map((c) => c.codePointAt(0)!)
    .filter((cp) => cp !== 0xfe0f)
    .map((cp) => cp.toString(16))
    .join('_')
}

export function AnimatedEmoji({ emoji, size = 32, play = true }: { emoji: string; size?: number; play?: boolean }) {
  const [failed, setFailed] = useState(false)
  const src = `https://fonts.gstatic.com/s/e/notoemoji/latest/${emojiCode(emoji)}/512.webp`
  const still = (
    <span className="ae-still" style={{ fontSize: size * 0.86, lineHeight: `${size}px` }} aria-hidden={!failed}>
      {emoji}
    </span>
  )
  if (failed) return <span className="ae" style={{ width: size, height: size }}>{still}</span>
  return (
    <span className={`ae${play ? ' ae-play' : ''}`} style={{ width: size, height: size }} role="img" aria-label={emoji}>
      {!play && still}
      <img src={src} alt="" width={size} height={size} loading="lazy" draggable={false} onError={() => setFailed(true)} />
    </span>
  )
}
