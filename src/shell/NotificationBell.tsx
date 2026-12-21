import { useEffect, useRef, useState } from 'react'
import { BellIcon, CalendarIcon, CheckIcon, VideoIcon } from '../components/Icons'
import { clearInbox, markAllRead, markRead, useInbox, type InboxAction, type InboxItem } from '../lib/inbox'

const ICON = { room: VideoIcon, event: CalendarIcon, task: CheckIcon } as const

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function NotificationBell({ onAction }: { onAction: (a: InboxAction) => void }) {
  const items = useInbox()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const unread = items.filter((i) => !i.read).length

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  const act = (i: InboxItem) => {
    markRead(i.id)
    setOpen(false)
    if (i.action) onAction(i.action)
  }

  return (
    <div className="s-notif" ref={ref}>
      <button
        className={`s-theme-toggle s-notif-btn${open ? ' on' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}
        title="Notifications"
        aria-expanded={open}
      >
        <BellIcon className="ico" />
        {unread > 0 && <span className="s-notif-badge">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="s-notif-pop" role="dialog" aria-label="Notifications">
          <div className="s-notif-head">
            <strong>Notifications</strong>
            {items.length > 0 && (
              <span>
                {unread > 0 && (
                  <button className="s-link" onClick={markAllRead}>
                    Mark all read
                  </button>
                )}
                <button className="s-link" onClick={clearInbox}>
                  Clear
                </button>
              </span>
            )}
          </div>
          {items.length === 0 ? (
            <div className="s-notif-empty">
              <BellIcon className="ico" />
              <strong>You're all caught up</strong>
              <span>Schedule reminders, task nudges and rooms going live show up here.</span>
            </div>
          ) : (
            <ul>
              {items.slice(0, 30).map((i) => {
                const Icon = ICON[i.kind]
                return (
                  <li key={i.id}>
                    <button className={`s-notif-item ${i.kind}${i.read ? '' : ' unread'}`} onClick={() => act(i)}>
                      <span className="s-notif-ico">
                        <Icon className="ico" />
                      </span>
                      <span className="s-notif-text">
                        <strong>{i.title}</strong>
                        <small>{i.body}</small>
                        <em>
                          {ago(i.at)}
                          {i.action?.type === 'join' ? ' · Join' : i.action?.type === 'start' ? ' · Start' : ''}
                        </em>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
