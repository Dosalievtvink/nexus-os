import Link from 'next/link'
import { taskContext, type Project } from '@nexus/core/projects'
import { formatDay } from './work-board'
import type { Controls } from './work-editor'

export function TaskFocus({ projects, today, projectId, controls }: { projects: Project[]; today: string; projectId?: string; controls?: Controls }) {
  const context = taskContext(projects, today)
  const first = context.focus[0]
  const draftProject = first ? projects.find((project) => project.id === first.projectId) : undefined
  const draftTitle = first ? Array.from('Уточнить следующий шаг: ' + first.title).slice(0, 60).join('') : ''
  const showDraft = context.overdue > 0 && first && draftProject && controls
    && !draftProject.tasks.some((task) => task.title === draftTitle)
  const briefing = context.overdue
    ? 'Начни с просроченной задачи:'
    : context.dueToday
      ? 'Начни с задачи на сегодня:'
      : context.nextDeadline
        ? 'Следующий срок у задачи:'
        : 'У открытых задач не указаны сроки. Первая по приоритету:'
  return (
    <section className="card taskFocus" aria-labelledby="taskFocusTitle">
      <h2 id="taskFocusTitle">Фокус задач</h2>
      <p className="muted">
        Просрочено: {context.overdue} · Сегодня: {context.dueToday}
        {context.nextDeadline ? ' · Следующий срок: ' + formatDay(context.nextDeadline) : ''}
      </p>
      <details>
        <summary>Сводка Эдит</summary>
        <p className="muted">По данным раздела «Задачи», в рамках текущего фильтра. Без ИИ-модели.</p>
        <Link href={'/vault?memory=1' + (projectId ? '&project=' + projectId : '')}>Память Эдит</Link>
        <p>
          {first ? (
            <>
              {briefing}{' '}
              <Link href={'/projects?id=' + first.projectId + '&tab=tasks#task-' + first.taskId}>
                Источник: {first.title}
              </Link>
            </>
          ) : 'В выбранных проектах нет открытых задач.'}
        </p>
        {showDraft && (
          <button className="ghost" type="button" disabled={controls.disabled} onClick={() =>
            controls.edit({ kind: 'task', project: draftProject, draftTitle })}>
            Подготовить задачу · без сохранения
          </button>
        )}
      </details>
      {context.focus.length > 0 && (
        <ul>
          {context.focus.map((task) => (
            <li key={task.taskId}>
              <Link href={'/projects?id=' + task.projectId + '&tab=tasks#task-' + task.taskId}>{task.title}</Link>
              <span className="muted"> · {task.projectName}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
