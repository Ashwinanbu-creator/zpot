type Props = { className?: string }

/**
 * One line weight for the whole app.
 *
 * 1.75 rather than 2: at the sizes these are drawn the heavier stroke closed
 * up the counters on the smaller glyphs and made the set look stamped rather
 * than drawn. Nothing here has a box or a disc behind it — the shapes are the
 * icon, and the button underneath them is transparent until you touch it.
 */
const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

/**
 * Zpot 3: most glyphs are Lucide's (https://lucide.dev, ISC License,
 * Copyright (c) Lucide Contributors) — one professionally drawn family, so
 * the meeting controls and the app shell finally match.
 */
function lucide(d: string[]) {
  return function LucideIcon({ className }: Props) {
    return (
      <svg viewBox="0 0 24 24" className={className} {...stroke}>
        {d.map((p, i) => (
          <path key={i} d={p} />
        ))}
      </svg>
    )
  }
}

export const MicIcon = lucide(['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'])

export const MicOffIcon = lucide(['m2 2 20 20', 'M18.89 13.23A7.12 7.12 0 0 0 19 12v-2', 'M5 10v2a7 7 0 0 0 12 5', 'M15 9.34V5a3 3 0 0 0-5.68-1.33', 'M9 9v3a3 3 0 0 0 5.12 2.12', 'M12 19v3'])

export const CamIcon = lucide(['m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5', 'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z'])

export const CamOffIcon = lucide(['M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196', 'M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2', 'm2 2 20 20'])

export const GreenScreenIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="12" cy="9" r="4" />
    <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
    <path d="M3 3l3 3M21 3l-3 3" opacity=".5" />
  </svg>
)

export const HangUpIcon = lucide(['M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473', 'm22 2-20 20'])

export const SearchIcon = lucide(['m21 21-4.34-4.34', 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z'])

export const PdfIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M6 3h8l5 5v13H6z" />
    <path d="M14 3v5h5" />
    <path d="M9 14h6M9 17h6" />
  </svg>
)

/** A folded page: attach a document to chat. */
export const FileIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M6 3h8l5 5v13H6z" />
    <path d="M14 3v5h5M9 13h6M9 17h6" />
  </svg>
)

/** A landscape in a frame: attach a photo to chat. */
export const ImageIcon = lucide(['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'])

export const PeopleIcon = lucide(['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'])

export const HideIcon = lucide(['M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49', 'M14.084 14.158a3 3 0 0 1-4.242-4.242', 'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143', 'm2 2 20 20'])

/**
 * A smiley with a plus: "add a reaction to the class".
 *
 * The face is drawn small and off to the lower-left so the plus has the
 * top-right corner to itself — a plus laid over the middle of a face reads as
 * a scribble at 18px.
 */
export const ReactionAddIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="10.5" cy="13.5" r="7.5" />
    <path d="M8 11.5h.01M13 11.5h.01" />
    <path d="M7.5 16a4 4 0 0 0 6 0" />
    <path d="M19.5 3v5M17 5.5h5" />
  </svg>
)

/**
 * The replay buffer: a record dot inside an open circle whose arrow runs
 * anti-clockwise — the arc is deliberately incomplete and the head points back
 * the way it came, because the whole idea is footage from *before* you pressed
 * anything.
 */
export const ReplayIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    {/* open at the top-left, where the arrowhead goes */}
    <path d="M5.6 7.2A8 8 0 1 1 4.3 13.4" />
    <path d="M9.6 6.2 5.2 7.4 6.4 3" />
    <circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none" />
  </svg>
)

/** A shield: admin. */
export const ShieldIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
)

/** A person with a line through: remove from the class. */
export const RemoveIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="9" cy="8" r="3.4" />
    <path d="M3 20c.8-3.4 3.1-5.2 6-5.2 1.3 0 2.5.4 3.5 1" />
    <path d="M16 16h6" />
  </svg>
)

/** A paper plane. The send button. */
export const SendIcon = lucide(['M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z', 'm21.854 2.147-10.94 10.939'])

/** A plain smiley: "put a character in my message", not "broadcast a reaction". */
export const EmojiIcon = lucide(['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M8 14s1.5 2 4 2 4-2 4-2', 'M9 9h.01', 'M15 9h.01'])

export const TrashIcon = lucide(['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'])

export const ExpandIcon = lucide(['M15 3h6v6', 'm21 3-7 7', 'm3 21 7-7', 'M9 21H3v-6'])

export const BackIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M15 19 8 12l7-7" />
  </svg>
)

export const ForwardIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="m9 5 7 7-7 7" />
  </svg>
)

export const ReloadIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M20 11a8 8 0 1 0-1.2 5" />
    <path d="M20 4v7h-7" />
  </svg>
)

export const BellMark = ({ className }: Props) => (
  <svg viewBox="0 0 52 52" className={className} aria-hidden="true">
    <path
      d="M26 6c1.7 0 3 1.3 3 3v1.2c7 1.4 12 7.6 12 15.3V33l4 4v2H7v-2l4-4v-7.5c0-7.7 5-13.9 12-15.3V9c0-1.7 1.3-3 3-3z"
      fill="currentColor"
    />
    <circle cx="26" cy="43" r="4" fill="currentColor" />
  </svg>
)

/**
 * A smiling face with a plus above its head — "add a reaction".
 *
 * Two tones on purpose: the face carries the icon's colour, the plus sits back
 * at half strength so it reads as a modifier rather than part of the face.
 */
export const ReactionIcon = lucide(['M22 11v1a10 10 0 1 1-9-10', 'M8 14s1.5 2 4 2 4-2 4-2', 'M9 9h.01', 'M15 9h.01', 'M16 5h6', 'M19 2v6'])

/** The same eye as HideIcon, without the strike — "show me again". */
export const ShowIcon = lucide(['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'])

/** A filled dot — "recording". Filled, not outlined, so it reads at a glance. */
export const RecordIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" />
  </svg>
)

/** A square — "stop recording". */
export const StopIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none" />
  </svg>
)

export const PauseIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <rect x="7" y="5" width="3.6" height="14" rx="1.4" fill="currentColor" stroke="none" />
    <rect x="13.4" y="5" width="3.6" height="14" rx="1.4" fill="currentColor" stroke="none" />
  </svg>
)

export const PlayIcon = lucide(['M6 3.5v17a1 1 0 0 0 1.5.86l14-8.5a1 1 0 0 0 0-1.72l-14-8.5A1 1 0 0 0 6 3.5z'])

/**
 * A speech bubble with lines in it — "captions".
 *
 * Not the broadcast "CC" badge: that is a US television convention a lot of
 * people here will not recognise, and the bubble says "words being said" in any
 * language.
 */
export const CaptionIcon = lucide(['M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M7 15h4M15 15h2M7 11h2M13 11h4'])

/** A folder — "where recordings are kept". */
export const FolderIcon = lucide(['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'])

/* ------------------------------------------------------------------ *
 * Shell icons (Zpot 3). Same 24px grid and stroke as everything above.
 * ------------------------------------------------------------------ */

export const HomeIcon = lucide(['M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8', 'M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'])
export const VideoIcon = lucide(['m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5', 'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z'])
export const CalendarIcon = lucide(['M8 2v4', 'M16 2v4', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M3 10h18'])
export const NotesIcon = lucide(['M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4', 'M2 6h4', 'M2 10h4', 'M2 14h4', 'M2 18h4', 'M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z'])
export const TasksIcon = lucide(['m3 17 2 2 4-4', 'm3 7 2 2 4-4', 'M13 6h8', 'M13 12h8', 'M13 18h8'])
export const FilmIcon = lucide(['M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z', 'm6.2 5.3 3.1 3.9', 'm12.4 3.4 3.1 4', 'M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'])
export const ClassIcon = lucide(['M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z', 'M22 10v6', 'M6 12.5V16a6 3 0 0 0 12 0v-3.5'])
export const UsersIcon = lucide(['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'])
export const SettingsIcon = lucide(['M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'])
export const PlusIcon = lucide(['M5 12h14', 'M12 5v14'])
export const MinusIcon = lucide(['M5 12h14'])
export const CheckIcon = lucide(['M20 6 9 17l-5-5'])
export const CloseIcon = lucide(['M18 6 6 18', 'm6 6 12 12'])
export const MenuIcon = lucide(['M4 6h16', 'M4 12h16', 'M4 18h16'])
export const ScreenShareIcon = lucide(['m9 10 3-3 3 3', 'M12 13V7', 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M12 17v4', 'M8 21h8'])
export const ClockIcon = lucide(['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'])
export const ChevronLeftIcon = lucide(['m15 18-6-6 6-6'])
export const ChevronRightIcon = lucide(['m9 18 6-6-6-6'])
export const SunIcon = lucide(['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'])
export const MoonIcon = lucide(['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'])
export const LogOutIcon = lucide(['m16 17 5-5-5-5', 'M21 12H9', 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4'])
export const CopyIcon = lucide(['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'])
export const LinkIcon = lucide(['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'])
export const EditIcon = lucide(['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'])
export const DoorIcon = lucide(['M11 20H2','M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z','M11 4H8a2 2 0 0 0-2 2v14','M14 12h.01','M22 20h-3'])
export const _OldDoor = lucide(['M11 20H2', 'M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z', 'M11 4H8a2 2 0 0 0-2 2v14', 'M14 12h.01', 'M22 20h-3'])
export const MoreIcon = lucide(['M12 12h.01', 'M19 12h.01', 'M5 12h.01'])
export const SubtitlesIcon = lucide(['M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M7 15h4M15 15h2M7 11h2M13 11h4'])
export const ArrowRightIcon = lucide(['M5 12h14', 'm12 5 7 7-7 7'])

export const HandIcon = lucide(['M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2', 'M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2', 'M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'])
export const MessageIcon = lucide(['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'])
export const KeypadIcon = lucide(['M10 8h.01', 'M12 12h.01', 'M14 8h.01', 'M16 12h.01', 'M18 8h.01', 'M6 8h.01', 'M7 16h10', 'M8 12h.01', 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'])
export const GoogleCalIcon = lucide(['M8 2v4', 'M16 2v4', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M3 10h18', 'm9 16 2 2 4-4'])
export const RefreshIcon = lucide(['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'])
export const ExternalIcon = lucide(['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'])
export const ArrowLeftIcon = lucide(['m12 19-7-7 7-7', 'M19 12H5'])
export const SparkleIcon = lucide(['M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z', 'M20 3v4', 'M22 5h-4', 'M4 17v2', 'M5 18H3'])
export const MonitorIcon = lucide(['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8 21h8', 'M12 17v4'])

// Lucide (ISC): bell, circle-dot, user, info
export const BellIcon = lucide(['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'])
export const RecordDotIcon = lucide(['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'])
export const UserIcon = lucide(['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'])
export const InfoIcon = lucide(['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16v-4', 'M12 8h.01'])
// Lucide (ISC): headphones
export const HeadphonesIcon = lucide(['M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3'])
export const AccessibilityIcon = lucide([
  'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z',
  'M12 8h.01',
  'M7 10l5 1 5-1',
  'M12 11v3l-3 4m3-4 3 4',
])
// Lucide (ISC): bar-chart-3
export const ChartIcon = lucide(['M3 3v18h18', 'M18 17V9', 'M13 17V5', 'M8 17v-3'])
export const MaximizeIcon = lucide(['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'])
export const MinimizeIcon = lucide(['M8 3v3a2 2 0 0 1-2 2H3', 'M21 8h-3a2 2 0 0 1-2-2V3', 'M3 16h3a2 2 0 0 1 2 2v3', 'M16 21v-3a2 2 0 0 1 2-2h3'])
export const VolumeIcon = lucide(['M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z', 'M16 9a5 5 0 0 1 0 6', 'M19.4 18.4a9 9 0 0 0 0-12.8'])
export const VolumeOffIcon = lucide(['M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z', 'm22 9-6 6', 'm16 9 6 6'])

export const LayoutIcon = lucide(['M3 5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M13 5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z', 'M3 15a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M13 15a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z'])

export const PinIcon = lucide(['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'])

export const SidebarIcon = lucide(['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M15 3v18'])

/** Word Finder's own mark: a letter grid with a word struck through it. */
export const WordFinderIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <path d="M7.5 7.5l9 9" strokeWidth="3.2" opacity=".55" />
    {[[7.5, 7.5], [12, 7.5], [16.5, 7.5], [7.5, 12], [16.5, 12], [7.5, 16.5], [12, 16.5]].map(([cx, cy]) => (
      <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r=".6" fill="currentColor" />
    ))}
  </svg>
)
