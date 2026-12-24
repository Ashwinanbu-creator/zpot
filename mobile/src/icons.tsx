import type { ReactNode } from 'react'

/** One stroke style for every icon, so the phone UI reads as one set. */
function I({ children, size = 22 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

type P = { size?: number }

export const IconHome = (p: P) => <I {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h14V9.5" /><path d="M10 20v-5h4v5" /></I>
export const IconCalendar = (p: P) => <I {...p}><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /></I>
export const IconTasks = (p: P) => <I {...p}><path d="m4 7 2 2 3.5-3.5" /><path d="m4 15.5 2 2 3.5-3.5" /><path d="M13 7.5h7M13 16h7" /></I>
export const IconNotes = (p: P) => <I {...p}><path d="M6 3.5h9l4 4V20a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 20z" transform="translate(-.5 0)" /><path d="M14.5 3.5V8h4" /><path d="M9 12.5h6M9 16h4" /></I>
export const IconUser = (p: P) => <I {...p}><circle cx="12" cy="8.5" r="4" /><path d="M4.5 20.5c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" /></I>
export const IconVideo = (p: P) => <I {...p}><rect x="3" y="6" width="12.5" height="12" rx="3" /><path d="m15.5 10.5 5-3v9l-5-3" /></I>
export const IconVideoOff = (p: P) => <I {...p}><path d="M3 3l18 18" /><path d="M9 6h3.5a3 3 0 0 1 3 3v1.5l5-3v9l-1.8-1.1" /><path d="M15.5 15.5V15a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V9a3 3 0 0 1 2-2.8" /></I>
export const IconMic = (p: P) => <I {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></I>
export const IconMicOff = (p: P) => <I {...p}><path d="M3 3l18 18" /><path d="M9 9V6a3 3 0 0 1 5.9-.8M15 10.5V11a3 3 0 0 1-4.3 2.7" /><path d="M5.5 11a6.5 6.5 0 0 0 10.6 5M18.5 11c0 .8-.1 1.5-.4 2.2M12 17.5V21" /></I>
export const IconFlip = (p: P) => <I {...p}><path d="M4 8.5h11.5a4 4 0 0 1 0 8H9" /><path d="m7 5.5-3 3 3 3" /><path d="m12 13.5-3 3 3 3" /></I>
export const IconChat = (p: P) => <I {...p}><path d="M4 5.5h16v11H9l-5 4z" /></I>
export const IconPeople = (p: P) => <I {...p}><circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 19.5c.9-3 3.4-4.5 6.5-4.5s5.6 1.5 6.5 4.5" /><path d="M16 5.2a3.5 3.5 0 0 1 0 6.6M18 15.3c1.7.6 2.9 2 3.5 4.2" /></I>
export const IconHand = (p: P) => <I {...p}><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V5.5a1.5 1.5 0 0 1 3 0V14" /><path d="M8 12.5 6.6 11a1.6 1.6 0 0 0-2.4 2.1L8 18.5c1.3 1.6 2.9 2.5 5 2.5 3.3 0 4-2.5 4-5v-2" /></I>
export const IconEnd = (p: P) => <I {...p}><path d="M3.5 14.5c4.7-4.6 12.3-4.6 17 0l-2.3 2.3-3.4-1.7v-2.4a11 11 0 0 0-5.6 0v2.4l-3.4 1.7z" /></I>
export const IconPlus = (p: P) => <I {...p}><path d="M12 5v14M5 12h14" /></I>
export const IconClose = (p: P) => <I {...p}><path d="M6 6l12 12M18 6 6 18" /></I>
export const IconBack = (p: P) => <I {...p}><path d="M15 5l-7 7 7 7" /></I>
export const IconShare = (p: P) => <I {...p}><path d="M12 15V3.5M7.5 8 12 3.5 16.5 8" /><path d="M5 12v7.5h14V12" /></I>
export const IconSend = (p: P) => <I {...p}><path d="M4 12 20 4l-4 16-4-7z" /><path d="m12 13 8-9" /></I>
export const IconTrash = (p: P) => <I {...p}><path d="M4.5 7h15M10 11v6M14 11v6" /><path d="M6.5 7l1 13h9l1-13M9.5 7V4h5v3" /></I>
export const IconCheck = (p: P) => <I {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></I>
export const IconPin = (p: P) => <I {...p}><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" /><path d="M12 14v6" /></I>
export const IconClass = (p: P) => <I {...p}><path d="M2.5 9 12 4.5 21.5 9 12 13.5z" /><path d="M6.5 11v5c1.5 1.5 3.4 2.3 5.5 2.3s4-.8 5.5-2.3v-5" /></I>
export const IconWatch = (p: P) => <I {...p}><rect x="3" y="4.5" width="18" height="12.5" rx="2.5" /><path d="M8 20.5h8" /><path d="m10.5 8.2 4 2.6-4 2.6z" /></I>
export const IconArrow = (p: P) => <I {...p}><path d="M5 12h14M13 6l6 6-6 6" /></I>
export const IconSpeaker = (p: P) => <I {...p}><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></I>
export const IconSmile = (p: P) => <I {...p}><circle cx="12" cy="12" r="8.5" /><path d="M8.5 14a4.2 4.2 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></I>
