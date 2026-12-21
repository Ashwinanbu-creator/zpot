import { useState } from 'react'
import { Logo } from '../components/Logo'
import { FolderIcon } from '../components/Icons'
import { isBrowser } from '../lib/platform'

type Props = {
  /** Where recordings would go if the person never chooses: Videos/Zpot. */
  suggested: string
  /**
   * Set when this is not a first run but a recovery — the folder they chose has
   * gone. Shown instead of the first-run wording.
   */
  reason?: string | null
  /** They picked a folder and it has been written to the config. */
  onAccepted: () => void
  /** Not now: nothing is written, so this returns on the next launch. */
  onSkip: () => void
}

/**
 * Asked once, on first launch: where do recorded classes go on this computer?
 *
 * This is deliberately shaped like a permission prompt rather than a setting.
 * A recording is the one thing Zpot puts on somebody's disk without being
 * asked again afterwards, and a host who is about to record ninety people
 * should have agreed to where that file lands before the class starts — not
 * discovered a folder picker halfway through a lesson, which is where this
 * question used to live.
 *
 * It is not a wall. Skipping costs nothing and writes nothing, so the question
 * comes back next launch and recordings fall back to Videos/Zpot in the
 * meantime; blocking the whole app over a question that only matters to hosts
 * who record would be worse than asking twice.
 *
 * On supported browsers this uses the File System Access API. Other browsers
 * skip this screen and ask for a file when a recording starts.
 */
export function RecordingsFolderScreen({ suggested, reason, onAccepted, onSkip }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function choose() {
    setBusy(true)
    setError(null)
    try {
      const folder = await window.bell.recording.chooseFolder()
      // null means they closed the macOS dialog. Nothing has been written, so
      // this screen simply stays up — which is what makes "accept" mean accept.
      if (folder) onAccepted()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That folder could not be used.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="lobby">
      <div className="lobby-card">
        <div className="wordmark">
          <Logo className="wordmark-icon" />
          <div>
            <h1>Zpot</h1>
            <p>{reason ? 'Recordings need somewhere to go.' : 'One thing before you start.'}</p>
          </div>
        </div>

        <div className="consent">
          <FolderIcon className="consent-mark" />
          <div>
            <strong>
              {reason ?? 'Where should Zpot keep the classes you record?'}
            </strong>
            <span>
              Recorded classes are saved on this computer and nowhere else — nothing is uploaded.
              Pick the folder once and every recording goes there, so you are never asked in the
              middle of a lesson.
            </span>
          </div>
        </div>

        {error && <p className="field-error">{error}</p>}

        <div className="role-row">
          <button className="role-btn primary" disabled={busy} onClick={choose}>
            <strong>{busy ? 'Choosing…' : 'Choose a folder'}</strong>
            <span>Opens your {isBrowser ? "browser's" : "Mac's"} folder picker</span>
          </button>
        </div>

        <button className="link consent-skip" onClick={onSkip}>
          Not now — use {suggested}
        </button>

        <p className="lobby-note">
          You can change this later from the lobby, before a class starts. Zpot will not ask again
          once you have chosen.
        </p>
      </div>
    </section>
  )
}
