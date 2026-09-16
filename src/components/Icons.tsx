type Props = { className?: string }

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

export const MicIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
)

export const MicOffIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M9 9V6a3 3 0 0 1 6 0v5" />
    <path d="M5 11a7 7 0 0 0 10.5 6M19 11a7 7 0 0 1-.6 2.8M12 18v3" />
    <path d="m4 4 16 16" />
  </svg>
)

export const CamIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="m16 10 5-3v10l-5-3" />
  </svg>
)

export const CamOffIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M16 10.5V8a2 2 0 0 0-2-2H8M3 8v8a2 2 0 0 0 2 2h9" />
    <path d="m16 10 5-3v10l-3-1.8" />
    <path d="m4 4 16 16" />
  </svg>
)

export const GreenScreenIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="12" cy="9" r="4" />
    <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
    <path d="M3 3l3 3M21 3l-3 3" opacity=".5" />
  </svg>
)

export const SearchIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
)

export const PdfIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M6 3h8l5 5v13H6z" />
    <path d="M14 3v5h5" />
    <path d="M9 14h6M9 17h6" />
  </svg>
)

export const PeopleIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3 20c.8-3.3 3.1-5 6-5s5.2 1.7 6 5" />
    <path d="M16 5.5a3.2 3.2 0 0 1 0 6M17 15.2c2.1.5 3.4 2 4 4.8" />
  </svg>
)

export const HideIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" />
    <circle cx="12" cy="12" r="2.6" />
    <path d="m4 4 16 16" />
  </svg>
)

export const ExpandIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
)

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
export const ReactionIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <circle cx="10.5" cy="14" r="7.2" />
    <path d="M7.6 16.2a3.9 3.9 0 0 0 5.8 0" />
    <path d="M8.3 11.6h.01M12.7 11.6h.01" strokeWidth={2.4} />
    <path d="M19 1.8v4.6M16.7 4.1h4.6" opacity={0.55} />
  </svg>
)

/** The same eye as HideIcon, without the strike — "show me again". */
export const ShowIcon = ({ className }: Props) => (
  <svg viewBox="0 0 24 24" className={className} {...stroke}>
    <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" />
    <circle cx="12" cy="12" r="2.6" />
  </svg>
)
