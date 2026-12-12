'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowLeft,
  ArrowUpRight,
  Boxes,
  ChevronRight,
  CircuitBoard,
  Cpu,
  FileText,
  ImageIcon,
  Layers3,
  MapPin,
  PackageOpen,
  Pencil,
  Plus,
  Search,
} from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import {
  conditions,
  totalPrice,
  type StockModel,
  type InventoryPage,
  type InventoryResult,
  type InventoryCommand,
} from '@nexus/core/arsenal'
import { api } from './api'
import { StockEditor, type StockDialog } from './stock-editor'
import { useRecords } from './use-records'
import { formatDay } from './work-board'

type Props = { data: Dashboard; reload: () => Promise<void>; offline: boolean }
type Controls = { disabled: boolean; open: (item: StockDialog) => void; project: string }
function price(amount: string | null) {
  if (amount === null) return '—'
  const [whole, decimals = '00'] = amount.split('.')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + decimals + ' сом'
}
const inProject = (project: string) => (project ? '&project=' + project : '')
function Balance({ items }: { items: StockModel[] }) {
  const known = items.filter((row) => row.quantity !== null)
  const sum = (key: 'available' | 'reserved' | 'issued' | 'quantity' | 'unpriced') =>
    known.reduce((n, row) => n + (row[key] ?? 0), 0)
  const blocked = sum('quantity') - sum('available') - sum('issued') - sum('reserved')
  const stats = [
    {
      title: 'Всего, шт.',
      value: sum('quantity'),
      hint: blocked ? blocked + ' недоступно' : 'По учтённым партиям',
    },
    { title: 'Доступно', value: sum('available'), hint: 'На складе' },
    { title: 'В резерве', value: sum('reserved'), hint: 'До выдачи' },
    { title: 'Выдано', value: sum('issued'), hint: 'В проектах' },
    {
      title: 'Стоимость',
      value: price(totalPrice(known)),
      hint: sum('unpriced') ? sum('unpriced') + ' шт. без цены' : 'По цене покупки',
    },
  ]
  return (
    <div className="stockStats" role="group" aria-label="Итоги по партиям">
      {stats.map((s) => (
        <div key={s.title}>
          <span>{s.title}</span>
          <strong>{known.length ? s.value : '—'}</strong>
          <small>{known.length ? s.hint : 'Нет данных'}</small>
        </div>
      ))}
    </div>
  )
}
function Overview({ items, controls }: { items: StockModel[]; controls: Controls }) {
  const [search, setSearch] = useState('')
  const [category, selectCategory] = useState('')
  const [filter, selectFilter] = useState('all')
  const categories = [...new Set(items.map((row) => row.category).filter(Boolean))].sort()
  const shown = items
    .filter(
      (row) =>
        (!category || category === row.category) &&
        [row.name, row.model, row.manufacturer, row.category].some((value) =>
          value.toLowerCase().includes(search.trim().toLowerCase()),
        ) &&
        (filter === 'all' ||
          (filter === 'free' && !!row.available) ||
          (filter === 'inUse' && (row.issued || row.reserved)) ||
          (filter === 'none' && row.available === 0) ||
          (filter === 'unknown' && row.quantity === null)),
    )
    .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }))
  return (
    <>
      <div className="workTitle">
        <div>
          <h1>Arsenal</h1>
          <p className="muted">
            Моделей · {items.length}　Без учёта · {items.filter((row) => row.quantity === null).length}
          </p>
        </div>
        <button
          className="primary"
          disabled={controls.disabled}
          onClick={() => controls.open({ kind: 'model' })}
        >
          <Plus size={17} />
          Новый компонент
        </button>
      </div>
      <Balance items={items} />
      <div className="workToolbar filtersBar">
        <div className="workSearch">
          <Search size={17} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Поиск оборудования"
            placeholder="Название, модель или производитель"
          />
        </div>
        <select aria-label="Категория" value={category} onChange={(e) => selectCategory(e.target.value)}>
          <option value="">Все категории</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select aria-label="Наличие" value={filter} onChange={(e) => selectFilter(e.target.value)}>
          <option value="all">Все остатки</option>
          <option value="free">Есть свободные</option>
          <option value="inUse">В проектах</option>
          <option value="none">Нет свободных</option>
          <option value="unknown">Без учёта</option>
        </select>
      </div>
      {!shown.length ? (
        <section className="card empty">
          {items.length ? 'Совпадений нет' : 'Добавьте первый компонент'}
        </section>
      ) : (
        <div className="inventoryGrid">
          {shown.map((row) => {
            const Icon = row.category === 'Микроконтроллеры' ? Cpu : row.category ? CircuitBoard : Boxes
            return (
              <Link
                key={row.id}
                className="inventoryItem"
                href={'/arsenal?id=' + row.id + inProject(controls.project)}
                aria-label={'Открыть компонент · ' + row.name}
              >
                <div className="stockHeading">
                  <span className="projectGlyph">
                    <Icon size={21} />
                  </span>
                  <div>
                    <strong>{row.name}</strong>
                    <small>
                      {[row.category, row.model || row.manufacturer].filter(Boolean).join(' · ') ||
                        'Без категории'}
                    </small>
                  </div>
                  <ChevronRight size={16} />
                </div>
                <div className="stockNumbers">
                  {row.quantity === null ? (
                    <span>
                      <PackageOpen size={15} /> Остаток не указан
                    </span>
                  ) : (
                    <>
                      <span className={row.available ? 'success' : 'warning'}>
                        Доступно {row.available} из {row.quantity}
                      </span>
                      <small>
                        Резерв {row.reserved} · Выдано {row.issued}
                      </small>
                    </>
                  )}
                </div>
              </Link>
            )
          })}
        </div>
      )}
    </>
  )
}
function Detail({ row: r, controls, data }: { row: StockModel; controls: Controls; data: Dashboard }) {
  const { open, disabled } = controls
  const projectLink = (id: string) => '/projects?id=' + id + '&tab=components'
  return (
    <>
      <div className="buttons">
        <Link
          className="action"
          href={controls.project ? '/arsenal?project=' + controls.project : '/arsenal'}
        >
          <ArrowLeft size={14} />
          Все компоненты
        </Link>
        {controls.project && (
          <Link className="action" href={projectLink(controls.project)}>
            К проекту <ArrowUpRight size={15} />
          </Link>
        )}
      </div>
      <div className="workTitle">
        <div>
          <h1>{r.name}</h1>
          <p className="muted">
            {[r.model, r.manufacturer, r.category].filter(Boolean).join(' · ') || 'Характеристики не указаны'}
          </p>
        </div>
        <div className="buttons">
          <button className="ghost" onClick={() => open({ kind: 'model', row: r })} disabled={disabled}>
            <Pencil size={15} />
            Изменить
          </button>
          <button className="primary" onClick={() => open({ kind: 'batch', row: r })} disabled={disabled}>
            <Plus size={16} />
            Новая партия
          </button>
        </div>
      </div>
      <Balance items={[r]} />
      <div className="stockContent">
        <div className="stack">
          <section className="card">
            <div className="row">
              <h2>Партии</h2>
              <Layers3 size={17} className="muted" />
            </div>
            {!r.batches.length && (
              <p className="empty">Остаток пока неизвестен. Добавьте партию после пересчёта.</p>
            )}
            {r.batches.map((b) => (
              <article className="stockRow" aria-label={b.label} key={b.id}>
                <div className="row">
                  <strong>{b.label}</strong>
                  <button
                    className="action"
                    disabled={disabled}
                    onClick={() => open({ kind: 'batch', row: r, batch: b })}
                  >
                    <Pencil size={14} />
                    Изменить партию
                  </button>
                </div>
                <div className="workMeta">
                  <span className={['good', 'new'].includes(b.condition) ? 'success' : 'warning'}>
                    {conditions[b.condition]}
                  </span>
                  {b.purchased_on && <span>{formatDay(b.purchased_on)}</span>}
                  {b.location && (
                    <span>
                      <MapPin size={13} /> {b.location}
                    </span>
                  )}
                </div>
                <p>
                  {b.quantity} шт. ·{' '}
                  {b.unit_cost !== null ? price(b.unit_cost) + ' за шт.' : 'Цена не указана'}
                </p>
                <div className="stockAction">
                  <div>
                    <strong>Доступно · {b.available}</strong>
                    <small>
                      Резерв {b.reserved} · Выдано {b.issued}
                    </small>
                  </div>
                  {b.available > 0 &&
                    (data.projects.length ? (
                      <button
                        disabled={disabled}
                        className="ghost"
                        onClick={() => open({ kind: 'allocate', row: r, batch: b })}
                      >
                        Распределить
                      </button>
                    ) : (
                      <Link href="/projects?new=1" className="action">
                        Создать проект
                      </Link>
                    ))}
                </div>
              </article>
            ))}
          </section>
          <section className="card">
            <div className="row">
              <h2>Распределение</h2>
              <Boxes size={17} className="muted" />
            </div>
            {!r.allocations.length && <p className="empty">Резервов и выдач нет</p>}
            {r.allocations.map((a) => (
              <article key={a.id} className="stockRow">
                <div className="row">
                  <Link className="action" href={projectLink(a.project_id)}>
                    {a.name} {a.archived ? '· В архиве' : ''} <ArrowUpRight size={14} />
                  </Link>
                  <strong>
                    {a.state === 'reserved' ? 'Резерв' : 'Выдано'} · {a.quantity} шт.
                  </strong>
                </div>
                <small>{r.batches.find((b) => b.id === a.batch_id)?.label}</small>
                <div className="buttons">
                  {a.state === 'reserved' && !a.archived && (
                    <button
                      className="ghost"
                      disabled={disabled}
                      onClick={() => open({ kind: 'issue', row: r, allocation: a })}
                    >
                      Выдать резерв
                    </button>
                  )}
                  <button
                    className="action"
                    disabled={disabled}
                    onClick={() => open({ kind: 'release', row: r, allocation: a })}
                  >
                    {a.state === 'reserved' ? 'Снять резерв' : 'Вернуть на склад'}
                  </button>
                </div>
              </article>
            ))}
            {r.devices.length > 0 && (
              <>
                <h3>В составе устройств</h3>
                {r.devices.map((d) => (
                  <div key={d.id} className="material">
                    <Link href={'/engineering?id=' + d.id}>
                      {d.name} · {d.quantity} шт. <ArrowUpRight size={14} />
                    </Link>
                  </div>
                ))}
              </>
            )}
            {r.links.length > 0 && (
              <>
                <h3>Связи с проектами</h3>
                <small>Без изменения остатка</small>
                {r.links.map((p) => (
                  <div key={p.id} className="material">
                    <Link href={projectLink(p.id)}>
                      {p.name}
                      {p.archived ? ' · В архиве' : ''} <ArrowUpRight size={14} />
                    </Link>
                  </div>
                ))}
              </>
            )}
          </section>
        </div>
        <div className="stack">
          <section className="card">
            <div className="row">
              <h2>О компоненте</h2>
              <CircuitBoard size={18} className="muted" />
            </div>
            {r.specs && <p className="projectDescription">{r.specs}</p>}
            {r.notes && (
              <>
                <small>Заметки</small>
                <p className="projectDescription">{r.notes}</p>
              </>
            )}
            {!r.specs && !r.notes && !r.photo && !r.datasheet && (
              <p className="empty">В редакторе можно добавить характеристики, заметки и ссылки.</p>
            )}
            <div className="buttons">
              {r.datasheet && (
                <a className="action" target="_blank" rel="noreferrer" href={r.datasheet}>
                  <FileText size={15} />
                  Datasheet <ArrowUpRight size={12} />
                </a>
              )}
              {r.photo && (
                <a className="action" target="_blank" rel="noreferrer" href={r.photo}>
                  <ImageIcon size={15} />
                  Фотография <ArrowUpRight size={12} />
                </a>
              )}
            </div>
          </section>
          <section className="card">
            <div className="row">
              <h2>История</h2>
              <Link className="action" href={'/core/interactions?entityId=' + r.id}>
                Взаимодействия <ArrowUpRight size={15} />
              </Link>
            </div>
            {!r.history.length && <p className="empty">Изменений ещё нет</p>}
            {r.history.map((e) => (
              <div key={e.id} className="stockEvent">
                <span>
                  {eventNames[e.type] ?? e.type}
                  {e.quantity !== null ? ' · ' + e.quantity + ' шт.' : ''}
                </span>
                <small>
                  {[r.batches.find((b) => b.id === e.batch_id)?.label, e.project_name]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                <small>
                  {new Date(e.created_at).toLocaleString('ru-RU', { timeZone: data.settings.timezone })}
                </small>
              </div>
            ))}
          </section>
        </div>
      </div>
    </>
  )
}
export default function Arsenal(props: Props) {
  const id = useSearchParams().get('id') ?? ''
  return <Inventory key={id} id={id} {...props} />
}
function Inventory({ id, data, reload, offline }: Props & { id: string }) {
  const params = useSearchParams()
  const router = useRouter()
  const project = params.get('project') ?? ''
  const create = params.get('new') === '1'
  const opened = useRef(false)
  const [dialog, open] = useState<StockDialog>()
  const load = useCallback(async () => {
    const items: StockModel[] = []
    let cursor: string | null = null
    do {
      const query = new URLSearchParams()
      if (id) query.set('id', id)
      if (cursor) query.set('after', cursor)
      const page: InventoryPage = await api<InventoryPage>('components?' + query)
      items.push(...page.items)
      cursor = page.next
    } while (cursor)
    return items
  }, [id])
  const { rows, readError, busy, refresh, execute } = useRecords(
    data.fetchedAt,
    reload,
    load,
    (command: InventoryCommand, request_id: string) =>
      api<InventoryResult>('components', 'POST', { ...command, request_id }),
  )
  useEffect(() => {
    if (!create) opened.current = false
    else if (rows && !opened.current) {
      opened.current = true
      open({ kind: 'model' })
    }
  }, [create, rows])
  const controls = {
    open,
    project: data.projects.find((p) => p.id === project)?.id ?? '',
    disabled: busy || offline || !!readError,
  }
  function close(created?: string) {
    open(undefined)
    if (created) router.replace('/arsenal?id=' + created + inProject(controls.project))
    else if (create) router.replace('/arsenal')
  }
  return (
    <div className="workRoot stack arsenal">
      {readError && (
        <div role="alert" className="notice">
          {readError}
          <button onClick={refresh}>Повторить</button>
          <Link href="/arsenal">К списку</Link>
        </div>
      )}
      {!rows && !readError && <p role="status">Загрузка оборудования…</p>}
      {rows &&
        (id ? (
          <Detail row={rows[0]} controls={controls} data={data} />
        ) : (
          <>
            {controls.project && (
              <Link className="action back" href={'/projects?id=' + controls.project + '&tab=components'}>
                <ArrowLeft size={15} />К проекту ·{' '}
                {data.projects.find((p) => p.id === controls.project)?.name}
              </Link>
            )}
            <Overview items={rows} controls={controls} />
          </>
        ))}
      {dialog && rows && (
        <StockEditor
          item={dialog}
          projects={data.projects}
          projectId={controls.project}
          execute={execute}
          disabled={controls.disabled}
          close={close}
        />
      )}
    </div>
  )
}
