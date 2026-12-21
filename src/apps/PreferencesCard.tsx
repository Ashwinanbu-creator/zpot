import { MonitorIcon, MoonIcon, SunIcon } from '../components/Icons'
import { askNotificationPermission, setPrefs, usePrefs, type Prefs } from '../lib/reminders'
import { themeStore, useStore, type MeetingMode } from '../lib/workspaceStore'

/** Settings → Preferences: calendar defaults, appearance and reminders. */
export function PreferencesCard({ title = 'Preferences', hideAppearance = false }: { title?: string; hideAppearance?: boolean } = {}) {
  const p = usePrefs()
  const theme = useStore(themeStore)

  const toggle = async (key: keyof Prefs) => {
    const next = !p[key]
    if (next) await askNotificationPermission()
    setPrefs({ [key]: next } as Partial<Prefs>)
  }

  return (
    <section className="s-card s-prefs">
      <div className="s-prefs-head">
        <h2>{title}</h2>
      </div>

      <div className="s-pref-row">
        <div>
          <strong>Reminder</strong>
          <small>How long before a scheduled meeting, class or watch party Zpot notifies you.</small>
        </div>
        <select
          className="s-select s-pref-select"
          value={p.reminder}
          onChange={(e) => setPrefs({ reminder: Number(e.target.value) })}
          aria-label="Reminder"
        >
          <option value={0}>No reminder</option>
          {[5, 10, 15, 30, 60].map((m) => (
            <option key={m} value={m}>
              {m === 60 ? '1 hour before' : `${m} minutes before`}
            </option>
          ))}
        </select>
      </div>

      {!hideAppearance && (
      <div className="s-pref-row">
        <div>
          <strong>Appearance</strong>
          <small>“System” follows your computer’s setting.</small>
        </div>
        <div className="s-pref-seg" role="radiogroup" aria-label="Appearance">
          {(
            [
              ['light', 'Light', SunIcon],
              ['dark', 'Dark', MoonIcon],
              ['system', 'System', MonitorIcon],
            ] as const
          ).map(([v, label, Icon]) => (
            <button key={v} role="radio" aria-checked={theme === v} className={theme === v ? 'on' : ''} onClick={() => themeStore.set(v)}>
              <Icon className="ico" /> {label}
            </button>
          ))}
        </div>
      </div>
      )}

      <PrefToggle
        title="Meeting reminders"
        hint="Turning a reminder on will ask for notification permission once."
        on={p.meetingReminders}
        onToggle={() => void toggle('meetingReminders')}
      />
      <PrefToggle
        title="“Starting now” alert"
        hint="A second nudge when the session begins. Click it to start."
        on={p.startAlert}
        onToggle={() => void toggle('startAlert')}
      />
      <PrefToggle
        title="Task due reminders"
        hint="Remind me at 9 AM on the day an open task is due."
        on={p.taskReminders}
        onToggle={() => void toggle('taskReminders')}
      />
    </section>
  )
}

export function PrefToggle({ title, hint, on, onToggle }: { title: string; hint: string; on: boolean; onToggle: () => void }) {
  return (
    <div className="s-pref-row">
      <div>
        <strong>{title}</strong>
        <small>{hint}</small>
      </div>
      <button className={`s-switch${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label={title} onClick={onToggle}>
        <i />
      </button>
    </div>
  )
}
