import { contextBridge, ipcRenderer } from 'electron'

export type SearchEngine = { id: string; label: string; url: string }

export type BellConfig = {
  livekitUrl: string
  tokenEndpoint: string
  defaultClassName: string
  emailDomain: string
  searchEngines: SearchEngine[]
  workspaceBitrate: number
  workspaceFps: number
}

export type Profile = { name: string; email: string; savedAt: number }

export type MediaAccess = {
  camera: string
  microphone: string
  screen: string
}

export type OpenedPdf = { path: string; name: string; url: string }

const api = {
  getConfig: (): Promise<BellConfig> => ipcRenderer.invoke('bell:get-config'),
  saveConfig: (patch: Partial<BellConfig>): Promise<BellConfig> =>
    ipcRenderer.invoke('bell:save-config', patch),

  getProfile: (): Promise<Profile | null> => ipcRenderer.invoke('bell:get-profile'),
  saveProfile: (profile: { name: string; email: string }): Promise<Profile> =>
    ipcRenderer.invoke('bell:save-profile', profile),
  clearProfile: (): Promise<void> => ipcRenderer.invoke('bell:clear-profile'),

  requestMediaAccess: (): Promise<MediaAccess> => ipcRenderer.invoke('bell:request-media-access'),
  screenPermission: (): Promise<string> => ipcRenderer.invoke('bell:screen-permission'),
  openScreenSettings: (): Promise<void> => ipcRenderer.invoke('bell:open-screen-settings'),

  openPdf: (): Promise<OpenedPdf | null> => ipcRenderer.invoke('bell:open-pdf'),

  appInfo: (): Promise<{
    version: string
    platform: string
    arch: string
    userDataPath: string
    isPackaged: boolean
    permissionName: string
  }> => ipcRenderer.invoke('bell:app-info'),

  setFullscreen: (value: boolean) => ipcRenderer.send('bell:set-fullscreen', value),
  quit: () => ipcRenderer.send('bell:quit'),
}

contextBridge.exposeInMainWorld('bell', api)

export type BellApi = typeof api
