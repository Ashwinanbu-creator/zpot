import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { CloseIcon, SendIcon } from '../components/Icons'
import { Mascot } from '../components/Mascot'
import { ask, greeting, PREFILL, STARTERS, type AssistantReply } from '../lib/assistant'
import './assistant.css'

type Msg = { id: number; role: 'user' | 'bot'; text: string; reply?: AssistantReply; pending?: boolean; undone?: boolean }

/** Zpot Assistant: a floating button on every dashboard page, a chat drawer when opened. */
export function Assistant({ name }: { name: string }) {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)
  // The mascot says something useful once, a moment after the dashboard opens.
  const [nudge, setNudge] = useState('')
  useEffect(() => {
    if (sessionStorage.getItem('bell3.nudged')) return
    const id = window.setTimeout(() => {
      sessionStorage.setItem('bell3.nudged', '1')
      setNudge(greeting(name))
      window.setTimeout(() => setNudge(''), 12_000)
    }, 1800)
    return () => window.clearTimeout(id)
  }, [name])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' })
  }, [msgs])
  useEffect(() => {
    if (open) window.setTimeout(() => inputRef.current?.focus(), 60)
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((v) => !v)
      } else if (e.key === 'Escape' && open) setOpen(false)
    }
    // Clicking anywhere on the dashboard behind the panel closes it.
    const onDown = (e: PointerEvent) => {
      if (!open) return
      const t = e.target as Element | null
      if (t?.closest('.as-panel, .as-dock')) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [open])

  const send = async (raw: string) => {
    const q = raw.trim()
    if (!q || busy) return
    if (PREFILL[q]) {
      setText(PREFILL[q])
      inputRef.current?.focus()
      return
    }
    setText('')
    setBusy(true)
    const userMsg: Msg = { id: ++seq.current, role: 'user', text: q }
    const botId = ++seq.current
    setMsgs((m) => [...m, userMsg, { id: botId, role: 'bot', text: '', pending: true }])
    let reply: AssistantReply
    try {
      ;[reply] = await Promise.all([ask(q, name), new Promise((r) => setTimeout(r, 350))])
    } catch (e) {
      reply = { text: `Sorry, something went wrong: ${(e as Error).message}` }
    }
    setMsgs((m) => m.map((x) => (x.id === botId ? { ...x, text: reply.text, reply, pending: false } : x)))
    setBusy(false)
  }

  return (
    <>
      {!open && (
        <div className="as-dock">
          {nudge && (
            <div className="as-bubble" role="status">
              <button className="as-bubble-text" onClick={() => setOpen(true)}>
                {nudge}
              </button>
              <button className="as-bubble-x" onClick={() => setNudge('')} aria-label="Dismiss">
                <CloseIcon className="ico" />
              </button>
            </div>
          )}
          <button className="as-mascot-btn" onClick={() => setOpen(true)} title="Zpot Assistant (⌘K)" aria-label="Open Zpot Assistant">
            <Mascot />
          </button>
        </div>
      )}
      {open && (
        <aside className="as-panel" role="dialog" aria-label="Zpot Assistant">
          <header className="as-head">
            <span className="as-avatar">
              <Mascot />
            </span>
            <div>
              <strong>Zpot Assistant</strong>
              <small>Private · runs on this computer</small>
            </div>
            <button className="as-x" onClick={() => setOpen(false)} aria-label="Close assistant">
              <CloseIcon className="ico" />
            </button>
          </header>

          <div className="as-log" ref={logRef}>
            {msgs.length === 0 && (
              <div className="as-welcome">
                <span className="as-hero">
                  <Mascot />
                </span>
                <strong>Hi {name}, how can I help?</strong>
                <p>I can schedule meetings and classes, add tasks, plan your day, and summarise your recorded meetings and classes.</p>
              </div>
            )}
            {msgs.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="as-msg me">
                  {m.text}
                </div>
              ) : (
                <div key={m.id} className="as-msg bot">
                  {m.pending ? (
                    <span className="as-typing">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    <>
                      <Markdown text={m.text} />
                      {m.reply?.undo && (
                        <button
                          className="as-undo"
                          disabled={m.undone}
                          onClick={() => {
                            m.reply!.undo!()
                            setMsgs((list) => list.map((x) => (x.id === m.id ? { ...x, undone: true } : x)))
                          }}
                        >
                          {m.undone ? 'Undone' : m.reply.undoLabel ?? 'Undo'}
                        </button>
                      )}
                      {!!m.reply?.chips?.length && (
                        <div className="as-chips inline">
                          {m.reply.chips.map((c) => (
                            <button key={c} onClick={() => void send(c)}>
                              {c}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ),
            )}
          </div>

          {msgs.length === 0 && (
            <div className="as-chips">
              {STARTERS.map((c) => (
                <button key={c} onClick={() => void send(c)}>
                  {c}
                </button>
              ))}
            </div>
          )}

          <form
            className="as-compose"
            onSubmit={(e) => {
              e.preventDefault()
              void send(text)
            }}
          >
            <input
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Ask or tell Zpot to do something…"
              maxLength={500}
            />
            <button type="submit" disabled={!text.trim() || busy} aria-label="Send">
              <SendIcon className="ico" />
            </button>
          </form>
        </aside>
      )}
    </>
  )
}

/** Tiny safe markdown: headings, bold, bullets and checkboxes. React escapes the rest. */
function Markdown({ text }: { text: string }) {
  const out: ReactNode[] = []
  let list: ReactNode[] = []
  const flush = () => {
    if (list.length) out.push(<ul key={`u${out.length}`}>{list}</ul>)
    list = []
  }
  const inline = (s: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>,
    )
  text.split('\n').forEach((line, i) => {
    let m: RegExpMatchArray | null
    if ((m = line.match(/^#{1,4}\s+(.*)$/))) {
      flush()
      out.push(<h4 key={i}>{inline(m[1])}</h4>)
    } else if ((m = line.match(/^\s*-\s+\[( |x)\]\s+(.*)$/i))) {
      list.push(
        <li key={i} className="chk">
          <span className={m[1] === ' ' ? 'box' : 'box on'} />
          {inline(m[2])}
        </li>,
      )
    } else if ((m = line.match(/^\s*-\s+(.*)$/))) {
      list.push(<li key={i}>{inline(m[1])}</li>)
    } else if (line.trim()) {
      flush()
      out.push(<p key={i}>{inline(line)}</p>)
    } else flush()
  })
  flush()
  return <div className="as-md">{out}</div>
}
