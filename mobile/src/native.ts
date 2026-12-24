import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import { StatusBar, Style } from '@capacitor/status-bar'
import { Share } from '@capacitor/share'
import { SplashScreen } from '@capacitor/splash-screen'

export const isNative = Capacitor.isNativePlatform()

/**
 * Android's back button, routed to whatever is on top.
 *
 * Screens push a handler while they show something closable (a sheet, an
 * editor); the newest one wins. With nothing pushed, back leaves the app the
 * way every Android app does.
 */
const backStack: (() => void)[] = []

export function onBack(handler: () => void): () => void {
  backStack.push(handler)
  return () => {
    const i = backStack.lastIndexOf(handler)
    if (i >= 0) backStack.splice(i, 1)
  }
}

export function setupNative() {
  if (!isNative) return
  void App.addListener('backButton', () => {
    const top = backStack[backStack.length - 1]
    if (top) top()
    else void App.minimizeApp()
  })
  void SplashScreen.hide().catch(() => undefined)
}

/** Status bar icons follow the theme: light icons on dark, dark on light. */
export function setStatusBar(dark: boolean, color: string) {
  if (!isNative) return
  void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined)
  void StatusBar.setBackgroundColor({ color }).catch(() => undefined)
}

/** The Android share sheet, or the clipboard where there is none. */
export async function shareText(title: string, text: string): Promise<'shared' | 'copied' | 'failed'> {
  if (isNative) {
    try {
      await Share.share({ title, text, dialogTitle: title })
      return 'shared'
    } catch {
      /* Dismissed or unavailable: fall through to the clipboard. */
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return 'copied'
  } catch {
    return 'failed'
  }
}
