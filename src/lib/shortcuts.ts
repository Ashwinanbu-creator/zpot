export function matchesShortcut(event: KeyboardEvent, code: string) {
  const target = event.target instanceof Element ? event.target : null
  return event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey &&
    !event.repeat && !event.isComposing && event.code === code &&
    !target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') &&
    !document.querySelector('[role="dialog"]:not(.s-workspace-window)')
}

export function listenForShortcut(code: string, action: () => void) {
  const listener = (event: KeyboardEvent) => {
    if (!matchesShortcut(event, code)) return
    event.preventDefault()
    action()
  }
  window.addEventListener('keydown', listener)
  return () => window.removeEventListener('keydown', listener)
}
