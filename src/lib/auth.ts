import { initializeApp } from 'firebase/app'
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  initializeAuth,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth'
import type { Profile } from '../types'

// Firebase client identifiers are public. Firebase validates the account session.
const app = initializeApp({
  apiKey: 'AIzaSyDc1_3tQnTqEhIYtNQRDONVY39SVVHH_As',
  authDomain: 'zpot-c6cfb.firebaseapp.com',
  projectId: 'zpot-c6cfb',
  appId: '1:265163033316:web:6da0dd448c026904097af1',
})
const auth = initializeAuth(app, { persistence: browserLocalPersistence })

function profileOf(user: User): Profile {
  const email = user.email!.toLowerCase()
  return { email, name: user.displayName || email.split('@')[0], savedAt: Date.now() }
}

export function observeAccount(callback: (account: { id: string; profile: Profile } | null) => void) {
  let checking = false
  let stopped = false
  const checkSession = async () => {
    const user = auth.currentUser
    if (stopped || checking || !user?.emailVerified) return
    checking = true
    try {
      await reload(user)
    } catch (error) {
      const code = (error as { code?: string }).code
      if (auth.currentUser === user && ['auth/user-not-found', 'auth/user-disabled', 'auth/user-token-expired', 'auth/invalid-user-token'].includes(code ?? '')) {
        await signOut(auth)
      }
    } finally {
      checking = false
    }
  }
  const check = () => { void checkSession().catch(() => undefined) }
  const stop = onAuthStateChanged(auth, (user) => {
    callback(user?.emailVerified && user.email ? { id: user.uid, profile: profileOf(user) } : null)
    check()
  })
  const timer = window.setInterval(check, 60_000)
  window.addEventListener('focus', check)
  window.addEventListener('online', check)
  return () => {
    stopped = true
    stop()
    window.clearInterval(timer)
    window.removeEventListener('focus', check)
    window.removeEventListener('online', check)
  }
}

export async function accountToken() {
  const user = auth.currentUser
  if (!user?.emailVerified) throw new Error('Sign in to continue.')
  return user.getIdToken()
}

export async function registerAccount(name: string, email: string, password: string) {
  const { user } = await createUserWithEmailAndPassword(auth, email, password)
  try {
    await updateProfile(user, { displayName: name })
    await sendEmailVerification(user)
  } finally {
    await signOut(auth)
  }
}

export async function signIntoAccount(email: string, password: string) {
  const { user } = await signInWithEmailAndPassword(auth, email, password)
  if (!user.emailVerified) {
    try {
      await reload(user)
      if (!user.emailVerified) {
        await sendEmailVerification(user)
        throw new Error('Verify your email using the link we sent, then sign in again.')
      }
    } finally {
      if (!user.emailVerified) await signOut(auth)
    }
  }
  return { id: user.uid, profile: profileOf(user) }
}

export const signOutAccount = () => signOut(auth)
export const resetAccountPassword = (email: string) => sendPasswordResetEmail(auth, email)

export async function renameAccount(name: string, email: string) {
  const user = auth.currentUser
  if (!user?.emailVerified || user.email?.toLowerCase() !== email.trim().toLowerCase()) {
    throw new Error('Sign in with the verified account before editing your profile.')
  }
  await updateProfile(user, { displayName: name })
  return profileOf(user)
}

export function accountError(error: unknown): string {
  const code = (error as { code?: string } | null)?.code
  switch (code) {
    case 'auth/email-already-in-use': return 'This email already has a Zpot account. Sign in instead.'
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password': return 'The email or password is incorrect.'
    case 'auth/weak-password': return 'Choose a stronger password.'
    case 'auth/network-request-failed': return 'Could not reach Zpot sign-in. Check your connection and try again.'
    case 'auth/too-many-requests': return 'Too many attempts. Wait a few minutes and try again.'
    default: return !code && error instanceof Error ? error.message : 'Could not complete sign-in. Try again.'
  }
}
