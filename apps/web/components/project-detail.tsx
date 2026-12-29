import Link from 'next/link'
import { useState } from 'react'
import { cardSection } from '@nexus/core/directory'
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Unlink,
} from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import { resourceKinds, taskCounts, type Project, type Resource } from '@nexus/core/projects'
import { Board, DueLabel, PriorityLabel, Roadmap } from './work-board'
import { TaskFocus } from './task-focus'
import type { Controls } from './work-editor'

export function ProjectStatus({ value }: { value: string | null }) {
  return (
    <span className="projectStatus" data-state={value}>
      <i />
      {value ?? 'Без статуса'}
    </span>
  )
}
const sections = {
  overview: 'Обзор',
  tasks: 'Задачи',
  roadmap: 'Дорожная карта',
  activity: 'История',
  finance: 'Бюджет',
  device: resourceKinds.device,
  components: 'Компоненты',
  document: resourceKinds.document,
  repository: resourceKinds.repository,
  contact: resourceKinds.contact,
  experiment: resourceKinds.experiment,
  link: resourceKinds.link,
}
type Tab = keyof typeof sections
const budgetText = (value: string | null) => (value === null ? 'Не указан' : value.replace('.', ',') + ' сом')
function Materials({
  project: p,
  controls,
  kind,
}: {
  project: Project
  controls: Controls
  kind: Resource['kind']
}) {
  const [hidden, setHidden] = useState(false)
  const library =
    kind === 'device' ? '/engineering' : kind === 'contact' || kind === 'document' ? cardSection(kind) : null
  const resources = p.resources.filter((r) => r.kind === kind)
  const list = resources.filter((r) => r.hidden === hidden)
  return (
    <section className="card">
      <div className="row">
        <h2>{resourceKinds[kind]}</h2>
        {!p.archived_at && (
          <button
            className="ghost"
            disabled={controls.disabled}
            onClick={() => controls.edit({ kind: 'resource', type: kind, project: p })}
          >
            <Plus size={16} />
            Добавить
          </button>
        )}
      </div>
      {library ? (
        <div className="libraryContext">
          <p className="muted">
            Карточка может использоваться в нескольких проектах. «Скрыть» убирает её только из этого списка.
          </p>
          <Link className="action" href={library + (p.archived_at ? '' : '?project=' + p.id)}>
            <Link2 size={15} />
            {kind === 'device'
              ? 'Открыть реестр устройств'
              : p.archived_at
                ? 'Открыть справочник'
                : 'Выбрать существующую карточку'}
          </Link>
        </div>
      ) : (
        <p className="muted">Подписи и ссылки, добавленные вручную. Внешние сервисы не подключены.</p>
      )}
      {(hidden || resources.some((r) => r.hidden)) && (
        <label className="check">
          <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
          Показать скрытые
        </label>
      )}
      {!list.length && <p className="empty">Записей пока нет</p>}
      {list.map((r) => (
        <div className="material" key={r.id}>
          {library ? (
            <Link href={library + '?id=' + r.id + '&project=' + p.id}>
              {r.title} <ArrowUpRight size={14} />
            </Link>
          ) : r.url ? (
            <a href={r.url} target="_blank" rel="noreferrer">
              {r.title} <ArrowUpRight size={14} />
            </a>
          ) : (
            <span>{r.title}</span>
          )}
          {!p.archived_at && (
            <div className="buttons">
              {!hidden && library && (
                <Link className="action" href={library + '?id=' + r.id + '&edit=1&project=' + p.id}>
                  Изменить
                </Link>
              )}
              {!hidden && !library && (
                <button
                  className="action"
                  onClick={() => controls.edit({ kind: 'resource', project: p, type: kind, resource: r })}
                >
                  Изменить
                </button>
              )}
              <button
                className="action"
                disabled={controls.disabled}
                onClick={() =>
                  void controls
                    .execute({
                      action: hidden ? 'resource.restore' : 'resource.hide',
                      project_id: p.id,
                      revision: p.revision,
                      id: r.id,
                    })
                    .catch(() => {})
                }
              >
                {hidden ? 'Вернуть' : 'Скрыть'}
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
function Components({
  project: p,
  data,
  controls,
}: {
  project: Project
  data: Dashboard
  controls: Controls
}) {
  const [id, select] = useState('')
  const available = data.components.filter((c) => !p.components.includes(c.id))
  const selected = available.find((c) => c.id === id) ?? available[0]
  const toggle = (id: string, link: boolean) =>
    void controls
      .execute({
        action: link ? 'component.link' : 'component.unlink',
        project_id: p.id,
        revision: p.revision,
        id,
      })
      .catch(() => {})
  return (
    <section className="card">
      <div className="row">
        <h2>Компоненты</h2>
        <Link className="action" href={'/arsenal?project=' + p.id}>
          Arsenal <ArrowUpRight size={14} />
        </Link>
      </div>
      <h3>Распределение</h3>
      {p.stock.map((item) => (
        <div className="material" key={item.component_id}>
          <Link href={'/arsenal?id=' + item.component_id + '&project=' + p.id}>
            {data.components.find((c) => c.id === item.component_id)?.name ?? 'Карточка компонента'}{' '}
            <ArrowUpRight size={14} />
          </Link>
          <small>
            Резерв · {item.reserved} / Выдано · {item.issued}
          </small>
        </div>
      ))}
      {!p.stock.length && <p className="empty">Нет выданных экземпляров и резервов</p>}
      <div className="row">
        <h3>Связанные модели</h3>
        <Link className="action" href="/catalog?view=equipment">
          Каталог <ArrowUpRight size={14} />
        </Link>
      </div>
      <p className="muted">Связь с моделью не меняет остатки и не резервирует экземпляры.</p>
      {selected && !p.archived_at && (
        <div className="workToolbar attach">
          <select
            aria-label="Компонент из каталога"
            value={selected.id}
            onChange={(e) => select(e.target.value)}
          >
            {available.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button className="ghost" disabled={controls.disabled} onClick={() => toggle(selected.id, true)}>
            <Link2 size={15} />
            Связать
          </button>
        </div>
      )}
      {p.components.map((key) => (
        <div className="material" key={key}>
          <Link href={'/arsenal?id=' + key + '&project=' + p.id}>
            {data.components.find((c) => c.id === key)?.name ?? 'Модель в архиве'} <ArrowUpRight size={14} />
          </Link>
          {!p.archived_at && (
            <button className="action" disabled={controls.disabled} onClick={() => toggle(key, false)}>
              <Unlink size={15} />
              Отвязать
            </button>
          )}
        </div>
      ))}
      {!p.components.length && <p className="empty">Нет связанных компонентов</p>}
    </section>
  )
}
function History({ project: p, data }: { project: Project; data: Dashboard }) {
  return (
    <section className="card">
      <div className="row">
        <h2>История проекта</h2>
        <Link className="action" href={'/core/interactions?entityId=' + p.id}>
          Взаимодействия <ArrowUpRight size={15} />
        </Link>
      </div>
      {p.activity.map((e) => {
        const item =
          [...p.tasks, ...p.milestones, ...p.resources].find((r) => r.id === e.subject_id)?.title ??
          data.components.find((c) => c.id === e.subject_id)?.name
        return (
          <div key={e.id} className="material">
            <span>
              {eventNames[e.type] ?? e.type}
              {item ? ' · ' + item : ''}
            </span>
            <small>
              {new Date(e.created_at).toLocaleString('ru-RU', { timeZone: data.settings.timezone })}
            </small>
          </div>
        )
      })}
      {!p.activity.length && <p className="empty">Изменения проекта будут видны здесь</p>}
    </section>
  )
}
export function Detail({
  project: p,
  controls,
  data,
  tab,
}: {
  project: Project
  controls: Controls
  data: Dashboard
  tab: string
}) {
  const url = '/projects?id=' + p.id
  const active = Object.hasOwn(sections, tab) ? (tab as Tab) : 'overview'
  const { total, done, open } = taskCounts(p.tasks)
  function archive() {
    if (
      !p.archived_at &&
      !window.confirm(
        'Перенести проект «' + p.name + '» в архив? Его можно будет восстановить со всеми связями.',
      )
    )
      return
    void controls
      .execute({
        action: p.archived_at ? 'project.restore' : 'project.archive',
        project_id: p.id,
        revision: p.revision,
      })
      .catch(() => {})
  }
  const edit = () => controls.edit({ kind: 'project', project: p })
  return (
    <>
      <Link className="action back" href={p.archived_at ? '/projects?archive=1' : '/projects'}>
        <ArrowLeft size={15} />
        {p.archived_at ? 'К архиву' : 'Все проекты'}
      </Link>
      <div className="workTitle">
        <div>
          <h1>{p.name}</h1>
          <div className="workMeta">
            <ProjectStatus value={p.status} />
            <PriorityLabel level={p.priority} />
            <span>{p.category || 'Без категории'}</span>
            <DueLabel
              date={p.due_on}
              today={controls.today}
              closed={!!p.archived_at || p.status === 'Completed'}
            />
          </div>
        </div>
        <div className="buttons">
          {!p.archived_at && (
            <button className="primary" onClick={edit} disabled={controls.disabled}>
              <Pencil size={15} />
              Изменить
            </button>
          )}
          <button className="ghost" onClick={archive} disabled={controls.disabled}>
            {p.archived_at ? (
              <>
                <RotateCcw size={15} />
                Восстановить
              </>
            ) : (
              <>
                <Archive size={15} />В архив
              </>
            )}
          </button>
        </div>
      </div>
      {p.archived_at && (
        <p className="notice">Проект в архиве. Задачи скрыты с общей доски до восстановления.</p>
      )}
      <div className="projectTabs" role="group" aria-label="Разделы проекта">
        {Object.entries(sections).map(([id, label]) => (
          <Link key={id} href={url + '&tab=' + id} aria-current={active === id ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </div>
      {active === 'overview' ? (
        <>
          <div className="projectIntro">
            <section className="card">
              <h2>Описание</h2>
              <p className="projectDescription">{p.description || 'Описание пока не добавлено'}</p>
            </section>
            <section className="card">
              <div className="row">
                <h2>Выполнение задач</h2>
                <Link className="action" href={url + '&tab=tasks'}>
                  Доска <ChevronRight size={16} />
                </Link>
              </div>
              {total ? (
                <>
                  <progress max={total} value={done} aria-label="Выполнение задач" />
                  <p className="muted">
                    Готово {done} из {total} · Осталось {open}
                  </p>
                </>
              ) : (
                <p className="muted">Нет задач</p>
              )}
            </section>
          </div>
          {!p.archived_at && p.status !== 'Completed' && <TaskFocus projects={[p]} today={controls.today} projectId={p.id} controls={controls} />}
          <section className="card">
            <div className="row">
              <h2>План проекта</h2>
            </div>
            <div className="projectFacts">
              <Link href={url + '&tab=finance'}>
                <small>Бюджет</small>
                <strong>{budgetText(p.budget)}</strong>
              </Link>
              <Link href={url + '&tab=roadmap'}>
                <small>Завершено этапов</small>
                <strong>
                  {p.milestones.filter((m) => m.completed).length} из {p.milestones.length}
                </strong>
              </Link>
              <Link href={url + '&tab=components'}>
                <small>Компонентов</small>
                <strong>{new Set([...p.components, ...p.stock.map((row) => row.component_id)]).size}</strong>
              </Link>
              <Link href={url + '&tab=document'}>
                <small>Документов</small>
                <strong>{p.resources.filter((r) => !r.hidden && r.kind === 'document').length}</strong>
              </Link>
            </div>
          </section>
        </>
      ) : active === 'tasks' ? (
        <Board projects={[p]} controls={controls} />
      ) : active === 'roadmap' ? (
        <Roadmap project={p} controls={controls} />
      ) : active === 'activity' ? (
        <History project={p} data={data} />
      ) : active === 'finance' ? (
        <section className="card stack">
          <h2>Плановый бюджет</h2>
          <strong className="amount">{budgetText(p.budget)}</strong>
          <p className="muted">Фактические расходы и доходы пока не учитываются.</p>
          {!p.archived_at && (
            <button className="ghost" onClick={edit}>
              Изменить бюджет
            </button>
          )}
        </section>
      ) : active === 'components' ? (
        <Components project={p} data={data} controls={controls} />
      ) : (
        <Materials project={p} key={active} controls={controls} kind={active} />
      )}
    </>
  )
}
