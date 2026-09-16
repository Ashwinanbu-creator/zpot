import { useEffect, useRef, useState } from 'react'
import { ReactionIcon } from './Icons'
import type { ChatMessage } from '../types'

/** Kept short on purpose — a reaction should be one tap, not a search. */
const REACTIONS = ['👍', '👏', '😄', '❤️', '🔥']

type Props = {
  messages: ChatMessage[]
  localIdentity: string
  onSend: (text: string) => void
  onReact: (emoji: string) => void
}

export function ChatPanel({ messages, localIdentity, onSend, onReact }: Props) {
  const [draft, setDraft] = useState('')
  const [picking, setPicking] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)

  // Close on any click outside, so the picker never sits open over the chat.
  useEffect(() => {
    if (!picking) return
    const onDown = (e: MouseEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPicking(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(false)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [picking])
  const listRef = useRef<HTMLDivElement>(null)
  const pinnedToBottom = useRef(true)

  // Only auto-scroll when the reader is already at the bottom, so reading back
  // through history isn't yanked away every time somebody types.
  useEffect(() => {
    const el = listRef.current
    if (!el || !pinnedToBottom.current) return
    el.scrollTop = el.scrollHeight
  }, [messages])

  function onScroll() {
    const el = listRef.current
    if (!el) return
    pinnedToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  function submit() {
    const text = draft.trim()
    if (!text) return
    onSend(text)
    setDraft('')
    pinnedToBottom.current = true
  }

  return (
    <div className="chat">
      <div className="msgs" ref={listRef} onScroll={onScroll}>
        {messages.length === 0 && (
          <p className="chat-empty">Messages you send go to everyone in the room.</p>
        )}
        {messages.map((m) => {
          const mine = m.fromIdentity === localIdentity && !m.system
          return (
            <div key={m.id} className={`msg${mine ? ' me' : ''}${m.system ? ' sys' : ''}`}>
              {!m.system && (
                <div className="who">
                  <b>{mine ? 'You' : m.from}</b>
                  {m.role === 'host' && <span className="host-tag"> · Host</span>}
                  <span className="when">
                    {' '}
                    {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              )}
              <div className="txt">{m.text}</div>
            </div>
          )
        })}
      </div>

      <div className="compose">
        <div className="compose-tools" ref={pickerRef}>
          {picking && (
            <div className="reaction-picker" role="menu" aria-label="Send a reaction">
              {REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  role="menuitem"
                  className="reaction-choice"
                  onClick={() => {
                    onReact(emoji)
                    setPicking(false)
                  }}
                  aria-label={`React with ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          <button
            className={`react-btn${picking ? ' on' : ''}`}
            onClick={() => setPicking((v) => !v)}
            aria-expanded={picking}
            aria-haspopup="menu"
            aria-label="Send a reaction"
            title="Send a reaction"
          >
            <ReactionIcon className="ico" />
          </button>
        </div>

        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
          }}
          placeholder="Message everyone"
          aria-label="Message everyone"
        />
        <button onClick={submit} disabled={!draft.trim()}>
          Send
        </button>
      </div>
    </div>
  )
}
