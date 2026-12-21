import { useCallback, useEffect, useRef, useState } from 'react'

import { BackIcon, ForwardIcon, ImageIcon, PdfIcon, ReloadIcon, SearchIcon } from './Icons'
import type { SearchEngine } from '../types'

/**
 * The host's workspace, in a browser.
 *
 * Deliberately the same chrome as the desktop Workspace — the same tab strip,
 * the same address field, the same stage beneath them — because a host who has
 * used one should not have to learn the other. What sits *in* the stage is
 * where the two part company, and the reason is not a missing feature:
 *
 * Google provides an iframe-friendly mode through `igu=1`, so Google search
 * can live in the web workspace. Most of the rest of the web sends
 * X-Frame-Options and cannot be placed inside another website at all — the
 * browser obeys those sites, not us. The desktop build escapes this because
 * Electron's <webview> is a separate browser process rather than a frame on
 * our page; a website has no equivalent and never will.
 *
 * So the tabs in this strip hold the two things that can live here:
 *
 * - **Google**, through its iframe-friendly mode. A tab each, as many as the
 *   host wants, each keeping its own search.
 * - **PDFs**, which are real here. The file never leaves the machine — it
 *   becomes a blob URL and the browser's own viewer renders it — and because it
 *   is drawn inside `ws-frame`, the element the capture is pinned to, the class
 *   sees it without the host sharing anything by hand.
 *
 * Anything else typed into the address bar opens in a real browser tab and is
 * shared from there, because that is the only thing a page is allowed to do.
 */

const URL_LIKE = /^(https?:\/\/|localhost[:/]|[\w-]+\.[a-z]{2,}(\/|$|:\d))/i

/** See Workspace: each tab is a live iframe, and a class is being encoded beside them. */
const MAX_TABS = 15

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
  if (URL_LIKE.test(value)) return value.startsWith('http') ? value : `https://${value}`
  if (!engine) return null
  return engine.url.replace('{q}', encodeURIComponent(value))
}

/**
 * Google, in a form that can live inside this page.
 *
 * `igu=1` is Google's own iframe-friendly mode, and it is the only reason a
 * search box can be here at all.
 *
 * `newwindow=1` is the more important half. Search works inside the frame, but
 * *opening a result* did not: almost every site on the web sends
 * X-Frame-Options, so clicking a result navigated the frame to youtube.com or
 * zoho.com and the class watched "refused to connect". This tells Google to
 * open results in a new browser tab instead — the frame stays on the results,
 * the site opens somewhere it is allowed to open, and the host shares that tab.
 */
function googleEmbed(target: string) {
  try {
    const url = new URL(target)
    if (!/(^|\.)google\.com$/i.test(url.hostname)) return null
    url.searchParams.set('igu', '1')
    url.searchParams.set('newwindow', '1')
    return url.href
  } catch {
    return null
  }
}

/**
 * A readable name for a tab.
 *
 * Unlike the desktop build there is no page title to be had — the frame is
 * another origin and reading into it is exactly what the browser prevents — so
 * the URL is all there is. A search is labelled by what was searched for.
 */
function titleFor(url: string, fallback: string) {
  try {
    const u = new URL(url)
    const query = u.searchParams.get('q')
    if (query) return query
    return u.hostname.replace(/^www\./, '') || fallback
  } catch {
    return fallback
  }
}

export type OpenPdf = { name: string; url: string }

type WsTab = {
  id: string
  /** 'media' is a photo or a video from the host's folders, drawn in this page. */
  kind: 'web' | 'pdf' | 'media'
  /** For 'media': which element shows it. */
  media?: 'image' | 'video'
  /** What the host typed, or the file's name. Shown in the address bar. */
  url: string
  /** What the iframe is actually pointed at: google's embed mode, or a blob. */
  src: string
  title: string
  /** Bumped to force a remount, which is the only reload a cross-origin frame allows. */
  nonce: number
}

let tabSeq = 0

function makeTab(tab: Omit<WsTab, 'id' | 'nonce'>): WsTab {
  tabSeq += 1
  return { ...tab, id: `bws-${tabSeq}`, nonce: 0 }
}

type Props = {
  engines: SearchEngine[]
  /** The captured rectangle. Everything inside it is what the class sees. */
  frameRef?: (el: HTMLDivElement | null) => void
  /** Floating tiles drawn over the stage. Inside the frame, so they are shared. */
  overlay?: React.ReactNode
  /** Something is on the stage: the caller switches to capturing this element. */
  onPdfOpen: (pdf: OpenPdf | null) => void
  /** Host asked to put an unframeable website up: the caller starts a tab share. */
  onShareTab: () => void
  /**
   * Share this workspace and nothing else.
   *
   * The browser's own picker offers a tab, a window or a whole display — never
   * "this region of this page". Element Capture can do it, so Zpot offers it
   * itself: the class sees the workspace, and the chat column and the register
   * beside it are outside the capture by construction rather than by the host
   * remembering what is on screen.
   */
  onShareWorkspace?: () => void
  /**
   * A video in a photo-and-video tab has appeared or gone. The caller routes
   * its sound to the class — see src/lib/workspaceAudio.ts. Drawn in this page
   * rather than in a frame precisely so that it can be: a frame's sound cannot
   * be separated from the rest of the tab, which includes every participant.
   */
  onMediaElement?: (element: HTMLMediaElement, present: boolean) => void
  /** Something worth telling the host, such as a photo this browser cannot show. */
  onStatus?: (text: string) => void
  sharing: boolean
  busy: boolean
}

export function BrowserWorkspace({
  engines,
  frameRef,
  overlay,
  onPdfOpen,
  onShareTab,
  onShareWorkspace,
  onMediaElement,
  onStatus,
  sharing,
  busy,
}: Props) {
  const engine = engines[0]
  const home = homeOf(engine)

  const [tabs, setTabs] = useState<WsTab[]>([])
  const [activeId, setActiveId] = useState('')
  /** See Workspace: `tabs.length` in a handler is one render behind a burst. */
  const countRef = useRef(0)
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0] ?? null

  /**
   * Whether the workspace frame is what we last asked to capture.
   *
   * Switching between tabs must not re-share: the capture is pinned to
   * `.ws-frame` and the tabs live inside it, so the class follows along by
   * itself. Coming back from an externally shared tab must re-share, because
   * by then the capture is pointed somewhere else entirely.
   */
  const capturedRef = useRef(false)
  const sharingRef = useRef(sharing)
  sharingRef.current = sharing

  // A blob URL is a live handle into this document; letting them accumulate
  // over a two-hour class pins every PDF the host opened in memory.
  const blobsRef = useRef(new Map<string, string>())
  useEffect(
    () => () => {
      for (const url of blobsRef.current.values()) URL.revokeObjectURL(url)
      blobsRef.current.clear()
    },
    [],
  )

  // The address bar follows the tab, unless the host is mid-sentence in it.
  useEffect(() => {
    if (!editing) setAddress(active?.url ?? '')
  }, [active?.url, active?.id, editing])

  // Whatever the bursts did, the count is the list.
  useEffect(() => {
    countRef.current = tabs.length
  }, [tabs.length])

  const ensureCapture = useCallback(
    (payload: OpenPdf) => {
      if (capturedRef.current && sharingRef.current) return
      capturedRef.current = true
      onPdfOpen(payload)
    },
    [onPdfOpen],
  )

  const choosePdf = useCallback(() => fileRef.current?.click(), [])
  const mediaRef = useRef<HTMLInputElement | null>(null)
  const chooseMedia = useCallback(() => mediaRef.current?.click(), [])
  const onMediaElementRef = useRef(onMediaElement)
  onMediaElementRef.current = onMediaElement

  function addTab(tab: Omit<WsTab, 'id' | 'nonce'>) {
    if (countRef.current >= MAX_TABS) return null
    countRef.current += 1
    const next = makeTab(tab)
    setTabs((list) => [...list, next])
    setActiveId(next.id)
    return next
  }

  function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // Reset first: choosing the same file twice in a row fires no change event
    // otherwise, and the host is left thinking the picker is broken.
    event.target.value = ''
    if (!file) return
    const url = URL.createObjectURL(file)
    const tab = addTab({ kind: 'pdf', url: file.name, src: url, title: file.name })
    if (!tab) {
      URL.revokeObjectURL(url)
      return
    }
    blobsRef.current.set(tab.id, url)
    ensureCapture({ name: file.name, url })
  }

  /**
   * Photos and videos from the host's folders, a tab each.
   *
   * HEIC — what an iPhone takes — is turned away with a reason: Chrome cannot
   * decode it, and a broken-image icon in front of a class explains nothing.
   * The desktop app converts them.
   */
  function onMedia(event: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])]
    event.target.value = ''
    let first: OpenPdf | null = null
    for (const file of files) {
      if (/\.(heic|heif)$/i.test(file.name) || /heic|heif/i.test(file.type)) {
        onStatus?.(`${file.name} is an iPhone HEIC photo, which this browser cannot show. Open it in the Zpot desktop app, or export it as JPEG.`)
        continue
      }
      const media = file.type.startsWith('video/') ? 'video' : 'image'
      const url = URL.createObjectURL(file)
      const tab = addTab({ kind: 'media', media, url: file.name, src: url, title: file.name })
      if (!tab) {
        URL.revokeObjectURL(url)
        onStatus?.(`That is ${MAX_TABS} tabs — close one to open more.`)
        break
      }
      blobsRef.current.set(tab.id, url)
      first ??= { name: file.name, url }
    }
    // As with a PDF: opening one means "show the class this".
    if (first) ensureCapture(first)
  }

  /**
   * Put a URL on the stage.
   *
   * `inPlace` is what the address bar does — the host typed into *this* tab and
   * expects it to move, not to sprout a sibling. The tab strip's `+` passes
   * false, and so does anything arriving with no tab to move.
   */
  function openSite(target: string, inPlace: boolean) {
    const embedded = googleEmbed(target)
    if (!embedded) {
      // Not embeddable. Hand it to a real browser tab and share that instead.
      capturedRef.current = false
      // noopener: the opened page must not get a handle back to the class.
      window.open(target, '_blank', 'noopener,noreferrer')
      onShareTab()
      return
    }
    const title = titleFor(target, engine?.label ?? 'Google')
    if (inPlace && active && active.kind === 'web') {
      setTabs((list) =>
        list.map((t) =>
          t.id === active.id ? { ...t, url: target, src: embedded, title } : t,
        ),
      )
    } else if (!addTab({ kind: 'web', url: target, src: embedded, title })) {
      return
    }
    ensureCapture({ name: title, url: embedded })
  }

  function go() {
    const target = toNavigable(address, engine)
    setEditing(false)
    if (target) openSite(target, true)
  }

  function activate(id: string) {
    setActiveId(id)
    setEditing(false)
    const tab = tabs.find((t) => t.id === id)
    if (tab) ensureCapture({ name: tab.title, url: tab.src })
  }

  function closeTab(id: string) {
    countRef.current = Math.max(0, countRef.current - 1)
    const blob = blobsRef.current.get(id)
    if (blob) {
      URL.revokeObjectURL(blob)
      blobsRef.current.delete(id)
    }
    setTabs((list) => {
      const index = list.findIndex((t) => t.id === id)
      if (index < 0) return list
      const rest = list.filter((t) => t.id !== id)
      if (id === (active?.id ?? '')) {
        // Whatever is under the finger: the tab to the right, or the last one.
        const next = rest[index] ?? rest[rest.length - 1]
        setActiveId(next?.id ?? '')
      }
      return rest
    })
  }

  function reload() {
    if (!active) return
    setTabs((list) =>
      list.map((t) => (t.id === active.id ? { ...t, nonce: t.nonce + 1 } : t)),
    )
  }

  return (
    <>
      {/*
        The tab strip, on its own row — see Workspace for why it is not sharing
        a line with the address bar. It sits outside `.ws-frame`, so nothing on
        it is ever in the picture the class receives.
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
          onClick={() => openSite(home, false)}
          disabled={busy || tabs.length >= MAX_TABS}
          aria-label="New tab"
          title={tabs.length >= MAX_TABS ? `${MAX_TABS} tabs is the limit` : 'New tab'}
        >
          +
        </button>
      </div>

      <div className="ws-tabs">
        <button
          className="tab"
          disabled={busy}
          onClick={choosePdf}
          title="Open a PDF in a new tab"
        >
          <PdfIcon className="ico" />
          PDF
        </button>
        <button
          className="tab"
          disabled={busy}
          onClick={chooseMedia}
          title="Show photos or videos from your folders — a tab each. A video's sound reaches the class."
        >
          <ImageIcon className="ico" />
          Photo / video
        </button>

        <span className="divider" />

        {/* Back and forward cannot work here and are disabled rather than
            hidden, so the row does not reflow between the two builds: the page
            inside is another origin, and reading its history is precisely what
            the browser forbids. Reload can be done, by remounting the frame. */}
        <div className="nav">
          <button className="navbtn" disabled aria-label="Back" title="Use the page's own controls">
            <BackIcon className="ico" />
          </button>
          <button className="navbtn" disabled aria-label="Forward" title="Use the page's own controls">
            <ForwardIcon className="ico" />
          </button>
          <button className="navbtn" disabled={!active} onClick={reload} aria-label="Reload">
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

      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={onFile}
      />
      <input
        ref={mediaRef}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={onMedia}
      />

      <div className="ws-frame" ref={frameRef}>
        {tabs.map((t) => t.kind === 'media' ? (
          <MediaTab
            key={`${t.id}:${t.nonce}`}
            tab={t}
            active={t.id === active?.id}
            onElement={(el, present) => onMediaElementRef.current?.(el, present)}
          />
        ) : (
          // `title` is what a screen reader announces for the frame, not a
          // visible heading. The key carries the nonce so that bumping it
          // remounts the frame, which is this build's only reload.
          <iframe
            key={`${t.id}:${t.nonce}`}
            className={t.kind === 'pdf' ? 'ws-pdf' : 'ws-web'}
            src={t.src}
            title={t.title}
            referrerPolicy={t.kind === 'pdf' ? undefined : 'no-referrer'}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              border: 0,
              background: '#fff',
              // Stacked, not swapped: a hidden tab keeps its document, its
              // scroll position and its search. display:none would throw all
              // three away in some browsers and reload on the way back.
              visibility: t.id === active?.id ? 'visible' : 'hidden',
              pointerEvents: t.id === active?.id ? 'auto' : 'none',
              zIndex: t.id === active?.id ? 1 : 0,
            }}
          />
        ))}

        {tabs.length === 0 && (
          <div className="ws-empty">
            <div className="box">
              {sharing ? (
                <>
                  <strong>Your tab is on screen</strong>
                  <span>
                    The class is watching the tab you picked. Switch to it and teach; come
                    back here for chat and the register.
                  </span>
                </>
              ) : (
                <>
                  <strong>Put something on screen</strong>
                  <span>
                    Open as many Google tabs as you need, or a PDF. YouTube and most
                    other sites refuse to sit inside another page — those open in a
                    real browser tab you can share instead.
                  </span>
                </>
              )}
              <button className="btn accent" disabled={busy} onClick={() => openSite(home, false)}>
                New {engine?.label ?? 'Google'} tab
              </button>
              <button className="btn" disabled={busy} onClick={choosePdf}>
                Open a PDF
              </button>
              <button className="btn" disabled={busy} onClick={chooseMedia}>
                Show a photo or video
              </button>
              {onShareWorkspace && (
                <button className="link" disabled={busy} onClick={onShareWorkspace}>
                  Share just this workspace
                </button>
              )}
            </div>
          </div>
        )}
        {overlay}
      </div>
    </>
  )
}

/**
 * A photo or a video, drawn in this page and fitted to the stage.
 *
 * Stacked like the frames beside it — hidden, not unmounted, when another tab
 * is in front — so a paused video keeps its place. A video that is hidden is
 * paused, though: the class can no longer see it, and sound from a picture
 * nobody is looking at is just noise.
 */
function MediaTab({
  tab,
  active,
  onElement,
}: {
  tab: WsTab
  active: boolean
  onElement: (element: HTMLMediaElement, present: boolean) => void
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const onElementRef = useRef(onElement)
  onElementRef.current = onElement

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    onElementRef.current(el, true)
    return () => onElementRef.current(el, false)
  }, [])

  useEffect(() => {
    if (!active) videoRef.current?.pause()
  }, [active])

  return (
    <div
      className="ws-media"
      style={{
        visibility: active ? 'visible' : 'hidden',
        pointerEvents: active ? 'auto' : 'none',
        zIndex: active ? 1 : 0,
      }}
    >
      {tab.media === 'video' ? (
        <video ref={videoRef} src={tab.src} controls playsInline title={tab.title} />
      ) : (
        <img src={tab.src} alt={tab.title} />
      )}
    </div>
  )
}
