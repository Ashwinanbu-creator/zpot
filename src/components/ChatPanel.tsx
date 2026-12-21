import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { EmojiIcon, FileIcon, ImageIcon,  
  ReactionIcon, SendIcon, TrashIcon } from './Icons'
import { EmojiPicker } from './EmojiPicker'
import type { ChatMessage, Role } from '../types'

type Props = {
  messages: ChatMessage[]
  localIdentity: string
  /**
   * Taken from the room, not from `people`.
   *
   * The roster is rebuilt on a 250ms throttle and is empty until the first
   * rebuild, so deriving host-ness from it would hide the host's own delete
   * button for the first quarter of a second of every class.
   */
  localRole: Role
  /**
   * The host, or an admin they appointed.
   *
   * Carries the delete button on other people's messages. Named for what it
   * grants rather than for who holds it, because the two callers that pass it
   * work out "who" differently.
   */
  canModerate?: boolean
  /**
   * Dropped into the composer's icon row, filling the space beside them.
   *
   * Raise hand goes here rather than on a row of its own: that row was mostly
   * empty, and a control a student wants in a hurry is better placed where
   * their eyes already are than one row further down.
   */
  trailing?: ReactNode
  onSend: (text: string) => void
  onSendAttachment: (file: File, onProgress?: (progress: number) => void) => Promise<void>
  /** The floating kind: flies up the panel and evaporates. */
  onReact: (emoji: string) => void
  /** The sticky kind: stays on one message. */
  onMsgReact: (message: ChatMessage, emoji: string) => void
  onDelete: (message: ChatMessage) => void
}

/**
 * One chat row, memoised.
 *
 * Without this, one person tapping a reaction re-renders every row in the list
 * — which at five hundred rows is the actual cost of a reaction storm, not the
 * packet.
 */
const Row = memo(function Row({
  m,
  mine,
  canDelete,
  localIdentity,
  onMsgReact,
  onDelete,
}: {
  m: ChatMessage
  mine: boolean
  canDelete: boolean
  localIdentity: string
  onMsgReact: (message: ChatMessage, emoji: string) => void
  onDelete: (message: ChatMessage) => void
}) {
  const [picking, setPicking] = useState(false)
  const popRef = useRef<HTMLDivElement>(null)
  const gone = Boolean(m.deletedBy)
  const chips = Object.entries(m.reactions ?? {}).filter(([, who]) => who.length > 0)

  function readableSize(bytes: number) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  useEffect(() => {
    if (!picking) return
    const onDown = (e: MouseEvent) => {
      if (!popRef.current?.contains(e.target as Node)) setPicking(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(false)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [picking])

  return (
    <div className={`msg${mine ? ' me' : ''}${m.system ? ' sys' : ''}${gone ? ' gone' : ''}`}>
      {!m.system && (
        <div className="who">
          <b>{mine ? 'You' : m.from}</b>
          {m.role === 'host' && <span className="host-tag"> · Host</span>}
          <span className="when">
            {' '}
            {new Date(m.at).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        </div>
      )}

      {/* The text is dropped from the DOM, not hidden with CSS — "removed"
          should not be recoverable with an inspector. */}
      {gone ? (
        <div className="txt removed">
          {m.deletedBy === 'host'
            ? 'Removed by the host'
            : m.deletedBy === 'admin'
              ? 'Removed by an admin'
              : 'Message removed'}
        </div>
      ) : m.text ? (
        <div className="txt">{m.text}</div>
      ) : null}

      {!gone && m.attachment && (
        m.attachment.kind === 'image' && m.attachment.url ? (
          <a
            className="chat-image"
            href={m.attachment.url}
            download={m.attachment.name}
            title={`Save ${m.attachment.name}`}
          >
            <img src={m.attachment.url} alt={m.attachment.name} />
            <span>{m.attachment.name}</span>
          </a>
        ) : (
          <a
            className={`chat-file${m.attachment.url ? '' : ' pending'}`}
            href={m.attachment.url}
            download={m.attachment.url ? m.attachment.name : undefined}
            aria-disabled={!m.attachment.url}
            onClick={(event) => {
              if (!m.attachment?.url) event.preventDefault()
            }}
          >
            <FileIcon className="ico" />
            <span>
              <b>{m.attachment.name}</b>
              <small>
                {m.attachment.url ? readableSize(m.attachment.size) : 'Receiving file…'}
              </small>
            </span>
          </a>
        )
      )}

      {chips.length > 0 && (
        <div className="msg-reacts">
          {chips.map(([emoji, who]) => (
            <button
              key={emoji}
              className={`react-chip${who.includes(localIdentity) ? ' on' : ''}`}
              onClick={() => onMsgReact(m, emoji)}
              title={who.includes(localIdentity) ? 'Take yours off' : 'Add yours'}
            >
              <span>{emoji}</span>
              <b>{who.length}</b>
            </button>
          ))}
        </div>
      )}

      {/* focus-within as well as hover: hover alone cannot be reached from a
          keyboard, which would make deleting your own message mouse-only. */}
      {!m.system && !gone && (
        <div className="msg-actions" ref={popRef}>
          {picking && (
            <EmojiPicker
              placement="down"
              onClose={() => setPicking(false)}
              onPick={(emoji) => {
                onMsgReact(m, emoji)
                setPicking(false)
              }}
            />
          )}
          <button
            className="msg-act"
            onClick={() => setPicking((v) => !v)}
            aria-expanded={picking}
            aria-label="React to this message"
            title="React to this message"
          >
            <EmojiIcon className="ico xs" />
          </button>
          {canDelete && (
            <button
              className="msg-act danger"
              onClick={() => onDelete(m)}
              aria-label="Remove this message"
              title={mine ? 'Remove your message' : 'Remove this message for everyone'}
            >
              <TrashIcon className="ico xs" />
            </button>
          )}
        </div>
      )}
    </div>
  )
})

export function ChatPanel({
  messages,
  localIdentity,
  localRole,
  canModerate,
  trailing,
  onSend,
  onSendAttachment,
  onReact,
  onMsgReact,
  onDelete,
}: Props) {
  const [draft, setDraft] = useState('')
  /** Which picker is open. Never both — they do opposite things. */
  const [picker, setPicker] = useState<'none' | 'insert' | 'react'>('none')
  const composeRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const photoRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadError, setUploadError] = useState('')

  // Close on any click outside, so a picker never sits open over the chat.
  useEffect(() => {
    if (picker === 'none') return
    const onDown = (e: MouseEvent) => {
      if (!composeRef.current?.contains(e.target as Node)) setPicker('none')
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPicker('none')
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [picker])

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

  async function sendAttachment(file?: File) {
    if (!file || uploading) return
    setPicker('none')
    setUploadError('')
    setUploadProgress(0)
    setUploading(true)
    try {
      await onSendAttachment(file, setUploadProgress)
      pinnedToBottom.current = true
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'The file could not be sent.')
    } finally {
      setUploading(false)
      setUploadProgress(0)
    }
  }

  /**
   * Insert at the caret, not at the end.
   *
   * Appending would drop the emoji after whatever the person has typed even
   * when they are editing the middle of a sentence, which is the one thing an
   * inserting picker must not do. The panel stays open: people pick two or
   * three in a row.
   */
  function insertEmoji(emoji: string) {
    const el = inputRef.current
    const start = el?.selectionStart ?? draft.length
    const end = el?.selectionEnd ?? draft.length
    setDraft(draft.slice(0, start) + emoji + draft.slice(end))
    requestAnimationFrame(() => {
      const caret = start + emoji.length
      el?.focus()
      el?.setSelectionRange(caret, caret)
    })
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
            <Row
              key={`${m.fromIdentity}-${m.id}`}
              m={m}
              mine={mine}
              canDelete={mine || localRole === 'host' || Boolean(canModerate)}
              localIdentity={localIdentity}
              onMsgReact={onMsgReact}
              onDelete={onDelete}
            />
          )
        })}
      </div>

      <div className="compose-wrap" ref={composeRef}>
        {picker !== 'none' && (
          <EmojiPicker
            onClose={() => setPicker('none')}
            onPick={(emoji) => {
              if (picker === 'react') {
                onReact(emoji)
                setPicker('none')
              } else {
                insertEmoji(emoji)
              }
            }}
          />
        )}

        {/*
          The class reaction: one round button, above the message row and off to
          the right, where the blueprint puts it.

          It stays away from the emoji button below the input because the two
          do categorically different things — this one throws an animation at
          everybody in the class, that one puts a character in your own draft —
          and two identical smileys one tap apart is how a teacher sprays 👍
          over ninety screens while trying to type. Hence a different icon, a
          different shape, and a gap between them.
        */}
        <button
          className={`react-round${picker === 'react' ? ' on' : ''}`}
          onClick={() => setPicker((p) => (p === 'react' ? 'none' : 'react'))}
          aria-expanded={picker === 'react'}
          aria-haspopup="dialog"
          aria-label="Send a reaction to the whole class"
          title="Send a reaction to the whole class"
        >
          <ReactionIcon className="ico" />
        </button>

        <div className="compose">
          <div className="compose-message">
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submit()
                }
              }}
              placeholder="Message everyone"
              aria-label="Message everyone"
            />
            <button
              className="send"
              onClick={submit}
              disabled={!draft.trim()}
              aria-label="Send"
              title="Send — or press Enter"
            >
              <SendIcon className="ico" />
            </button>
          </div>

          <div className="compose-tools">
            <button
              className={`react-btn${picker === 'insert' ? ' on' : ''}`}
              onClick={() => setPicker((p) => (p === 'insert' ? 'none' : 'insert'))}
              aria-expanded={picker === 'insert'}
              aria-haspopup="dialog"
              aria-label="Insert an emoji"
              title="Put an emoji in your message"
            >
              <EmojiIcon className="ico" />
            </button>

            <input
              ref={fileRef}
              className="file-input"
              type="file"
              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,.json"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                void sendAttachment(file)
              }}
              tabIndex={-1}
              aria-hidden="true"
            />
            <button
              className="attach-btn"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              aria-label="Send a document"
              title="Send a document"
            >
              <FileIcon className="ico" />
            </button>

            <input
              ref={photoRef}
              className="file-input"
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                void sendAttachment(file)
              }}
              tabIndex={-1}
              aria-hidden="true"
            />
            <button
              className="attach-btn"
              onClick={() => photoRef.current?.click()}
              disabled={uploading}
              aria-label="Send a photo"
              title="Send a photo"
            >
              <ImageIcon className="ico" />
            </button>

            {trailing}
          </div>
        </div>
        {uploading && (
          <div className="upload-state" role="status">
            Sending file… {Math.round(uploadProgress * 100)}%
          </div>
        )}
        {uploadError && <div className="upload-error" role="alert">{uploadError}</div>}
      </div>
    </div>
  )
}
