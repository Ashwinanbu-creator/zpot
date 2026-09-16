import type React from 'react'
import type { WebviewTag } from '../types'

/**
 * Electron's <webview> as a typed React component.
 *
 * React already declares a `webview` intrinsic element typed for the unrelated
 * React Native WebView, so widening it by declaration merging is a type error.
 * Aliasing the tag instead gives us exactly the attributes Electron reads, and
 * a ref typed as the real WebviewTag.
 */
export type WebviewProps = React.HTMLAttributes<HTMLElement> & {
  src?: string
  partition?: string
  allowpopups?: string
  useragent?: string
  webpreferences?: string
  disablewebsecurity?: string
  plugins?: string
  ref?: React.Ref<WebviewTag>
}

export const WebView = 'webview' as unknown as React.FC<WebviewProps>
