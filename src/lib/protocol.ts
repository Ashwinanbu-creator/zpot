/**
 * What Zpot sends over LiveKit's data channel.
 *
 * Everything that is not audio or video travels through here: chat, reactions,
 * live captions, the host's class state, and requests for the floor. One
 * envelope with a `kind` discriminator, because LiveKit gives us a single
 * byte-pipe and anything sharing it has to be told apart on arrival.
 *
 * Two rules the rest of the app depends on:
 *
 * 1. **Every packet is untrusted.** It arrives from another client, which may be
 *    running anything. `decode` returns null rather than throwing for anything
 *    it does not recognise, and every field is checked before use — a caption
 *    with a 10MB string in it must not become a 10MB DOM node.
 *
 * 2. **Identity comes from LiveKit, never from the packet.** The sender's
 *    identity is attached by the SFU and handed to the receive callback, so a
 *    packet claiming `role: 'host'` proves nothing. Callers resolve the real
 *    participant and use that.
 */

import type { ChatAttachment, ChatMessage, ClassState, Role } from '../types'

/** Long enough for a paragraph, short enough that nobody can wedge the UI. */
const MAX_TEXT = 2000
const MAX_NAME = 48
const MAX_FILE_NAME = 160
export const MAX_CHAT_FILE_BYTES = 10 * 1024 * 1024
export const CHAT_FILE_TOPIC = 'bell.chat.file'
/**
 * Long enough for the longest emoji anybody sends.
 *
 * A family or a flag is a chain of code points joined by zero-width joiners —
 * 👨‍👩‍👧‍👦 is eleven UTF-16 units before variation selectors — so the old 16 was
 * short enough to truncate real emoji into mojibake.
 */
const MAX_EMOJI = 40

/**
 * Anything the emoji picker can produce, and nothing else.
 *
 * Zpot used to carry a five-item allowlist, which bounded a message's reaction
 * row for free. Now that the picker offers the whole set, the bound has to come
 * from somewhere else: this pattern, which accepts pictographs and the joiners,
 * skin-tone modifiers and variation selectors that glue them together, and
 * rejects text. It matters because `str()` truncates what it is given rather
 * than rejecting it — without this a hostile client could paint any forty
 * characters onto somebody else's message on every screen in the class.
 *
 * The count of distinct emoji per message is capped separately, on every
 * receiver, in `withReaction`.
 */
const EMOJI_RE =
  /^\p{Extended_Pictographic}(?:\u200d\p{Extended_Pictographic}|[\ufe0f\u20e3]|\p{Emoji_Modifier})*$/u

function emoji(value: unknown): string | null {
  const found = str(value, MAX_EMOJI)
  if (!found || !EMOJI_RE.test(found)) return null
  return found
}

/**
 * `deletedBy`, `reactions`, and an attachment's local object URL are
 * deliberately NOT on the wire.
 *
 * They are local state a receiver computes from `delete` and `msgreact`
 * packets. Omitting them from the packet type means no future re-send path can
 * smuggle in a "removed by host" flag or a pre-loaded reaction list, which a
 * plain `& ChatMessage` would have allowed.
 */
type WireAttachment = Omit<ChatAttachment, 'url'>
export type ChatPacket = { kind: 'chat' } &
  Omit<ChatMessage, 'deletedBy' | 'reactions' | 'attachment'> & {
    attachment?: WireAttachment
  }

export type ReactionPacket = {
  kind: 'reaction'
  id: string
  emoji: string
  from: string
  at: number
}

export type CaptionPacket = {
  kind: 'caption'
  id: string
  from: string
  text: string
  final: boolean
  at: number
  /**
   * What language this was spoken in, as a BCP-47 tag.
   *
   * Carried so a listener can translate it. Without it the receiving side
   * would have to guess the source language of every line, and guessing wrong
   * turns a subtitle into nonsense rather than into silence.
   */
  lang?: string
}

/**
 * Host -> everyone (watch party): film subtitle lines, sent *before* they are
 * due, so each viewer can translate them in time. Times are film seconds.
 */
export type FilmCueWire = { id: string; start: number; end: number; text: string; lang: string }
export type FilmCuePacket = { kind: 'filmcue'; cues: FilmCueWire[] }
/** Host -> everyone: where the film is, so cues are shown at the right moment. */
export type FilmClockPacket = { kind: 'filmclock'; t: number; playing: boolean; at: number }

/** Host -> everyone. Repeated whenever somebody joins, since data is not replayed. */
export type StatePacket = { kind: 'state' } & ClassState

/** Host -> everyone (Zpot 3): which kind of session this is, for 2.x servers that do not say. */
export type ModePacket = { kind: 'mode'; mode: 'meeting' | 'class' | 'watch' }

/**
 * "Take my message down."
 *
 * There is no `owner` field on purpose. The receiver authorises by comparing
 * the SFU-stamped sender against the stored message's own `fromIdentity`, so
 * the packet cannot name a victim: a participant can only blank a row that is
 * already theirs, and only the host can blank anyone else's. An `owner` field
 * would be a field an attacker fills in.
 */
export type DeletePacket = { kind: 'delete'; msgId: string; at: number }

/**
 * An emoji stuck to one message, as opposed to `ReactionPacket`, which flies up
 * the side panel and evaporates. Two kinds, because overloading one would make
 * every message reaction also throw a four-second animation at the whole class.
 *
 * `on` is explicit rather than a flip so that a redelivered packet is
 * idempotent: the same channel that makes deletion best-effort would otherwise
 * make a toggle drift.
 */
export type MsgReactionPacket = {
  kind: 'msgreact'
  msgId: string
  emoji: string
  on: boolean
  at: number
}

/**
 * Server -> one participant: "you are an admin, here is your secret."
 *
 * Sent by the token service through the SFU to a single destination identity,
 * which is the only reason it can be trusted at all. The packet confers
 * nothing by itself — it is a hint that the server will accept moderation
 * calls carrying this secret. Every actual decision is made server-side.
 */
export type ModGrantPacket = { kind: 'mod-grant'; secret: string }

/**
 * "Do not show my camera to the other students."
 *
 * A courtesy the app honours, not a wall the server enforces: the track is
 * still published, so the host can still see them — which is the whole point —
 * and a modified client could too. Enforcing it properly would mean LiveKit
 * subscription permissions, and those work by listing every participant who
 * may subscribe: omit somebody and they receive *nothing*, audio included. In
 * a class of a thousand that list is unmaintainable and would silence the
 * person as a side effect. Somebody who needs their camera truly off has the
 * Camera button, which stops publishing altogether.
 *
 * Re-announced whenever a new participant joins, since data is not replayed.
 */
export type SelfHidePacket = { kind: 'selfhide'; on: boolean }

/**
 * A raised hand.
 *
 * `on` rather than a toggle, for the same reason as message reactions: the data
 * channel can redeliver, and a toggle would drift until one person's hand was
 * up on half the screens in the class and down on the other half. Stating the
 * state makes a repeat harmless.
 *
 * `at` is the sender's clock and is used only for ordering the queue, never for
 * anything that must be correct — two students whose clocks disagree may be
 * listed in the wrong order, which is a smaller problem than a teacher with no
 * idea who asked first. The receiver stamps its own time when the packet
 * carries none.
 *
 * Re-announced whenever somebody joins, since data is not replayed: a hand
 * raised before you arrived would otherwise be invisible to you.
 */
export type HandPacket = { kind: 'hand'; on: boolean; at: number }

/**
 * "I am reading subtitles."
 *
 * Speech recognition is not run on everybody's microphone by default, and
 * should not be: it is work nobody asked for, and on most browsers it means
 * the audio leaves the machine to be recognised. So it runs only while
 * somebody in the room is actually reading.
 *
 * This is how they find out. A participant who switches subtitles on says so
 * once; everyone else starts captioning their own speech, and each reader
 * translates what arrives into whatever language they chose. Switch it off and
 * the recognisers go quiet again.
 *
 * Re-announced whenever somebody joins, since data is not replayed.
 */
export type SubtitlePacket = { kind: 'subtitles'; wants: boolean; at: number }

export type BellPacket =
  | ChatPacket
  | ReactionPacket
  | CaptionPacket
  | FilmCuePacket
  | FilmClockPacket
  | StatePacket
  | DeletePacket
  | MsgReactionPacket
  | ModGrantPacket
  | SelfHidePacket
  | HandPacket
  | SubtitlePacket
  | ModePacket

const encoder = new TextEncoder()
const decoder = new TextDecoder()

// The return type is deliberately inferred. Annotating it as `Uint8Array`
// widens the buffer parameter TypeScript 5.7 added, and LiveKit's publishData
// then refuses it for possibly being backed by a SharedArrayBuffer.
export function encode(packet: BellPacket) {
  return encoder.encode(JSON.stringify(packet))
}

function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.slice(0, max)
  return trimmed.length > 0 ? trimmed : null
}

function bool(value: unknown): boolean {
  return value === true
}

function time(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Date.now()
}

function id(value: unknown): string {
  return (
    str(value, 64) ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
  )
}

function chatAttachment(value: unknown): WireAttachment | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const streamId = str(raw.id, 64)
  const name = str(raw.name, MAX_FILE_NAME)
  const mimeType = str(raw.mimeType, 120) ?? 'application/octet-stream'
  const size = typeof raw.size === 'number' ? raw.size : -1
  if (!streamId || !name || !Number.isInteger(size) || size < 0 || size > MAX_CHAT_FILE_BYTES) {
    return null
  }
  return {
    id: streamId,
    name,
    mimeType,
    size,
    kind: raw.kind === 'image' ? 'image' : 'file',
  }
}

/**
 * Parse one packet off the wire, or null.
 *
 * Null is the normal answer for anything unexpected — another app sharing the
 * room, a future Zpot sending a kind this build has never heard of, or a
 * truncated frame. None of those are errors worth surfacing to a person in the
 * middle of a class.
 */
export function decode(payload: Uint8Array): BellPacket | null {
  let raw: unknown
  try {
    raw = JSON.parse(decoder.decode(payload))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Record<string, unknown>

  switch (p.kind) {
    case 'chat': {
      const text = str(p.text, MAX_TEXT)
      const attachment = chatAttachment(p.attachment)
      if (!text && !attachment) return null
      return {
        kind: 'chat',
        id: id(p.id),
        from: str(p.from, MAX_NAME) ?? 'Someone',
        // Overwritten by the caller with the identity LiveKit vouched for.
        fromIdentity: '',
        role: (p.role === 'host' ? 'host' : 'joinee') as Role,
        text: text ?? '',
        ...(attachment ? { attachment } : {}),
        at: time(p.at),
      }
    }
    case 'reaction': {
      const found = emoji(p.emoji)
      if (!found) return null
      return {
        kind: 'reaction',
        id: id(p.id),
        emoji: found,
        from: str(p.from, MAX_NAME) ?? 'Someone',
        at: time(p.at),
      }
    }
    case 'caption': {
      // An empty interim result is the engine saying "still listening"; it is
      // meaningful and must survive, so this one tolerates an empty string.
      if (typeof p.text !== 'string') return null
      return {
        kind: 'caption',
        id: id(p.id),
        from: str(p.from, MAX_NAME) ?? 'Someone',
        text: p.text.slice(0, MAX_TEXT),
        final: bool(p.final),
        at: time(p.at),
        lang: str(p.lang, 24) ?? undefined,
      }
    }
    case 'filmcue': {
      if (!Array.isArray(p.cues)) return null
      const cues: FilmCueWire[] = []
      for (const raw of p.cues.slice(0, 40)) {
        if (!raw || typeof raw !== 'object') continue
        const c = raw as Record<string, unknown>
        const text = str(c.text, MAX_TEXT)
        const cid = str(c.id, 64)
        if (!text || !cid || typeof c.start !== 'number' || typeof c.end !== 'number') continue
        if (!Number.isFinite(c.start) || !Number.isFinite(c.end)) continue
        cues.push({ id: cid, start: c.start, end: c.end, text, lang: str(c.lang, 24) ?? '' })
      }
      return cues.length ? { kind: 'filmcue', cues } : null
    }
    case 'filmclock': {
      if (typeof p.t !== 'number' || !Number.isFinite(p.t)) return null
      return { kind: 'filmclock', t: p.t, playing: bool(p.playing), at: time(p.at) }
    }
    /**
     * Both action packets refuse an empty or missing target instead of routing
     * it through `id()`. That helper invents a random id when one is absent,
     * which would turn a malformed packet into an action aimed at a random
     * address — silently deleting nothing, or worse, something.
     */
    case 'delete': {
      const msgId = str(p.msgId, 64)
      if (!msgId) return null
      return { kind: 'delete', msgId, at: time(p.at) }
    }
    case 'msgreact': {
      const msgId = str(p.msgId, 64)
      const found = emoji(p.emoji)
      if (!msgId || !found) return null
      return { kind: 'msgreact', msgId, emoji: found, on: bool(p.on), at: time(p.at) }
    }
    case 'selfhide':
      return { kind: 'selfhide', on: bool(p.on) }

    case 'hand':
      return { kind: 'hand', on: bool(p.on), at: time(p.at) }
    case 'subtitles':
      return { kind: 'subtitles', wants: bool(p.wants), at: time(p.at) }
    case 'mod-grant': {
      const secret = str(p.secret, 64)
      if (!secret) return null
      return { kind: 'mod-grant', secret }
    }
    case 'mode':
      return p.mode === 'meeting' || p.mode === 'class' || p.mode === 'watch' ? { kind: 'mode', mode: p.mode } : null
    case 'state':
      return {
        kind: 'state',
        paused: bool(p.paused),
        recording: bool(p.recording),
        recordedMs:
          typeof p.recordedMs === 'number' && Number.isFinite(p.recordedMs) && p.recordedMs >= 0
            ? p.recordedMs
            : 0,
        captions: bool(p.captions),
      }
    default:
      return null
  }
}
