import { CAPTION_LANGUAGES } from '../lib/captions'
import type { CaptionLine } from '../types'

type Props = {
  /**
   * The one line to show, already chosen and — where the reader asked for it —
   * already translated.
   *
   * Picking the line moved out of here when subtitles arrived: which line is
   * current depends on whether a translation has come back yet, and that is
   * useSubtitles' business rather than the band's.
   */
  line: CaptionLine | null
  /** Hidden entirely when captions are off, rather than left as an empty strip. */
  on: boolean
  /** Something is wrong with this client's own recogniser. */
  notice?: string | null
  /**
   * Whether that notice is terminal. A recoverable one is a status — the engine
   * is still retrying — and must not be dressed as a dead end, or a host will
   * switch captions off over a ten-second blip.
   */
  unavailable?: boolean
  spokenLanguage?: { value: string; change: (tag: string) => void }
}

/**
 * How much of a long sentence is kept on screen.
 *
 * One line means a limit, and the limit has to bite at the *start* of the
 * sentence rather than the end: the newest words are the ones being spoken and
 * the ones worth reading. CSS cannot truncate from the left without a
 * right-to-left hack that breaks Tamil and Hindi, so it is done here, in
 * characters.
 */
const MAX_CHARS = 150

/**
 * The caption band, under the stage.
 *
 * **It sits outside the captured rectangle, and that is a requirement rather
 * than a layout choice.** On the host's screen everything inside `.ws-frame` is
 * read by the compositor and encoded into the track the whole class watches.
 * Captions drawn there would be burned into the picture — and then drawn *again*
 * by each participant's own client from the data channel, giving everyone two
 * copies of every line, one of them permanently baked into the recording at the
 * host's choice of size and language.
 *
 * Keeping the band here means every client renders its own: the host can turn
 * captions off locally without taking them away from the class, a participant
 * can have them on when the host does not, and the recording stays clean with
 * the transcript alongside it as a `.vtt` instead.
 *
 * **One line, not a transcript.** Captions are read at a glance while watching
 * something else, and a growing stack of past sentences pushes the live one
 * around and takes height from the workspace. So this shows the newest line and
 * only the newest line, in a single row of fixed height. Everything said is
 * still kept — it goes into the `.vtt` beside a recording, which is where a
 * transcript belongs.
 *
 * An unsettled line is dimmed. Speech recognition revises its guess as a
 * sentence goes on, and showing a half-formed line at full strength invites
 * people to read something that is about to change under them.
 */
export function CaptionBar({ line, on, notice, unavailable, spokenLanguage }: Props) {
  if (!on) return null

  const text = line && line.text.length > MAX_CHARS
    ? `…${line.text.slice(-MAX_CHARS)}`
    : line?.text

  return (
    <div className="captions" aria-live="polite" aria-atomic="true">
      {spokenLanguage && (
        <select className="caption-spoken" aria-label="Language you speak" title="Language you speak"
          value={spokenLanguage.value} onChange={(event) => spokenLanguage.change(event.target.value)}>
          {!CAPTION_LANGUAGES.some(l => l.tag === spokenLanguage.value) && (
            <option value={spokenLanguage.value}>{spokenLanguage.value}</option>
          )}
          {CAPTION_LANGUAGES.map(l => <option key={l.tag} value={l.tag}>Mic · {l.label}</option>)}
        </select>
      )}
      {line ? (
        <p className={`caption-line${line.final ? '' : ' interim'}`}>
          <span className="caption-who">{line.from}</span>
          <span className="caption-text">{text}</span>
        </p>
      ) : notice ? null : (
        <p className="caption-idle">Listening…</p>
      )}

      {/* Beside the line rather than instead of it.
          
          This used to be shown only when there was nothing to read, on the
          principle that a live caption outranks a complaint about the
          recogniser. That was wrong in one case that matters: the first time
          somebody picks a language the desktop app fetches a translation model
          of several hundred megabytes, and during that wait there are captions
          — untranslated ones. Hiding the progress behind them left the reader
          watching subtitles sit stubbornly in the wrong language with nothing
          on screen to say why, or for how much longer. So when there is a line
          the notice shrinks to a pill at the end of the strip; when there is
          not, it has the strip to itself. The band's height never changes
          either way. */}
      {notice && (
        <p
          className={`caption-notice${unavailable ? ' dead' : ' trying'}${line ? ' beside' : ''}`}
          role="status"
        >
          {notice}
        </p>
      )}
    </div>
  )
}
