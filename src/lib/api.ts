import type { MeetingSession, Profile, RosterEntry } from '../types'

async function post<T>(base: string, path: string, body: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error(`Could not reach the Bell server at ${base}. Is it running?`)
  }
  return unwrap<T>(res)
}

async function unwrap<T>(res: Response): Promise<T> {
  let payload: any = null
  try {
    payload = await res.json()
  } catch {
    /* server sent something that is not JSON */
  }
  if (!res.ok) {
    // The server writes messages meant to be read by a person; prefer them over
    // inventing our own from a status code.
    throw new Error(payload?.error || `The Bell server returned ${res.status}.`)
  }
  return payload as T
}

/** Host: open a new meeting and get back its join code plus a host token. */
export function createMeeting(
  base: string,
  args: { className: string; hostKey: string; code: string; profile: Profile },
): Promise<MeetingSession> {
  return post<MeetingSession>(base, '/meetings', {
    className: args.className,
    hostKey: args.hostKey,
    code: args.code,
    name: args.profile.name,
    email: args.profile.email,
  })
}

/** Participant: join by code alone. */
export function joinMeeting(
  base: string,
  args: { code: string; profile: Profile },
): Promise<MeetingSession> {
  return post<MeetingSession>(base, '/join', {
    code: args.code,
    name: args.profile.name,
    email: args.profile.email,
  })
}

/**
 * Peek at a code before committing to it, so the lobby can show "Booking
 * reading class" under the field and people notice a typo before they join the
 * wrong meeting. Returns null for an unknown code rather than throwing — this
 * runs on every keystroke.
 */
export async function lookupMeeting(
  base: string,
  code: string,
  signal?: AbortSignal,
): Promise<{ code: string; className: string } | null> {
  try {
    const res = await fetch(`${base}/meetings/${encodeURIComponent(code)}`, { signal })
    if (!res.ok) return null
    return (await res.json()) as { code: string; className: string }
  } catch {
    return null
  }
}

/**
 * The roster — names and email addresses — for one room.
 *
 * Host only, and enforced server-side: emails are deliberately kept out of
 * LiveKit participant metadata, because metadata is broadcast to every client
 * and hiding it in the UI would be decoration rather than privacy.
 *
 * Authorised by the per-class `hostSecret` handed back when the class was
 * created — not the shared host key, which every past host knows.
 */
/**
 * Ends the class for everyone: the server deletes the LiveKit room (which
 * disconnects every participant) and forgets the join code, so nobody can walk
 * back in with a code they wrote down.
 */
export async function endMeeting(
  base: string,
  args: { room: string; hostSecret: string },
): Promise<void> {
  await post<{ ok: boolean }>(base, '/end', args)
}

export async function fetchRoster(
  base: string,
  args: { room: string; hostSecret: string },
): Promise<RosterEntry[]> {
  const data = await post<{ participants: RosterEntry[] }>(base, '/roster', args)
  return data.participants ?? []
}
