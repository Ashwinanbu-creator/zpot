import { useEffect, useState } from 'react'
import type { UpdateState } from '../types'

/**
 * Shown in the lobby only — never during a class.
 *
 * A new version downloads quietly in the background and then waits. It applies
 * when someone quits Zpot anyway, so most people never see this at all; the
 * button is only here for the person who would rather not wait. Nothing about
 * an update is ever allowed to interrupt ninety people mid-lesson.
 */
export function UpdateBanner() {
  const [state, setState] = useState<UpdateState>({ status: 'idle' })

  useEffect(() => {
    window.bell.updateState().then(setState).catch(() => undefined)
    return window.bell.onUpdateState(setState)
  }, [])

  if (state.status === 'ready') {
    return (
      <div className="update ready">
        <div>
          <strong>Zpot {state.version} is ready</strong>
          <span>It will install by itself next time you quit.</span>
        </div>
        <button className="btn accent" onClick={() => window.bell.installUpdate()}>
          Restart now
        </button>
      </div>
    )
  }

  if (state.status === 'downloading') {
    return (
      <div className="update">
        <div>
          <strong>Downloading Zpot {state.version}</strong>
          <span>{state.percent ?? 0}% — you can carry on, this happens in the background.</span>
        </div>
      </div>
    )
  }

  return null
}
