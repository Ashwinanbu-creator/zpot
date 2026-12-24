import { useEffect, useMemo, useRef, useState } from 'react'
import type { LocalVideoTrack, Track } from 'livekit-client'

import type { BellRoom } from '../../../src/hooks/useBellRoom'
import type { PersonView } from '../../../src/types'
import { MODE_LABEL, prettyCode } from '../../../src/lib/workspaceStore'
import { inviteText } from '../../../src/lib/invite'

import { onBack, shareText } from '../native'
import { Avatar, Sheet, Video, useToast } from '../ui'
import {
  IconChat, IconEnd, IconFlip, IconHand, IconMic, IconMicOff, IconPeople,
  IconSend, IconShare, IconSmile, IconSpeaker, IconVideo, IconVideoOff,
} from '../icons'

const EMOJI = ['👍', '❤️', '😂', '👏', '🎉', '😮', '🙏', '🔥']

function useClock(startedAt: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  const s = Math.max(0, Math.floor((now - startedAt) / 1000))
  const hh = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
}

/** Keep the phone awake while in a call, where the WebView allows it. */
function useWakeLock() {
  useEffect(() => {
    type Lock = { release(): Promise<void> }
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<Lock> } }
    let lock: Lock | null = null
    const take = () => { nav.wakeLock?.request('screen').then((l) => { lock = l }).catch(() => undefined) }
    take()
    const again = () => { if (document.visibilityState === 'visible') take() }
    document.addEventListener('visibilitychange', again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      void lock?.release().catch(() => undefined)
    }
  }, [])
}

export function CallScreen({ room, startedAt }: { room: BellRoom; startedAt: number }) {
  const clock = useClock(startedAt)
  useWakeLock()
  const [toast, showToast] = useToast()
  const [sheet, setSheet] = useState<null | 'chat' | 'people' | 'react' | 'leave'>(null)
  const [front, setFront] = useState(true)
  const [chrome, setChrome] = useState(true)
  const [seenChat, setSeenChat] = useState(0)
  const isHost = room.role === 'host'
  const me = room.localPerson

  // Back opens the leave sheet rather than dropping the call by accident.
  useEffect(() => onBack(() => setSheet((s) => (s ? null : 'leave'))), [])

  const chatCount = room.messages.filter((m) => !m.system && m.fromIdentity !== room.localIdentity).length
  useEffect(() => { if (sheet === 'chat') setSeenChat(chatCount) }, [sheet, chatCount])
  const unread = Math.max(0, chatCount - seenChat)

  const trackOf = (p: PersonView): Track | null =>
    p.isLocal ? room.localCameraTrack : room.cameraTracks[p.identity] ?? null

  // Somebody's shared screen (or a class workspace) takes the stage.
  const shared = useMemo(() => {
    if (room.workspaceTrack) return { track: room.workspaceTrack, by: room.people.find((p) => p.role === 'host')?.name ?? 'Host' }
    const entry = Object.entries(room.screenTracks).find(([id]) => id !== room.localIdentity)
    if (!entry) return null
    return { track: entry[1], by: room.people.find((p) => p.identity === entry[0])?.name ?? 'Someone' }
  }, [room.workspaceTrack, room.screenTracks, room.people, room.localIdentity])

  const others = room.people.filter((p) => !p.isLocal && !p.selfHidden)
  const flip = async () => {
    const cam = room.localCameraTrack as LocalVideoTrack | null
    if (!cam?.restartTrack) return
    try {
      await cam.restartTrack({ facingMode: front ? 'environment' : 'user' })
      setFront(!front)
    } catch {
      showToast('Could not switch camera')
    }
  }
  const invite = async () => {
    const r = await shareText('Invite to Zpot', inviteText(room.code, room.className))
    if (r === 'copied') showToast('Invite copied')
  }

  return (
    <main className={`zm-call ${chrome ? '' : 'bare'}`}>
      <header className="zm-call-top">
        <div className="zm-call-title">
          <strong>{room.className || MODE_LABEL[room.mode]}</strong>
          <span>
            {room.status === 'reconnecting' ? 'Reconnecting…' : clock}
            {' · '}{room.people.length} {room.people.length === 1 ? 'person' : 'people'}
          </span>
        </div>
        {room.code && (
          <button className="zm-code-chip" onClick={() => void invite()} aria-label="Share invite">
            {prettyCode(room.code)} <IconShare size={16} />
          </button>
        )}
      </header>

      <section className="zm-stage" onClick={() => setChrome((c) => !c)}>
        {shared ? (
          <div className="zm-stage-shared">
            <Video track={shared.track} name={shared.by} fit="contain" />
            <span className="zm-shared-by">{shared.by} is presenting</span>
          </div>
        ) : others.length === 0 ? (
          <div className="zm-stage-alone">
            <Video track={room.localCameraTrack} name={me?.name ?? 'You'} mirror={front} />
            <div className="zm-waiting" onClick={(e) => e.stopPropagation()}>
              <strong>You’re the only one here</strong>
              <span>Share the code so people can join.</span>
              <button className="zm-btn primary" onClick={() => void invite()}><IconShare size={18} /> Share invite</button>
            </div>
          </div>
        ) : others.length === 1 ? (
          <div className="zm-stage-one">
            <Video track={trackOf(others[0])} name={others[0].name} label muted={!others[0].micOn} speaking={others[0].speaking} />
          </div>
        ) : (
          <div className={`zm-grid n${Math.min(others.length + 1, 5)}`}>
            {[...(me ? [me] : []), ...others].map((p) => (
              <Video key={p.identity} track={trackOf(p)} name={p.isLocal ? 'You' : p.name} mirror={p.isLocal && front}
                label muted={!p.micOn} speaking={p.speaking} />
            ))}
          </div>
        )}

        {/* Me, small, when someone else has the big picture. */}
        {me && (shared || others.length === 1) && (
          <div className="zm-pip">
            <Video track={room.localCameraTrack} name="You" mirror={front} />
          </div>
        )}

        <div className="zm-floats" aria-hidden="true">
          {room.reactions.map((r) => (
            <span key={r.id} className="zm-float" style={{ left: `${12 + (parseInt(r.id.slice(-4), 36) % 70)}%` }}>
              {r.emoji}<small>{r.from}</small>
            </span>
          ))}
        </div>
      </section>

      {room.audioBlocked && (
        <button className="zm-audio-unblock" onClick={() => void room.enableAudio()}>
          <IconSpeaker size={18} /> Tap to hear the meeting
        </button>
      )}

      <nav className="zm-controls" aria-label="Call controls">
        <button className={room.micOn ? '' : 'off'} onClick={() => void room.toggleMic().catch(() => showToast('Microphone unavailable'))}
          aria-label={room.micOn ? 'Mute' : 'Unmute'}>
          {room.micOn ? <IconMic /> : <IconMicOff />}
        </button>
        <button className={room.camOn ? '' : 'off'} onClick={() => void room.toggleCam().catch(() => showToast('Camera unavailable'))}
          aria-label={room.camOn ? 'Turn camera off' : 'Turn camera on'}>
          {room.camOn ? <IconVideo /> : <IconVideoOff />}
        </button>
        {room.camOn && (
          <button onClick={() => void flip()} aria-label="Switch camera"><IconFlip /></button>
        )}
        <button onClick={() => setSheet('react')} aria-label="Reactions"><IconSmile /></button>
        <button onClick={() => setSheet('chat')} aria-label="Chat" className="badged">
          <IconChat />{unread > 0 && <em>{unread > 9 ? '9+' : unread}</em>}
        </button>
        <button onClick={() => setSheet('people')} aria-label="People"><IconPeople /></button>
        <button className="end" onClick={() => setSheet('leave')} aria-label={isHost ? 'End or leave' : 'Leave'}>
          <IconEnd />
        </button>
      </nav>

      {sheet === 'chat' && <ChatSheet room={room} onClose={() => setSheet(null)} />}
      {sheet === 'people' && <PeopleSheet room={room} onClose={() => setSheet(null)} onInvite={() => void invite()} />}
      {sheet === 'react' && (
        <Sheet title="React" onClose={() => setSheet(null)}>
          <div className="zm-emoji-grid">
            {EMOJI.map((e) => (
              <button key={e} onClick={() => { room.sendReaction(e); setSheet(null) }}>{e}</button>
            ))}
          </div>
          <button className={`zm-btn block ${me?.handRaisedAt ? 'primary' : ''}`}
            onClick={() => { void room.raiseHand(!me?.handRaisedAt); setSheet(null) }}>
            <IconHand size={18} /> {me?.handRaisedAt ? 'Lower hand' : 'Raise hand'}
          </button>
        </Sheet>
      )}
      {sheet === 'leave' && (
        <Sheet title={isHost ? 'End the meeting?' : 'Leave the meeting?'} onClose={() => setSheet(null)}>
          <div className="zm-form">
            {isHost && (
              <button className="zm-btn danger block" disabled={room.ending}
                onClick={() => void room.endMeeting().catch(() => showToast('Could not end the meeting'))}>
                {room.ending ? <span className="zm-spin" /> : 'End for everyone'}
              </button>
            )}
            <button className={`zm-btn block ${isHost ? '' : 'danger'}`} onClick={() => void room.leave()}>
              {isHost ? 'Just leave' : 'Leave'}
            </button>
            <button className="zm-btn ghost block" onClick={() => setSheet(null)}>Stay</button>
          </div>
        </Sheet>
      )}
      {toast}
    </main>
  )
}

function ChatSheet({ room, onClose }: { room: BellRoom; onClose: () => void }) {
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [room.messages.length])
  return (
    <Sheet title="Chat" onClose={onClose} tall>
      <div className="zm-chat">
        {room.messages.length === 0 && <p className="zm-muted-line center">No messages yet. Say hello 👋</p>}
        {room.messages.map((m) => {
          const mine = m.fromIdentity === room.localIdentity
          if (m.system) return <p key={m.id} className="zm-chat-system">{m.text}</p>
          return (
            <div key={m.id} className={`zm-msg ${mine ? 'mine' : ''}`}>
              {!mine && <span className="zm-msg-from">{m.from}</span>}
              <p>{m.deletedBy ? <em>Message removed</em> : m.text || (m.attachment ? '📎 ' + m.attachment.name : '')}</p>
              <time>{new Date(m.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>
            </div>
          )
        })}
        <div ref={end} />
      </div>
      <form className="zm-chat-input" onSubmit={(e) => {
        e.preventDefault()
        if (!text.trim()) return
        void room.sendChat(text)
        setText('')
      }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message everyone" enterKeyHint="send" maxLength={2000} />
        <button className="zm-btn primary round" disabled={!text.trim()} aria-label="Send"><IconSend /></button>
      </form>
    </Sheet>
  )
}

function PeopleSheet({ room, onClose, onInvite }: { room: BellRoom; onClose: () => void; onInvite: () => void }) {
  const sorted = [...room.people].sort((a, b) =>
    Number(b.isLocal) - Number(a.isLocal) || (a.handRaisedAt || Infinity) - (b.handRaisedAt || Infinity) || a.name.localeCompare(b.name))
  return (
    <Sheet title={`People · ${room.people.length}`} onClose={onClose} tall
      actions={<button className="zm-btn small" onClick={onInvite}><IconShare size={16} /> Invite</button>}>
      <ul className="zm-people">
        {sorted.map((p) => (
          <li key={p.identity}>
            <Avatar name={p.name} size={40} />
            <span className="zm-row-main">
              <strong>{p.name}{p.isLocal ? ' (you)' : ''}</strong>
              <span>{p.role === 'host' ? 'Host' : p.admin ? 'Admin' : 'Participant'}</span>
            </span>
            {p.handRaisedAt > 0 && <span className="zm-hand" aria-label="Hand raised">✋</span>}
            <span className={`zm-mic ${p.micOn ? (p.speaking ? 'speaking' : '') : 'off'}`}>
              {p.micOn ? <IconMic size={18} /> : <IconMicOff size={18} />}
            </span>
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
