import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  FileText,
  Folder,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import {
  cardSection,
  edithMemoryTag,
  uploadLimit,
  cardPath,
  type Card,
  type CardKind,
  type CardCommand,
  type CardPage,
  type CardResult,
} from '@nexus/core/directory'
import { CardEditor, type Editor } from './card-editor'
import { api } from './api'
import { useRecords } from './use-records'

type Props = { kind: CardKind; data: Dashboard; reload: () => Promise<void>; offline: boolean }
type Project = Dashboard['projects'][number]
type Run = (command: CardCommand) => Promise<void>
const projectPath = (id: string, kind: CardKind) => '/projects?id=' + id + '&tab=' + kind
const sector = (c: Card) =>
  c.archived_at ? 'archive' : c.projects.length && c.projects.every((p) => p.hidden) ? 'hidden' : 'active'
const linked = (c: Card, id: string) => c.projects.some((p) => p.id === id && !p.hidden)
function SymbolTile({ card: c }: { card: Card }) {
  return (
    <span aria-hidden="true" className={'symbolTile ' + c.kind}>
      {c.kind === 'contact' ? (
        c.title
          .split(/\s+/)
          .slice(0, 2)
          .map((t) => Array.from(t)[0])
          .join('')
          .toUpperCase()
      ) : (
        <FileText size={22} />
      )}
    </span>
  )
}

function Cards({
  kind,
  rows,
  project,
  disabled,
  run,
  memoryOnly = false,
}: {
  kind: CardKind
  rows: Card[]
  memoryOnly?: boolean
  project?: Project
  disabled: boolean
  run: Run
}) {
  const [term, query] = useState('')
  const [status, show] = useState('active')
  const [category, choose] = useState('')
  const [folder, openFolder] = useState('')
  const options = (key: 'category' | 'folder') =>
    Array.from(new Set(rows.map((c) => c[key]).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru'))
  const needle = term.trim().toLowerCase()
  const results = rows
    .filter(
      (c) =>
        sector(c) === status &&
        (!category || c.category === category) &&
        (!folder || c.folder === folder) &&
        (!needle ||
          [
            c.title,
            c.organization,
            c.position,
            c.phone,
            c.email,
            c.folder,
            c.category,
            c.notes,
            ...c.tags,
          ].some((v) => v.toLowerCase().includes(needle))),
    )
    .sort((a, b) => a.title.localeCompare(b.title, 'ru'))
  const contact = kind === 'contact'
  return (
    <>
      <div className="workToolbar filtersBar">
        <label className="workSearch">
          <Search size={17} />
          <input
            type="search"
            aria-label="Поиск по карточкам"
            placeholder={contact ? 'Имя, организация, почта…' : 'Название, папка, тег…'}
            value={term}
            onChange={(e) => query(e.target.value)}
          />
        </label>
        <select aria-label="Статус карточек" value={status} onChange={(e) => show(e.target.value)}>
          {Object.entries({ active: 'Активные', hidden: 'Скрытые связи', archive: 'Архив' }).map(
            ([key, label]) => (
              <option key={key} value={key}>
                {label} · {rows.filter((c) => sector(c) === key).length}
              </option>
            ),
          )}
        </select>
        <select aria-label="По категории" value={category} onChange={(e) => choose(e.target.value)}>
          <option value="">Все категории</option>
          {options('category').map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        {!contact && (
          <select aria-label="По папке" value={folder} onChange={(e) => openFolder(e.target.value)}>
            <option value="">Все папки</option>
            {options('folder').map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        )}
      </div>
      {project && <p className="notice">Выберите карточку для проекта «{project.name}»</p>}
      {!results.length ? (
        <div className="card empty">
          {!rows.length
            ? contact
              ? 'Добавьте первый контакт'
              : 'Добавьте описание документа или ссылку'
            : 'По этим условиям карточек нет'}
        </div>
      ) : (
        <div className="directoryList">
          {results.map((c) => (
            <div className="directoryRow" key={c.id}>
              <Link href={cardPath(kind, c.id) + (project ? '&project=' + project.id : '') + (memoryOnly ? '&memory=1' : '')}>
                <SymbolTile card={c} />
                <span className="cardCaption">
                  <strong>{c.title}</strong>
                  <small>
                    {[contact ? c.organization : c.folder, c.category, ...c.tags.map((t) => '#' + t)]
                      .filter(Boolean)
                      .join(' · ') || (contact ? 'Контакт' : 'Документ')}
                  </small>
                </span>
                <span className="cardCount">
                  <Folder size={15} />
                  {c.projects.filter((p) => !p.hidden).length}
                  <span className="srOnly"> проектов</span>
                </span>
                <ChevronRight size={16} />
              </Link>
              {project &&
                !c.archived_at &&
                (linked(c, project.id) ? (
                  <small>Уже связан</small>
                ) : (
                  <button
                    className="ghost"
                    disabled={disabled}
                    onClick={() =>
                      void run({
                        action: 'link',
                        kind,
                        id: c.id,
                        revision: c.revision,
                        project_id: project.id,
                      })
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

function Relations({
  card: c,
  projects,
  disabled,
  run,
  project,
}: {
  card: Card
  projects: Project[]
  disabled: boolean
  run: Run
  project?: Project
}) {
  const [choice, select] = useState(project?.id ?? '')
  const available = projects.filter((p) => !linked(c, p.id))
  const selected = available.find((p) => p.id === choice)?.id ?? ''
  const change = (project_id: string, action: 'link' | 'unlink') =>
    run({ action, kind: c.kind, id: c.id, revision: c.revision, project_id })
  return (
    <section className="card directoryProjects">
      <h2>Проекты</h2>
      {!c.archived_at && available.length > 0 && (
        <div className="workToolbar">
          <select
            aria-label="Связать с проектом"
            disabled={disabled}
            value={selected}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Выберите проект</option>
            {available.map((p) => (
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
      {!c.projects.length && <p className="muted">Нет связанных проектов</p>}
      {c.projects.map((p) => (
        <div className="material" key={p.id}>
          <div>
            <Link href={projectPath(p.id, c.kind)}>
              {p.name} <ArrowUpRight size={14} />
            </Link>
            {p.hidden && <small>Связь скрыта</small>}
            {p.archived && <small>Проект в архиве</small>}
          </div>
          {!c.archived_at && !p.archived && (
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

function Files({ id, fetchedAt }: { id: string; fetchedAt: string }) {
  type Entry = { key: string; created: string; name: string; size: number }
  const [items, setItems] = useState<Entry[]>([])
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const [version, bump] = useState(0)
  const path = 'files?document=' + id
  useEffect(() => {
    let active = true
    api<Entry[]>(path)
      .then((v) => {
        if (active) {
          setItems(v)
          fail('')
        }
      })
      .catch((e) => {
        if (active) {
          setItems([])
          fail(e.message)
        }
      })
    return () => {
      active = false
    }
  }, [version, path, fetchedAt])
  const limitLabel = uploadLimit === 4_500_000 ? '4,5 МБ' : '5 МиБ'
  async function upload(file: File) {
    if (!file.size || file.size > uploadLimit) {
      fail('Допустимый размер от 1 байта до ' + limitLabel + '.')
      return
    }
    lock(true)
    fail('')
    try {
      const r = await fetch('/api/v1/' + path, {
        method: 'POST',
        body: file,
        headers: { 'X-Filename': encodeURIComponent(file.name) },
        signal: AbortSignal.timeout(30000),
      })
      if (!r.ok)
        throw new Error(r.status === 400 ? 'Проверьте формат и имя файла.' : (await r.json()).error.message)
      bump((v) => v + 1)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Загрузка прервана')
    } finally {
      lock(false)
    }
  }
  return (
    <section className="card stack">
      <h2>Файлы и версии</h2>
      <small>Приватное хранилище · PDF, PNG, JPG, MD и TXT до {limitLabel} · до 100 последних версий</small>
      <input
        aria-label="Загрузить файл"
        style={{ width: '100%' }}
        type="file"
        disabled={busy}
        accept=".pdf,.jpg,.png,.txt,.md"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void upload(file)
        }}
      />
      {busy && <span role="status">Загрузка…</span>}
      {error && (
        <span role="alert" className="error">
          {error}
        </span>
      )}
      {items.map((x) => (
        <div className="historyEntry" key={x.key}>
          <a
            className="action"
            style={{ overflowWrap: 'anywhere' }}
            href={'/api/v1/' + path + '&file=' + x.key}
            download={x.name}
          >
            {x.name}
          </a>
          <small>
            {new Date(x.created).toLocaleString('ru-RU')} · {Math.ceil(x.size / 1024)} КБ
          </small>
        </div>
      ))}
    </section>
  )
}

function Details({ card: c, data }: { card: Card; data: Dashboard }) {
  const contact = c.kind === 'contact'
  const fields = contact
    ? [
        ['Организация', c.organization],
        ['Должность', c.position],
        ['Телефон', c.phone],
        ['Почта', c.email],
      ]
    : [['Папка', c.folder]]
  const date = (stamp: string) =>
    new Date(stamp).toLocaleString('ru-RU', { timeZone: data.settings.timezone })
  return (
    <div className="stack">
      <section className="card cardFields">
        <h2>{contact ? 'Данные контакта' : 'О документе'}</h2>
        <dl>
          {[...fields, ['Категория', c.category], ['Создано', date(c.created_at)]]
            .filter(([, value]) => value)
            .map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
        </dl>
        {!!c.tags.length && (
          <div className="fileTags">
            {c.tags.map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </div>
        )}
        {c.url && (
          <a className="action" href={c.url} target="_blank" rel="noreferrer">
            {contact ? 'Сайт или профиль' : 'Открыть документ'} <ArrowUpRight size={15} />
          </a>
        )}
        {c.notes && <p className="cardNotes">{c.notes}</p>}
      </section>
      {!contact && !data.local && !c.archived_at && <Files key={c.id} id={c.id} fetchedAt={data.fetchedAt} />}
      <section className="card">
        <div className="row">
          <h2>История</h2>
          <Link className="action" href={'/core/interactions?entityId=' + c.id}>
            Взаимодействия <ArrowUpRight size={15} />
          </Link>
        </div>
        {!c.activity.length && <p className="muted">Событий пока нет</p>}
        {c.activity.map((e) => (
          <div className="historyEntry" key={e.id}>
            <span>
              {eventNames[e.type] ?? e.type}
              {e.project_id && <small>{c.projects.find((p) => p.id === e.project_id)?.name}</small>}
            </span>
            <time dateTime={e.created_at}>{date(e.created_at)}</time>
          </div>
        ))}
      </section>
    </div>
  )
}

export default function Directory(props: Props) {
  const id = useSearchParams().get('id') ?? ''
  return <DirectoryPage key={props.kind + id} id={id} {...props} />
}
function DirectoryPage({ id, kind, data, reload, offline }: Props & { id: string }) {
  const params = useSearchParams()
  const router = useRouter()
  const project = data.projects.find((p) => p.id === params.get('project'))
  const contact = kind === 'contact'
  const name = contact ? 'Контакты' : 'The Vault'
  const section = cardSection(kind)
  const memoryOnly = !contact && params.get('memory') === '1'
  const vaultList = section + (project ? '?project=' + project.id : '')
  const memoryList = vaultList + (project ? '&' : '?') + 'memory=1'
  const list = memoryOnly ? memoryList : vaultList
  const detail = (key: string) => cardPath(kind, key) + (project ? '&project=' + project.id : '') + (memoryOnly ? '&memory=1' : '')
  const endpoint = contact ? 'contacts' : 'documents'
  const erased = useRef(false)
  const load = useCallback(async () => {
    const items: Card[] = []
    if (erased.current) return items
    let cursor: string | null = null
    do {
      const query = new URLSearchParams()
      if (id) query.set('id', id)
      if (cursor) query.set('after', cursor)
      const page: CardPage = await api<CardPage>(endpoint + '?' + query)
      items.push(...page.items)
      cursor = page.next
    } while (cursor)
    return items
  }, [id, endpoint])
  const { rows, busy, readError, refresh, execute } = useRecords(
    data.fetchedAt,
    reload,
    load,
    async (command: CardCommand, request_id: string) => {
      const result = await api<CardResult>(endpoint, 'POST', { ...command, request_id })
      if (command.action === 'erase') erased.current = true
      return result
    },
  )
  const [error, fail] = useState('')
  const [editor, edit] = useState<Editor>()
  const card = id ? rows?.[0] : undefined
  const disabled = offline || busy || !!readError
  const auto = params.get('new') === '1' && !id ? 'create' : params.get('edit') === '1' && id ? 'edit' : null
  const opened = useRef(false)
  useEffect(() => {
    if (!auto) {
      opened.current = false
      return
    }
    if (opened.current || !rows || disabled) return
    opened.current = true
    if (auto === 'create') edit({ mode: 'create' })
    else if (card && !card.archived_at) edit({ mode: 'edit', card })
  }, [auto, rows, disabled, card])
  function close(to?: string) {
    edit(undefined)
    if (to === 'removed') router.replace(list)
    else if (to) router.replace(detail(to))
    else if (auto) router.replace(id ? detail(id) : list)
  }
  async function run(command: CardCommand) {
    fail('')
    try {
      await execute(command)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Не удалось сохранить изменения')
    }
  }
  const back = project && !memoryOnly ? projectPath(project.id, kind) : list
  const memoryRows = (rows ?? []).filter((entry) =>
    sector(entry) === 'active' && entry.tags.includes(edithMemoryTag) && (!project || linked(entry, project.id)),
  )
  function exportMemory() {
    const blob = new Blob([JSON.stringify(memoryRows.map((entry) => ({
      title: entry.title,
      notes: entry.notes,
      source: cardPath('document', entry.id),
    })), null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'edith-memory.json'
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function toggleMemory(entry: Card) {
    const tags = entry.tags.includes(edithMemoryTag)
      ? entry.tags.filter((tag) => tag !== edithMemoryTag)
      : [...entry.tags, edithMemoryTag]
    return run({
      kind: 'document', action: 'update', id: entry.id, revision: entry.revision,
      fields: { title: entry.title, notes: entry.notes, url: entry.url, category: entry.category, folder: entry.folder, tags },
    })
  }
  return (
    <div className="workRoot stack directory">
      {(id || project) && (
        <Link className="action back" href={back}>
          <ArrowLeft size={16} />
          {memoryOnly ? 'Память Эдит' : project ? 'К проекту · ' + project.name : name}
        </Link>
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
      {!rows && !readError && <p role="status">Загрузка карточек…</p>}
      {rows && !id && (
        <>
          <div className="workTitle">
            <div>
              <h1>{memoryOnly ? 'Память Эдит' : name}</h1>
              <p className="muted">
                {memoryOnly
                  ? 'Только заметки, которые ты явно добавил в память. Источники хранятся в The Vault.'
                  : contact
                  ? 'Люди и организации в ваших проектах'
                  : data.local
                    ? 'Документы и ссылки. Файлы остаются в исходном хранилище.'
                    : 'Документы и ссылки. Откройте карточку для загрузки файлов.'}
              </p>
            </div>
            <div className="buttons">
              {!contact && <Link className="action" href={memoryOnly ? vaultList : memoryList}>
                {memoryOnly ? 'Все документы' : 'Память Эдит'}
              </Link>}
              {memoryOnly ? (
                <button className="ghost" disabled={disabled || !memoryRows.length} onClick={exportMemory}>Экспорт памяти</button>
              ) : (
                <button className="primary" disabled={disabled} onClick={() => edit({ mode: 'create' })}>
                  <Plus size={16} />
                  {contact ? 'Новый контакт' : 'Новый документ'}
                </button>
              )}
            </div>
          </div>
          {memoryOnly && memoryRows.length === 0 ? (
            <p className="notice">Открой документ в The Vault и нажми «Добавить в память Эдит».</p>
          ) : <Cards {...{ kind, project, disabled, run, memoryOnly }} rows={memoryOnly ? memoryRows : rows} />}
        </>
      )}
      {card && (
        <>
          <div className="workTitle">
            <div className="cardIdentity">
              <SymbolTile card={card} />
              <div>
                <h1>{card.title}</h1>
                <p className="muted">
                  {name}
                  {card.category && ' / ' + card.category}
                </p>
              </div>
            </div>
            <div className="buttons">
              {!contact && sector(card) === 'active' && (
                <button className="ghost" disabled={disabled || (!card.tags.includes(edithMemoryTag) && card.tags.length >= 12)} onClick={() => void toggleMemory(card)}>
                  {card.tags.includes(edithMemoryTag) ? 'Убрать из памяти Эдит' : 'Добавить в память Эдит'}
                </button>
              )}
              {!card.archived_at && (
                <button className="ghost" disabled={disabled} onClick={() => edit({ mode: 'edit', card })}>
                  <Pencil size={15} />
                  Изменить
                </button>
              )}
              <button
                className="ghost"
                disabled={disabled}
                onClick={() => {
                  if (
                    card.archived_at ||
                    window.confirm(
                      'Переместить карточку в архив? Она исчезнет из всех связанных проектов до восстановления.',
                    )
                  )
                    void run({
                      kind,
                      id,
                      revision: card.revision,
                      action: card.archived_at ? 'restore' : 'archive',
                    })
                }}
              >
                {card.archived_at ? (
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
              {contact && card.archived_at && (
                <button
                  className="ghost erase"
                  disabled={disabled}
                  onClick={() => edit({ mode: 'erase', card })}
                >
                  <Trash2 size={15} />
                  Удалить данные
                </button>
              )}
            </div>
          </div>
          {card.archived_at && <p className="notice">В архиве. Карточка скрыта во всех проектах.</p>}
          <div className="directoryGrid">
            <Details card={card} data={data} />
            <Relations {...{ card, projects: data.projects, project, disabled, run }} />
          </div>
        </>
      )}
      {editor && rows && (
        <CardEditor
          item={editor}
          kind={kind}
          projects={data.projects}
          projectId={project?.id ?? ''}
          disabled={disabled}
          execute={execute}
          close={close}
        />
      )}
    </div>
  )
}
