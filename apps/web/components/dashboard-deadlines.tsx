import Link from 'next/link'
import { useEffect, useState } from 'react'
import { dateInZone, taskContext, type Project, type WorkPage } from '@nexus/core/projects'
import { api } from './api'

type Props = { timezone: string; snapshot: string; offline: boolean }
type Loaded = { projects: Project[]; checkedAt: string; limited: boolean }

export function DashboardDeadlines({ timezone, snapshot, offline }: Props) {
  const [loaded, setLoaded] = useState<Loaded>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (offline) return
    let active = true
    async function read() {
      try {
        const projects = new Map<string, Project>()
        let offset: number | null = 0
        for (let i = 0; i < 3 && offset !== null; i++) {
          const page: WorkPage = await api<WorkPage>('tasks?offset=' + offset)
          if (!active) return
          page.items.forEach((project) => projects.set(project.id, project))
          offset = page.next
        }
        setLoaded({ projects: [...projects.values()], checkedAt: new Date().toISOString(), limited: offset !== null })
        setFailed(false)
      } catch {
        if (active) setFailed(true)
      }
    }
    void read()
    return () => { active = false }
  }, [attempt, offline, snapshot])
  const context = loaded && taskContext(loaded.projects, dateInZone(timezone))
  const format = (value: string) => new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value))
  const upcoming = context?.focus.filter((task) => task.dueOn)
  return (
    <section className="card" aria-label="Ближайшие сроки">
      <div className="row"><h2>Ближайшие сроки</h2><Link className="action" href="/tasks">Все задачи</Link></div>
      {(offline || failed) && <p className="notice">{loaded ? 'Показаны последние полученные сроки.' : 'Не удалось получить сроки.'}
        {!offline && <button className="ghost" onClick={() => setAttempt((n) => n + 1)}>Повторить</button>}
      </p>}
      {!loaded && !offline && !failed && <p role="status">Загрузка задач…</p>}
      {loaded && context && (
        <>
          <p className="muted">Просрочено: {context.overdue} · Сегодня: {context.dueToday}</p>
          {upcoming?.length ? upcoming.map((task) => (
            <div className="event" key={task.taskId}>
              <div><Link href={'/projects?id=' + task.projectId + '&tab=tasks#task-' + task.taskId}>{task.title}</Link>
                <small>{task.projectName} · <time dateTime={task.dueOn!}>{format(task.dueOn!)}</time></small>
              </div>
            </div>
          )) : <p className="muted">Нет открытых задач с указанным сроком.</p>}
          {loaded.limited && <p className="muted">Показана часть проектов. Полная доска доступна в разделе «Задачи».</p>}
          <small>Обновлено: <time dateTime={loaded.checkedAt}>{new Date(loaded.checkedAt).toLocaleString('ru-RU', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' })}</time></small>
        </>
      )}
    </section>
  )
}
