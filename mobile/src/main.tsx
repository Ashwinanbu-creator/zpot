import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// The shared browser bridge: sets up window.bell (config, profile, recording
// stubs) exactly as the website does. Nothing desktop-only is loaded.
import '../../src/lib/platform'
import { MobileApp } from './MobileApp'
import { setupNative } from './native'
import './mobile.css'

document.documentElement.classList.add('zm')
setupNative()

const el = document.getElementById('root')
if (!el) throw new Error('#root is missing from index.html')

createRoot(el).render(
  <StrictMode>
    <MobileApp />
  </StrictMode>,
)
