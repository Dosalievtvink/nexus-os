'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowRight,
  CircleAlert,
  Database,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import type { Dashboard, Login, Preferences } from '@nexus/core'
import { Mark } from './mark'
import { Catalog, Events, Overview, Settings } from './panels'

const sections = [
  { id: 'dashboard', name: 'Command Center', icon: LayoutDashboard },
  { id: 'catalog', name: 'Каталог', icon: Database },
  { id: 'events', name: 'Журнал событий', icon: Activity },
  { id: 'settings', name: 'Настройки', icon: Settings2 },
]

class Failure extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
async function api<T>(path: string, method = 'GET', body?: Preferences | Login): Promise<T> {
  try {
    const res = await fetch('/api/v1/' + path, {
      method,
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json()
    if (!res.ok) throw new Failure(data.error.code, data.error.message)
    return data as T
  } catch (e) {
    if (e instanceof Failure) throw e
    throw new Failure('NETWORK', 'Нет ответа от сервера. Проверьте соединение.')
  }
}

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
  return (
    <nav aria-label="Разделы">
      {sections.map(({ id, name, icon: Icon }) => (
        <Link key={id} href={'/' + id} aria-current={section === id ? 'page' : undefined}>
          <Icon size={19} />
          <span>{name}</span>
        </Link>
      ))}
    </nav>
  )
}

function Palette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const results = sections.filter((s) => s.name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <dialog ref={ref} onClose={onClose} aria-label="Команды">
      <div className="row">
        <h2>Быстрый переход</h2>
        <button className="icon" aria-label="Закрыть" onClick={() => ref.current?.close()}>
          <X />
        </button>
      </div>
      <input
        autoFocus
        placeholder="Найти раздел"
        aria-label="Найти раздел"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {results.map(({ id, name, icon: Icon }) => (
        <Link key={id} href={'/' + id} onClick={() => ref.current?.close()}>
          <Icon size={17} />
          {name}
        </Link>
      ))}
      {!results.length && <p className="muted">Разделов не найдено</p>}
    </dialog>
  )
}

export default function Console({ section }: { section: string }) {
  const [data, setData] = useState<Dashboard>()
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
  async function save(prefs: Preferences) {
    try {
      const saved = await api<Preferences>('settings', 'PUT', prefs)
      setData((prev) => (prev ? { ...prev, settings: saved } : prev))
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
  const stale = offline || !!failure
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
              {offline ? 'Нет сети.' : failure?.message} Показан последний снимок.
            </p>
          )}
          {section === 'dashboard' && <Overview data={data} stale={stale} />}
          {section === 'catalog' && <Catalog data={data} />}
          {section === 'events' && <Events data={data} />}
          {section === 'settings' && <Settings data={data} save={save} disabled={loading || offline} />}
          <footer>
            <span>
              Снимок от{' '}
              {new Date(data.fetchedAt).toLocaleString('ru-RU', { timeZone: data.settings.timezone })}
            </span>
            <span>{data.settings.timezone}</span>
          </footer>
        </div>
      </main>
      {palette && <Palette onClose={() => setPalette(false)} />}
    </div>
  )
}
