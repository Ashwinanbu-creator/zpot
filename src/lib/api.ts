import type { MeetingSession, Profile, RosterEntry, SessionMode } from '../types'

async function post<T>(base: string, path: string, body: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      method: 'POST',
      // text/plain keeps this a "simple" request: no CORS preflight, which the
      // Catalyst gateway answers itself and refuses for the desktop app's file:// origin.
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error(`Could not reach the Zpot server at ${base}. Is it running?`)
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
    throw new Error(payload?.error || `The Zpot server returned ${res.status}.`)
  }
  return payload as T
}

/** Host: open a new meeting and get back its join code plus a host token. */
export function createMeeting(
  base: string,
  args: { className: string; hostKey: string; code?: string; roomKey?: string; profile: Profile; mode?: SessionMode },
): Promise<MeetingSession> {
  return post<MeetingSession>(base, '/meetings', {
    className: args.className,
    // Zpot 3 servers ignore it; a 2.x server still checks it, so a key this
    // machine remembers keeps working until the server is redeployed.
    hostKey: args.hostKey,
    mode: args.mode ?? 'class',
    // Optional: the host may choose the code they are going to read out. The
    // server decides whether it is free, and generates one when it is omitted.
    code: args.code,
    // Proof that this machine made the meeting room `code` names. Without it
    // the server will not let anyone open a room as host. See roomOwnerKey.
    roomKey: args.roomKey,
    name: args.profile.name,
    email: args.profile.email,
  })
}

/**
 * Make a meeting room: one code for every class from now on.
 *
 * Nothing is stored on the server — the code carries its own proof — so the
 * lobby keeps the host's list of rooms on this machine. See handleCreateRoom.
 */
export function createRoom(
  base: string,
  args: { name: string; hostKey: string },
): Promise<{ code: string; name: string; roomKey?: string }> {
  return post<{ code: string; name: string; roomKey?: string }>(base, '/rooms', {
    name: args.name,
    hostKey: args.hostKey,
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
    email: args.profile.email || undefined,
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
  detail: 'presence' | 'preview' = 'presence',
): Promise<{ code: string; className: string; url?: string; meetingRoom?: boolean; mode?: SessionMode; live?: boolean; people?: number } | null> {
  try {
    const query = detail === 'preview' ? '?preview=1' : ''
    const res = await fetch(`${base}/meetings/${encodeURIComponent(code)}${query}`, { signal })
    if (!res.ok) return null
    // `url` is the media server, so the lobby can start warming the connection
    // while the person is still reading the class name. See warmMediaServer.
    return (await res.json()) as { code: string; className: string; url?: string; meetingRoom?: boolean; mode?: SessionMode; live?: boolean; people?: number }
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

/**
 * Host: appoint or dismiss an admin.
 *
 * Only the host may call this, and the secret it takes is the per-class
 * `hostSecret`, never the shared BELL_HOST_KEY. The admin's own power arrives
 * as a separate secret the server sends to that one participant.
 */
export async function setAdmin(
  base: string,
  args: { room: string; hostSecret: string; identity: string; admin: boolean },
): Promise<void> {
  await post<{ ok: boolean }>(base, '/admin', args)
}

/**
 * Mute or unmute somebody. `hostSecret` is either the host's per-class secret
 * or an admin's granted secret — the server decides which it is holding.
 */
export async function setMuted(
  base: string,
  args: { room: string; hostSecret: string; identity: string; muted: boolean },
): Promise<void> {
  await post<{ ok: boolean }>(base, '/mute', args)
}

/** Remove somebody from the class, and deny their email a rejoin. */
export async function removePerson(
  base: string,
  args: { room: string; hostSecret: string; identity: string },
): Promise<{ ok: boolean; banned: boolean }> {
  return post<{ ok: boolean; banned: boolean }>(base, '/remove', args)
}

/**
 * Host: give one participant the floor, or take it back.
 *
 * Zpot runs classes as broadcasts — a joinee's token does not permit publishing
 * at all — so "let them speak" has to be a change of permission on the SFU, not
 * a message asking a client to unmute itself. A client cannot widen its own
 * grant, which is the entire point: the ceiling holds because the server keeps
 * it, not because every participant agrees to behave.
 */
export async function setSpeaking(
  base: string,
  args: { room: string; hostSecret: string; identity: string; canPublish: boolean },
): Promise<void> {
  await post<{ ok: boolean }>(base, '/speaking', args)
}
