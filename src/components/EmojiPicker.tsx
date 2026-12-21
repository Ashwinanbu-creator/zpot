import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * The whole emoji set, grouped the way the system picker groups it.
 *
 * Written out rather than pulled from a package: an emoji library is a few
 * hundred kilobytes of names and keywords for a feature that is a grid of
 * characters, and Zpot already ships a 780 kB bundle. The keywords below are
 * only the ones worth typing — "cry", "fire", "tick" — because a search box
 * that finds nothing is worse than no search box.
 */
type Group = { name: string; icon: string; emoji: string[] }

const GROUPS: Group[] = [
  {
    name: 'Smileys',
    icon: '😀',
    emoji: [
      '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊',
      '😇', '🥰', '😍', '🤩', '😘', '😗', '😚', '😙', '🥲', '😋', '😛', '😜',
      '🤪', '😝', '🤑', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨', '😐', '😑', '😶',
      '😏', '😒', '🙄', '😬', '🤥', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒',
      '🤕', '🤢', '🤮', '🤧', '🥵', '🥶', '🥴', '😵', '🤯', '🤠', '🥳', '🥸',
      '😎', '🤓', '🧐', '😕', '😟', '🙁', '😮', '😯', '😲', '😳', '🥺', '😦',
      '😧', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣', '😞', '😓', '😩',
      '😫', '🥱', '😤', '😡', '😠', '🤬', '😈', '👿', '💀', '💩', '🤡', '👻',
      '👽', '🤖', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾',
    ],
  },
  {
    name: 'Gestures',
    icon: '👍',
    emoji: [
      '👍', '👎', '👌', '🤌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉',
      '👆', '👇', '☝️', '✋', '🤚', '🖐️', '🖖', '👋', '🤝', '👏', '🙌', '👐',
      '🤲', '🙏', '✍️', '💪', '🦾', '🦵', '🦶', '👂', '👃', '🧠', '🫀', '👀',
      '👁️', '👄', '🫦', '💅', '🤳', '🫂', '👶', '🧑', '👨', '👩', '🧓', '👮',
      '🕵️', '💁', '🙋', '🧏', '🙇', '🤦', '🤷', '🧑‍🏫', '🧑‍🎓', '🧑‍💻', '🧑‍🔬', '🧑‍🎨',
    ],
  },
  {
    name: 'Animals',
    icon: '🐶',
    emoji: [
      '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐻‍❄️', '🐨', '🐯', '🦁',
      '🐮', '🐷', '🐸', '🐵', '🙈', '🙉', '🙊', '🐒', '🐔', '🐧', '🐦', '🐤',
      '🦆', '🦅', '🦉', '🦇', '🐺', '🐗', '🐴', '🦄', '🐝', '🐛', '🦋', '🐌',
      '🐞', '🐜', '🪲', '🕷️', '🦂', '🐢', '🐍', '🦎', '🐙', '🦑', '🦐', '🦀',
      '🐡', '🐠', '🐟', '🐬', '🐳', '🐋', '🦈', '🐊', '🐅', '🐆', '🦓', '🦍',
      '🐘', '🦛', '🦒', '🐪', '🦙', '🐑', '🐐', '🦌', '🐕', '🐩', '🐈', '🐓',
      '🦃', '🦚', '🦜', '🕊️', '🐇', '🦝', '🦔', '🌵', '🌲', '🌳', '🌴', '🌱',
      '🌿', '☘️', '🍀', '🍁', '🍄', '🌸', '🌼', '🌻', '🌹', '🌺', '🌷', '💐',
    ],
  },
  {
    name: 'Food',
    icon: '🍎',
    emoji: [
      '🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒',
      '🍑', '🥭', '🍍', '🥥', '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶️',
      '🌽', '🥕', '🧄', '🧅', '🥔', '🍠', '🥐', '🍞', '🥖', '🧀', '🥚', '🍳',
      '🧇', '🥞', '🍔', '🍟', '🍕', '🌭', '🥪', '🌮', '🌯', '🥗', '🍝', '🍜',
      '🍲', '🍛', '🍣', '🍱', '🍚', '🍥', '🥠', '🍢', '🍡', '🍧', '🍨', '🍦',
      '🥧', '🍰', '🎂', '🧁', '🍫', '🍬', '🍭', '🍩', '🍪', '☕', '🍵', '🧃',
      '🥤', '🧋', '🍺', '🍻', '🥂', '🍷', '🥛', '🍼',
    ],
  },
  {
    name: 'Activity',
    icon: '⚽',
    emoji: [
      '⚽', '🏀', '🏈', '⚾', '🥎', '🎾', '🏐', '🏉', '🥏', '🎱', '🏓', '🏸',
      '🏒', '🏑', '🥍', '🏏', '🥊', '🥋', '⛳', '⛸️', '🎣', '🤿', '🎽', '🎿',
      '🛷', '🥌', '🎯', '🪀', '🪁', '🎮', '🕹️', '🎲', '🧩', '♟️', '🎭', '🎨',
      '🧵', '🎼', '🎤', '🎧', '🎷', '🎸', '🎹', '🎺', '🎻', '🪕', '🥁', '🏆',
      '🥇', '🥈', '🥉', '🏅', '🎖️', '🎫', '🎪', '🤹', '🎬', '🎉', '🎊', '🎈',
      '🎁', '🎀', '🪄', '🎠', '🎡', '🎢',
    ],
  },
  {
    name: 'Travel',
    icon: '🚗',
    emoji: [
      '🚗', '🚕', '🚙', '🚌', '🚎', '🏎️', '🚓', '🚑', '🚒', '🚐', '🛻', '🚚',
      '🚛', '🚜', '🛵', '🏍️', '🛺', '🚲', '🛴', '🚨', '🚔', '✈️', '🛫', '🛬',
      '🛩️', '🚁', '🚀', '🛸', '🚢', '⛵', '🛶', '⛴️', '🚤', '🚂', '🚆', '🚇',
      '🚊', '🚉', '🗺️', '🏔️', '⛰️', '🌋', '🏕️', '🏖️', '🏝️', '🏠', '🏡', '🏢',
      '🏫', '🏥', '🏦', '🏨', '⛪', '🕌', '🛕', '🕍', '🗽', '🗼', '🏰', '🌁',
      '🌃', '🌄', '🌅', '🌇', '🌉', '🎑', '🌌',
    ],
  },
  {
    name: 'Objects',
    icon: '💡',
    emoji: [
      '⌚', '📱', '💻', '⌨️', '🖥️', '🖨️', '🖱️', '💽', '💾', '💿', '📀', '📷',
      '📸', '📹', '🎥', '📽️', '📞', '☎️', '📟', '📠', '📺', '📻', '🎙️', '⏰',
      '⏱️', '⌛', '🔋', '🔌', '💡', '🔦', '🕯️', '🧯', '🛢️', '💸', '💵', '💳',
      '🧾', '⚖️', '🔧', '🔨', '⚒️', '🛠️', '⛏️', '🔩', '⚙️', '🧱', '🔗', '📎',
      '📏', '📐', '✂️', '🗃️', '🗄️', '🗑️', '🔒', '🔓', '🔑', '🗝️', '🚪', '🪑',
      '🛏️', '🚿', '🛁', '🧹', '🧺', '🧼', '📚', '📖', '📓', '📒', '📝', '✏️',
      '🖊️', '🖍️', '📌', '📍', '📆', '📅', '📊', '📈', '📉', '📋', '📁', '🗂️',
      '📨', '📩', '📤', '📥', '✉️', '📦', '🏷️',
    ],
  },
  {
    name: 'Symbols',
    icon: '❤️',
    emoji: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕',
      '💞', '💓', '💗', '💖', '💘', '💝', '💯', '💢', '💥', '💫', '💦', '💨',
      '🔥', '✨', '🌟', '⭐', '⚡', '☀️', '🌤️', '⛅', '🌧️', '⛈️', '🌩️', '❄️',
      '☃️', '🌈', '☂️', '💧', '🌊', '✅', '☑️', '✔️', '❌', '❎', '➕', '➖',
      '➗', '❓', '❗', '‼️', '⁉️', '💤', '🔔', '🔕', '📢', '📣', '🔇', '🔈',
      '🔊', '🎵', '🎶', '⏳', '🚩', '🏁', '🏳️', '🔴', '🟠', '🟡', '🟢', '🔵',
      '🟣', '⚫', '⚪', '🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '⬛', '⬜', '🔶',
      '🔷', '🔸', '🔹', '🔺', '🔻', '💠', '🔘', '🆗', '🆕', '🆒', '🔝', '⬆️',
      '⬇️', '⬅️', '➡️', '↩️', '↪️', '🔄', '🔁', '🔂', '▶️', '⏸️', '⏹️', '⏺️',
    ],
  },
]

/** A few words worth searching for. Not a full keyword database. */
const KEYWORDS: Record<string, string> = {
  '👍': 'thumbs up yes ok good like',
  '👎': 'thumbs down no bad',
  '👏': 'clap applause well done',
  '🙏': 'thanks please pray namaste',
  '❤️': 'heart love red',
  '😂': 'laugh cry funny lol',
  '😀': 'smile happy grin',
  '😢': 'sad cry tear',
  '😭': 'cry sob sad',
  '🤔': 'think thinking hmm question',
  '🔥': 'fire hot lit',
  '✅': 'tick check done yes correct',
  '❌': 'cross wrong no incorrect',
  '💯': 'hundred perfect full marks',
  '⭐': 'star favourite',
  '🎉': 'party celebrate congrats',
  '📚': 'books study read class',
  '📝': 'note write homework',
  '⏰': 'time clock alarm late',
  '🔔': 'bell ring',
  '🙋': 'hand raise question ask',
  '💡': 'idea light bulb',
  '🧑‍🏫': 'teacher class',
  '🧑‍🎓': 'student graduate',
}

type Props = {
  /** Called with the chosen emoji. The picker does not close itself. */
  onPick: (emoji: string) => void
  /** Anchors the panel above or below its trigger. */
  placement?: 'up' | 'down'
  /** Shows a close (×) button and closes on Escape. */
  onClose?: () => void
}

/**
 * The emoji grid used everywhere Zpot asks for an emoji: inserting into a
 * message, reacting to one, and throwing a reaction at the class.
 *
 * One component for all three, because three different emoji surfaces in one
 * panel — each with its own subset — is how people end up hunting for the
 * smiley they saw a minute ago somewhere else.
 */
export function EmojiPicker({ onPick, placement = 'up', onClose }: Props) {
  const [group, setGroup] = useState(0)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    searchRef.current?.focus()
  }, [])
  useEffect(() => {
    if (!onClose) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const hits: string[] = []
    for (const g of GROUPS) {
      if (g.name.toLowerCase().includes(q)) hits.push(...g.emoji)
      for (const e of g.emoji) {
        if ((KEYWORDS[e] ?? '').includes(q) && !hits.includes(e)) hits.push(e)
      }
    }
    return hits.slice(0, 120)
  }, [query])

  const shown = results ?? GROUPS[group].emoji

  return (
    <div className={`emoji-panel ${placement}`} role="dialog" aria-label="Choose an emoji">
      <div className="emoji-top">
      <input
        ref={searchRef}
        className="emoji-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search — try “tick”, “fire”, “cry”"
        aria-label="Search emoji"
        spellCheck={false}
      />
      {onClose && (
        <button className="emoji-close" onClick={onClose} aria-label="Close emoji picker" title="Close (Esc)">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      )}
      </div>

      <div className="emoji-grid" role="listbox">
        {shown.map((e) => (
          <button key={e} className="emoji-cell" onClick={() => onPick(e)} aria-label={e}>
            {e}
          </button>
        ))}
        {shown.length === 0 && <p className="emoji-none">Nothing matches “{query}”.</p>}
      </div>

      {/* Hidden while searching: the tabs would be lying about what is shown. */}
      {!results && (
        <div className="emoji-tabs" role="tablist">
          {GROUPS.map((g, i) => (
            <button
              key={g.name}
              role="tab"
              aria-selected={i === group}
              className={`emoji-tab${i === group ? ' on' : ''}`}
              onClick={() => setGroup(i)}
              title={g.name}
            >
              {g.icon}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
