import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  History,
  Network,
  Search,
  Waypoints,
} from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import {
  kinds,
  objectUrl,
  relations,
  sources,
  type ActivityPage,
  type Entity,
  type Interaction,
  type Relationship,
} from '@nexus/core/interactions'
import { api, Failure } from './api'

type Entry = Interaction | Relationship
type Props = { data: Dashboard; offline: boolean }
const route = '/core/interactions'
const objectHistory = (id: string) => route + '?entityId=' + id
const states = { success: 'Выполнено', failed: 'Ошибка', pending: 'В ожидании' }

function Endpoint({ item }: { item: Entity }) {
  return (
    <div className="flowObject">
      <small>
        {kinds[item.kind]}
        {item.archived ? ' · В архиве' : ''}
      </small>
      <Link href={objectUrl(item)}>
        {item.title} <ArrowUpRight size={14} />
      </Link>
      <Link href={objectHistory(item.id)} className="action">
        <History size={14} />
        История объекта
      </Link>
    </div>
  )
}
function EntryRow({ item, zone, chain }: { item: Entry; zone: string; chain: boolean }) {
  const event = 'action' in item ? item : null
  const relation = item.relationshipType && (relations[item.relationshipType] ?? item.relationshipType)
  const status =
    'inactive' in item
      ? item.hidden
        ? 'Связь скрыта'
        : item.inactive
          ? 'В архиве'
          : 'Связь активна'
      : states[item.status]
  const Icon = event
    ? event.status === 'success'
      ? Check
      : event.status === 'failed'
        ? CircleAlert
        : Clock
    : Network
  const label = event ? (eventNames[event.action] ?? event.action) : relation
  return (
    <details className="flowEntry">
      <summary>
        <span className={'flowIcon ' + (event?.status ?? 'edge')}>
          <Icon size={17} />
        </span>
        <span className="flowInfo">
          <strong>{label}</strong>
          <span>
            {item.origin.title}
            {item.destination && (
              <>
                {' '}
                <ArrowRight size={13} /> {item.destination.title}
              </>
            )}
          </span>
        </span>
        <span className="flowTime">
          {event ? sources[event.source] : status}
          <time dateTime={item.timestamp}>
            {new Date(item.timestamp).toLocaleString('ru-RU', {
              timeZone: zone,
              dateStyle: 'short',
              timeStyle: 'medium',
            })}
          </time>
        </span>
        <ChevronDown size={16} />
      </summary>
      <div className="flowBody">
        <div className="flowPair">
          <Endpoint item={item.origin} />
          {item.destination && (
            <>
              <span className="flowDirection">
                <ArrowRight size={16} />
                {relation}
              </span>
              <Endpoint item={item.destination} />
            </>
          )}
        </div>
        <div className="flowMeta">
          <span>{status}</span>
          {event && (
            <>
              {event.quantity !== undefined && (
                <span>
                  В составе · {event.previousQuantity} → {event.quantity} шт.
                </span>
              )}
              <code>{event.action}</code>
              {!chain && (
                <Link className="action" href={route + '?correlationId=' + event.correlationId}>
                  <Waypoints size={15} />
                  Вся цепочка
                </Link>
              )}
            </>
          )}
        </div>
        <small>
          {event ? 'Событие' : 'Связь'} · {item.id}
        </small>
        {event && <small>Цепочка · {event.correlationId}</small>}
      </div>
    </details>
  )
}

function Feed({
  data,
  offline,
  query,
  links,
  chain,
  entityId,
}: Props & { query: string; links: boolean; chain: boolean; entityId: string }) {
  const [pages, setPages] = useState<string[]>([])
  const [result, setResult] = useState<ActivityPage<Entry>>()
  const [error, setError] = useState('')
  const [retry, repeat] = useState(0)
  const cursor = pages.at(-1)
  const url = (links ? 'relationships' : 'interactions') + '?' + query + (cursor ? '&after=' + cursor : '')
  useEffect(() => {
    let live = true
    if (offline) return
    api<ActivityPage<Entry>>(url)
      .then((page) => {
        if (live) {
          setResult(page)
          setError('')
        }
      })
      .catch((err) => {
        if (!live) return
        if (err instanceof Failure && ['AUTH', 'DENIED', 'MISSING', 'CONFIG'].includes(err.code))
          setResult(undefined)
        setError(err instanceof Error ? err.message : 'Не удалось получить историю')
      })
    return () => {
      live = false
    }
  }, [url, data.fetchedAt, offline, retry])
  function change(next: string[]) {
    setResult(undefined)
    setError('')
    setPages(next)
  }
  const focus = result?.items.flatMap((x) => [x.origin, x.destination]).find((obj) => obj?.id === entityId)
  return (
    <>
      {error && (
        <div className="notice" role="alert">
          {error}
          <button disabled={offline} className="ghost" onClick={() => repeat((n) => n + 1)}>
            Повторить
          </button>
        </div>
      )}
      {!result && !error && (
        <p role="status">{offline ? 'История недоступна без подключения' : 'Загрузка истории…'}</p>
      )}
      {result && (
        <>
          {focus && (
            <Link className="action back" href={objectUrl(focus)}>
              {kinds[focus.kind]} · {focus.title} <ArrowUpRight size={15} />
            </Link>
          )}
          {result.items.length ? (
            <div className="flowList">
              {result.items.map((item) => (
                <EntryRow key={item.id} item={item} zone={data.settings.timezone} chain={chain} />
              ))}
            </div>
          ) : (
            <div className="card empty">
              {links
                ? 'Связей по этим условиям нет'
                : query || cursor
                  ? 'Действий по этим условиям нет'
                  : 'Здесь появятся действия с проектами, задачами, оборудованием и карточками.'}
              {!query && !cursor && (
                <Link className="action" href="/projects">
                  Открыть проекты <ArrowUpRight size={14} />
                </Link>
              )}
            </div>
          )}
        </>
      )}
      {(pages.length > 0 || result?.next) && (
        <div className="buttons">
          <button
            className="ghost"
            disabled={offline || !pages.length || !result}
            onClick={() => change(pages.slice(0, -1))}
          >
            <ArrowLeft size={15} />
            Назад
          </button>
          <small>Страница {pages.length + 1}</small>
          <button
            className="ghost"
            disabled={offline || !result?.next}
            onClick={() => result?.next && change([...pages, result.next])}
          >
            Далее <ArrowRight size={15} />
          </button>
        </div>
      )}
    </>
  )
}

export default function Interactions(props: Props) {
  const params = useSearchParams()
  return <Explorer key={params.toString()} params={params} {...props} />
}
function Explorer({ data, offline, params }: Props & { params: ReturnType<typeof useSearchParams> }) {
  const entityId = params.get('entityId') ?? ''
  const correlationId = params.get('correlationId') ?? ''
  const links = !!entityId && params.get('view') === 'links'
  const chain = !!correlationId && !links
  const [source, selectSource] = useState('')
  const [term, search] = useState('')
  const [archived, showArchived] = useState(false)
  const query = new URLSearchParams()
  if (entityId) query.set('entityId', entityId)
  if (links) {
    if (archived) query.set('includeArchived', '1')
  } else {
    if (chain) query.set('correlationId', correlationId)
    if (source) query.set('source', source)
    if (term) query.set('q', term)
  }
  const heading = chain
    ? 'Цепочка действий'
    : links
      ? 'Связи объекта'
      : entityId
        ? 'История объекта'
        : 'Взаимодействия'
  return (
    <div className="workRoot stack flowRoot">
      {(chain || entityId) && (
        <Link className="action back" href={route}>
          <ArrowLeft size={15} />
          Все взаимодействия
        </Link>
      )}
      <div className="workTitle">
        <div>
          <h1>{heading}</h1>
          <p className="muted">
            {chain
              ? 'От первого действия к последнему · ' + correlationId
              : links
                ? 'Направление показано от источника к связанному объекту.'
                : 'История проектов, задач, оборудования и карточек. Новые действия сверху.'}
          </p>
        </div>
        {entityId && !chain && (
          <Link className="ghost" href={objectHistory(entityId) + (links ? '' : '&view=links')}>
            {links ? (
              <>
                <History size={16} />
                История объекта
              </>
            ) : (
              <>
                <Network size={16} />
                Связи объекта
              </>
            )}
          </Link>
        )}
      </div>
      {links ? (
        <label className="check">
          <input type="checkbox" checked={archived} onChange={(e) => showArchived(e.target.checked)} />
          Показать скрытые и архивные связи
        </label>
      ) : (
        !chain && (
          <form
            className="workToolbar flowFilter"
            onSubmit={(e) => {
              e.preventDefault()
              search(String(new FormData(e.currentTarget).get('q') ?? '').trim())
            }}
            onReset={() => {
              search('')
              selectSource('')
            }}
          >
            <label className="workSearch">
              <Search size={17} />
              <input
                type="search"
                maxLength={100}
                name="q"
                aria-label="Поиск действий"
                placeholder="Объект, действие или ID цепочки"
              />
            </label>
            <select aria-label="Модуль" value={source} onChange={(e) => selectSource(e.target.value)}>
              <option value="">Все модули</option>
              {Object.entries(sources).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button className="primary">Найти</button>
            {(term || source) && (
              <button type="reset" className="ghost">
                Сбросить
              </button>
            )}
          </form>
        )
      )}
      <Feed
        key={query.toString()}
        data={data}
        offline={offline}
        query={query.toString()}
        links={links}
        chain={chain}
        entityId={entityId}
      />
    </div>
  )
}
