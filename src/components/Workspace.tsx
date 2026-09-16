import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { BackIcon, ForwardIcon, PdfIcon, ReloadIcon, SearchIcon } from './Icons'
import { WebView } from '../lib/webview'
import type { OpenedPdf, SearchEngine, WebviewTag } from '../types'

const URL_LIKE = /^(https?:\/\/|localhost[:/]|[\w-]+\.[a-z]{2,}(\/|$|:\d))/i

/** An engine's landing page — its origin, not an empty results URL. */
function homeOf(engine: SearchEngine | undefined) {
  if (!engine) return 'https://www.google.com'
  try {
    return new URL(engine.url).origin
  } catch {
    return 'https://www.google.com'
  }
}

function toNavigable(input: string, engine: SearchEngine) {
  const value = input.trim()
  if (!value) return null
  if (URL_LIKE.test(value)) {
    return value.startsWith('http') ? value : `https://${value}`
  }
  return engine.url.replace('{q}', encodeURIComponent(value))
}

export type WorkspaceHandle = {
  navigate: (url: string) => void
}

type Props = {
  engines: SearchEngine[]
  onStatus?: (text: string) => void
  /**
   * Marks the region that gets captured and published. It is the page area
   * only — the Google/Ulaa/PDF tabs and the address bar sit above it and are
   * the host's controls, not part of what the class is shown.
   */
  frameRef?: React.Ref<HTMLDivElement>
  /** Floating tiles drawn over the page. Inside the frame, so they are shared. */
  overlay?: React.ReactNode
}

/**
 * The host's workspace: a real browser plus a PDF reader, in the area every
 * joinee is watching. It is a <webview> rather than an iframe because Google,
 * Ulaa and most of the rest of the web refuse to be framed — an iframe-based
 * workspace would show a blank panel to 45 people.
 */
export const Workspace = forwardRef<WorkspaceHandle, Props>(function Workspace(
  { engines, onStatus, frameRef, overlay },
  ref,
) {
  const viewRef = useRef<WebviewTag | null>(null)
  const frameElRef = useRef<HTMLDivElement | null>(null)
  const [engineId, setEngineId] = useState(engines[0]?.id ?? 'google')
  const [tab, setTab] = useState<'web' | 'pdf'>('web')
  const [address, setAddress] = useState('')
  const [displayUrl, setDisplayUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [pdf, setPdf] = useState<OpenedPdf | null>(null)
  const [canBack, setCanBack] = useState(false)
  const [canForward, setCanForward] = useState(false)

  const engine = engines.find((e) => e.id === engineId) ?? engines[0]

  useImperativeHandle(ref, () => ({
    navigate: (url: string) => viewRef.current?.loadURL(url),
  }))

  // The frame node is needed both by the caller (it marks the captured region)
  // and here, to measure against.
  const setFrame = useCallback(
    (el: HTMLDivElement | null) => {
      frameElRef.current = el
      if (typeof frameRef === 'function') frameRef(el)
      else if (frameRef) (frameRef as React.MutableRefObject<HTMLDivElement | null>).current = el
    },
    [frameRef],
  )

  /**
   * Size the <webview> in pixels from the frame's own box.
   *
   * It is a native view host, not a normal element: a percentage height only
   * resolves against a parent with a *definite* height, and `.ws-frame` is a
   * `flex: 1` item, which is not that. When it cannot resolve, the webview
   * silently falls back to its built-in 150px and the frame's white background
   * shows through underneath — the page appears as a strip at the top. Setting
   * real pixels sidesteps CSS height resolution altogether.
   */
  useEffect(() => {
    const frame = frameElRef.current
    const view = viewRef.current as unknown as HTMLElement | null
    if (!frame || !view) return
    const apply = () => {
      const { width, height } = frame.getBoundingClientRect()
      view.style.width = `${Math.round(width)}px`
      view.style.height = `${Math.round(height)}px`
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return

    const onStart = () => setLoading(true)
    const onStop = () => {
      setLoading(false)
      setCanBack(view.canGoBack())
      setCanForward(view.canGoForward())
    }
    const onNavigate = (e: any) => {
      const url = e.url ?? view.getURL()
      setDisplayUrl(url)
      setAddress(url)
      setCanBack(view.canGoBack())
      setCanForward(view.canGoForward())
    }
    const onFail = (e: any) => {
      setLoading(false)
      // -3 is ERR_ABORTED, which fires for every ordinary redirect.
      if (e.errorCode !== -3 && e.isMainFrame) {
        onStatus?.(`Could not load that page (${e.errorDescription || e.errorCode}).`)
      }
    }

    view.addEventListener('did-start-loading', onStart)
    view.addEventListener('did-stop-loading', onStop)
    view.addEventListener('did-navigate', onNavigate)
    view.addEventListener('did-navigate-in-page', onNavigate)
    view.addEventListener('did-fail-load', onFail)
    return () => {
      view.removeEventListener('did-start-loading', onStart)
      view.removeEventListener('did-stop-loading', onStop)
      view.removeEventListener('did-navigate', onNavigate)
      view.removeEventListener('did-navigate-in-page', onNavigate)
      view.removeEventListener('did-fail-load', onFail)
    }
  }, [onStatus])

  function go() {
    if (!engine) return
    const url = toNavigable(address, engine)
    if (!url) return
    setTab('web')
    viewRef.current?.loadURL(url)
  }

  function switchEngine(next: SearchEngine) {
    setEngineId(next.id)
    setTab('web')
    // Land on the engine's own home page rather than an empty results page.
    viewRef.current?.loadURL(homeOf(next))
  }

  async function openPdf() {
    const file = await window.bell.openPdf()
    if (!file) return
    setPdf(file)
    setTab('pdf')
    viewRef.current?.loadURL(file.url)
    setDisplayUrl(file.name)
  }

  function showWeb() {
    setTab('web')
    const current = viewRef.current?.getURL() ?? ''
    if (current.startsWith('file://')) viewRef.current?.loadURL(homeOf(engine))
  }

  return (
    <>
      <div className="ws-tabs">
        {engines.map((e) => (
          <button
            key={e.id}
            className={`tab${tab === 'web' && engineId === e.id ? ' on' : ''}`}
            onClick={() => switchEngine(e)}
            title={`Search with ${e.label}`}
          >
            <SearchIcon className="ico" />
            {e.label}
          </button>
        ))}

        <button
          className={`tab${tab === 'pdf' ? ' on' : ''}`}
          onClick={() => (pdf ? (setTab('pdf'), viewRef.current?.loadURL(pdf.url)) : openPdf())}
          title="Open a PDF in the workspace"
        >
          <PdfIcon className="ico" />
          {pdf ? pdf.name.replace(/\.pdf$/i, '').slice(0, 22) : 'PDF'}
        </button>

        <span className="divider" />

        <div className="nav">
          <button
            className="navbtn"
            disabled={!canBack}
            onClick={() => viewRef.current?.goBack()}
            aria-label="Back"
          >
            <BackIcon className="ico" />
          </button>
          <button
            className="navbtn"
            disabled={!canForward}
            onClick={() => viewRef.current?.goForward()}
            aria-label="Forward"
          >
            <ForwardIcon className="ico" />
          </button>
          <button
            className={`navbtn${loading ? ' spin' : ''}`}
            onClick={() => viewRef.current?.reload()}
            aria-label="Reload"
          >
            <ReloadIcon className="ico" />
          </button>
        </div>

        <input
          className="omnibox"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && go()}
          onFocus={(e) => e.currentTarget.select()}
          placeholder={engine ? `Search ${engine.label} or type a link` : 'Search or type a link'}
          spellCheck={false}
          aria-label="Search or address"
        />
      </div>

      <div className="ws-frame" ref={setFrame}>
        {/* A dedicated persistent partition: the host stays signed in to Google
            across meetings without that session ever touching app state. */}
        <WebView
          ref={viewRef}
          src={homeOf(engines[0])}
          partition="persist:bell-workspace"
          plugins="true"
          webpreferences="contextIsolation=yes,nodeIntegration=no,sandbox=yes"
          /* No `display` here on purpose: <webview> relies on its internal
             display:flex to make its child iframe fill the container. Setting
             display:block leaves that iframe at its default 150px, so the page
             renders as a strip and the webview's own background fills the rest. */
          style={{ border: 0, background: '#fff' }}
        />
        {tab === 'pdf' && !pdf && (
          <div className="ws-empty">
            <div className="box">
              <strong>No PDF open</strong>
              <span>Choose a PDF from your Mac. It opens here and everyone sees it.</span>
              <button className="btn accent" onClick={openPdf}>
                Open a PDF
              </button>
              <button className="link" onClick={showWeb}>
                Back to the web
              </button>
            </div>
          </div>
        )}
        {overlay}
      </div>
    </>
  )
})
