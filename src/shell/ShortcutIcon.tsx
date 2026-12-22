const icons = {
  meeting: <>
    <rect x="2" y="5.5" width="14.5" height="13" rx="3" fill="currentColor" fillOpacity=".14" />
    <path d="M16.5 10 22 7v10l-5.5-3M6.5 12H12M9.25 9.25v5.5" />
  </>,
  class: <>
    <path d="M12 6Q8 3 2 4.5v15Q8 18 12 21q4-3 10-1.5v-15Q16 3 12 6Z" fill="currentColor" fillOpacity=".12" />
    <path d="M12 6v15M5.5 9l3 .4m-3 3 3 .4m7-3.4 3-.4m-3 3.8 3-.4" />
  </>,
  watch: <>
    <rect x="2" y="4" width="20" height="14" rx="3.5" fill="currentColor" fillOpacity=".14" />
    <path d="M10 8v6l5-3Z" fill="currentColor" strokeWidth="1.3" />
    <path d="M8 21h8" />
  </>,
  join: <>
    <path d="M11 7V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-2" />
    <path d="M3 12h12m-5-5 5 5-5 5" strokeWidth="2.2" />
  </>,
  schedule: () => <>
    <rect x="3" y="5" width="18" height="16" rx="3" fill="currentColor" fillOpacity=".12" />
    <path d="M7.5 3v4m9-4v4M3 10h18" />
    <text x="12" y="18.5" textAnchor="middle" fontSize="9" fontWeight="750" stroke="none" fill="currentColor">{new Date().getDate()}</text>
  </>,
  words: <>
    <circle cx="10.5" cy="10.5" r="8" fill="currentColor" fillOpacity=".12" />
    <path d="m16.5 16.5 5 5" strokeWidth="2.6" />
    <path d="m7.5 14 3-7 3 7m-4.8-2h3.6" />
  </>,
}

export function ShortcutIcon({ action }: { action: keyof typeof icons }) {
  return (
    <span className="s-tile-ico" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
        strokeLinecap="round" strokeLinejoin="round">{action === 'schedule' ? icons.schedule() : icons[action]}</svg>
    </span>
  )
}
