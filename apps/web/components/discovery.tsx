import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ArrowLeft, ArrowRight, ArrowUpRight, CalendarDays, Clock, Network, Search } from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import { objectUrl, kinds, type ActivityPage } from '@nexus/core/interactions'
import type { SearchHit, TimelineRow } from '@nexus/core/graph'
import { api, Failure } from './api'

function usePages<T>(url: string, stamp: string, delay = 0) {
  const [page, show] = useState<ActivityPage<T>>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(true)
  const [cursor, setCursor] = useState('')
  const [retry, repeat] = useState(0)
  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      wait(true)
      try {
        const result = await api<ActivityPage<T>>(
          url + (cursor ? (url.includes('?') ? '&' : '?') + 'after=' + cursor : ''),
        )
        if (!active) return
        show((old) =>
          cursor && old ? { items: [...old.items, ...result.items], next: result.next } : result,
        )
        fail('')
      } catch (e) {
        if (!active) return
        if (e instanceof Failure && ['AUTH', 'DENIED', 'CONFIG', 'MISSING'].includes(e.code)) show(undefined)
        fail(e instanceof Error ? e.message : 'Не удалось получить данные')
      } finally {
        if (active) wait(false)
      }
    }, delay)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [url, cursor, retry, delay])
  // Refresh from the first page after a new dashboard snapshot.
  useEffect(() => {
    setCursor('')
    repeat((n) => n + 1)
  }, [stamp])
  const controls = (
    <>
      {error && (
        <div role="alert" className="notice">
          {error}
          <button className="ghost" onClick={() => repeat((n) => n + 1)} disabled={busy}>
            Повторить
          </button>
        </div>
      )}
      {busy && (
        <p role="status" className="muted">
          Загрузка…
        </p>
      )}
      {!busy && !error && page?.next && (
        <button className="ghost" onClick={() => setCursor(page.next!)}>
          Показать ещё
        </button>
      )}
    </>
  )
  return { items: page?.items, controls }
}

export function SearchResults({ term, close, zone }: { term: string; close: () => void; zone: string }) {
  const { items, controls } = usePages<SearchHit>('search?q=' + encodeURIComponent(term), '', 260)
  return (
    <div className="searchMatches">
      <small>Объекты и события</small>
      {items?.map((hit) => {
        const obj = 'object' in hit ? hit.object : null
        return (
          <Link key={hit.id} onClick={close} href={obj ? objectUrl(obj) : '/timeline?id=' + hit.id}>
            {obj ? <Search size={15} /> : <Clock size={15} />}
            <span>
              {'object' in hit ? hit.object.title : (eventNames[hit.action] ?? hit.action)}
              <small>
                {'object' in hit
                  ? kinds[hit.object.kind]
                  : [hit.title, new Date(hit.timestamp).toLocaleString('ru-RU', { timeZone: zone })]
                      .filter(Boolean)
                      .join(' · ')}
              </small>
            </span>
            <ArrowUpRight size={15} />
          </Link>
        )
      })}
      {items?.length === 0 && <p className="muted">Объектов и событий не найдено</p>}
      {controls}
    </div>
  )
}

type Props = { data: Dashboard; offline: boolean }
export function Timeline(props: Props) {
  const params = useSearchParams()
  return <Chronology {...props} key={params.toString()} id={params.get('id') ?? ''} />
}

function Chronology({ data, offline, id }: Props & { id: string }) {
  const [project, filter] = useState('')
  const query = id ? '?id=' + encodeURIComponent(id) : project ? '?projectId=' + project : ''
  return (
    <div className="workRoot stack timeline">
      {id && (
        <Link href="/timeline" className="action back">
          <ArrowLeft size={15} />
          Вся хронология
        </Link>
      )}
      <div className="workTitle">
        <div>
          <h1>{id ? 'Событие' : 'Хронология'}</h1>
          <p className="muted">Digital Timeline · {data.settings.timezone}</p>
        </div>
        {!id && (
          <div className="workToolbar">
            <select
              aria-label="Фильтр по проекту"
              value={project}
              disabled={offline}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">Все проекты и система</option>
              {data.projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <Dates key={query} url={'timeline' + query} data={data} />
    </div>
  )
}
function Dates({ url, data }: { url: string; data: Dashboard }) {
  const { items, controls } = usePages<TimelineRow>(url, data.fetchedAt)
  const zone = data.settings.timezone
  const byDay = Object.groupBy(items ?? [], (e) =>
    new Date(e.created_at).toLocaleDateString('ru-RU', {
      timeZone: zone,
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }),
  )
  return (
    <>
      {Object.entries(byDay).map(([day, events]) => (
        <section key={day}>
          <h2>
            <CalendarDays size={17} />
            {day}
          </h2>
          {events?.map((e) => {
            const first = e.origin
            const last = e.destination
            return (
              <article className="timeItem" key={e.id}>
                <time dateTime={e.created_at}>
                  {new Date(e.created_at).toLocaleTimeString('ru-RU', { timeZone: zone })}
                </time>
                <div>
                  <strong>{eventNames[e.action] ?? e.action}</strong>
                  <div className="timeLinks">
                    {first ? (
                      <>
                        <Link href={objectUrl(first)}>{first.title}</Link>
                        {last && (
                          <>
                            <ArrowRight size={14} />
                            <Link href={objectUrl(last)}>{last.title}</Link>
                          </>
                        )}
                      </>
                    ) : (
                      <Link href={e.source === 'settings' ? '/settings' : '/dashboard'}>
                        {e.source === 'settings' ? 'Настройки' : 'Рабочая среда'}
                      </Link>
                    )}
                  </div>
                </div>
                {first && (
                  <div className="timeLinks">
                    <Link className="action" href={'/core/graph?id=' + first.id}>
                      <Network size={15} />
                      Граф
                    </Link>
                    <Link className="action" href={'/core/interactions?correlationId=' + e.correlation_id}>
                      Цепочка <ArrowUpRight size={14} />
                    </Link>
                  </div>
                )}
              </article>
            )
          })}
        </section>
      ))}
      {items?.length === 0 && <p className="card empty">У этого проекта пока нет событий</p>}
      {controls}
    </>
  )
}
