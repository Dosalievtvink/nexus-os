import Link from 'next/link'
import { DashboardDeadlines } from './dashboard-deadlines'
import { activeStates } from '@nexus/core/projects'
import { useSearchParams } from 'next/navigation'
import { useEffect, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowUpRight,
  Boxes,
  Check,
  Clock3,
  Cpu,
  Database,
  Folder,
  Layers3,
  Save,
  Server,
  SlidersHorizontal,
} from 'lucide-react'
import { timezones, type Dashboard, type Preferences } from '@nexus/core'
import { Core } from './mark'
import { activeProfile, LayoutBar, LayoutEditor, type Update } from './layouts'
import { widgets, eventNames, type Widget } from '@nexus/core'
import { Recent } from './inbox'

function Clock({ settings }: { settings: Preferences }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  const zone = { timeZone: settings.timezone }
  const hour = Number(now.toLocaleString('en-GB', { ...zone, hour: '2-digit', hourCycle: 'h23' }))
  const greeting =
    hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер'
  return (
    <>
      <h1>
        {greeting}
        {settings.display_name === 'Владелец' ? '' : ', ' + settings.display_name}
      </h1>
      <div className="time">
        <Clock3 size={17} />
        <time>
          {now.toLocaleTimeString('ru-RU', {
            ...zone,
            timeStyle: settings.clock_seconds ? 'medium' : 'short',
          })}
        </time>
        <span>
          {now.toLocaleDateString('ru-RU', { ...zone, weekday: 'long', day: 'numeric', month: 'long' })}
        </span>
      </div>
    </>
  )
}

type Status = 'online' | 'offline' | 'stale' | 'error' | 'loading'
const statuses = {
  online: 'На связи',
  offline: 'Нет сети',
  stale: 'Данные устарели',
  error: 'Ошибка обновления',
  loading: 'Обновление…',
}

function Connections({ data, status }: { data: Dashboard; status: Status }) {
  return (
    <section className="card">
      <div className="row">
        <h2>Подключения</h2>
        <Server size={18} className="muted" />
      </div>
      <div className="service">
        <span>{data.local ? 'PGlite' : 'Supabase'}</span>
        <small className={status === 'online' ? 'success' : 'warning'}>
          <i />
          {status === 'online' ? 'Подключено' : statuses[status]}
        </small>
      </div>
      <Link className="service" href="/engineering">
        <span>Реестр устройств</span>
        <small>
          Открыть <ArrowUpRight size={14} />
        </small>
      </Link>
      {data.latestDevice && (
        <Link className="service latestDevice" href={'/engineering?id=' + data.latestDevice.id}>
          <span>
            <small>Последняя регистрация</small>
            {data.latestDevice.name}
          </span>
          <Cpu size={17} />
        </Link>
      )}
      {['IoT Gateway', 'E.D.I.T.H.'].map((s) => (
        <div key={s} className="service">
          <span>{s}</span>
          <small className={s === 'IoT Gateway' && data.gatewayOnline ? 'success' : undefined}>
            <i />
            {s === 'IoT Gateway' && data.gatewayOnline ? 'Подключено' : 'Не подключено'}
          </small>
        </div>
      ))}
    </section>
  )
}
function Summary({ data }: { data: Dashboard }) {
  const active = data.projects.filter((p) => activeStates.includes(p.status ?? '')).length
  const missing = data.projects.filter((p) => p.status === null).length
  return (
    <section className="card">
      <div className="row">
        <h2>Сводка</h2>
        <Activity size={18} />
      </div>
      <div className="summary">
        <span>
          <b>{data.projects.length}</b>Всего проектов
        </span>
        <span>
          <b>{missing === data.projects.length && missing > 0 ? '—' : active}</b>Активных
        </span>
        <span>
          <b>{data.components.length}</b>Позиций оборудования
        </span>
        <span>
          <b>{data.unread}</b>Непрочитанных
        </span>
        <span>
          <Link href="/tasks">
            <b>{data.openTasks}</b>Открытых задач
          </Link>
        </span>
      </div>
      {missing > 0 && (
        <small className="warning">Без статуса · {missing}. Эти проекты не включены в число активных.</small>
      )}
    </section>
  )
}

export function Overview({
  data,
  status,
  save,
  disabled,
}: {
  data: Dashboard
  status: Status
  save: Update
  disabled: boolean
}) {
  const [editing, setEditing] = useState(false)
  const list = activeProfile(data.layout).widgets
  const standard =
    list.map((w) => w.id).join(',') === 'catalog,connections,events' && list.every((w) => w.size === 'half')
  function content(id: Widget['id']) {
    switch (id) {
      case 'catalog':
        return <Catalog data={data} compact />
      case 'events':
        return <Events data={data} compact />
      case 'connections':
        return <Connections data={data} status={status} />
      case 'summary':
        return <Summary data={data} />
      case 'notifications':
        return <Recent data={data} />
    }
  }
  return (
    <>
      <section className="hero">
        <Core />
        <div className="heroText">
          <span className={'tag ' + (status === 'online' ? 'success' : 'warning')}>
            <i />
            NEXUS CORE · {statuses[status].toUpperCase()}
          </span>
          <Clock settings={data.settings} />
          <Link href="/settings" className="ghost">
            <SlidersHorizontal size={16} />
            Настроить
          </Link>
        </div>
      </section>
      <DashboardDeadlines timezone={data.settings.timezone} snapshot={data.fetchedAt} offline={status === 'offline'} />
      <LayoutBar data={data} save={save} open={() => setEditing(true)} disabled={disabled} />
      <div className={'widgetGrid ' + (standard ? 'standard' : '')} aria-busy={status === 'loading'}>
        {list.map((w) => (
          <div
            role="region"
            aria-label={'Виджет · ' + widgets[w.id]}
            key={w.id}
            className={'widget ' + w.size}
            data-widget={w.id}
            data-status={status}
            data-demo={data.local}
          >
            {status !== 'online' && <div className="widgetStatus">{statuses[status]}</div>}
            {content(w.id)}
          </div>
        ))}
      </div>
      {!list.length && (
        <section className="card stack">
          <h2>В этом профиле нет виджетов</h2>
          <button onClick={() => setEditing(true)} className="ghost">
            Добавить виджеты
          </button>
        </section>
      )}
      {editing && (
        <LayoutEditor data={data} disabled={disabled} save={save} close={() => setEditing(false)} />
      )}
    </>
  )
}

export function Catalog({ data, compact = false }: { data: Dashboard; compact?: boolean }) {
  const search = useSearchParams()
  const [projects, setProjects] = useState(search.get('view') !== 'equipment')
  const [query, setQuery] = useState('')
  const list = (projects ? data.projects : data.components).filter((i) =>
    i.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <section className="card">
      <div className="row">
        <h2>Каталог</h2>
        {compact && (
          <Link className="action" href={projects ? '/catalog' : '/catalog?view=equipment'}>
            Открыть <ArrowUpRight size={15} />
          </Link>
        )}
      </div>
      <div className="tabs">
        <button aria-pressed={projects} onClick={() => setProjects(true)}>
          <Folder size={16} />
          Проекты <b>{data.projects.length}</b>
        </button>
        <button aria-pressed={!projects} onClick={() => setProjects(false)}>
          <Cpu size={16} />
          Оборудование <b>{data.components.length}</b>
        </button>
      </div>
      {!compact && (
        <input
          type="search"
          value={query}
          placeholder="Поиск по названию"
          aria-label="Поиск по названию"
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {list.slice(0, compact ? 6 : undefined).map((item) => (
        <div className="record" key={item.id}>
          <span className="recordIcon">{projects ? <Layers3 size={18} /> : <Boxes size={18} />}</span>
          <span>
            <Link href={('status' in item ? '/projects?id=' : '/arsenal?id=') + item.id}>{item.name}</Link>
          </span>
          <small>
            {'status' in item
              ? (item.status ?? 'Без статуса')
              : item.quantity === null
                ? 'Нет данных'
                : item.quantity + ' шт.'}
          </small>
        </div>
      ))}
      {!list.length && <p className="empty">{query ? 'Совпадений нет' : 'В каталоге пока нет записей'}</p>}
      {compact && list.length > 6 && (
        <Link className="all" href={projects ? '/catalog' : '/catalog?view=equipment'}>
          Все записи <ArrowUpRight size={15} />
        </Link>
      )}
    </section>
  )
}

export function Events({ data, compact = false }: { data: Dashboard; compact?: boolean }) {
  return (
    <section className="card">
      <div className="row">
        <h2>Журнал событий</h2>
        {compact ? (
          <Link href="/events" aria-label="Открыть журнал" className="action">
            <ArrowUpRight size={18} />
          </Link>
        ) : (
          <Link className="action" href="/core/interactions">
            Взаимодействия <ArrowUpRight size={16} />
          </Link>
        )}
      </div>
      {Array.from(new Map(data.events.slice(0, compact ? 3 : 20).map((event) => [event.id, event])).values()).map((e) => {
        const created = e.type === 'workspace.created'
        return (
          <div key={e.id} id={compact ? undefined : 'event-' + e.id} className="event">
            <span className="recordIcon">{created ? <Database size={16} /> : <Check size={17} />}</span>
            <div>
              {eventNames[e.type] ?? e.type}
              <small>
                {new Date(e.created_at).toLocaleString('ru-RU', {
                  timeZone: data.settings.timezone,
                  dateStyle: 'short',
                  timeStyle: 'medium',
                })}
              </small>
            </div>
          </div>
        )
      })}
      {!data.events.length && <p className="empty">Событий пока нет</p>}
      {!compact && <small>Показано до 20 последних событий</small>}
    </section>
  )
}

export function Settings({
  data,
  save,
  disabled,
}: {
  data: Dashboard
  save: (p: Preferences) => Promise<void>
  disabled: boolean
}) {
  function exportCore() {
    const { workspace, settings, projects, components, layout, channels, fetchedAt, local } = data
    const file = new Blob(
      [
        JSON.stringify(
          {
            format: 'nexus-core-summary-v1',
            local,
            fetchedAt,
            workspace,
            settings,
            projects,
            components,
            layout,
            channels,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    )
    const a = document.createElement('a')
    a.download = 'nexus-core-' + fetchedAt.slice(0, 10) + '.json'
    a.href = URL.createObjectURL(file)
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const [draft, setDraft] = useState<Preferences>()
  const edit = draft ?? data.settings
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const outdated = edit.revision !== data.settings.revision
  const changed = JSON.stringify(edit) !== JSON.stringify(data.settings)
  function change(fields: Partial<Preferences>) {
    const next = { ...edit, ...fields }
    setDraft(JSON.stringify(next) === JSON.stringify(data.settings) ? undefined : next)
    setSaved(false)
    setError('')
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setSaved(false)
    setError('')
    try {
      await save(edit)
      setDraft(undefined)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения')
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="card preferences">
      <div className="row">
        <h2>Рабочая среда</h2>
        <small>Версия {data.settings.revision}</small>
      </div>
      <form onSubmit={submit}>
        <fieldset disabled={saving} className="stack">
          <label>
            Имя для приветствия
            <input
              value={edit.display_name}
              onChange={(e) => change({ display_name: e.target.value })}
              maxLength={48}
              required
            />
          </label>
          <label>
            Часовой пояс
            <select
              value={edit.timezone}
              onChange={(e) => change({ timezone: e.target.value as Preferences['timezone'] })}
            >
              {timezones.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={edit.clock_seconds}
              onChange={(e) => change({ clock_seconds: e.target.checked })}
            />
            Показывать секунды
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={edit.show_catalog}
              onChange={(e) => change({ show_catalog: e.target.checked })}
            />
            Каталог на главном экране
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {outdated && !saving && !saved && (
            <p className="warning">Загружена новая версия. Сбросьте черновик, чтобы применить её.</p>
          )}
          <div className="buttons">
            <button
              className="primary"
              disabled={!changed || !edit.display_name.trim() || disabled || outdated}
            >
              <Save size={17} />
              {saving ? 'Сохранение…' : 'Сохранить'}
            </button>
            {changed && (
              <button type="button" className="ghost" onClick={() => change(data.settings)}>
                Сбросить
              </button>
            )}
            {saved && (
              <span className="success" role="status">
                Сохранено
              </span>
            )}
          </div>
        </fieldset>
      </form>
      <div className="stack">
        <h2>Backup Center</h2>
        <small>
          Сводка CORE на {new Date(data.fetchedAt).toLocaleString('ru-RU')} · настройки, рабочие столы, списки
          проектов и компонентов. Без вложений, задач и полной истории. Храните файл в защищённом месте.
        </small>
        <button className="ghost" type="button" onClick={exportCore}>
          Скачать сводку JSON
        </button>
      </div>
    </section>
  )
}
