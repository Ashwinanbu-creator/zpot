import { useEffect, useState } from 'react'
import { isBrowser } from './platform'

/**
 * The phone layout: the website, on a narrow screen.
 *
 * Only the web build ever qualifies. The desktop app is never a phone, however
 * narrow its window is dragged, so nothing that keys off this can change how
 * the Mac app looks. The CSS twin of this is `html.browser` inside
 * `@media (max-width: 720px)`.
 */
export const PHONE_QUERY = '(max-width: 720px)'

function matches() {
  return isBrowser && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches
}

export function useMobileWeb() {
  const [phone, setPhone] = useState(matches)
  useEffect(() => {
    if (!isBrowser || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(PHONE_QUERY)
    const on = () => setPhone(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return phone
}
