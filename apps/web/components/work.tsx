'use client'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Archive,
  ChevronRight,
  FolderKanban,
  Layers3,
  ListTodo,
  Plus,
  Search,
  CheckCircle2,
} from 'lucide-react'
import type { Dashboard } from '@nexus/core'
import {
  activeStates,
  dateInZone,
  priorities,
  projectStates,
  type Project,
  type Command,
  type WorkPage,
  type WorkResult,
} from '@nexus/core/projects'
import { api, Failure } from './api'
import { WorkEditor, type Controls, type Editor } from './work-editor'
import { Detail, ProjectStatus } from './project-detail'
import { Board, DueLabel, PriorityLabel } from './work-board'

function ProjectList({
  projects,
  controls,
  archive,
}: {
  projects: Project[]
  controls: Controls
  archive: boolean
}) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [priority, setPriority] = useState('')
  const [category, setCategory] = useState('')
  const shown = projects.filter((p) => Boolean(p.archived_at) === archive)
  const active = shown.filter((p) => p.status && activeStates.includes(p.status)).length
  const unknown = shown.filter((p) => p.status === null).length
  const categories = [...new Set(shown.map((p) => p.category).filter(Boolean))].sort()
  const filtered = shown
    .filter(
      (p) =>
        (!status || status === (p.status ?? 'none')) &&
        (!priority || p.priority === priority) &&
        (!category || category === p.category) &&
        [p.name, p.category, p.description].some((value) =>
          value.toLowerCase().includes(search.trim().toLowerCase()),
        ),
    )
    .sort(
      (a, b) =>
        (a.due_on ?? '9999-12-31').localeCompare(b.due_on ?? '9999-12-31') ||
        a.name.localeCompare(b.name, 'ru'),
    )
  return (
    <>
      <div className="workTitle">
        <div>
          <h1>{archive ? 'Архив проектов' : 'Проекты'}</h1>
          <p className="muted">
            {archive
              ? 'Можно восстановить вместе с задачами и связями'
              : shown.length +
                ' всего' +
                (unknown < shown.length ? ' · ' + active + ' активных' : '') +
                (unknown ? ' · ' + unknown + ' без статуса' : '')}
          </p>
        </div>
        <div className="buttons">
          <Link className="ghost" href={archive ? '/projects' : '/projects?archive=1'}>
            {archive ? (
              <>
                <FolderKanban size={16} />
                Все проекты
              </>
            ) : (
              <>
                <Archive size={16} />
                Архив · {projects.length - shown.length}
              </>
            )}
          </Link>
          {!archive && (
            <button
              className="primary"
              disabled={controls.disabled}
              onClick={() => controls.edit({ kind: 'project' })}
            >
              <Plus size={17} />
              Новый проект
            </button>
          )}
        </div>
      </div>
      <div className="workToolbar filtersBar">
        <div className="workSearch">
          <Search size={17} />
          <input
            type="search"
            value={search}
            placeholder="Поиск по проектам"
            aria-label="Поиск по проектам"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {!archive && (
          <select aria-label="По статусу" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Все статусы</option>
            <option value="none">Без статуса</option>
            {projectStates.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
        <select aria-label="По приоритету" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">Все приоритеты</option>
          {Object.entries(priorities).map(([key, label]) => (
            <option value={key} key={key}>
              {label}
            </option>
          ))}
        </select>
        <select aria-label="По категории" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Все категории</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      {!filtered.length ? (
        <section className="card empty">
          {!shown.length ? (archive ? 'Архив пуст' : 'Создайте первый проект') : 'Совпадений нет'}
        </section>
      ) : (
        <div className="projectList">
          {filtered.map((p) => (
            <Link
              key={p.id}
              className="projectLink"
              href={'/projects?id=' + p.id}
              aria-label={'Открыть проект · ' + p.name}
            >
              <span className="projectGlyph">
                <Layers3 size={20} />
              </span>
              <div className="projectMain">
                <strong>{p.name}</strong>
                <small>{p.category || 'Без категории'}</small>
              </div>
              <div className="projectMeta">
                <div className="workMeta">
                  <ProjectStatus value={p.status} />
                  <PriorityLabel level={p.priority} />
                </div>
                <div className="workMeta">
                  <DueLabel
                    date={p.due_on}
                    today={controls.today}
                    closed={archive || p.status === 'Completed'}
                  />
                  <span className="taskCount">
                    {p.total && p.open === 0 ? <CheckCircle2 size={14} /> : <ListTodo size={14} />}
                    {p.total ? p.total - p.open + ' из ' + p.total : 'Нет задач'}
                  </span>
                </div>
              </div>
              <ChevronRight size={17} className="muted" />
            </Link>
          ))}
        </div>
      )}
    </>
  )
}

type Props = { section: 'projects' | 'tasks'; data: Dashboard; reload: () => Promise<void>; offline: boolean }

export default function Work(props: Props) {
  const params = useSearchParams()
  const id = props.section === 'projects' ? (params.get('id') ?? '') : ''
  return <Workspace key={props.section + id} {...props} id={id} />
}

function Workspace({ section, data, reload, offline, id }: Props & { id: string }) {
  const router = useRouter()
  const params = useSearchParams()
  const [projects, setProjects] = useState<Project[]>()
  const [readError, setReadError] = useState('')
  const [writeError, setWriteError] = useState('')
  const [editor, setEditor] = useState<Editor>()
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const pending = useRef<{ key: string; body: string } | undefined>(undefined)
  const lock = useRef(false)
  const opened = useRef(false)
  const list = section === 'tasks'
  const create = params.get('new') === '1'
  const archive = params.get('archive') === '1'
  const load = useCallback(async () => {
    const rows: Project[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const query = new URLSearchParams({ offset: String(offset) })
      if (id) query.set('id', id)
      const response: WorkPage = await api<WorkPage>(section + '?' + query)
      rows.push(...response.items)
      offset = response.next
    }
    return rows
  }, [id, section])
  const seq = useRef(0)
  const refresh = useCallback(async () => {
    const token = ++seq.current
    try {
      const rows = await load()
      if (seq.current === token) {
        setProjects(rows)
        setReadError('')
      }
    } catch (e) {
      if (seq.current !== token) return
      if (e instanceof Failure && ['AUTH', 'DENIED', 'MISSING', 'CONFIG'].includes(e.code))
        setProjects(undefined)
      setReadError(e instanceof Error ? e.message : 'Не удалось загрузить проекты')
    }
  }, [load])
  // A write refreshes both views itself. A background snapshot must not cancel that read.
  useEffect(() => {
    if (!lock.current) void refresh()
  }, [refresh, data.fetchedAt, retry])
  useEffect(
    () => () => {
      seq.current++
    },
    [],
  )
  useEffect(() => {
    if (!create) {
      opened.current = false
      return
    }
    if (!projects || opened.current) return
    opened.current = true
    if (list) {
      if (projects[0]) setEditor({ kind: 'task', project: projects[0] })
    } else setEditor({ kind: 'project' })
  }, [create, list, projects])
  const controls: Controls = {
    today: dateInZone(data.settings.timezone),
    disabled: busy || offline || !!readError,
    edit(dialog) {
      setEditor(dialog)
      setWriteError('')
    },
    async execute(command: Command) {
      if (lock.current) throw new Error('Дождитесь завершения записи.')
      lock.current = true
      setBusy(true)
      setWriteError('')
      try {
        const body = JSON.stringify(command)
        if (pending.current?.body !== body) pending.current = { key: crypto.randomUUID(), body }
        const result = await api<WorkResult>(
          command.action.startsWith('task.') ? 'tasks' : 'projects',
          'POST',
          { ...command, request_id: pending.current.key },
        )
        pending.current = undefined
        await Promise.all([refresh(), reload()])
        return result
      } catch (e) {
        if (
          e instanceof Failure &&
          ['PROJECT_CONFLICT', 'MISSING', 'ARCHIVED', 'AUTH', 'DENIED'].includes(e.code)
        ) {
          await Promise.all([refresh(), reload()])
        }
        if (!editor) setWriteError(e instanceof Error ? e.message : 'Ошибка сохранения')
        throw e
      } finally {
        lock.current = false
        setBusy(false)
      }
    },
  }
  function close(created?: string) {
    setEditor(undefined)
    if (created) router.replace('/projects?id=' + created)
    else if (create) router.replace('/' + section)
  }
  return (
    <div className="workRoot stack">
      {readError && (
        <div role="alert" className="notice">
          {readError}
          <button onClick={() => setRetry((n) => n + 1)}>Повторить</button>
          <Link href="/projects">К списку</Link>
        </div>
      )}
      {writeError && (
        <div role="alert" className="notice">
          {writeError}
          <button onClick={() => setWriteError('')}>Закрыть</button>
        </div>
      )}
      {!projects && !readError && <p role="status">Загрузка проектов…</p>}
      {projects &&
        (list ? (
          <>
            <div className="workTitle">
              <div>
                <h1>Доска задач</h1>
                <p className="muted">Открытых задач · {projects.reduce((n, p) => n + p.open, 0)}</p>
              </div>
              <Link className="ghost" href="/projects">
                <FolderKanban size={16} />К проектам
              </Link>
            </div>
            <Board controls={controls} projects={projects} global />
          </>
        ) : id ? (
          <Detail
            project={projects[0]}
            controls={controls}
            data={data}
            tab={params.get('tab') ?? 'overview'}
          />
        ) : (
          <ProjectList key={String(archive)} controls={controls} projects={projects} archive={archive} />
        ))}
      {editor && projects && (
        <WorkEditor
          item={editor}
          projects={projects}
          execute={controls.execute}
          disabled={controls.disabled}
          close={close}
        />
      )}
    </div>
  )
}
