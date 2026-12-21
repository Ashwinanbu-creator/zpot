import { useEffect, useState } from 'react'
import { MoonIcon, SunIcon } from './Icons'
import { themeStore, useStore } from '../lib/workspaceStore'

/** Light / dark switch for inside a session. Same setting as the dashboard. */
export function ThemeToggle({ className = '' }: { className?: string }) {
  const theme = useStore(themeStore)
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== 'light')
  useEffect(() => {
    // The App resolves "system" and writes data-theme; follow it.
    const obs = new MutationObserver(() => setDark(document.documentElement.dataset.theme !== 'light'))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    setDark(document.documentElement.dataset.theme !== 'light')
    return () => obs.disconnect()
  }, [theme])
  return (
    <button
      className={`theme-toggle ${className}`}
      onClick={() => themeStore.set(dark ? 'light' : 'dark')}
      title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      {dark ? <SunIcon className="ico" /> : <MoonIcon className="ico" />}
    </button>
  )
}
