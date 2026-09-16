import type { BellConfig, Profile } from '../types'

export const isBrowser = !window.bell

// Only public settings belong here. Host passwords and LiveKit API secrets
// must never be included in the website or its build environment.
if (isBrowser) {
  document.documentElement.classList.add('browser')
  let profile: Profile | null = null
  try {
    const saved = JSON.parse(sessionStorage.getItem('bell.profile') || 'null')
    if (saved && typeof saved.name === 'string' && typeof saved.email === 'string') profile = saved
  } catch { /* Storage can be disabled in private browsing. */ }

  window.bell = {
    async getConfig(): Promise<BellConfig> {
      const endpoint = import.meta.env.VITE_BELL_TOKEN_ENDPOINT || window.location.origin
      const url = new URL(endpoint)
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        throw new Error('The BELL meeting server needs a secure HTTPS address.')
      }
      return {
        tokenEndpoint: endpoint.replace(/\/$/, ''),
        livekitUrl: '', // The server returns this with each participant token.
        hostKey: '',
        defaultClassName: 'BELL class',
        emailDomain: import.meta.env.VITE_BELL_EMAIL_DOMAIN || '',
        searchEngines: [], workspaceBitrate: 4_000_000, workspaceFps: 30,
      }
    },
    async saveConfig() { throw new Error('Website settings are managed by the organiser.') },
    async getProfile() { return profile },
    async saveProfile(details) {
      profile = { ...details, savedAt: Date.now() }
      try { sessionStorage.setItem('bell.profile', JSON.stringify(profile)) } catch { /* Use memory. */ }
      return profile
    },
    async clearProfile() {
      profile = null
      try { sessionStorage.removeItem('bell.profile') } catch { /* Use memory. */ }
    },
    // LiveKit requests browser camera/mic access when joining, after a click.
    async requestMediaAccess() { return { camera: 'unknown', microphone: 'unknown', screen: 'unavailable' } },
    async screenPermission() { return 'unavailable' },
    async openScreenSettings() {},
    async openPdf() { return null },
    async appInfo() {
      return { version: '1.0.0', platform: 'web', arch: '', userDataPath: '', isPackaged: false, permissionName: 'your browser' }
    },
    setFullscreen(value) {
      if (value) document.documentElement.requestFullscreen?.().catch(() => undefined)
      else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined)
    },
    quit() { window.location.reload() },
  }
}
