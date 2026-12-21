import { useEffect, useRef, useState } from 'react'
import { CloseIcon, TrashIcon } from '../components/Icons'
import { avatarStore, imageToAvatar, useAvatar } from '../lib/avatar'
import type { Profile } from '../types'

export function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0][1] ?? '')).toUpperCase()
}

/** Photo if there is one, initials otherwise. */
export function Avatar({ name, size = 32, className = '' }: { name: string; size?: number; className?: string }) {
  const photo = useAvatar()
  return (
    <span
      className={`s-avatar ${photo ? 'has-photo' : ''} ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}
    >
      {photo ? <img src={photo} alt="" /> : initialsOf(name)}
    </span>
  )
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function ProfileEditor({
  profile,
  onClose,
  onSaved,
}: {
  profile: Profile
  onClose: () => void
  onSaved: (p: Profile) => void
}) {
  const current = useAvatar()
  const [name, setName] = useState(profile.name)
  const [email, setEmail] = useState(profile.email)
  const [photo, setPhoto] = useState<string | null>(current)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function pick(file: File | undefined) {
    if (!file) return
    setError(null)
    try {
      setPhoto(await imageToAvatar(file))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That image could not be read.')
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const n = name.trim()
    const m = email.trim()
    if (n.length < 2) return setError('Enter your name.')
    if (!EMAIL.test(m)) return setError('Enter a valid email address.')
    setSaving(true)
    try {
      const saved = await window.bell.saveProfile({ name: n, email: m })
      avatarStore.set(photo)
      onSaved(saved)
      onClose()
    } catch {
      setError('Could not save your profile. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="s-modal-back" onMouseDown={onClose}>
      <form className="s-modal s-profile-edit" role="dialog" aria-label="Edit profile" onMouseDown={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="s-card-head">
          <h3>Edit profile</h3>
          <button type="button" className="s-icon-btn" onClick={onClose} aria-label="Close">
            <CloseIcon className="ico" />
          </button>
        </div>

        <div className="s-pe-photo">
          <button type="button" className="s-pe-avatar" onClick={() => fileRef.current?.click()} title="Change photo">
            {photo ? <img src={photo} alt="Your photo" /> : <span>{initialsOf(name || profile.name)}</span>}
            <span className="s-pe-cam">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" /><circle cx="12" cy="13" r="3" /></svg>
            </span>
          </button>
          <div className="s-pe-photo-actions">
            <button type="button" className="s-btn sm" onClick={() => fileRef.current?.click()}>
              {photo ? 'Change photo' : 'Upload photo'}
            </button>
            {photo && (
              <button type="button" className="s-btn sm ghost" onClick={() => setPhoto(null)}>
                <TrashIcon className="ico" /> Remove
              </button>
            )}
            <small>JPG, PNG or WebP. Cropped to a square.</small>
          </div>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
        </div>

        <div className="s-pe-fields">
          <label>
            <span>Name</span>
            <input className="s-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={48} autoFocus />
          </label>
          <label>
            <span>Email</span>
            <input className="s-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
          </label>
        </div>

        {error && <p className="s-pe-error">{error}</p>}

        <div className="s-pe-foot">
          <button type="button" className="s-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="s-btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </div>
  )
}
