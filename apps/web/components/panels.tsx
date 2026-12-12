import Link from 'next/link'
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

export function Overview({ data, stale }: { data: Dashboard; stale: boolean }) {
  return (
    <>
      <section className="hero">
        <Core />
        <div className="heroText">
          <span className={'tag ' + (stale ? 'warning' : 'success')}>
            <i />
            NEXUS CORE · {stale ? 'НЕТ СВЯЗИ' : 'НА СВЯЗИ'}
          </span>
          <Clock settings={data.settings} />
          <Link href="/settings" className="ghost">
            <SlidersHorizontal size={16} />
            Настроить
          </Link>
        </div>
      </section>
      <div className="panels">
        {data.settings.show_catalog ? <Catalog data={data} compact /> : <Events data={data} compact />}
        <div className="stack">
          <section className="card">
            <div className="row">
              <h2>Подключения</h2>
              <Server size={18} className="muted" />
            </div>
            <div className="service">
              <span>{data.local ? 'PGlite' : 'Supabase'}</span>
              <small className={stale ? 'warning' : 'success'}>
                <i />
                {stale ? 'Нет связи' : 'Подключено'}
              </small>
            </div>
            {['IoT Gateway', 'E.D.I.T.H.'].map((s) => (
              <div key={s} className="service">
                <span>{s}</span>
                <small>
                  <i />
                  Не подключено
                </small>
              </div>
            ))}
          </section>
          {data.settings.show_catalog && <Events data={data} compact />}
        </div>
      </div>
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
          <span>{item.name}</span>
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
          <Activity size={18} />
        )}
      </div>
      {data.events.slice(0, compact ? 3 : 20).map((e) => {
        const created = e.type === 'workspace.created'
        return (
          <div key={e.id} className="event">
            <span className="recordIcon">{created ? <Database size={16} /> : <Check size={17} />}</span>
            <div>
              {created ? 'Среда создана' : e.type === 'settings.updated' ? 'Настройки сохранены' : e.type}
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
  const [edit, setEdit] = useState(data.settings)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const outdated = edit.revision !== data.settings.revision
  const changed = JSON.stringify(edit) !== JSON.stringify(data.settings)
  function change(fields: Partial<Preferences>) {
    setEdit({ ...edit, ...fields })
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
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения')
    } finally {
      setSaving(false)
    }
  }
  useEffect(() => {
    if (saved) setEdit(data.settings)
  }, [saved, data.settings])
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
    </section>
  )
}
