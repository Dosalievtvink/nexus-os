import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import { CalendarDays, ChevronRight, Flag, Milestone as MilestoneIcon, Plus } from 'lucide-react'
import { stages, priorities, type Project, type Stage, type Task, type Priority } from '@nexus/core/projects'
import type { Controls } from './work-editor'

export const formatDay = (date: string) => date.split('-').reverse().join('.')
export function DueLabel({
  date,
  today,
  closed = false,
}: {
  date: string | null
  today: string
  closed?: boolean
}) {
  if (!date) return null
  const late = !closed && date < today
  return (
    <span className={'workDue ' + (late ? 'late' : '')}>
      <CalendarDays size={13} />
      {late ? 'Просрочено · ' : ''}
      {date === today ? 'Сегодня' : formatDay(date)}
    </span>
  )
}
export function PriorityLabel({ level }: { level: Priority | null }) {
  return level ? (
    <span className={'priority ' + level}>
      <Flag size={12} />
      {priorities[level]}
    </span>
  ) : null
}

export function Board({
  projects,
  controls,
  global = false,
  onDragChange,
  taskFocus,
}: {
  projects: Project[]
  controls: Controls
  global?: boolean
  onDragChange?: (active: boolean) => void
  taskFocus?: (projects: Project[]) => ReactNode
}) {
  useEffect(() => {
    const target = window.location.hash.slice(1)
    if (target.startsWith('task-')) document.getElementById(target)?.scrollIntoView({ block: 'center' })
  }, [])
  const [filter, setFilter] = useState('')
  const [q, setQ] = useState('')
  const [drag, setDrag] = useState<{ p: Project; task: Task }>()
  const [over, hover] = useState<Stage>()
  const scope = filter ? projects.filter((project) => project.id === filter) : projects
  const items = scope
    .flatMap((p) => p.tasks.map((task) => ({ p, task })))
    .filter(({ task }) => task.title.toLowerCase().includes(q.trim().toLowerCase()))
  const current = projects.find((p) => p.id === filter) ?? projects[0]
  const readonly = !current || !!current.archived_at
  async function move(p: Project, task: Task, stage: Stage) {
    if (controls.disabled || p.archived_at || stage === task.stage) return
    try {
      await controls.execute({
        action: 'task.move',
        id: task.id,
        project_id: p.id,
        revision: p.revision,
        stage,
      })
    } catch {
      /* The workspace keeps the failed operation visible. */
    }
  }
  const clear = () => {
    onDragChange?.(false)
    setDrag(undefined)
    hover(undefined)
  }
  return (
    <div className="stack">
      <div className="workToolbar">
        <input
          aria-label="Поиск задач"
          type="search"
          placeholder="Поиск задач"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {global && (
          <select value={filter} aria-label="Фильтр по проекту" onChange={(e) => setFilter(e.target.value)}>
            <option value="">Все проекты</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        {!readonly && (
          <button
            className="primary"
            disabled={controls.disabled}
            onClick={() => controls.edit({ kind: 'task', project: current })}
          >
            <Plus size={17} />
            Новая задача
          </button>
        )}
      </div>
      {!current ? (
        <Link href="/projects?new=1" className="action">
          Создать первый проект <ChevronRight size={15} />
        </Link>
      ) : null}
      {taskFocus?.(scope)}
      <div className="kanban">
        {(Object.keys(stages) as Stage[]).map((stage) => {
          const cards = items.filter((x) => x.task.stage === stage)
          return (
            <section
              className={'lane ' + stage + (over === stage ? ' over' : '')}
              key={stage}
              aria-label={stages[stage]}
              onDragOver={(e) => {
                if (drag) {
                  e.preventDefault()
                  hover(stage)
                }
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (drag) void move(drag.p, drag.task, stage)
                clear()
              }}
            >
              <h3>
                <i />
                {stages[stage]} <b>{cards.length}</b>
              </h3>
              {cards.map(({ p, task }) => {
                const milestone = p.milestones.find((m) => m.id === task.milestone_id)
                return (
                  <article
                    key={task.id}
                    id={'task-' + task.id}
                    className="taskCard"
                    draggable={!controls.disabled && !p.archived_at}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', task.id)
                      onDragChange?.(true)
                      setDrag({ p, task })
                    }}
                    onDragEnd={clear}
                  >
                    {global && (
                      <Link className="taskProject" href={'/projects?id=' + p.id + '&tab=tasks'}>
                        {p.name}
                      </Link>
                    )}
                    <button
                      className="taskName"
                      disabled={!!p.archived_at}
                      onClick={() => controls.edit({ kind: 'task', project: p, task })}
                    >
                      {task.title}
                    </button>
                    {task.description && <p>{task.description}</p>}
                    {milestone && (
                      <small>
                        <MilestoneIcon size={14} /> {milestone.title}
                      </small>
                    )}
                    <div className="workMeta">
                      <PriorityLabel level={task.priority} />
                      <DueLabel date={task.due_on} today={controls.today} closed={stage === 'done'} />
                    </div>
                    {!p.archived_at && (
                      <select
                        aria-label={'Статус задачи · ' + task.title}
                        value={stage}
                        disabled={controls.disabled}
                        onChange={(e) => void move(p, task, e.target.value as Stage)}
                      >
                        {Object.entries(stages).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    )}
                  </article>
                )
              })}
              {!cards.length && <div className="laneEmpty">{q ? 'Нет совпадений' : 'Задач пока нет'}</div>}
            </section>
          )
        })}
      </div>
    </div>
  )
}

export function Roadmap({ project: p, controls }: { project: Project; controls: Controls }) {
  const unplanned = p.tasks.filter((t) => !t.milestone_id)
  return (
    <section className="card">
      <div className="row">
        <h2>Дорожная карта</h2>
        {!p.archived_at && (
          <button
            className="ghost"
            disabled={controls.disabled}
            onClick={() => controls.edit({ kind: 'milestone', project: p })}
          >
            <Plus size={15} />
            Новый этап
          </button>
        )}
      </div>
      {p.milestones.map((m) => {
        const tasks = p.tasks.filter((t) => t.milestone_id === m.id)
        return (
          <div className={'milestone ' + (m.completed ? 'finished' : '')} key={m.id}>
            <div className="workMeta">
              <strong>{m.title}</strong>
              <span>{m.completed ? 'Завершён' : 'В плане'}</span>
              <DueLabel date={m.due_on} today={controls.today} closed={m.completed} />
            </div>
            <p className="muted">
              {tasks.length
                ? 'Выполнено задач · ' +
                  tasks.filter((t) => t.stage === 'done').length +
                  ' из ' +
                  tasks.length
                : 'Нет привязанных задач'}
            </p>
            {tasks.map((t) => (
              <button
                className="roadTask"
                key={t.id}
                disabled={!!p.archived_at}
                onClick={() => controls.edit({ kind: 'task', project: p, task: t })}
              >
                {t.title}
                <small>{stages[t.stage]}</small>
              </button>
            ))}
            {!p.archived_at && (
              <div className="buttons">
                <button
                  className="action"
                  onClick={() => controls.edit({ kind: 'milestone', project: p, milestone: m })}
                >
                  Изменить этап
                </button>
                <button
                  className="action"
                  onClick={() => controls.edit({ kind: 'task', project: p, milestoneId: m.id })}
                >
                  <Plus size={14} />
                  Добавить задачу
                </button>
              </div>
            )}
          </div>
        )
      })}
      {!p.milestones.length && <p className="empty">Добавьте этап, чтобы сгруппировать задачи по срокам.</p>}
      {unplanned.length > 0 && (
        <Link className="action" href={'/projects?id=' + p.id + '&tab=tasks'}>
          Задачи без этапа · {unplanned.length} <ChevronRight size={14} />
        </Link>
      )}
    </section>
  )
}
