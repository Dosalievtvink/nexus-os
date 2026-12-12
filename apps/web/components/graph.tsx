import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useMemo, useState, type CSSProperties } from 'react'
import {
  ReactFlow,
  Background,
  Handle,
  Position,
  MarkerType,
  useReactFlow,
  useViewport,
  type Node,
  type NodeProps,
  type Edge,
} from '@xyflow/react'
import {
  ArrowUpRight,
  Boxes,
  Check,
  Cpu,
  ContactRound,
  FileText,
  FolderKanban,
  History,
  ListTodo,
  LocateFixed,
  Maximize,
  Minus,
  Network,
  Plus,
  Search,
  Unlink,
} from 'lucide-react'
import type { Dashboard } from '@nexus/core'
import { kinds, objectUrl, relations, type ActivityPage } from '@nexus/core/interactions'
import { neighbourhood, type GraphNode, type GraphReceipt, type GraphCommand } from '@nexus/core/graph'
import { api } from './api'
import { useRecords } from './use-records'

const paint = {
  project: '#00d9ff',
  component: '#ffb858',
  document: '#86aaff',
  device: '#ff91ba',
  contact: '#b69cff',
  task: '#35dfaf',
}
const icons = {
  project: FolderKanban,
  component: Boxes,
  document: FileText,
  contact: ContactRound,
  device: Cpu,
  task: ListTodo,
}
type ItemNode = Node<{ item: GraphNode; degree: number; active: boolean; vertical: boolean }, 'item'>
type Props = { data: Dashboard; offline: boolean; reload: () => Promise<void> }
type Run = (command: GraphCommand) => Promise<void>
const manual = (type: string): type is 'connected_to' | 'depends_on' =>
  type === 'connected_to' || type === 'depends_on'
const byName = (a: GraphNode, b: GraphNode) =>
  a.title.localeCompare(b.title, 'ru') || a.id.localeCompare(b.id)
async function loadGraph() {
  const rows: GraphNode[] = []
  let cursor: string | null = null
  do {
    const page: ActivityPage<GraphNode> = await api('graph' + (cursor ? '?after=' + cursor : ''))
    rows.push(...page.items)
    cursor = page.next
  } while (cursor)
  return rows.sort(byName)
}

function Tile({ data: { item, degree, active, vertical } }: NodeProps<ItemNode>) {
  const Icon = icons[item.kind]
  return (
    <div className="mapTile" data-active={active} style={{ '--tint': paint[item.kind] } as CSSProperties}>
      <Handle type="target" position={vertical ? Position.Top : Position.Left} />
      <Icon size={20} />
      <div>
        <small>{kinds[item.kind]}</small>
        <strong title={item.title}>{item.title}</strong>
      </div>
      <b>{degree}</b>
      <Handle type="source" position={vertical ? Position.Bottom : Position.Right} />
    </div>
  )
}
const nodeTypes = { item: Tile }
const fit = { padding: 0.11, maxZoom: 1.1 }
function Zoom() {
  const view = useReactFlow()
  const { zoom } = useViewport()
  return (
    <div className="mapZoom nodrag nopan">
      <button aria-label="Уменьшить масштаб" onClick={() => void view.zoomOut()}>
        <Minus size={17} />
      </button>
      <span>{Math.round(zoom * 100)}%</span>
      <button aria-label="Увеличить масштаб" onClick={() => void view.zoomIn()}>
        <Plus size={17} />
      </button>
      <button aria-label="Вместить граф" onClick={() => void view.fitView(fit)}>
        <Maximize size={16} />
      </button>
    </div>
  )
}
function layout(rows: GraphNode[], focus: string, mode: string, kind: string) {
  const depth = Number(mode)
  const distance = depth ? neighbourhood(rows, focus, depth) : null
  const list = rows.filter(
    (r) => (!distance || distance.has(r.id)) && (!kind || r.kind === kind || (distance && r.id === focus)),
  )
  const seen = new Set(list.map((item) => item.id))
  const edges = list.flatMap((item) =>
    item.edges.filter((e) => seen.has(e.target)).map((e) => ({ ...e, source: item.id })),
  )
  const groups = new Map<number, GraphNode[]>()
  const columns = Math.max(1, Math.ceil(Math.sqrt(list.length / 1.5)))
  list.forEach((item, index) => {
    let column = index % columns
    if (distance) {
      const level = distance.get(item.id) ?? 0
      const outgoing = item.edges.some((e) => distance.get(e.target) === level - 1)
      column = outgoing ? -level : level
    } else if (mode === 'group') column = Object.keys(kinds).indexOf(item.kind)
    const members = groups.get(column) ?? []
    members.push(item)
    groups.set(column, members)
  })
  const degree = new Map<string, number>()
  for (const edge of edges)
    for (const id of [edge.source, edge.target]) degree.set(id, (degree.get(id) ?? 0) + 1)
  const vertical = !!distance && [...groups.values()].every((group) => group.length <= 3)
  const nodes = Array.from(groups).flatMap(([col, items]) =>
    items.map((item, i) => ({
      item,
      degree: degree.get(item.id) ?? 0,
      position: {
        x: item.x ?? (vertical ? (i - (items.length - 1) / 2) * 248 : col * 306),
        y: item.y ?? (vertical ? col * 158 : (i - (items.length - 1) / 2) * 126),
      },
    })),
  )
  return { nodes, edges, vertical }
}
function MapView({
  rows,
  offline,
  run,
  busy,
  disabled,
  start,
}: {
  rows: GraphNode[]
  offline: boolean
  run: Run
  busy: boolean
  disabled: boolean
  start: string
}) {
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows])
  const [chosen, choose] = useState(start)
  const [anchor, setAnchor] = useState(start)
  const [mode, view] = useState(start ? '1' : 'all')
  const [kind, filter] = useState('')
  const [term, search] = useState('')
  const [sizes, measure] = useState<Record<string, ItemNode['measured']>>({})
  const [drag, setDrag] = useState<{ id: string; x: number; y: number }>()
  const [target, setTarget] = useState('')
  const [edgeType, setType] = useState<'connected_to' | 'depends_on'>('connected_to')
  const active = byId.get(chosen) ?? rows[0]
  const focus = byId.has(anchor) ? anchor : active.id
  const map = useMemo(() => layout(rows, focus, mode, kind), [rows, focus, mode, kind])
  const visible = map.nodes.some((n) => n.item.id === active.id)
  const neighbours = rows.flatMap((r) =>
    r.edges
      .filter((e) => (r.id === active.id || e.target === active.id) && byId.has(e.target))
      .map((e) => ({ ...e, from: r, to: byId.get(e.target)! })),
  )
  const available = rows.filter(
    (r) => r.id !== active.id && !active.edges.some((e) => e.target === r.id && e.type === edgeType),
  )
  const matches = term.trim()
    ? rows.filter((r) => r.title.toLowerCase().includes(term.trim().toLowerCase()))
    : []
  function select(id: string) {
    choose(id)
    setTarget('')
    search('')
  }
  function centre(id: string) {
    select(id)
    setAnchor(id)
    filter('')
    view(Number(mode) ? mode : '1')
  }
  const nodes: ItemNode[] = map.nodes.map(({ item, degree, position }) => ({
    id: item.id,
    type: 'item',
    ariaLabel: kinds[item.kind] + ' · ' + item.title,
    initialWidth: 214,
    initialHeight: 80,
    measured: sizes[item.id],
    data: { item, degree, active: active.id === item.id, vertical: map.vertical },
    position: drag?.id === item.id ? { x: drag.x, y: drag.y } : position,
  }))
  const edges: Edge[] = map.edges.map((e) => {
    const strong = e.source === active.id || e.target === active.id
    const color = strong ? '#38c7ee' : '#486486'
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      ariaLabel: relations[e.type] ?? e.type,
      style: { stroke: color, strokeWidth: strong ? 2 : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
    }
  })
  async function savePoint(node: ItemNode) {
    const { x, y } = node.position
    try {
      await run({
        action: 'move',
        id: node.id,
        revision: node.data.item.revision,
        x: Math.round(x),
        y: Math.round(y),
      })
    } finally {
      setDrag(undefined)
    }
  }
  const ActiveIcon = icons[active.kind]
  return (
    <>
      <div className="workToolbar mapFilters">
        <div className="mapSearch">
          <label className="workSearch">
            <Search size={16} />
            <input
              type="search"
              aria-label="Поиск узла"
              placeholder="Найти объект в графе"
              value={term}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') search('')
                if (e.key === 'Enter' && matches[0]) centre(matches[0].id)
              }}
            />
          </label>
          {term.trim() && (
            <div className="mapChoices">
              {matches.length ? (
                matches.map((r) => (
                  <button key={r.id} onClick={() => centre(r.id)}>
                    {r.title} <small>{kinds[r.kind]}</small>
                  </button>
                ))
              ) : (
                <p>Объектов не найдено</p>
              )}
            </div>
          )}
        </div>
        <select
          aria-label="Отображение графа"
          value={mode}
          onChange={(e) => {
            setAnchor(active.id)
            view(e.target.value)
          }}
        >
          <option value="all">Все объекты</option>
          <option value="group">По типам</option>
          <option value="1">1 уровень</option>
          <option value="2">2 уровня</option>
          <option value="3">3 уровня</option>
        </select>
        <select
          aria-label="Тип узлов"
          value={kind}
          onChange={(e) => {
            const type = e.target.value
            filter(type)
            if (!Number(mode) && type) {
              const match = rows.find((r) => r.kind === type)
              if (match) select(match.id)
            }
          }}
        >
          <option value="">Все типы</option>
          {Object.entries(kinds)
            .filter(([key]) => rows.some((r) => r.kind === key))
            .map(([key, name]) => (
              <option value={key} key={key}>
                {name}
              </option>
            ))}
        </select>
      </div>
      <div className="mapGrid">
        <section className="mapSurface" aria-label="Карта объектов">
          <div className="mapSummary">
            <Network size={15} />
            Узлы {nodes.length} · Связи {edges.length}
          </div>
          <ReactFlow<ItemNode>
            key={[mode, kind, Number(mode) ? focus : '', nodes.map((n) => n.id).join()].join(':')}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={fit}
            minZoom={0.12}
            maxZoom={2.5}
            nodesConnectable={false}
            nodesDraggable={!disabled}
            edgesFocusable={false}
            deleteKeyCode={null}
            multiSelectionKeyCode={null}
            selectionKeyCode={null}
            onNodeClick={(_, node) => select(node.id)}
            onNodeDoubleClick={(_, node) => centre(node.id)}
            onNodeDragStart={(_, node) => select(node.id)}
            onNodeDrag={(_, node) => setDrag({ id: node.id, ...node.position })}
            onNodeDragStop={(_, node) => void savePoint(node)}
            onNodesChange={(changes) => {
              const measured: typeof sizes = {}
              for (const change of changes) {
                if (change.type === 'dimensions' && change.dimensions) measured[change.id] = change.dimensions
                if (change.type === 'select' && change.selected) select(change.id)
              }
              if (Object.keys(measured).length) measure((previous) => ({ ...previous, ...measured }))
            }}
            zoomOnDoubleClick={false}
            colorMode="dark"
          >
            <Background color="#334862" gap={22} size={1.2} />
            <Zoom />
          </ReactFlow>
        </section>
        <section className="card mapPanel" aria-label="Выбранный объект">
          <div className="mapType" style={{ color: paint[active.kind] }}>
            <ActiveIcon size={18} />
            {kinds[active.kind]}
          </div>
          <h2>{active.title}</h2>
          <div className="mapActions">
            <Link className="action" href={objectUrl(active)}>
              Карточка <ArrowUpRight size={15} />
            </Link>
            <Link className="action" href={'/core/interactions?entityId=' + active.id}>
              <History size={14} />
              История
            </Link>
          </div>
          <button className="ghost" onClick={() => centre(active.id)}>
            <LocateFixed size={16} />
            {visible ? 'В фокус' : 'Показать в графе'}
          </button>
          <h3>Соседние объекты · {neighbours.length}</h3>
          {!neighbours.length && <small>У объекта пока нет связей</small>}
          {neighbours.map(({ id, from, to, type }) => {
            const outgoing = from.id === active.id
            const item = outgoing ? to : from
            return (
              <div className="mapNeighbour" key={id}>
                <button onClick={() => centre(item.id)}>
                  <small>
                    {outgoing ? '→' : '←'} {relations[type] ?? type}
                  </small>
                  {item.title}
                </button>
                {manual(type) && (
                  <button
                    disabled={disabled}
                    className="icon"
                    aria-label={'Скрыть связь с ' + item.title}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Скрыть связь «' +
                            from.title +
                            ' → ' +
                            to.title +
                            '»? Её можно вернуть, создав снова.',
                        )
                      )
                        void run({
                          action: 'unlink',
                          type,
                          id: from.id,
                          revision: from.revision,
                          target: to.id,
                        })
                    }}
                  >
                    <Unlink size={15} />
                  </button>
                )}
              </div>
            )
          })}
          <h3>Новая связь</h3>
          <select
            aria-label="Вид связи"
            disabled={disabled}
            value={edgeType}
            onChange={(e) => {
              setType(e.target.value as typeof edgeType)
              setTarget('')
            }}
          >
            <option value="connected_to">Связан с</option>
            <option value="depends_on">Зависит от</option>
          </select>
          <select
            aria-label="Связать с объектом"
            disabled={disabled}
            value={available.some((r) => r.id === target) ? target : ''}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">Выберите объект</option>
            {available.map((r) => (
              <option value={r.id} key={r.id}>
                {r.title} · {kinds[r.kind]}
              </option>
            ))}
          </select>
          <button
            className="primary"
            disabled={disabled || !available.some((r) => r.id === target)}
            onClick={() =>
              void run({ action: 'link', type: edgeType, id: active.id, target, revision: active.revision })
            }
          >
            <Plus size={16} />
            Связать
          </button>
          <small>
            {offline
              ? 'Изменения недоступны без сети.'
              : busy
                ? 'Сохранение…'
                : 'Для назначения оборудования используйте Arsenal.'}
          </small>
        </section>
      </div>
    </>
  )
}

export default function Graph({ data, offline, reload }: Props) {
  const initial = useSearchParams().get('id') ?? ''
  const { rows, readError, refresh, busy, execute } = useRecords(
    data.fetchedAt,
    reload,
    loadGraph,
    (command: GraphCommand, request_id: string) =>
      api<GraphReceipt>('graph', 'POST', { ...command, request_id }),
  )
  const [error, fail] = useState('')
  const [message, notify] = useState('')
  async function run(cmd: GraphCommand) {
    fail('')
    notify('')
    try {
      await execute(cmd)
      notify(
        cmd.action === 'move'
          ? 'Положение сохранено'
          : cmd.action === 'link'
            ? 'Связь добавлена'
            : 'Связь скрыта',
      )
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Изменение не сохранено')
    }
  }
  const start =
    rows?.find((x) => x.id === initial)?.id ??
    rows?.find((r) => r.kind === 'project' && r.edges.length)?.id ??
    rows?.find((r) => r.edges.length)?.id ??
    ''
  return (
    <div className="workRoot stack graphRoot">
      <div className="workTitle">
        <div>
          <h1>Граф связей</h1>
          <p className="muted">Neural Database · Перетащите узел, чтобы сохранить его положение</p>
        </div>
        {message && !readError && (
          <span role="status" className="mapSaved">
            <Check size={15} />
            {message}
          </span>
        )}
      </div>
      {readError && (
        <div role="alert" className="notice">
          {readError}
          <button className="ghost" onClick={() => void refresh()}>
            Повторить
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!rows && !readError && <p role="status">Загрузка графа…</p>}
      {rows?.length === 0 && <div className="card empty">Нет доступных объектов</div>}
      {rows && initial && !rows.some((r) => r.id === initial) && (
        <p className="notice">Выбранный объект недоступен</p>
      )}
      {!!rows?.length && (
        <MapView
          key={initial}
          {...{ rows, busy, offline, run, start }}
          disabled={busy || offline || !!readError}
        />
      )}
    </div>
  )
}
