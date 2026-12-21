/**
 * Zpot Assistant — the MEZY assistant, brought into Zpot.
 *
 * Like MEZY's, it runs entirely on this computer: it reads your calendar,
 * tasks, notes and recording transcripts locally and never sends them
 * anywhere, so it is free, private and works offline. It understands plain
 * requests ("schedule a class tomorrow at 4pm for an hour", "remind me to send
 * the report on Friday", "summarise my last recording") and acts on them.
 */
import {
  addEvent,
  addTask,
  eventsStore,
  notesStore,
  removeEvent,
  removeTask,
  roomsStore,
  tasksStore,
  ymd,
  type CalendarEvent,
  type MeetingMode,
} from './workspaceStore'
import { googleEvents } from './googleCalendar'
import type { RecordingFile } from '../types'

export type AssistantReply = {
  text: string
  /** Something the assistant did, which the user may take back. */
  undo?: () => void
  undoLabel?: string
  /** Buttons offered under the reply, sent back as the next request. */
  chips?: string[]
}

/* ------------------------------------------------------------------ */
/* dates & times                                                       */
/* ------------------------------------------------------------------ */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

/** "today", "tomorrow", "friday", "next monday", "25 dec", "dec 25", "2026-12-25", "in 3 days". */
export function parseDate(text: string, now = new Date()): string | null {
  const t = text.toLowerCase()
  const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)
  if (iso) return iso[0]
  if (/\bday after tomorrow\b/.test(t)) return ymd(addDays(now, 2))
  if (/\b(today|tonight|this (evening|afternoon|morning))\b/.test(t)) return ymd(now)
  if (/\btomorrow\b|\btmrw\b/.test(t)) return ymd(addDays(now, 1))
  const inDays = t.match(/\bin (\d{1,2}) days?\b/)
  if (inDays) return ymd(addDays(now, Number(inDays[1])))
  if (/\bnext week\b/.test(t)) return ymd(addDays(now, ((8 - now.getDay()) % 7) || 7))
  const dm = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/)
  const md = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/)
  if (dm || md) {
    const day = Number(dm ? dm[1] : md![2])
    const month = MONTHS.indexOf((dm ? dm[2] : md![1]).slice(0, 3))
    let d = new Date(now.getFullYear(), month, day)
    if (d < addDays(now, -1)) d = new Date(now.getFullYear() + 1, month, day)
    return ymd(d)
  }
  const wd = t.match(/\b(next\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/)
  if (wd) {
    const idx = DAYS.findIndex((d) => d.startsWith(wd[2]))
    // "friday" is the coming one; on a Friday it means a week from today.
    const diff = (idx - now.getDay() + 7) % 7 || 7
    return ymd(addDays(now, diff))
  }
  return null
}

/** "at 3pm", "3:30 pm", "15:00", "at noon", "morning". Returns HH:MM. */
export function parseTime(text: string): string | null {
  const t = text.toLowerCase()
  if (/\bnoon\b/.test(t)) return '12:00'
  if (/\bmidnight\b/.test(t)) return '00:00'
  const ampm = t.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/)
  if (ampm) {
    let h = Number(ampm[1]) % 12
    if (ampm[3].startsWith('p')) h += 12
    return `${String(h).padStart(2, '0')}:${ampm[2] ?? '00'}`
  }
  const hm = t.match(/\b(?:at\s+)?([01]?\d|2[0-3])[:.]([0-5]\d)\b/)
  if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`
  const at = t.match(/\bat\s+(\d{1,2})\b(?!\s*(min|hour|hr|day))/)
  if (at) {
    let h = Number(at[1])
    if (h >= 1 && h <= 7) h += 12 // "at 4" in a work context means 4 pm
    return `${String(h).padStart(2, '0')}:00`
  }
  if (/\bmorning\b/.test(t)) return '10:00'
  if (/\bafternoon\b/.test(t)) return '15:00'
  if (/\bevening\b|\btonight\b/.test(t)) return '18:00'
  return null
}

/** "for 45 minutes", "for an hour", "1.5 hours", "2h". */
export function parseDuration(text: string): number | null {
  const t = text.toLowerCase()
  if (/\b(an|one) hour\b/.test(t)) return 60
  if (/\bhalf an hour\b/.test(t)) return 30
  const h = t.match(/\b(\d+(?:\.\d+)?)\s*(hours?|hrs?|h)\b/)
  if (h) return Math.round(Number(h[1]) * 60)
  const m = t.match(/\b(\d{1,3})\s*(minutes?|mins?|m)\b/)
  if (m) return Number(m[1])
  return null
}

const fmtTime = (hm: string) => {
  const [h, m] = hm.split(':').map(Number)
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}
const fmtDay = (date: string) => {
  const today = ymd()
  if (date === today) return 'today'
  if (date === ymd(addDays(new Date(), 1))) return 'tomorrow'
  const [y, mo, d] = date.split('-').map(Number)
  return new Date(y, mo - 1, d).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })
}
const endOf = (e: CalendarEvent) => {
  const [h, m] = e.start.split(':').map(Number)
  const t = h * 60 + m + e.duration
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}
const allEvents = () => [...eventsStore.get(), ...googleEvents.get()]
const upcoming = () => {
  const now = new Date()
  const nowKey = `${ymd(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  return allEvents()
    .filter((e) => `${e.date} ${endOf(e)}` >= nowKey || e.date > ymd(now))
    .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
}
const MODE_WORD: Record<MeetingMode, string> = { meeting: 'meeting', class: 'class', watch: 'watch party' }

/* ------------------------------------------------------------------ */
/* intents                                                             */
/* ------------------------------------------------------------------ */

function detectMode(t: string): MeetingMode {
  if (/\b(class|lecture|lesson|session for students|teach)\b/.test(t)) return 'class'
  if (/\b(watch party|movie|film|watch)\b/.test(t)) return 'watch'
  return 'meeting'
}

/** Whatever is left once the date/time/duration words are taken out. */
function titleFrom(text: string, mode: MeetingMode): string {
  let t = ` ${text} `
  const strip = [
    /\b(please|can you|could you|pls|kindly|hey|bell)\b/gi,
    /\b(schedule|book|set up|setup|arrange|plan|create|add|put|organi[sz]e|make|start)\b/gi,
    /\b(a|an|the|my|new)\b(?=\s+(meeting|class|call|watch party|session|event))/gi,
    /\b(meeting|class|call|watch party|session|event)\b/gi,
    /\b(on|for|at|from|next|this|in)?\s*(today|tonight|tomorrow|tmrw|day after tomorrow|next week|morning|afternoon|evening|noon|midnight)\b/gi,
    /\b(on|next|this)?\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/gi,
    /\b(on\s+)?\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi,
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(st|nd|rd|th)?\b/gi,
    /\b(at\s+)?\d{1,2}([:.]\d{2})?\s*(am|pm|a\.m\.|p\.m\.)/gi,
    /\b(at\s+)?([01]?\d|2[0-3])[:.][0-5]\d\b/gi,
    /\bat\s+\d{1,2}\b/gi,
    /\bfor\s+(an?|one|half an)?\s*(\d+(\.\d+)?)?\s*(hours?|hrs?|minutes?|mins?|h|m)\b/gi,
    /\bin \d{1,2} days?\b/gi,
    /\d{4}-\d{2}-\d{2}/g,
  ]
  for (const r of strip) t = t.replace(r, ' ')
  t = t.replace(/\b(called|named|titled|about|regarding|on)\b\s*/i, ' ').replace(/^\s*(with|to|about)\b/i, '')
  t = t.replace(/[“”"']/g, '').replace(/\s{2,}/g, ' ').trim()
  if (t.length < 2) return `New ${MODE_WORD[mode]}`
  // "with the design team" reads better as "Meeting with the design team".
  if (/^with\b/i.test(t)) return `${MODE_WORD[mode][0].toUpperCase()}${MODE_WORD[mode].slice(1)} ${t}`
  return t[0].toUpperCase() + t.slice(1)
}

function schedule(text: string): AssistantReply {
  const t = text.toLowerCase()
  const mode = detectMode(t)
  const date = parseDate(t)
  const start = parseTime(t)
  const duration = parseDuration(t) ?? (mode === 'watch' ? 120 : mode === 'class' ? 60 : 30)
  const title = titleFrom(text, mode)
  if (!date || !start) {
    const missing = !date && !start ? 'when' : !date ? 'which day' : 'what time'
    return {
      text: `Happy to schedule **${title}** as a ${MODE_WORD[mode]}. Just tell me ${missing} — for example “${title} tomorrow at 4pm for 45 minutes”.`,
      chips: [`${title} today at 5pm`, `${title} tomorrow at 10am`],
    }
  }
  // A saved room of the same kind makes the invite reusable.
  const room = roomsStore.get().find((r) => r.mode === mode)
  const ev = addEvent({ title, date, start, duration, mode, roomCode: room?.code ?? '', notes: '' })
  const clash = allEvents().filter(
    (e) => e.id !== ev.id && e.date === date && e.start < endOf(ev) && endOf(e) > start,
  )
  const lines = [
    `Done — **${title}** is on your calendar.`,
    `- ${MODE_WORD[mode][0].toUpperCase()}${MODE_WORD[mode].slice(1)} · ${fmtDay(date)} · ${fmtTime(start)} – ${fmtTime(endOf(ev))}`,
  ]
  if (room) lines.push(`- Room: ${room.name} (same code as always)`)
  if (clash.length) lines.push('', `Heads up: it overlaps **${clash[0].title}** (${fmtTime(clash[0].start)}).`)
  return { text: lines.join('\n'), undo: () => removeEvent(ev.id), undoLabel: 'Undo' }
}

function addTaskIntent(text: string): AssistantReply {
  let t = text
    .replace(/^\s*(please\s+)?(add|create|new|make)\s+(a\s+)?(task|todo|to-do)\s*(to|:|-)?\s*/i, '')
    .replace(/^\s*(remind me to|i need to|i have to|todo:?|task:?)\s*/i, '')
  const due = parseDate(t)
  t = t
    .replace(/\b(by|on|before|due)?\s*(today|tonight|tomorrow|tmrw|next week|end of (the )?week|eod)\b/gi, '')
    .replace(/\b(by|on|before|due)?\s*(next\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/gi, '')
    .replace(/\b(by|on|before|due)?\s*\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (t.length < 2) return { text: 'Sure — what is the task? For example “add task send the slides by Friday”.' }
  const urgent = /\b(urgent|asap|important|high priority)\b/i.test(t)
  t = t.replace(/\b(urgent|asap|important|high priority)\b/gi, '').trim()
  const title = t[0].toUpperCase() + t.slice(1)
  const task = addTask(title, { due: due ?? '', priority: urgent ? 'high' : 'normal' })
  return {
    text: `Added to your tasks: **${title}**${due ? ` — due ${fmtDay(due)}` : ''}${urgent ? ' · high priority' : ''}.`,
    undo: () => removeTask(task.id),
    undoLabel: 'Undo',
  }
}

function myDay(): AssistantReply {
  const today = ymd()
  const todays = allEvents()
    .filter((e) => e.date === today)
    .sort((a, b) => a.start.localeCompare(b.start))
  const due = tasksStore.get().filter((t) => !t.done && t.due && t.due <= today)
  const out = [`## Your day — ${new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}`]
  if (todays.length) {
    out.push('**Sessions**')
    todays.forEach((e) => out.push(`- ${e.allDay ? 'All day' : fmtTime(e.start)} · ${e.title}${e.source === 'google' ? ' (Google)' : ''}`))
  } else out.push('No sessions today — a good day for focus work.')
  if (due.length) {
    out.push('', '**Due today or overdue**')
    due.forEach((t) => out.push(`- ${t.title}${t.due < today ? ' (overdue)' : ''}`))
  }
  const free = freeBlocks(todays)
  if (free.length) out.push('', `**Free:** ${free.join(', ')}`)
  return { text: out.join('\n'), chips: ['What is due?', 'This week'] }
}

function freeBlocks(todays: CalendarEvent[]): string[] {
  const now = new Date()
  let cursor = Math.max(9 * 60, now.getHours() * 60 + now.getMinutes())
  const end = 18 * 60
  const blocks: string[] = []
  const busy = todays
    .filter((e) => !e.allDay)
    .map((e) => {
      const [h, m] = e.start.split(':').map(Number)
      return [h * 60 + m, h * 60 + m + e.duration] as const
    })
    .sort((a, b) => a[0] - b[0])
  const hm = (n: number) => fmtTime(`${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`)
  for (const [s, e] of busy) {
    if (s - cursor >= 30 && cursor < end) blocks.push(`${hm(cursor)}–${hm(Math.min(s, end))}`)
    cursor = Math.max(cursor, e)
  }
  if (end - cursor >= 30) blocks.push(`${hm(cursor)}–${hm(end)}`)
  return blocks
}

function dueTasks(): AssistantReply {
  const today = ymd()
  const open = tasksStore
    .get()
    .filter((t) => !t.done)
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))
  if (!open.length) return { text: 'All caught up — no open tasks. 🎉', chips: ['Add a task'] }
  return {
    text: [
      `## Open tasks (${open.length})`,
      ...open
        .slice(0, 12)
        .map((t) => `- ${t.title}${t.due ? (t.due < today ? ` · **overdue** (${fmtDay(t.due)})` : ` · due ${fmtDay(t.due)}`) : ''}`),
    ].join('\n'),
  }
}

function thisWeek(): AssistantReply {
  const week = ymd(addDays(new Date(), 7))
  const list = upcoming().filter((e) => e.date <= week)
  if (!list.length) return { text: 'Nothing on your calendar for the next 7 days.', chips: ['Schedule a meeting'] }
  const hours = list.reduce((s, e) => s + (e.allDay ? 0 : e.duration), 0) / 60
  return {
    text: [
      `## Next 7 days — ${list.length} ${list.length === 1 ? 'session' : 'sessions'}, ${hours.toFixed(1)} h`,
      ...list.map((e) => `- ${fmtDay(e.date)} ${e.allDay ? '' : fmtTime(e.start)} · ${e.title}`),
    ].join('\n'),
  }
}

function nextUp(): AssistantReply {
  const e = upcoming()[0]
  if (!e) return { text: 'Nothing coming up. Enjoy the quiet!', chips: ['Schedule a meeting'] }
  return {
    text: `Your next session is **${e.title}** — ${fmtDay(e.date)}${e.allDay ? '' : ` at ${fmtTime(e.start)}`} (${MODE_WORD[e.mode]}, ${e.duration} min).`,
  }
}

/* ------------------------------------------------------------------ */
/* summaries                                                           */
/* ------------------------------------------------------------------ */

type Cue = { at: number; who: string; text: string }

export function parseVtt(vtt: string): Cue[] {
  const cues: Cue[] = []
  for (const block of vtt.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n')
    const timing = lines.findIndex((l) => l.includes('-->'))
    if (timing === -1) continue
    const m = lines[timing].match(/(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/)
    const at = m ? (Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 : 0
    const body = lines.slice(timing + 1).join(' ')
    const v = body.match(/^<v\s+([^>]+)>(.*)$/)
    const text = (v ? v[2] : body).replace(/<[^>]+>/g, '').trim()
    if (text) cues.push({ at, who: v ? v[1].trim() : '', text })
  }
  return cues
}

const STOP = new Set(
  'the a an and or but so to of in on at for with is are was were be been it this that these those i you we they he she my your our their me us them do did does have has had will would can could should just like okay ok yeah yes no not um uh hmm right so well also then there here what which who when where how all any some very really going get got know think one two'.split(
    ' ',
  ),
)
const ACTION_RE = /\b(will|'ll|need to|needs to|have to|has to|must|should|let's|todo|action item|follow up|deadline|by (monday|tuesday|wednesday|thursday|friday|tomorrow|next week)|assign|send|share|prepare|review|submit|finish|complete)\b/i
const DECISION_RE = /\b(decided|agreed|we'll go with|final|approved|conclusion|let's go with|settled)\b/i
const QUESTION_RE = /\?\s*$|\b(question|doubt|not sure|unclear|concern|risk|issue|problem)\b/i

/** An extractive summary: the sentences that carry the most of what was said. */
export function summariseTranscript(title: string, cues: Cue[]): string {
  if (!cues.length) return `There is no transcript for **${title}**. Turn on captions while recording and Zpot saves one next to the video.`
  const sentences = cues.flatMap((c) =>
    c.text
      .split(/(?<=[.!?])\s+/)
      .map((s) => ({ ...c, text: s.trim() }))
      .filter((s) => s.text.split(/\s+/).length >= 4),
  )
  const freq = new Map<string, number>()
  for (const s of sentences)
    for (const w of s.text.toLowerCase().match(/[a-z஀-௿][a-z஀-௿'-]+/g) ?? [])
      if (!STOP.has(w) && w.length > 2) freq.set(w, (freq.get(w) ?? 0) + 1)
  const score = (s: string) => {
    const words = s.toLowerCase().match(/[a-z஀-௿][a-z஀-௿'-]+/g) ?? []
    return words.reduce((t, w) => t + (freq.get(w) ?? 0), 0) / Math.sqrt(words.length + 1)
  }
  const key = [...sentences]
    .map((s, i) => ({ s, i, v: score(s.text) }))
    .sort((a, b) => b.v - a.v)
    .slice(0, Math.min(7, Math.max(3, Math.round(sentences.length / 25))))
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s)
  const actions = sentences.filter((s) => ACTION_RE.test(s.text) && s.text.length < 200).slice(0, 8)
  const decisions = sentences.filter((s) => DECISION_RE.test(s.text)).slice(0, 5)
  const questions = sentences.filter((s) => QUESTION_RE.test(s.text)).slice(0, 5)
  const speakers = new Map<string, number>()
  for (const c of cues) if (c.who) speakers.set(c.who, (speakers.get(c.who) ?? 0) + c.text.split(/\s+/).length)
  const topics = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([w]) => w)
  const mins = Math.max(1, Math.round((cues[cues.length - 1].at - cues[0].at) / 60000))
  const who = (s: Cue) => (s.who ? `${s.who}: ` : '')

  const out = [`## Summary — ${title}`, `About ${mins} min${speakers.size ? ` · ${speakers.size} ${speakers.size === 1 ? 'speaker' : 'speakers'}` : ''}${topics.length ? ` · topics: ${topics.join(', ')}` : ''}`]
  out.push('', '**Key points**', ...key.map((s) => `- ${who(s)}${s.text}`))
  if (decisions.length) out.push('', '**Decisions**', ...decisions.map((s) => `- ${s.text}`))
  if (actions.length) out.push('', '**Action items**', ...actions.map((s) => `- [ ] ${who(s)}${s.text}`))
  if (questions.length) out.push('', '**Open questions**', ...questions.map((s) => `- ${s.text}`))
  if (speakers.size > 1) {
    const total = [...speakers.values()].reduce((a, b) => a + b, 0)
    out.push(
      '',
      '**Who spoke**',
      ...[...speakers.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([n, w]) => `- ${n} — ${Math.round((w / total) * 100)}%`),
    )
  }
  return out.join('\n')
}

let recordingsCache: RecordingFile[] | null = null
async function recordings(): Promise<RecordingFile[]> {
  const api = window.bell?.recording
  if (!api?.list) return []
  const res = (await api.list()) as { items?: RecordingFile[] } | RecordingFile[]
  recordingsCache = Array.isArray(res) ? res : res.items ?? []
  return recordingsCache
}
const prettyName = (r: RecordingFile) =>
  r.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\s{2,}/g, ' ').trim()

async function summariseRecording(text: string): Promise<AssistantReply> {
  if (!window.bell?.recording?.transcript) {
    return { text: 'Recording summaries work in the Zpot desktop app, where your recordings live.' }
  }
  const list = (await recordings()).filter((r) => r.vttUrl)
  if (!list.length) {
    return {
      text: 'I could not find a recording with a transcript yet. Record a class with captions on, and Zpot saves the transcript next to the video — then I can summarise it.',
    }
  }
  const t = text.toLowerCase()
  const words = t.split(/\W+/).filter((w) => w.length > 3 && !/summar|recording|record|class|meeting|last|latest|please|could|would|video/.test(w))
  const pick =
    (words.length && list.find((r) => words.some((w) => r.name.toLowerCase().includes(w)))) ||
    (/class/.test(t) && list.find((r) => /class/i.test(r.name))) ||
    list[0]
  const vtt = await window.bell.recording.transcript(pick.path)
  const when = new Date(pick.modifiedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
  const summary = summariseTranscript(`${prettyName(pick)} (${when})`, parseVtt(vtt))
  const others = list.filter((r) => r !== pick).slice(0, 3)
  return {
    text: summary,
    chips: others.map((r) => `Summarise ${prettyName(r)}`),
  }
}

async function listRecordings(): Promise<AssistantReply> {
  const list = await recordings()
  if (!list.length) return { text: window.bell?.recording?.list ? 'No recordings yet.' : 'Recordings live in the Zpot desktop app.' }
  return {
    text: [
      `## Your recordings (${list.length})`,
      ...list.slice(0, 10).map(
        (r) => `- ${prettyName(r)} · ${new Date(r.modifiedAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}${r.vttUrl ? ' · transcript ✓' : ''}`,
      ),
    ].join('\n'),
    chips: list.filter((r) => r.vttUrl).slice(0, 3).map((r) => `Summarise ${prettyName(r)}`),
  }
}

function summariseNotes(text: string): AssistantReply {
  const notes = [...notesStore.get()].sort((a, b) => b.updatedAt - a.updatedAt)
  if (!notes.length) return { text: 'You have no notes yet.' }
  const words = text.toLowerCase().split(/\W+/).filter((w) => w.length > 3 && !/summar|notes?|meeting|last|latest/.test(w))
  const note = (words.length && notes.find((n) => words.some((w) => `${n.title} ${n.body}`.toLowerCase().includes(w)))) || notes[0]
  const lines = note.body.split('\n').map((l) => l.trim()).filter(Boolean)
  const cues = lines.map((l, i) => ({ at: i * 60000, who: '', text: /[.!?]$/.test(l) ? l : `${l}.` }))
  return { text: summariseTranscript(note.title || 'Untitled note', cues).replace(/^About.*$/m, `${lines.length} lines of notes`) }
}

/* ------------------------------------------------------------------ */
/* conversation                                                        */
/* ------------------------------------------------------------------ */

const HELP =
  'I can:\n- **Schedule** — “schedule a class tomorrow at 4pm for an hour”\n- **Add tasks** — “remind me to send the slides on Friday”\n- **Plan** — “my day”, “what is due?”, “this week”, “what is next?”\n- **Summarise** — “summarise my last recording”, “summarise the physics class”, “summarise my notes”\n\nEverything stays on this computer.'

export async function ask(input: string, name: string): Promise<AssistantReply> {
  const text = input.trim()
  const t = text.toLowerCase()

  if (/^(hi|hello|hey|hii+|vanakkam|good (morning|afternoon|evening))\b/.test(t) && t.split(/\s+/).length <= 4)
    return {
      text: `Hi ${name}! 👋 What can I do for you?`,
      chips: ['My day', 'Schedule a meeting', 'Summarise my last recording'],
    }
  if (/\b(thank|thanks|thx|nandri)\b/.test(t)) return { text: 'Any time! 😊' }
  if (/\b(who are you|what are you|what can you do|help|how do (i|you))\b/.test(t)) return { text: HELP }
  if (/\b(how are you|how's it going)\b/.test(t)) return { text: 'Doing great, and ready to help. How is your day going?', chips: ['My day'] }

  if (/\b(summar|recap|tl;?dr|what happened in|highlights)\w*/.test(t)) {
    if (/\bnotes?\b/.test(t)) return summariseNotes(text)
    return summariseRecording(text)
  }
  if (/\b(recordings?|recorded)\b/.test(t) && /\b(list|show|my|what|which)\b/.test(t)) return listRecordings()

  if (/^\s*(please\s+)?(add|create|new|make)\s+(a\s+)?(task|todo|to-do)\b|^\s*(remind me to|i need to|todo:|task:)/.test(t))
    return addTaskIntent(text)
  if (/\b(schedule|book|set ?up|arrange|plan|organi[sz]e)\b/.test(t) || (/\b(add|create|put)\b/.test(t) && /\b(meeting|class|call|watch party|event)\b/.test(t)))
    return schedule(text)

  if (/\b(my day|today|agenda)\b/.test(t)) return myDay()
  if (/\b(due|tasks?|todo|overdue|pending)\b/.test(t)) return dueTasks()
  if (/\b(this week|week|next 7)\b/.test(t)) return thisWeek()
  if (/\b(next|upcoming|coming up)\b/.test(t)) return nextUp()
  if (/\b(free|available)\b/.test(t)) {
    const today = ymd()
    const free = freeBlocks(allEvents().filter((e) => e.date === today))
    return { text: free.length ? `## Free time today\n${free.map((f) => `- ${f}`).join('\n')}` : 'Your day is fully booked, or already over.' }
  }

  // A plain sentence with a date and time is almost always "put this on my calendar".
  if (parseDate(t) && parseTime(t)) return schedule(text)

  // Search everything for the words used.
  const words = t.split(/\W+/).filter((w) => w.length > 3)
  if (words.length) {
    const hitE = allEvents().filter((e) => words.some((w) => e.title.toLowerCase().includes(w))).slice(0, 4)
    const hitT = tasksStore.get().filter((x) => words.some((w) => x.title.toLowerCase().includes(w))).slice(0, 4)
    const hitN = notesStore.get().filter((n) => words.some((w) => `${n.title} ${n.body}`.toLowerCase().includes(w))).slice(0, 3)
    if (hitE.length || hitT.length || hitN.length) {
      const out = ['Here is what I found:']
      hitE.forEach((e) => out.push(`- 📅 **${e.title}** — ${fmtDay(e.date)} ${e.allDay ? '' : fmtTime(e.start)}`))
      hitT.forEach((x) => out.push(`- ✅ ${x.title}${x.done ? ' (done)' : x.due ? ` · due ${fmtDay(x.due)}` : ''}`))
      hitN.forEach((n) => out.push(`- 📝 ${n.title || 'Untitled note'}`))
      return { text: out.join('\n') }
    }
  }
  return {
    text: `I did not quite get that. ${HELP}`,
    chips: ['My day', 'Schedule a meeting', 'Add a task', 'Summarise my last recording'],
  }
}

/** Suggestions shown before the first message. */
export const STARTERS = ['My day', 'Schedule a meeting', 'Add a task', 'What is due?', 'This week', 'Summarise my last recording']

/** A chip that needs more words opens the input pre-filled instead of sending. */
export const PREFILL: Record<string, string> = {
  'Schedule a meeting': 'Schedule a meeting ',
  'Add a task': 'Add task ',
}

/** What the mascot says when the dashboard opens. */
export function greeting(name: string): string {
  const today = ymd()
  const todays = allEvents().filter((e) => e.date === today && `${e.date}` >= today)
  const due = tasksStore.get().filter((t) => !t.done && t.due && t.due <= today)
  const next = upcoming()[0]
  if (next && next.date === today) return `Next up: ${next.title} at ${fmtTime(next.start)}. Want me to get you ready?`
  if (due.length) return `${due.length === 1 ? 'One task is' : `${due.length} tasks are`} due today, ${name}. Shall I list ${due.length === 1 ? 'it' : 'them'}?`
  if (!todays.length) return `Your calendar is clear, ${name}. Want me to schedule something?`
  return `Hi ${name}! Ask me to schedule, add a task, or summarise a recording.`
}
