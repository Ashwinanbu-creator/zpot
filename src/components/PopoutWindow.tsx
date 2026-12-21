import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * A second window, rendered from this React tree.
 *
 * The register is the one part of Zpot a host wants somewhere else: on the
 * second monitor, beside the workspace, big enough to see forty faces at once.
 * A panel pinned to the side of one window cannot do that, so this opens a real
 * window and portals the children into it — the same components, the same
 * state, the same handlers, drawn somewhere the host can drag and resize.
 *
 * ## Why the stylesheets are copied
 *
 * A portal moves DOM nodes, not CSS. The new window starts with an empty
 * document, so every rule the register depends on has to be carried across.
 * Both shapes are handled because the two builds differ: Vite serves CSS as
 * <style> in development and links a file in production.
 *
 * ## Closing
 *
 * Three ways out, and all of them end in the same place: the host closes the
 * window, the host presses the button that opened it, or the class ends and
 * this component unmounts. The last one matters most — an orphaned window
 * showing a register that is no longer updating would be worse than no window.
 */
function copyStyles(from: Document, to: Document) {
  for (const node of Array.from(from.querySelectorAll('style, link[rel="stylesheet"]'))) {
    to.head.appendChild(node.cloneNode(true))
  }
  // The app's own background, so the window is not a white flash before the
  // stylesheet lands.
  to.body.style.margin = '0'
  to.body.style.background = '#0f1218'
  to.body.style.color = '#e6e9ef'
}

type Props = {
  title: string
  /** Called when the window goes away for any reason. */
  onClose: () => void
  children: React.ReactNode
}

export function PopoutWindow({ title, onClose, children }: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    const popout = window.open('', 'bell-people', 'width=560,height=760')
    if (!popout) {
      // Blocked. Saying so is the caller's job; here we just fold.
      onClose()
      return
    }

    popout.document.title = title
    copyStyles(document, popout.document)

    const root = popout.document.createElement('div')
    root.className = 'popout-root'
    popout.document.body.appendChild(root)
    setHost(root)

    const closed = () => onClose()
    popout.addEventListener('beforeunload', closed)
    // A window left behind after its opener is gone shows a register that has
    // stopped updating, which looks like a bug and is one.
    const closeWithOpener = () => popout.close()
    window.addEventListener('beforeunload', closeWithOpener)

    return () => {
      popout.removeEventListener('beforeunload', closed)
      window.removeEventListener('beforeunload', closeWithOpener)
      popout.close()
    }
    // Opened once, for the life of this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return host ? createPortal(children, host) : null
}
