import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Scada } from './scada'
import Studio from './display-studio'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowLeft,
  ArrowUpRight,
  Archive,
  ChevronRight,
  Cpu,
  Folder,
  History,
  Link2,
  Network,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
} from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import {
  capabilityNames,
  type Device,
  type CommandStatus,
  type DeviceCommand,
  type DevicePage,
  type DeviceReceipt,
} from '@nexus/core/devices'
import { DeviceEditor, type DeviceEditorState } from './device-editor'
import { api, Failure } from './api'
import { useRecords } from './use-records'

type Props = { data: Dashboard; reload: () => Promise<void>; offline: boolean }
type Project = Dashboard['projects'][number]
type Controls = { disabled: boolean; run: (cmd: DeviceCommand) => Promise<void>; project?: Project }
const projectPath = (id: string) => '/projects?id=' + id + '&tab=device'
const detail = (id: string, project?: Project) =>
  '/engineering?id=' + id + (project ? '&project=' + project.id : '')
const linked = (d: Device, id: string) => d.projects.some((p) => p.id === id && !p.hidden)
const hidden = (d: Device) => d.projects.length > 0 && d.projects.every((p) => p.hidden || p.archived)
const sector = (d: Device) => (d.archived_at ? 'archive' : hidden(d) ? 'hidden' : 'active')
const connection = { unknown: 'Нет данных', online: 'В сети', offline: 'Отключено', stale: 'Данные устарели' }
function Chip() {
  return (
    <span className="symbolTile device" aria-hidden>
      <Cpu size={23} />
    </span>
  )
}

function Registry({ rows, project, disabled, run }: Controls & { rows: Device[] }) {
  const [term, search] = useState('')
  const [filter, show] = useState('active')
  const matches = rows
    .filter(
      (d) =>
        sector(d) === filter &&
        [
          d.name,
          d.controller,
          d.firmware,
          d.id,
          ...d.projects.filter((p) => !p.hidden).map((p) => p.name),
        ].some((s) => s.toLowerCase().includes(term.trim().toLowerCase())),
    )
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  return (
    <>
      <div className="workToolbar">
        <label className="workSearch">
          <Search size={17} />
          <input
            type="search"
            aria-label="Поиск устройств"
            placeholder="Название, модель, ID, проект…"
            value={term}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select aria-label="Статус устройств" value={filter} onChange={(e) => show(e.target.value)}>
          {Object.entries({ active: 'Активные', hidden: 'Скрытые связи', archive: 'Архив' }).map(
            ([k, label]) => (
              <option key={k} value={k}>
                {label} · {rows.filter((d) => sector(d) === k).length}
              </option>
            ),
          )}
        </select>
      </div>
      {project && <p className="notice">Выберите устройство для проекта «{project.name}»</p>}
      {!matches.length ? (
        <div className="card empty">
          {rows.length ? 'Устройств по этим условиям нет' : 'Зарегистрируйте первое устройство'}
        </div>
      ) : (
        <div className="directoryList">
          {matches.map((d) => (
            <div key={d.id} className="directoryRow">
              <Link href={detail(d.id, project)}>
                <Chip />
                <span className="cardCaption">
                  <strong>{d.name}</strong>
                  <small>
                    {[d.controller, d.firmware].filter(Boolean).join(' · ') || 'Модель не указана'}
                  </small>
                  <small className="nodeId">ID · {d.id.slice(0, 8)}</small>
                </span>
                <span className="cardCount">
                  <Folder size={15} />
                  {d.projects.filter((p) => !p.hidden && !p.archived).length}
                  <span className="srOnly"> проектов</span>
                </span>
                <ChevronRight size={16} />
              </Link>
              {project &&
                !d.archived_at &&
                (linked(d, project.id) ? (
                  <small>В проекте</small>
                ) : (
                  <button
                    className="ghost"
                    disabled={disabled}
                    onClick={() =>
                      void run({ action: 'link', id: d.id, revision: d.revision, project_id: project.id })
                    }
                  >
                    <Link2 size={16} />
                    Связать
                  </button>
                ))}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
function Links({ d, projects, project, disabled, run }: Controls & { d: Device; projects: Project[] }) {
  const [choice, select] = useState(project?.id ?? '')
  const options = projects.filter((p) => !linked(d, p.id))
  const selected = options.find((p) => p.id === choice)?.id ?? ''
  const change = (project_id: string, action: 'link' | 'unlink') =>
    run({ action, project_id, id: d.id, revision: d.revision })
  return (
    <section className="card directoryProjects">
      <h2>Проекты</h2>
      {!d.archived_at && options.length > 0 && (
        <div className="workToolbar">
          <select
            aria-label="Связать с проектом"
            disabled={disabled}
            value={selected}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Выберите проект</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            className="ghost"
            disabled={!selected || disabled}
            onClick={() => void change(selected, 'link')}
          >
            <Link2 size={16} />
            Связать
          </button>
        </div>
      )}
      {!d.projects.length && <p className="muted">Нет связанных проектов</p>}
      {d.projects.map((p) => (
        <div className="material" key={p.id}>
          <div>
            <Link href={projectPath(p.id)}>
              {p.name} <ArrowUpRight size={14} />
            </Link>
            {p.hidden && <small>Связь скрыта</small>}
            {p.archived && <small>Проект в архиве</small>}
          </div>
          {!d.archived_at && !p.archived && (
            <button
              className="action"
              disabled={disabled}
              onClick={() => void change(p.id, p.hidden ? 'link' : 'unlink')}
            >
              {p.hidden ? 'Вернуть связь' : 'Скрыть связь'}
            </button>
          )}
        </div>
      ))}
    </section>
  )
}
function Composition({ d, items, disabled, run }: Controls & { d: Device; items: Dashboard['components'] }) {
  const [selected, select] = useState('')
  const [amount, setAmount] = useState('1')
  const part = d.parts.find((c) => c.id === selected)
  const quantity = Number(amount)
  const scope = { id: d.id, revision: d.revision }
  function choose(id: string) {
    select(id)
    setAmount(String(d.parts.find((c) => c.id === id)?.quantity ?? 1))
  }
  return (
    <section className="card directoryProjects composition">
      <h2>Состав устройства</h2>
      <p className="muted">
        Количество в составе не меняет остаток на складе. Резерв и выдача оформляются в Arsenal.
      </p>
      {!d.archived_at && items.length > 0 && (
        <form
          className="workToolbar"
          onSubmit={(e) => {
            e.preventDefault()
            if (selected && !disabled && quantity !== part?.quantity)
              void run({ ...scope, action: 'component.set', component_id: selected, quantity })
          }}
        >
          <select
            aria-label="Компонент из Arsenal"
            required
            disabled={disabled}
            value={selected}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Выберите компонент</option>
            {items.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <label>
            Шт.{' '}
            <input
              type="number"
              min={1}
              max={1000000}
              required
              aria-label="Количество в устройстве"
              disabled={disabled}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <button className="ghost" disabled={disabled || !selected || part?.quantity === quantity}>
            {part ? 'Изменить количество' : 'Добавить в состав'}
          </button>
        </form>
      )}
      {!d.parts.length && <p className="muted">Состав пока не указан</p>}
      {d.parts.map((c) => (
        <div key={c.id} className="material">
          <div>
            <Link href={'/arsenal?id=' + c.id}>
              {c.name} <ArrowUpRight size={14} />
            </Link>
            <small>
              В составе · {c.quantity} шт. ·{' '}
              {c.available === null ? 'Остаток неизвестен' : 'Доступно на складе · ' + c.available + ' шт.'}
            </small>
          </div>
          {!d.archived_at && (
            <div className="buttons">
              <button className="action" disabled={disabled} onClick={() => choose(c.id)}>
                Изменить
              </button>
              <button
                className="action"
                disabled={disabled}
                onClick={() => {
                  if (window.confirm('Убрать «' + c.name + '» из состава? Остаток на складе сохранится.'))
                    void run({ ...scope, action: 'component.remove', component_id: c.id })
                }}
              >
                Убрать
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
function Diagnostic({
  d,
  disabled,
  refresh,
}: {
  d: Device
  disabled: boolean
  refresh: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const key = useRef<string | null>(null)
  const canPing = d.allowed.includes('command') && d.allowed.includes('ack') && !d.archived_at
  const last = d.last_command
  const waiting = last && ['queued', 'published', 'accepted'].includes(last.status)
  async function ping() {
    if (busy || disabled || waiting || !canPing) return
    setBusy(true)
    fail('')
    key.current ??= crypto.randomUUID()
    try {
      await api<CommandStatus>('commands', 'POST', {
        type: 'device.ping',
        request_id: key.current,
        deviceId: d.id,
      })
      key.current = null
      await refresh()
    } catch (e) {
      if (e instanceof Failure && e.code !== 'NETWORK' && e.code !== 'UNAVAILABLE') key.current = null
      fail(e instanceof Error ? e.message : 'Не удалось отправить запрос')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="deviceProbe">
      <div>
        <span className={d.gateway_online ? 'success' : 'muted'}>
          IoT Gateway · {d.gateway_online ? 'подключён' : 'нет подтверждённой связи'}
        </span>
        {d.measured_at && (
          <small>Замер · {new Date(d.measured_at).toLocaleString('ru-RU', { timeZone: 'UTC' })} UTC</small>
        )}
        {last && (
          <small role="status">
            <Link href={'/core/interactions?correlationId=' + last.commandId}>
              {eventNames[(last.type === 'display.apply' ? 'display.' : 'device.command.') + last.status]} ·
              попыток {last.attempts} <ArrowUpRight size={13} />
            </Link>
          </small>
        )}
        {canPing && !d.gateway_online && !waiting && <small>Запрос может ждать подключения до 30 с</small>}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
      </div>
      {canPing && (
        <button className="ghost" disabled={disabled || busy || !!waiting} onClick={() => void ping()}>
          {waiting || busy ? 'Проверка…' : 'Проверить связь'}
        </button>
      )}
    </div>
  )
}
function Details({
  d,
  data,
  edit,
  refresh,
  ...controls
}: Controls & {
  d: Device
  data: Dashboard
  refresh: () => Promise<void>
  edit: (editor: DeviceEditorState) => void
}) {
  const { disabled, run } = controls
  const date = (stamp: string) =>
    new Date(stamp).toLocaleString('ru-RU', { timeZone: data.settings.timezone })
  const archived = !!d.archived_at
  const config = d.capabilities.includes('config')
  const current = d.configs[0]
  function archive() {
    if (
      archived ||
      window.confirm(
        'Отозвать все права и скрыть устройство во всех проектах? При восстановлении права останутся закрыты.',
      )
    )
      void run({ action: archived ? 'restore' : 'archive', id: d.id, revision: d.revision })
  }
  return (
    <>
      <div className="workTitle">
        <div className="cardIdentity">
          <Chip />
          <div>
            <h1>{d.name}</h1>
            <p className="nodeId">{d.id}</p>
          </div>
        </div>
        <div className="buttons">
          {!archived && (
            <button className="ghost" disabled={disabled} onClick={() => edit({ mode: 'edit', device: d })}>
              <Pencil size={15} />
              Изменить
            </button>
          )}
          <button className="ghost" disabled={disabled} onClick={archive}>
            {archived ? (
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
      {archived && <p className="notice">Устройство в архиве. Разрешения отозваны.</p>}
      <section className="card deviceStatus">
        <div>
          <small>Подключение</small>
          <strong>{connection[d.connection]}</strong>
        </div>
        <div>
          <small>Последняя связь</small>
          <strong>{d.last_seen_at ? date(d.last_seen_at) : '—'}</strong>
        </div>
        <div>
          <small>RSSI</small>
          <strong>{d.rssi === null ? '—' : d.rssi + ' dBm'}</strong>
        </div>
        <div>
          <small>Время работы</small>
          <strong>{d.uptime_seconds === null ? '—' : d.uptime_seconds + ' с'}</strong>
        </div>
        <Diagnostic {...{ d, disabled, refresh }} />
      </section>
      {d.capabilities.includes('display') && !archived && (
        <Link className="action" href={'/engineering/display-studio?id=' + d.id}>
          Display Studio
        </Link>
      )}
      {(d.capabilities.includes('telemetry') || d.measured_at) && (
        <Scada d={d} disabled={disabled} run={run} />
      )}
      <div className="directoryGrid">
        <div className="stack">
          <section className="card cardFields">
            <h2>Об устройстве</h2>
            <dl>
              <div>
                <dt>Контроллер</dt>
                <dd>{d.controller || 'Не указан'}</dd>
              </div>
              <div>
                <dt>Прошивка в реестре</dt>
                <dd>{d.firmware || 'Не указана'}</dd>
              </div>
              {d.reported_firmware && (
                <div>
                  <dt>Версия от устройства</dt>
                  <dd>{d.reported_firmware}</dd>
                </div>
              )}
              <div>
                <dt>Регистрация</dt>
                <dd>{date(d.created_at)}</dd>
              </div>
              {d.url && (
                <div>
                  <dt>Ссылка</dt>
                  <dd>
                    <a href={d.url} target="_blank" rel="noreferrer">
                      {d.url} <ArrowUpRight size={14} />
                    </a>
                  </dd>
                </div>
              )}
            </dl>
            {!archived && !hidden(d) && (
              <Link className="action" href={'/core/graph?id=' + d.id}>
                <Network size={16} />
                Показать на графе
              </Link>
            )}
          </section>
          <Links d={d} projects={data.projects} {...controls} />
          <Composition key={d.id + ':' + d.revision} d={d} items={data.components} {...controls} />
          <section className="card deviceHistory">
            <div className="row">
              <h2>История</h2>
              <Link className="action" href={'/core/interactions?entityId=' + d.id}>
                <History size={16} />
                Все события
              </Link>
            </div>
            {d.activity.slice(0, 5).map((ev) => (
              <div key={ev.id} className="historyEntry">
                <div>
                  {eventNames[ev.type] ?? ev.type}
                  {ev.project_id && <small>{d.projects.find((p) => p.id === ev.project_id)?.name}</small>}
                </div>
                <time dateTime={ev.created_at}>{date(ev.created_at)}</time>
              </div>
            ))}
            {!d.activity.length && <p className="muted">Событий пока нет</p>}
          </section>
        </div>
        <div className="stack">
          <section className="card">
            <div className="row">
              <h2>Возможности и права</h2>
              {!archived && (
                <button
                  className="action"
                  disabled={disabled}
                  onClick={() => edit({ mode: 'policy', device: d })}
                >
                  <ShieldCheck size={16} />
                  Настроить права
                </button>
              )}
            </div>
            {!d.capabilities.length && <p className="muted">Возможности не указаны. Обмен запрещён.</p>}
            {d.capabilities.map((cap) => (
              <div className="service" key={cap}>
                <span>{capabilityNames[cap]}</span>
                {d.allowed.includes(cap) ? (
                  <small className="success">Разрешено</small>
                ) : (
                  <small>Запрещено</small>
                )}
              </div>
            ))}
          </section>
          <section className="card">
            <div className="row">
              <h2>Конфигурация</h2>
              {!archived && config && (
                <button
                  className="action"
                  disabled={disabled}
                  onClick={() => edit({ mode: 'configure', device: d })}
                >
                  <Settings2 size={16} />
                  Новая версия
                </button>
              )}
            </div>
            {!config && !archived && (
              <p className="muted">
                Чтобы сохранить настройки, отметьте поддержку конфигурации в возможностях устройства.
              </p>
            )}
            {config && !current && <p className="muted">Нет сохранённых версий</p>}
            {current && (
              <>
                <p className="muted">Сохранено в реестре. На устройство не отправлено.</p>
                {d.configs.map((c) => (
                  <div key={c.version} className="historyEntry">
                    <div>
                      <strong>Версия {c.version}</strong>
                      <small>
                        Связь каждые {c.heartbeat_seconds} с · {c.timezone}
                      </small>
                      {c.report_seconds !== null && <small>Телеметрия каждые {c.report_seconds} с</small>}
                    </div>
                    <time dateTime={c.created_at}>{date(c.created_at)}</time>
                  </div>
                ))}
              </>
            )}
          </section>
        </div>
      </div>
    </>
  )
}

export default function Devices(props: Props) {
  const id = useSearchParams().get('id') ?? ''
  return <DevicePageView key={id} id={id} {...props} />
}
function DevicePageView({ id, data, reload, offline }: Props & { id: string }) {
  const studio = usePathname() === '/engineering/display-studio'
  const params = useSearchParams()
  const router = useRouter()
  const project = data.projects.find((p) => p.id === params.get('project'))
  const list = '/engineering' + (project ? '?project=' + project.id : '')
  const load = useCallback(async () => {
    const items: Device[] = []
    let cursor: string | null = null
    do {
      const query = new URLSearchParams()
      if (id) query.set('id', id)
      if (cursor) query.set('after', cursor)
      const page: DevicePage = await api<DevicePage>('devices?' + query)
      items.push(...page.items)
      cursor = page.next
    } while (cursor)
    return items
  }, [id])
  const { rows, busy, readError, refresh, execute } = useRecords(
    data.fetchedAt,
    reload,
    load,
    (command: DeviceCommand, request_id: string) =>
      api<DeviceReceipt>('devices', 'POST', { ...command, request_id }),
  )
  const [error, fail] = useState('')
  const [editor, edit] = useState<DeviceEditorState>()
  const d = id ? rows?.[0] : undefined
  const disabled = offline || busy || !!readError
  const polling =
    !d || d.archived_at || offline || busy
      ? 0
      : d.last_command && ['queued', 'published', 'accepted'].includes(d.last_command.status)
        ? 3000
        : d.gateway_online
          ? 15000
          : d.allowed.length
            ? 30000
            : 0
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, polling)
    return () => clearInterval(timer)
  }, [polling, refresh])
  const auto = id ? params.get('edit') === '1' : params.get('new') === '1'
  const opened = useRef(false)
  useEffect(() => {
    if (!auto) {
      opened.current = false
      return
    }
    if (opened.current || disabled || !rows) return
    opened.current = true
    if (!id) edit({ mode: 'create' })
    else if (d && !d.archived_at) edit({ mode: 'edit', device: d })
  }, [id, d, rows, disabled, auto])
  function close(created?: string) {
    edit(undefined)
    if (created) router.replace(detail(created, project))
    else if (auto) router.replace(id ? detail(id, project) : list)
  }
  async function run(cmd: DeviceCommand) {
    fail('')
    try {
      await execute(cmd)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Не удалось сохранить изменения')
    }
  }
  return (
    <div className="workRoot stack directory devices">
      {(id || project) && (
        <div className="buttons">
          {id && (
            <Link className="action" href={list}>
              <ArrowLeft size={16} />
              Реестр устройств
            </Link>
          )}
          {project && (
            <Link className="action" href={projectPath(project.id)}>
              <ArrowLeft size={16} />К проекту · {project.name}
            </Link>
          )}
        </div>
      )}
      {readError && (
        <div className="notice" role="alert">
          {readError}
          <button className="ghost" onClick={() => void refresh()}>
            Повторить
          </button>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {!rows && !readError && <p role="status">Загрузка устройств…</p>}
      {studio && rows && <Studio {...{ d, rows, disabled, refresh }} />}
      {!studio && rows && !id && (
        <>
          <div className="workTitle">
            <div>
              <h1>Устройства</h1>
              <p className="muted">Engineering Lab · Реестр и настройки оборудования</p>
            </div>
            <Link className="action" href="/engineering/display-studio">
              Display Studio
            </Link>
            <button className="primary" disabled={disabled} onClick={() => edit({ mode: 'create' })}>
              <Plus size={16} />
              Новое устройство
            </button>
          </div>
          <Registry {...{ rows, project, disabled, run }} />
        </>
      )}
      {!studio && d && <Details {...{ d, data, project, disabled, run, edit, refresh }} />}
      {editor && rows && (
        <DeviceEditor {...{ editor, data, disabled, execute, close }} projectId={project?.id} />
      )}
    </div>
  )
}
