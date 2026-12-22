import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import './apps.css'
import { addTask, removeTask, tasksStore, updateTask, useStore, ymd, type Task } from '../lib/workspaceStore'
import { CalendarIcon, CheckIcon, EditIcon, PlusIcon, TasksIcon, TrashIcon, VideoIcon } from '../components/Icons'

type Filter = 'all' | 'today' | 'upcoming' | 'done'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'done', label: 'Done' },
]

const PRIO_RANK: Record<Task['priority'], number> = { high: 0, normal: 1, low: 2 }

/** "Today", "Tomorrow", "Yesterday", "Mon 3 Feb", "3 Feb 2027". */
function dueLabel(due: string, today: string): string {
  const [y, m, d] = due.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const [ty, tm, td] = today.split('-').map(Number)
  const diff = Math.round((date.getTime() - new Date(ty, tm - 1, td).getTime()) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff === -1) return 'Yesterday'
  const sameYear = y === ty
  return date.toLocaleDateString(undefined, {
    weekday: Math.abs(diff) < 7 ? 'short' : undefined,
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
  })
}

function sortTasks(a: Task, b: Task): number {
  if (a.done !== b.done) return a.done ? 1 : -1
  // Dated tasks first, soonest first; then priority; then newest.
  if (a.due !== b.due) {
    if (!a.due) return 1
    if (!b.due) return -1
    return a.due.localeCompare(b.due)
  }
  if (a.priority !== b.priority) return PRIO_RANK[a.priority] - PRIO_RANK[b.priority]
  return b.createdAt - a.createdAt
}

export function TasksPage() {
  const tasks = useStore(tasksStore)
  const today = ymd()
  const [filter, setFilter] = useState<Filter>('all')
  const tabs = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = tabs.current!
    const active = bar.querySelector<HTMLButtonElement>('[aria-selected="true"]')!
    const align = () => {
      bar.style.setProperty('--tab-x', active.offsetLeft + 'px')
      bar.style.setProperty('--tab-width', active.offsetWidth + 'px')
    }
    align()
    const observer = new ResizeObserver(align)
    bar.querySelectorAll('button').forEach(button => observer.observe(button))
    return () => observer.disconnect()
  }, [filter])
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const [priority, setPriority] = useState<Task['priority']>('normal')

  const counts = useMemo(() => {
    const open = tasks.filter((t) => !t.done)
    return {
      all: tasks.length,
      open: open.length,
      today: open.filter((t) => t.due && t.due <= today).length,
      dueToday: open.filter((t) => t.due === today).length,
      overdue: open.filter((t) => t.due && t.due < today).length,
      upcoming: open.filter((t) => t.due > today).length,
      done: tasks.length - open.length,
    }
  }, [tasks, today])

  const visible = useMemo(() => {
    const pick = tasks.filter((t) => {
      switch (filter) {
        case 'today':
          return !t.done && !!t.due && t.due <= today
        case 'upcoming':
          return !t.done && t.due > today
        case 'done':
          return t.done
        default:
          return true
      }
    })
    return [...pick].sort(sortTasks)
  }, [tasks, filter, today])

  const submit = () => {
    const text = title.trim()
    if (!text) return
    // Adding while looking at "Today" with no date set: date it today so it doesn't vanish.
    const when = due || (filter === 'today' ? today : '')
    addTask(text, { due: when, priority })
    setTitle('')
    setDue('')
    setPriority('normal')
    if (filter === 'done') setFilter('all')
  }

  const segCount = (f: Filter) =>
    f === 'all' ? counts.all : f === 'today' ? counts.today : f === 'upcoming' ? counts.upcoming : counts.done

  const openList = visible.filter((t) => !t.done)
  const doneList = filter === 'all' ? visible.filter((t) => t.done) : []
  const mainList = filter === 'all' ? openList : visible

  return (
    <div className="s-page a-tasks">
      <div className="s-head">
        <div>
          <h1>Tasks</h1>
          <p>
            <span className="a-count">{counts.open}</span> open
            <span className="a-dot-sep" />
            <span className="a-count">{counts.dueToday}</span> due today
            {counts.overdue > 0 && (
              <>
                <span className="a-dot-sep" />
                <span className="a-count" style={{ color: 'var(--s-red)' }}>
                  {counts.overdue}
                </span>{' '}
                overdue
              </>
            )}
            <span className="a-dot-sep" />
            <span className="a-count">{counts.done}</span> done
          </p>
        </div>
      </div>

      <form
        className="a-quick"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <PlusIcon className="ico" />
        <input
          className="a-quick-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Add a task and press Enter"
          aria-label="New task title"
        />
        <div className="a-quick-opts">
          <input
            type="date"
            className="s-input"
            value={due}
            onChange={(e) => setDue(e.target.value)}
            aria-label="Due date"
            title="Due date"
          />
          <select
            className="s-select"
            value={priority}
            onChange={(e) => setPriority(e.target.value as Task['priority'])}
            aria-label="Priority"
            title="Priority"
          >
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
          <button type="submit" className="s-btn primary sm" disabled={!title.trim()}>
            Add
          </button>
        </div>
      </form>

      <div className="a-toolbar">
        <div ref={tabs} className="s-seg task-filters" role="tablist" aria-label="Filter tasks">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              className={filter === f.id ? 'on' : ''}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              <span className="a-seg-count">{segCount(f.id)}</span>
            </button>
          ))}
        </div>
        {counts.done > 0 && filter === 'done' && (
          <button
            type="button"
            className="s-btn ghost sm danger"
            onClick={() => {
              if (window.confirm(`Delete ${counts.done} completed task${counts.done === 1 ? '' : 's'}?`)) {
                tasksStore.set((list) => list.filter((t) => !t.done))
              }
            }}
          >
            <TrashIcon className="ico" />
            Clear completed
          </button>
        )}
      </div>

      <div key={filter} className="s-card a-task-card">
        {visible.length === 0 ? (
          <div className="s-empty">
            <TasksIcon className="ico" />
            <strong>{emptyTitle(filter)}</strong>
            <span>{emptyHint(filter)}</span>
          </div>
        ) : (
          <>
            {mainList.length > 0 && (
              <ul className="a-task-list">
                {mainList.map((t) => (
                  <TaskRow key={t.id} task={t} today={today} />
                ))}
              </ul>
            )}
            {doneList.length > 0 && (
              <>
                <div className="a-section-label">Completed · {doneList.length}</div>
                <ul className="a-task-list">
                  {doneList.map((t) => (
                    <TaskRow key={t.id} task={t} today={today} />
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function emptyTitle(f: Filter) {
  switch (f) {
    case 'today':
      return 'Nothing due today'
    case 'upcoming':
      return 'Nothing coming up'
    case 'done':
      return 'No completed tasks yet'
    default:
      return 'No tasks yet'
  }
}

function emptyHint(f: Filter) {
  switch (f) {
    case 'done':
      return 'Tick a task off and it will show up here.'
    case 'upcoming':
      return 'Tasks with a due date after today appear here.'
    default:
      return 'Type above and press Enter to add one.'
  }
}

function TaskRow({ task, today }: { task: Task; today: string }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(task.title)

  const startEdit = () => {
    setDraft(task.title)
    setEditing(true)
  }
  const commit = () => {
    const text = draft.trim()
    if (text && text !== task.title) updateTask(task.id, { title: text })
    setEditing(false)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') commit()
    else if (e.key === 'Escape') setEditing(false)
  }

  const overdue = !task.done && !!task.due && task.due < today
  const isToday = !task.done && task.due === today

  return (
    <li className={`a-task${task.done ? ' done' : ''}`}>
      <button
        type="button"
        className={`a-check${task.done ? ' on' : ''}`}
        role="checkbox"
        aria-checked={task.done}
        aria-label={task.done ? `Mark "${task.title}" as not done` : `Mark "${task.title}" as done`}
        title={task.done ? 'Mark as not done' : 'Mark as done'}
        onClick={() => updateTask(task.id, { done: !task.done })}
      >
        <CheckIcon className="ico" />
      </button>

      <div className="a-task-body">
        {editing ? (
          <input
            className="s-input a-task-edit"
            value={draft}
            autoFocus
            aria-label="Task title"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={onKey}
          />
        ) : (
          <span className="a-task-title" onDoubleClick={startEdit} title="Double-click to edit">
            {task.title}
          </span>
        )}
        <div className="a-task-meta">
          {task.due && (
            <span className={`s-badge${overdue ? ' red' : isToday ? ' blue' : ''}`}>
              <CalendarIcon className="ico" />
              {overdue ? `Overdue · ${dueLabel(task.due, today)}` : dueLabel(task.due, today)}
            </span>
          )}
          {task.priority === 'high' && <span className="s-badge amber">High priority</span>}
          {task.priority === 'low' && <span className="s-badge">Low priority</span>}
          {task.meeting && (
            <span className="s-badge violet" title={`Added during ${task.meeting.name}`}>
              <VideoIcon className="ico" />
              From {task.meeting.name}
            </span>
          )}
        </div>
      </div>

      <div className="a-task-actions">
        <button type="button" className="s-icon-btn edit" title="Edit title" aria-label="Edit task title" onClick={startEdit}>
          <EditIcon className="ico" />
        </button>
        <button type="button" className="s-icon-btn" title="Delete task" aria-label="Delete task" onClick={() => removeTask(task.id)}>
          <TrashIcon className="ico" />
        </button>
      </div>
    </li>
  )
}
