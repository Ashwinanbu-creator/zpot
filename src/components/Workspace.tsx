import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { BackIcon, ForwardIcon, ImageIcon, PdfIcon, ReloadIcon, SearchIcon } from './Icons'
import { WebView } from '../lib/webview'
import type { OpenedPdf, SearchEngine, WebviewTag } from '../types'

const URL_LIKE = /^(https?:\/\/|localhost[:/]|[\w-]+\.[a-z]{2,}(\/|$|:\d))/i

/**
 * A ceiling on open tabs.
 *
 * Each one is a live <webview>, which is a browser process of its own, so this
 * is a real limit rather than a tidy one: a host with thirty open has a machine
 * that cannot also encode 1080p video, and the class pays for it before they
 * do. Fifteen is where a teaching session actually needs to go — a tab per
 * topic for the hour — and still leaves room to encode.
 */
const MAX_TABS = 15

/** An engine's landing page — its origin, not an empty results URL. */
function homeOf(engine: SearchEngine | undefined) {
  if (!engine) return 'https://www.google.com'
  try {
    return new URL(engine.url).origin
  } catch {
    return 'https://www.google.com'
  }
}

function toNavigable(input: string, engine: SearchEngine | undefined) {
  const value = input.trim()
  if (!value) return null
  if (URL_LIKE.test(value)) {
    return value.startsWith('http') ? value : `https://${value}`
  }
  if (!engine) return null
  return engine.url.replace('{q}', encodeURIComponent(value))
}

/**
 * A readable name for a tab, from its URL alone.
 *
 * The page's own <title> is better and arrives a moment later; this is what
 * the strip shows until then, and what it falls back to for a page that never
 * sets one. A search is labelled by what was searched for, because a row of
 * tabs all reading "Google" tells the host nothing.
 */
function titleFor(url: string) {
  try {
    const u = new URL(url)
    if (u.protocol === 'file:' || u.protocol === 'blob:') {
      return decodeURIComponent(u.pathname.split('/').pop() || 'PDF')
    }
    const query = u.searchParams.get('q')
    if (query) return query
    return u.hostname.replace(/^www\./, '') || 'New tab'
  } catch {
    return 'New tab'
  }
}

type WsTab = {
  id: string
  /** 'media' is a photo or a video, shown by Chromium's own viewer and player. */
  kind: 'web' | 'pdf' | 'media'
  /**
   * Where this tab was pointed when it was created.
   *
   * Set once and never again: <webview> reloads whenever its `src` attribute
   * changes, so every later move goes through loadURL() instead. Re-rendering
   * with the same string is what keeps a background tab where the host left it.
   */
  initial: string
  /** Where it is now. */
  url: string
  title: string
  loading: boolean
  canBack: boolean
  canForward: boolean
}

let tabSeq = 0

function makeTab(url: string, kind: WsTab['kind'] = 'web', title?: string): WsTab {
  tabSeq += 1
  return {
    id: `ws-${tabSeq}`,
    kind,
    initial: url,
    url,
    title: title ?? titleFor(url),
    loading: true,
    canBack: false,
    canForward: false,
  }
}

export type WorkspaceHandle = {
  navigate: (url: string) => void
}

type Props = {
  engines: SearchEngine[]
  onStatus?: (text: string) => void
  /**
   * Marks the region that gets captured and published. It is the page area
   * only — the tab strip and the address bar sit above it and are the host's
   * controls, not part of what the class is shown.
   */
  frameRef?: React.Ref<HTMLDivElement>
  /** Floating tiles drawn over the page. Inside the frame, so they are shared. */
  overlay?: React.ReactNode
  /**
   * A tab's page has appeared (`present`) or the tab has closed. Every tab, not
   * just the visible one: the class should hear a video left playing in the
   * background exactly as the host does. See src/lib/workspaceAudio.ts.
   */
  onTabAudio?: (webContentsId: number, present: boolean) => void
}

/**
 * One tab: a <webview> that reports what it is doing.
 *
 * A component per tab rather than one webview reused, because tabs are only
 * worth having if each keeps its own page and its own history. Mounting and
 * unmounting is how they come and go, and the listeners belong to whichever
 * one they describe.
 */
function WorkspaceTab({
  tab,
  active,
  register,
  onState,
  onReady,
  onStatus,
}: {
  tab: WsTab
  active: boolean
  register: (id: string, el: WebviewTag | null) => void
  onState: (id: string, patch: Partial<WsTab>) => void
  onReady: (id: string) => void
  onStatus?: (text: string) => void
}) {
  const viewRef = useRef<WebviewTag | null>(null)
  const { id } = tab

  const setEl = useCallback(
    (el: WebviewTag | null) => {
      viewRef.current = el
      register(id, el)
    },
    [id, register],
  )

  useEffect(() => {
    const view = viewRef.current
    if (!view) return

    const sync = () =>
      onState(id, { canBack: view.canGoBack(), canForward: view.canGoForward() })

    const onStart = () => onState(id, { loading: true })
    const onStop = () => {
      const title = view.getTitle?.()
      onState(id, { loading: false, ...(title ? { title } : null) })
      sync()
    }
    const onNavigate = (e: any) => {
      const url = e.url ?? view.getURL()
      onState(id, { url, title: titleFor(url) })
      sync()
    }
    const onTitle = (e: any) => {
      if (e.title) onState(id, { title: e.title })
    }
    const onAttached = () => onReady(id)
    const onFail = (e: any) => {
      onState(id, { loading: false })
      // -3 is ERR_ABORTED, which fires for every ordinary redirect.
      if (e.errorCode !== -3 && e.isMainFrame) {
        onStatus?.(`Could not load that page (${e.errorDescription || e.errorCode}).`)
      }
    }

    view.addEventListener('dom-ready', onAttached)
    view.addEventListener('did-start-loading', onStart)
    view.addEventListener('did-stop-loading', onStop)
    view.addEventListener('did-navigate', onNavigate)
    view.addEventListener('did-navigate-in-page', onNavigate)
    view.addEventListener('page-title-updated', onTitle)
    view.addEventListener('did-fail-load', onFail)
    return () => {
      view.removeEventListener('dom-ready', onAttached)
      view.removeEventListener('did-start-loading', onStart)
      view.removeEventListener('did-stop-loading', onStop)
      view.removeEventListener('did-navigate', onNavigate)
      view.removeEventListener('did-navigate-in-page', onNavigate)
      view.removeEventListener('page-title-updated', onTitle)
      view.removeEventListener('did-fail-load', onFail)
    }
  }, [id, onReady, onState, onStatus])

  return (
    /* A dedicated persistent partition, shared by every tab: the host stays
       signed in to Google across meetings — and across tabs — without that
       session ever touching app state. */
    <WebView
      ref={setEl}
      src={tab.initial}
      partition="persist:bell-workspace"
      plugins="true"
      webpreferences="contextIsolation=yes,nodeIntegration=no,sandbox=yes"
      /* Stacked, not swapped. Every tab keeps its box and its process; only
         one of them is painted. `visibility` rather than `display` on purpose:
         <webview> relies on its internal display:flex to make its child iframe
         fill the container, and overriding that leaves the page as a 150px
         strip with the webview's own background under it. */
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        border: 0,
        background: '#fff',
        visibility: active ? 'visible' : 'hidden',
        pointerEvents: active ? 'auto' : 'none',
        zIndex: active ? 1 : 0,
      }}
    />
  )
}

/**
 * The host's workspace: a real browser plus a PDF reader, in the area every
 * joinee is watching. It is a <webview> rather than an iframe because Google
 * and most of the rest of the web refuse to be framed — an iframe-based
 * workspace would show a blank panel to 45 people.
 *
 * Tabs are real tabs. Each is its own webview with its own history, they open
 * and close like a browser's, and the captured region is the frame beneath
 * them — so switching tabs changes what the class sees without the host
 * sharing anything again.
 */
export const Workspace = forwardRef<WorkspaceHandle, Props>(function Workspace(
  { engines, onStatus, frameRef, overlay, onTabAudio },
  ref,
) {
  const engine = engines[0]
  const home = homeOf(engine)

  const frameElRef = useRef<HTMLDivElement | null>(null)
  const viewsRef = useRef(new Map<string, WebviewTag>())

  const [tabs, setTabs] = useState<WsTab[]>(() => [makeTab(home)])
  const [activeId, setActiveId] = useState<string>('')
  /**
   * How many tabs are open, counted here rather than read off `tabs`.
   *
   * `tabs.length` in an event handler is the value from the render that
   * installed it, so several opens inside one tick all see the same number and
   * every one of them passes the ceiling. This is decremented and incremented
   * as it happens, and resynced from state below in case the two ever drift.
   */
  const countRef = useRef(1)
  const [address, setAddress] = useState('')
  /** True while the host is typing, so their text is not overwritten mid-word. */
  const [editing, setEditing] = useState(false)

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0] ?? null
  const activeIdRef = useRef<string>('')
  activeIdRef.current = active?.id ?? ''

  const viewOf = useCallback((id: string | undefined) => (id ? viewsRef.current.get(id) : undefined), [])
  const activeView = () => viewOf(active?.id)

  /* ---------------- sizing ---------------- */

  /**
   * Size every <webview> in pixels from the frame's own box.
   *
   * It is a native view host, not a normal element: a percentage height only
   * resolves against a parent with a *definite* height, and `.ws-frame` is a
   * `flex: 1` item, which is not that. When it cannot resolve, the webview
   * silently falls back to its built-in 150px and the frame's white background
   * shows through underneath — the page appears as a strip at the top. Setting
   * real pixels sidesteps CSS height resolution altogether.
   *
   * Background tabs are sized too, or a tab would arrive at the wrong shape
   * the moment it is brought forward.
   */
  const sizeAll = useCallback(() => {
    const frame = frameElRef.current
    if (!frame) return
    const { width, height } = frame.getBoundingClientRect()
    for (const view of viewsRef.current.values()) {
      const el = view as unknown as HTMLElement
      el.style.width = `${Math.round(width)}px`
      el.style.height = `${Math.round(height)}px`
    }
  }, [])

  // The frame node is needed both by the caller (it marks the captured region)
  // and here, to measure against.
  const setFrame = useCallback(
    (el: HTMLDivElement | null) => {
      frameElRef.current = el
      if (typeof frameRef === 'function') frameRef(el)
      else if (frameRef) (frameRef as React.MutableRefObject<HTMLDivElement | null>).current = el
      if (el) sizeAll()
    },
    [frameRef, sizeAll],
  )

  useEffect(() => {
    const frame = frameElRef.current
    if (!frame) return
    sizeAll()
    const observer = new ResizeObserver(sizeAll)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [sizeAll])

  /* ---------------- the tabs themselves ---------------- */

  /** Tab id -> its guest's WebContents id, so a closing tab can be reported. */
  const guestIdsRef = useRef(new Map<string, number>())
  const onTabAudioRef = useRef(onTabAudio)
  onTabAudioRef.current = onTabAudio

  const register = useCallback(
    (id: string, el: WebviewTag | null) => {
      if (el) {
        viewsRef.current.set(id, el)
        // A tab that appears after the frame has settled still needs its size.
        sizeAll()
      } else {
        viewsRef.current.delete(id)
        const guestId = guestIdsRef.current.get(id)
        guestIdsRef.current.delete(id)
        if (guestId !== undefined) onTabAudioRef.current?.(guestId, false)
      }
    },
    [sizeAll],
  )

  const onState = useCallback((id: string, patch: Partial<WsTab>) => {
    setTabs((list) =>
      list.map((t) => {
        if (t.id !== id) return t
        // A photo or video keeps its file's name: the page would rename it to
        // its pixel size, or to nothing.
        if (t.kind === 'media') {
          const { title: _ignored, url: _url, ...rest } = patch
          return { ...t, ...rest }
        }
        return { ...t, ...patch }
      }),
    )
  }, [])

  const onReady = useCallback(
    (id: string) => {
      // Every page load, every tab: the capture is per tab and survives the
      // navigation, so repeats are no-ops — but the first one is only possible
      // once the guest has attached, which is what dom-ready means.
      const view = viewOf(id)
      try {
        const guestId = view?.getWebContentsId()
        if (guestId !== undefined) {
          guestIdsRef.current.set(id, guestId)
          onTabAudioRef.current?.(guestId, true)
        }
      } catch {
        /* not attached yet */
      }
    },
    [viewOf],
  )

  // The address bar follows the tab, unless the host is mid-sentence in it.
  useEffect(() => {
    if (!editing) setAddress(active?.url ?? '')
  }, [active?.url, active?.id, editing])

  // Whatever the bursts did, the count is the list.
  useEffect(() => {
    countRef.current = tabs.length
  }, [tabs.length])

  useImperativeHandle(ref, () => ({
    navigate: (url: string) => {
      const view = viewOf(activeIdRef.current)
      if (view) view.loadURL(url)
      else openTab(url)
    },
  }))

  function openTab(url: string, kind: WsTab['kind'] = 'web', title?: string) {
    if (countRef.current >= MAX_TABS) {
      onStatus?.(`That is ${MAX_TABS} tabs — close one first.`)
      return
    }
    countRef.current += 1
    const next = makeTab(url, kind, title)
    setTabs((list) => [...list, next])
    setActiveId(next.id)
  }

  function activate(id: string) {
    setActiveId(id)
    setEditing(false)
  }

  function closeTab(id: string) {
    countRef.current = Math.max(0, countRef.current - 1)
    setTabs((list) => {
      const index = list.findIndex((t) => t.id === id)
      if (index < 0) return list
      const rest = list.filter((t) => t.id !== id)
      if (id === activeIdRef.current) {
        // Whatever is under the finger: the tab to the right, or the last one.
        const next = rest[index] ?? rest[rest.length - 1]
        setActiveId(next?.id ?? '')
      }
      return rest
    })
  }

  function go() {
    const url = toNavigable(address, engine)
    if (!url) return
    setEditing(false)
    const view = activeView()
    if (view) view.loadURL(url)
    else openTab(url)
  }

  async function openPdf() {
    const file: OpenedPdf | null = await window.bell.openPdf()
    if (!file) return
    openTab(file.url, 'pdf')
  }

  /**
   * Photos and videos, a tab each, named after the file.
   *
   * The title is set from the name rather than left to the page, because
   * Chromium titles an image tab with its pixel size and a video with nothing.
   */
  async function openMedia() {
    const files = (await window.bell.openMedia?.()) ?? []
    for (const file of files) openTab(file.url, 'media', file.name)
  }

  return (
    <>
      {/*
        The tab strip, on its own row.

        A row of tabs and an address bar fighting over one line is how both end
        up too small to use. This row is the host's alone — it sits outside
        `.ws-frame`, so nothing on it is ever in the picture the class receives.
      */}
      <div className="ws-tabstrip">
        {tabs.map((t) => (
          <div key={t.id} className={`wstab${t.id === active?.id ? ' on' : ''}`}>
            <button
              className="wstab-main"
              onClick={() => activate(t.id)}
              title={t.url}
              aria-current={t.id === active?.id}
            >
              {t.kind === 'pdf' ? (
                <PdfIcon className="ico" />
              ) : t.kind === 'media' ? (
                <ImageIcon className="ico" />
              ) : (
                <SearchIcon className="ico" />
              )}
              <span className="wstab-title">{t.title}</span>
            </button>
            <button
              className="wstab-x"
              onClick={() => closeTab(t.id)}
              aria-label={`Close ${t.title}`}
              title="Close tab"
            >
              ×
            </button>
          </div>
        ))}

        <button
          className="wstab-new"
          onClick={() => openTab(home)}
          disabled={tabs.length >= MAX_TABS}
          aria-label="New tab"
          title={tabs.length >= MAX_TABS ? `${MAX_TABS} tabs is the limit` : 'New tab'}
        >
          +
        </button>
      </div>

      <div className="ws-tabs">
        <button className="tab" onClick={openPdf} title="Open a PDF in a new tab">
          <PdfIcon className="ico" />
          PDF
        </button>
        <button
          className="tab"
          onClick={openMedia}
          title="Show photos or videos from your folders — a tab each. A video's sound reaches the class."
        >
          <ImageIcon className="ico" />
          Photo / video
        </button>

        <span className="divider" />

        <div className="nav">
          <button
            className="navbtn"
            disabled={!active?.canBack}
            onClick={() => activeView()?.goBack()}
            aria-label="Back"
          >
            <BackIcon className="ico" />
          </button>
          <button
            className="navbtn"
            disabled={!active?.canForward}
            onClick={() => activeView()?.goForward()}
            aria-label="Forward"
          >
            <ForwardIcon className="ico" />
          </button>
          <button
            className={`navbtn${active?.loading ? ' spin' : ''}`}
            disabled={!active}
            onClick={() => activeView()?.reload()}
            aria-label="Reload"
          >
            <ReloadIcon className="ico" />
          </button>
        </div>

        <input
          className="omnibox"
          value={address}
          onChange={(e) => {
            setEditing(true)
            setAddress(e.target.value)
          }}
          onKeyDown={(e) => e.key === 'Enter' && go()}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setEditing(false)}
          placeholder={engine ? `Search ${engine.label} or type a link` : 'Search or type a link'}
          spellCheck={false}
          aria-label="Search or address"
        />
      </div>

      <div className="ws-frame" ref={setFrame}>
        {tabs.map((t) => (
          <WorkspaceTab
            key={t.id}
            tab={t}
            active={t.id === active?.id}
            register={register}
            onState={onState}
            onReady={onReady}
            onStatus={onStatus}
          />
        ))}

        {tabs.length === 0 && (
          <div className="ws-empty">
            <div className="box">
              <strong>Every tab is closed</strong>
              <span>Open one and the class sees it — nothing has to be shared again.</span>
              <button className="btn accent" onClick={() => openTab(home)}>
                New tab
              </button>
              <button className="link" onClick={openPdf}>
                Open a PDF
              </button>
              <button className="link" onClick={openMedia}>
                Show a photo or video
              </button>
            </div>
          </div>
        )}
        {overlay}
      </div>
    </>
  )
})
