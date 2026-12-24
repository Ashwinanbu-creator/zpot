import { useState } from 'react'

import { addTask, removeTask, tasksStore, updateTask, useStore, ymd, type Task } from '../../../src/lib/workspaceStore'

import { Empty, Sheet } from '../ui'
import { IconCheck, IconPlus, IconTasks, IconTrash } from '../icons'

const PRIORITY: Task['priority'][] = ['low', 'normal', 'high']

function dueLabel(due: string, today: string) {
  if (!due) return ''
  if (due === today) return 'Today'
  const t = new Date(today + 'T00:00')
  t.setDate(t.getDate() + 1)
  if (due === ymd(t)) return 'Tomorrow'
  return new Date(due + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function TasksTab() {
  const tasks = useStore(tasksStore)
  const [filter, setFilter] = useState<'open' | 'done'>('open')
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<Task | null>(null)
  const today = ymd()

  const shown = tasks
    .filter((t) => (filter === 'open' ? !t.done : t.done))
    .sort((a, b) => {
      if (filter === 'done') return b.createdAt - a.createdAt
      const pa = PRIORITY.indexOf(b.priority) - PRIORITY.indexOf(a.priority)
      if (pa) return pa
      return (a.due || '9999').localeCompare(b.due || '9999')
    })

  return (
    <div className="zm-scroll">
      <header className="zm-top"><h1>Tasks</h1></header>

      <form className="zm-add" onSubmit={(e) => {
        e.preventDefault()
        if (!draft.trim()) return
        addTask(draft)
        setDraft('')
        setFilter('open')
      }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a task" maxLength={200} enterKeyHint="done" />
        <button className="zm-btn primary round" disabled={!draft.trim()} aria-label="Add task"><IconPlus /></button>
      </form>

      <div className="zm-chips" role="tablist">
        <button role="tab" aria-selected={filter === 'open'} className={filter === 'open' ? 'on' : ''} onClick={() => setFilter('open')}>
          Open · {tasks.filter((t) => !t.done).length}
        </button>
        <button role="tab" aria-selected={filter === 'done'} className={filter === 'done' ? 'on' : ''} onClick={() => setFilter('done')}>
          Done · {tasks.filter((t) => t.done).length}
        </button>
      </div>

      {shown.length === 0 ? (
        <Empty icon={<IconTasks size={28} />} title={filter === 'open' ? 'No open tasks' : 'Nothing done yet'}
          body={filter === 'open' ? 'Add one above. Tasks sync with what you add in meetings on this phone.' : 'Tick a task to see it here.'} />
      ) : (
        <ul className="zm-list cards">
          {shown.map((t) => (
            <li key={t.id} className={`zm-row task ${t.done ? 'done' : ''}`}>
              <button className={`zm-check ${t.done ? 'on' : ''}`} aria-label={t.done ? 'Mark not done' : 'Mark done'}
                onClick={() => updateTask(t.id, { done: !t.done })}>
                <IconCheck size={14} />
              </button>
              <button className="zm-row-main as-btn" onClick={() => setEditing(t)}>
                <strong>{t.title}</strong>
                <span className="zm-meta">
                  {t.priority === 'high' && <em className="pri high">High</em>}
                  {t.due && <em className={t.due < today && !t.done ? 'late' : ''}>{dueLabel(t.due, today)}</em>}
                  {t.meeting && <em>{t.meeting.name}</em>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {editing && <TaskSheet task={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function TaskSheet({ task, onClose }: { task: Task; onClose: () => void }) {
  const [title, setTitle] = useState(task.title)
  const [due, setDue] = useState(task.due)
  const [priority, setPriority] = useState(task.priority)
  return (
    <Sheet title="Task" onClose={onClose}
      actions={<button className="zm-icon-btn danger" aria-label="Delete task" onClick={() => { removeTask(task.id); onClose() }}><IconTrash /></button>}>
      <form className="zm-form" onSubmit={(e) => {
        e.preventDefault()
        if (title.trim()) updateTask(task.id, { title: title.trim(), due, priority })
        onClose()
      }}>
        <label className="zm-field">
          <span>Title</span>
          <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="zm-field">
          <span>Due date</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <div className="zm-field">
          <span>Priority</span>
          <div className="zm-seg">
            {PRIORITY.map((p) => (
              <button type="button" key={p} className={priority === p ? 'on' : ''} onClick={() => setPriority(p)}>
                {p[0].toUpperCase() + p.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <button className="zm-btn primary block">Save</button>
      </form>
    </Sheet>
  )
}
