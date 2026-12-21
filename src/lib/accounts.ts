/**
 * Up to three Zpot accounts on one computer. Switching changes who you are
 * (name, email, photo); the photo belongs to its account.
 */
import { avatarStore } from './avatar'
import { persisted, useStore } from './workspaceStore'
import type { Profile } from '../types'

export const MAX_ACCOUNTS = 3
export type SavedAccount = { name: string; email: string; avatar: string | null }

const isList = (v: unknown): v is SavedAccount[] => Array.isArray(v)
export const accountsStore = persisted<SavedAccount[]>('bell3.accounts', [], isList)
export const useAccounts = () => useStore(accountsStore)

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Make sure the signed-in profile is in the list, with its current photo. */
export function rememberCurrent(p: Profile | null) {
  if (!p) return
  const avatar = avatarStore.get()
  accountsStore.set((list) => {
    const rest = list.filter((a) => !same(a.email, p.email))
    const mine = { name: p.name, email: p.email, avatar }
    const at = list.findIndex((a) => same(a.email, p.email))
    if (at < 0) return [...rest, mine].slice(0, MAX_ACCOUNTS)
    const copy = [...list]
    copy[at] = mine
    return copy
  })
}

/** Switch to (or add) an account. Returns the saved profile. */
export async function switchTo(current: Profile | null, next: { name: string; email: string }): Promise<Profile> {
  rememberCurrent(current)
  const known = accountsStore.get().find((a) => same(a.email, next.email))
  if (!known && accountsStore.get().length >= MAX_ACCOUNTS) throw new Error(`You can keep up to ${MAX_ACCOUNTS} accounts.`)
  const saved = await window.bell.saveProfile({ name: known?.name ?? next.name, email: next.email })
  avatarStore.set(known?.avatar ?? null)
  rememberCurrent(saved)
  return saved
}

export function forgetAccount(email: string) {
  accountsStore.set((list) => list.filter((a) => !same(a.email, email)))
}
