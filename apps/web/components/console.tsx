'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowRight,
  CircleAlert,
  Cpu,
  Database,
  LayoutDashboard,
  Waypoints,
  Network,
  History,
  LogOut,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import { activeModules, type Dashboard, type Change, type Preferences, type MarkChange } from '@nexus/core'
import { Bell, Command, FolderKanban, ListTodo, Boxes, ContactRound, Files, Ellipsis } from 'lucide-react'
import dynamic from 'next/dynamic'
const Graph = dynamic(() => import('./graph'), { loading: () => <p role="status">Загрузка графа…</p> })
const Timeline = dynamic(() => import('./discovery').then((m) => m.Timeline), {
  loading: () => <p role="status">Загрузка хронологии…</p>,
})
const SearchResults = dynamic(() => import('./discovery').then((m) => m.SearchResults))
const Work = dynamic(() => import('./work'), { loading: () => <p role="status">Загрузка проектов…</p> })
const Interactions = dynamic(() => import('./interactions'), {
  loading: () => <p role="status">Загрузка истории…</p>,
})
const Devices = dynamic(() => import('./devices'), {
  loading: () => <p role="status">Загрузка устройств…</p>,
})
const Directory = dynamic(() => import('./directory'), {
  loading: () => <p role="status">Загрузка карточек…</p>,
})
const Arsenal = dynamic(() => import('./arsenal'), {
  loading: () => <p role="status">Загрузка оборудования…</p>,
})
import { Mark } from './mark'
import { Radar } from './radar'
import { Catalog, Events, Overview, Settings } from './panels'
import { Banner, Channels, Inbox } from './inbox'
import { api, Failure } from './api'
import { useSearchParams } from 'next/navigation'

const icons = {
  dashboard: LayoutDashboard,
  projects: FolderKanban,
  tasks: ListTodo,
  arsenal: Boxes,
  engineering: Cpu,
  contacts: ContactRound,
  vault: Files,
  catalog: Database,
  graph: Network,
  timeline: History,
  interactions: Waypoints,
  events: Activity,
  radar: CircleAlert,
  notifications: Bell,
  settings: Settings2,
}
const sections = activeModules.map((m) => ({ ...m, icon: icons[m.id as keyof typeof icons] ?? Command }))
const commands = sections.flatMap((m) => [
  { name: m.name, href: m.routes[0], icon: m.icon },
  ...m.commands.map((c) => ({ name: c.label, href: c.href, icon: m.icon })),
])

function SignIn({ reload }: { reload: () => void }) {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setBusy(true)
    try {
      await api('session', 'POST', {
        email: String(form.get('email')),
        password: String(form.get('password')),
        code: String(form.get('code')),
      })
      reload()
    } catch (err) {
      setStatus(
        err instanceof Failure && err.code !== 'AUTH'
          ? err.message
          : 'Не удалось войти. Проверьте данные и код.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <h1>Вход владельца</h1>
      <label>
        Почта
        <input type="email" name="email" autoComplete="username" required />
      </label>
      <label>
        Пароль
        <input type="password" name="password" autoComplete="current-password" required />
      </label>
      <label>
        Код из приложения
        <input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required />
      </label>
      {status && (
        <p role="alert" className="error">
          {status}
        </p>
      )}
      <button className="primary" disabled={busy}>
        {busy ? 'Проверка…' : 'Войти'} <ArrowRight size={17} />
      </button>
    </form>
  )
}

function Navigation({ section }: { section: string }) {
  const more = useRef<HTMLDialogElement>(null)
  const secondary = [
    'engineering',
    'contacts',
    'vault',
    'graph',
    'timeline',
    'interactions',
    'events',
    'radar',
    'settings',
  ]
  const extra = sections.filter((m) => secondary.includes(m.id))
  return (
    <>
      <nav aria-label="Разделы">
        {sections
          .filter((m) => m.id !== 'notifications')
          .map(({ id, name, routes, icon: Icon }) => (
            <Link
              key={id}
              href={routes[0]}
              className={'nav-' + id + (secondary.includes(id) ? ' navSecondary' : '')}
              aria-label={name}
              aria-current={section === id ? 'page' : undefined}
            >
              <Icon size={19} />
              <span>{name}</span>
            </Link>
          ))}
        <button
          className="navMore"
          aria-label="Ещё"
          aria-haspopup="dialog"
          data-selected={secondary.includes(section)}
          onClick={() => more.current?.showModal()}
        >
          <Ellipsis size={19} />
          Ещё
        </button>
      </nav>
      <dialog className="extraMenu" ref={more} aria-label="Другие разделы">
        <div className="row">
          <h2>Другие разделы</h2>
          <button className="icon" aria-label="Закрыть" onClick={() => more.current?.close()}>
            <X size={17} />
          </button>
        </div>
        {extra.map(({ id, name, routes, icon: Icon }) => (
          <Link
            aria-current={section === id ? 'page' : undefined}
            key={id}
            href={routes[0]}
            onClick={() => more.current?.close()}
          >
            <Icon size={18} />
            {name}
          </Link>
        ))}
      </dialog>
    </>
  )
}

function Palette({ onClose, zone }: { onClose: () => void; zone: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const results = commands.filter((s) => s.name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <dialog className="globalSearch" ref={ref} onClose={onClose} aria-label="Команды">
      <div className="row">
        <h2>Быстрый переход</h2>
        <button className="icon" aria-label="Закрыть" onClick={() => ref.current?.close()}>
          <X />
        </button>
      </div>
      <input
        autoFocus
        placeholder="Раздел, объект или событие"
        maxLength={100}
        aria-label="Найти раздел"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {results.map(({ href, name, icon: Icon }) => (
        <Link key={href} href={href} onClick={() => ref.current?.close()}>
          <Icon size={17} />
          {name}
        </Link>
      ))}
      {query.trim() && (
        <SearchResults
          key={query.trim()}
          term={query.trim()}
          zone={zone}
          close={() => ref.current?.close()}
        />
      )}
    </dialog>
  )
}

export default function Console({ section }: { section: string }) {
  const [data, setData] = useState<Dashboard>()
  const [expired, setExpired] = useState(false)
  const channelsFirst = useSearchParams().get('view') === 'channels'
  const [failure, setFailure] = useState<Failure>()
  const [loading, setLoading] = useState(true)
  const [offline, setOffline] = useState(false)
  const [palette, setPalette] = useState(false)
  const latest = useRef(0)
  const reload = useCallback(async () => {
    const seq = ++latest.current
    setLoading(true)
    try {
      const next = await api<Dashboard>('dashboard')
      if (seq === latest.current) {
        setData(next)
        setExpired(false)
        setFailure(undefined)
      }
    } catch (e) {
      if (seq !== latest.current) return
      const error = e as Failure
      if (['AUTH', 'DENIED', 'CONFIG'].includes(error.code)) setData(undefined)
      setFailure(error)
    } finally {
      if (seq === latest.current) setLoading(false)
    }
  }, [])
  useEffect(() => {
    const online = () => {
      setOffline(false)
      void reload()
    }
    const disconnect = () => setOffline(true)
    const keyboard = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(true)
      }
    }
    setOffline(!navigator.onLine)
    void reload()
    window.addEventListener('online', online)
    window.addEventListener('offline', disconnect)
    window.addEventListener('keydown', keyboard)
    return () => {
      latest.current++
      window.removeEventListener('online', online)
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('keydown', keyboard)
    }
  }, [reload])
  useEffect(() => {
    if (!data) return
    const refresh = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void reload()
    }
    const stale = setTimeout(() => setExpired(true), 90000)
    const poll = setInterval(refresh, 60000)
    const onVisible = () => {
      if (Date.now() - Date.parse(data.fetchedAt) > 5000) refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(poll)
      clearTimeout(stale)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [data, reload])
  async function save(edit: Change) {
    try {
      const path = 'layout' in edit ? 'layout' : 'channels' in edit ? 'channels' : 'settings'
      const saved = await api<Preferences>(path, 'PUT', edit)
      setData((prev) =>
        prev
          ? {
              ...prev,
              settings: saved,
              ...('layout' in edit ? { layout: edit.layout } : {}),
              ...('channels' in edit ? { channels: edit.channels } : {}),
            }
          : prev,
      )
      await reload()
    } catch (err) {
      if (err instanceof Failure && ['AUTH', 'DENIED', 'CONFLICT'].includes(err.code)) await reload()
      throw err
    }
  }
  async function mark(edit: MarkChange) {
    try {
      await api('notifications', 'PUT', edit)
      await reload()
    } catch (err) {
      if (err instanceof Failure && ['AUTH', 'DENIED'].includes(err.code)) await reload()
      throw err
    }
  }
  async function exit() {
    latest.current++
    setData(undefined)
    setLoading(true)
    try {
      await api('session', 'DELETE')
      setFailure(new Failure('AUTH', ''))
    } catch {
      setFailure(
        new Failure('LOGOUT', 'Не удалось подтвердить выход. Закройте браузер и проверьте доступ к сети.'),
      )
    } finally {
      setLoading(false)
    }
  }
  if (!data)
    return (
      <main className="gate">
        <div className="stack">
          <Mark />
          {loading ? (
            <p role="status">Загрузка рабочей среды…</p>
          ) : failure?.code === 'AUTH' ? (
            <SignIn reload={reload} />
          ) : (
            <>
              <h1>{failure?.code === 'CONFIG' ? 'Среда не настроена' : 'Среда недоступна'}</h1>
              <p className="muted" role="alert">
                {failure?.message}
              </p>
              <button className="primary" onClick={reload}>
                <RefreshCw size={16} />
                Повторить
              </button>
            </>
          )}
        </div>
      </main>
    )
  const stale = offline || !!failure || expired
  const status = offline ? 'offline' : expired ? 'stale' : failure ? 'error' : loading ? 'loading' : 'online'
  const channels = <Channels data={data} save={save} disabled={loading || offline} />
  return (
    <div className="shell">
      <aside>
        <Mark />
        <span className="eyebrow">Рабочая среда</span>
        <Navigation section={section} />
        <div className="profile">
          <span className="avatar">{data.settings.display_name.slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{data.settings.display_name}</strong>
            <small>{data.local ? 'Локальный профиль' : 'Владелец'}</small>
          </div>
          {!data.local && (
            <button className="icon" onClick={exit} aria-label="Выйти">
              <LogOut size={17} />
            </button>
          )}
        </div>
      </aside>
      <main>
        <header>
          <strong>{sections.find((s) => s.id === section)?.name}</strong>
          <span className="mode">{data.local ? 'Локальная демо-среда' : 'Приватная среда'}</span>
          <button className="search" onClick={() => setPalette(true)} aria-label="Команды">
            <Search size={16} />
            <span>Команды</span>
            <kbd>Ctrl K</kbd>
          </button>
          <Link
            className="bell"
            aria-label={'Уведомления · ' + data.unread + ' непрочитанных'}
            href="/notifications"
          >
            <Bell size={19} />
            {data.unread > 0 && <b>{data.unread > 99 ? '99+' : data.unread}</b>}
          </Link>
          <button className="icon" aria-label="Обновить данные" onClick={reload} disabled={loading}>
            <RefreshCw size={18} className={loading ? 'spin' : ''} />
          </button>
          {!data.local && (
            <button className="icon mobileExit" onClick={exit} aria-label="Выйти">
              <LogOut size={17} />
            </button>
          )}
        </header>
        <div className="content stack">
          {stale && (
            <p className="notice" role="alert">
              <CircleAlert size={16} />
              {offline ? 'Нет сети.' : (failure?.message ?? 'Данные устарели.')} Показан последний снимок.
            </p>
          )}
          {section === 'dashboard' && (
            <Overview data={data} status={status} save={save} disabled={loading || offline} />
          )}
          {(section === 'projects' || section === 'tasks') && (
            <Work section={section} data={data} reload={reload} offline={offline} />
          )}
          {section === 'engineering' && <Devices data={data} reload={reload} offline={offline} />}
          {section === 'arsenal' && <Arsenal data={data} reload={reload} offline={offline} />}
          {(section === 'contacts' || section === 'vault') && (
            <Directory
              kind={section === 'contacts' ? 'contact' : 'document'}
              data={data}
              reload={reload}
              offline={offline}
            />
          )}
          {section === 'catalog' && <Catalog data={data} />}
          {section === 'graph' && <Graph data={data} offline={offline} reload={reload} />}
          {section === 'timeline' && <Timeline data={data} offline={offline} />}
          {section === 'interactions' && <Interactions data={data} offline={offline} />}
          {section === 'events' && <Events data={data} />}
          {section === 'radar' && <Radar data={data} offline={offline} unavailable={!!failure} loading={loading} onRefresh={reload} />}
          {section === 'notifications' && <Inbox data={data} mark={mark} disabled={loading || offline} />}
          {section === 'settings' && channelsFirst && channels}
          {section === 'settings' && <Settings data={data} save={save} disabled={loading || offline} />}
          {section === 'settings' && !channelsFirst && channels}
          <footer>
            <span>
              Снимок от{' '}
              {new Date(data.fetchedAt).toLocaleString('ru-RU', { timeZone: data.settings.timezone })}
            </span>
            <span>{data.settings.timezone}</span>
          </footer>
        </div>
      </main>
      <Banner data={data} />
      {palette && <Palette zone={data.settings.timezone} onClose={() => setPalette(false)} />}
    </div>
  )
}
