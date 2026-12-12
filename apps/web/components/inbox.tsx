import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Bell, CheckCheck, Mail, MailOpen, X } from 'lucide-react'
import {
  eventNames,
  type Dashboard,
  type InboxPage,
  type MarkChange,
  type NotificationItem,
  type Preferences,
} from '@nexus/core'
import type { Update } from './layouts'
import { api } from './api'

const levels = { info: 'Информация', warning: 'Предупреждение', critical: 'Критическое' }
const date = (item: NotificationItem, prefs: Preferences) =>
  new Date(item.created_at).toLocaleString('ru-RU', {
    timeZone: prefs.timezone,
    dateStyle: 'short',
    timeStyle: 'medium',
  })
function Entry({ item, data }: { item: NotificationItem; data: Dashboard }) {
  return (
    <>
      <span className={'recordIcon ' + item.level}>
        {item.read_at ? <MailOpen size={16} /> : <Mail size={16} />}
      </span>
      <span className="entryTitle">
        {eventNames[item.type] ?? item.type}
        <small>
          {levels[item.level]} · {date(item, data.settings)}
        </small>
      </span>
      {!item.read_at && <span className="unreadDot" aria-label="Не прочитано" />}
    </>
  )
}

export function Recent({ data }: { data: Dashboard }) {
  return (
    <section className="card">
      <div className="row">
        <h2>Уведомления · {data.unread}</h2>
        <Link href="/notifications" className="action" aria-label="Все уведомления">
          <ArrowUpRight size={18} />
        </Link>
      </div>
      {data.recent.map((item) => (
        <Link className="inboxItem" key={item.id} href="/notifications">
          <Entry data={data} item={item} />
        </Link>
      ))}
      {!data.recent.length && <p className="empty">Уведомлений пока нет</p>}
    </section>
  )
}

export function Channels({ data, save, disabled }: { data: Dashboard; save: Update; disabled: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<Dashboard['channels']>()
  const { inbox, banner } = pending ?? data.channels
  async function change(channels: Dashboard['channels']) {
    setError('')
    setBusy(true)
    setPending(channels)
    try {
      await save({ channels, revision: data.settings.revision })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось изменить каналы')
    } finally {
      setBusy(false)
      setPending(undefined)
    }
  }
  return (
    <section className="card preferences">
      <div className="row">
        <h2>Каналы уведомлений</h2>
        <Bell size={18} />
      </div>
      <fieldset disabled={disabled || busy} className="stack">
        <label className="check">
          <input
            type="checkbox"
            checked={inbox}
            onChange={(e) => change({ inbox: e.target.checked, banner: false })}
          />
          Входящие в NEXUS OS
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={banner}
            disabled={!inbox}
            onChange={(e) => change({ inbox, banner: e.target.checked })}
          />
          Баннеры в открытом приложении
        </label>
        <small>Критические уведомления всегда попадают во входящие. Внешние каналы не подключены.</small>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </section>
  )
}

export function Banner({ data }: { data: Dashboard }) {
  const item = data.recent[0]
  const last = useRef(item?.id)
  const [banner, setBanner] = useState<NotificationItem>()
  useEffect(() => {
    const known = last.current
    last.current = item?.id
    if (data.channels.banner && item && !item.read_at && item.id !== known) setBanner(item)
    else if (!data.channels.banner || item?.read_at) setBanner(undefined)
  }, [item, data.channels.banner])
  useEffect(() => {
    if (!banner) return
    const timer = setTimeout(() => setBanner(undefined), 5000)
    return () => clearTimeout(timer)
  }, [banner])
  return banner ? (
    <div className="banner" role="status">
      <Bell size={17} />
      <Link href="/notifications">{eventNames[banner.type] ?? banner.type}</Link>
      <button onClick={() => setBanner(undefined)} aria-label="Закрыть уведомление" className="icon">
        <X size={15} />
      </button>
    </div>
  ) : null
}

function Details({
  item,
  data,
  mark,
  close,
  disabled,
}: {
  item: NotificationItem
  data: Dashboard
  mark: (edit: MarkChange) => Promise<void>
  close: () => void
  disabled: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function toggle() {
    setBusy(true)
    try {
      await mark({ id: item.id, read: !item.read_at })
      ref.current?.close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка изменения статуса')
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog className="drawer" aria-label="Детали уведомления" onClose={close} ref={ref}>
      <div className="row">
        <span className={'level ' + item.level}>{levels[item.level]}</span>
        <button className="icon" aria-label="Закрыть" onClick={() => ref.current?.close()}>
          <X size={18} />
        </button>
      </div>
      <div className="stack">
        <h2>{eventNames[item.type] ?? item.type}</h2>
        <p className="muted">
          {date(item, data.settings)} · {item.read_at ? 'Прочитано' : 'Не прочитано'}
        </p>
        <div className="eventMeta">
          <strong>Связанное событие</strong>
          <code>{item.type}</code>
          <code>{item.event_id}</code>
        </div>
        <Link
          href={
            item.type === 'layout.updated'
              ? '/dashboard'
              : item.type === 'settings.updated'
                ? '/settings'
                : '/events'
          }
        >
          <ArrowUpRight size={17} />
          {item.type === 'layout.updated'
            ? 'Открыть рабочий стол'
            : item.type === 'settings.updated'
              ? 'Открыть настройки'
              : 'Открыть журнал событий'}
        </Link>
        <button className="primary" onClick={toggle} disabled={disabled || busy}>
          <CheckCheck size={17} />
          {item.read_at ? 'Отметить непрочитанным' : 'Отметить прочитанным'}
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </dialog>
  )
}

export function Inbox({
  data,
  mark,
  disabled,
}: {
  data: Dashboard
  mark: (edit: MarkChange) => Promise<void>
  disabled: boolean
}) {
  const params = useSearchParams()
  const [state, setState] = useState(params.get('state') === 'unread' ? 'unread' : 'all')
  const [level, setLevel] = useState('all')
  const [history, setHistory] = useState<string[]>([])
  const [page, setPage] = useState<InboxPage>()
  const [selected, setSelected] = useState<NotificationItem>()
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const before = history.at(-1)
  useEffect(() => {
    let live = true
    setError('')
    setPage(undefined)
    const search = new URLSearchParams({ state, level })
    if (before) search.set('before', before)
    api<InboxPage>('notifications?' + search)
      .then((result) => {
        if (live) setPage(result)
      })
      .catch((e) => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [state, level, before, retry, data.fetchedAt])
  return (
    <section className="card inbox">
      <div className="row">
        <h2>Входящие · {data.unread}</h2>
        <Link className="action" href="/settings?view=channels">
          Каналы <ArrowUpRight size={15} />
        </Link>
      </div>
      <div className="filters">
        <select
          value={state}
          aria-label="Статус прочтения"
          onChange={(e) => {
            setHistory([])
            setState(e.target.value)
          }}
        >
          <option value="all">Все сообщения</option>
          <option value="unread">Непрочитанные</option>
          <option value="read">Прочитанные</option>
        </select>
        <select
          value={level}
          aria-label="Важность"
          onChange={(e) => {
            setHistory([])
            setLevel(e.target.value)
          }}
        >
          <option value="all">Все уровни</option>
          {Object.entries(levels).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <div className="buttons">
          <p className="error" role="alert">
            {error}
          </p>
          <button className="ghost" onClick={() => setRetry((v) => v + 1)}>
            Повторить
          </button>
        </div>
      ) : !page ? (
        <p role="status" className="empty">
          Загрузка уведомлений…
        </p>
      ) : page.items.length === 0 ? (
        <p className="empty">Нет уведомлений по выбранным фильтрам</p>
      ) : (
        page.items.map((item) => (
          <button key={item.id} className="inboxItem" onClick={() => setSelected(item)}>
            <Entry item={item} data={data} />
          </button>
        ))
      )}
      <div className="buttons">
        {before && (
          <button className="ghost" onClick={() => setHistory(history.slice(0, -1))}>
            Назад
          </button>
        )}
        {page?.next && (
          <button className="ghost" onClick={() => setHistory([...history, page.next!])}>
            Далее
          </button>
        )}
      </div>
      {selected && (
        <Details
          data={data}
          item={selected}
          disabled={disabled}
          mark={mark}
          close={() => setSelected(undefined)}
        />
      )}
    </section>
  )
}
