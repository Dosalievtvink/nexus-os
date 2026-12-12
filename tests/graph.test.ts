import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createLab, owner, provision, queryLab } from '../apps/web/lib/lab.ts'
import { snapshotSchema } from '@nexus/core'
import { cardResult } from '@nexus/core/directory'
import {
  graphNode,
  graphWrite,
  graphReceipt,
  neighbourhood,
  searchHit,
  timelineRow,
  type GraphCommand,
} from '@nexus/core/graph'
import { interactionSchema } from '@nexus/core/interactions'

let db: Awaited<ReturnType<typeof createLab>>
const uuid = () => crypto.randomUUID()
const other = uuid()
let a: string, b: string, c: string, foreign: string
const read = async (user = owner) =>
  graphNode.array().parse(await queryLab(db, { explore: 'graph', query: {} }, user))
const write = (cmd: GraphCommand, key = uuid(), user = owner) =>
  queryLab(db, { explore: 'write', command: { ...cmd, request_id: key } }, user)
const search = async (q: string, user = owner) =>
  searchHit.array().parse(await queryLab(db, { explore: 'search', query: { q } }, user))
const timeline = async (projectId?: string, user = owner) =>
  timelineRow.array().parse(await queryLab(db, { explore: 'timeline', query: { projectId } }, user))
before(async () => {
  db = await createLab(process.cwd())
  await provision(db, process.cwd(), other)
  const snapshot = snapshotSchema.parse(await queryLab(db))
  a = snapshot.projects[0].id
  b = snapshot.components[0].id
  c = snapshot.projects[1].id
  foreign = snapshotSchema.parse(await queryLab(db, undefined, other)).projects[0].id
})
after(async () => {
  await db?.close()
})
test('Layout is isolated, bounded and versioned, retries do not duplicate changes', async () => {
  const initial = await read()
  assert.equal(initial.length, 26)
  const move = { action: 'move' as const, id: a, x: -310, y: 281, revision: 0 }
  const key = uuid()
  const saved = graphReceipt.parse(await write(move, key))
  assert.equal(saved.revision, 1)
  assert.deepEqual(await write(move, key), { ...saved, replayed: true })
  assert.deepEqual(await write({ ...move, x: 0 }, key), { error: 'KEY_REUSED' })
  assert.deepEqual(await write(move), { error: 'GRAPH_CONFLICT' })
  assert.deepEqual(await write({ ...move, revision: 1, x: 100001 }), { error: 'INVALID' })
  assert.deepEqual(await write({ ...move, id: foreign }), { error: 'MISSING' })
  assert.equal((await read()).find((r) => r.id === a)?.x, -310)
  assert.equal(
    (await read(other)).some((r) => r.id === a),
    false,
  )
  for (const op of [
    { explore: 'graph', query: { after: undefined } },
    { explore: 'search', query: { q: 'test' } },
    { explore: 'timeline', query: { after: undefined } },
  ] as const)
    assert.equal(await queryLab(db, op, owner, 'aal1'), null)
  assert.deepEqual(
    await queryLab(db, { explore: 'write', command: { ...move, request_id: uuid() } }, owner, 'aal1'),
    { error: 'DENIED' },
  )
})
test('Manual edges preserve direction, support multiple hops, cannot impersonate stock, and hide reversibly', async () => {
  const link = { action: 'link' as const, type: 'depends_on' as const, id: a, target: b, revision: 1 }
  assert.deepEqual(await write({ ...link, target: foreign }), { error: 'MISSING' })
  assert.deepEqual(await write({ ...link, target: a }), { error: 'INVALID' })
  const invalid = { ...link, request_id: uuid(), type: 'assigned_to' }
  assert.equal(graphWrite.safeParse(invalid).success, false)
  assert.deepEqual(await queryLab(db, { explore: 'write', command: invalid as never }), { error: 'INVALID' })
  const key = uuid()
  const done = graphReceipt.parse(await write(link, key))
  assert.deepEqual(await write(link, key), { ...done, replayed: true })
  assert.deepEqual(await write({ ...link, target: c }, key), { error: 'KEY_REUSED' })
  assert.deepEqual(await write({ ...link, revision: 2 }), { error: 'ALREADY_LINKED' })
  graphReceipt.parse(await write({ ...link, id: c, target: b, type: 'connected_to', revision: 0 }))
  const rows = await read()
  const edge = rows.find((r) => r.id === a)!.edges[0]
  assert.equal(edge.target, b)
  assert.equal(neighbourhood(rows, a, 1).has(c), false)
  assert.equal(neighbourhood(rows, a, 2).get(c), 2)
  const [ev] = interactionSchema
    .array()
    .parse(await queryLab(db, { stream: 'interactions', query: { correlationId: key } }))
  assert.equal(ev.origin.id, a)
  assert.equal(ev.destination?.id, b)
  assert.equal((await timeline(a)).length, 1)
  assert.deepEqual(await timeline(a, other), [])
  assert.deepEqual(await timeline(b), [])
  graphReceipt.parse(await write({ ...link, action: 'unlink', revision: 2 }))
  assert.deepEqual((await read()).find((r) => r.id === a)?.edges, [])
  assert.deepEqual(await timeline(a), [])
  graphReceipt.parse(await write({ ...link, revision: 3 }))
  assert.equal((await read()).find((r) => r.id === a)?.edges[0].id, edge.id)
})
test('Graph, global search and timeline consistently exclude hidden, archived and erased cards', async () => {
  const project_id = snapshotSchema.parse(await queryLab(db)).projects[2].id
  const fields = {
    title: 'Мастерская прототипов',
    organization: 'Инженеры',
    position: '',
    category: '',
    notes: 'Закрытый текст',
    email: '',
    phone: '',
    url: null,
  }
  const { id } = cardResult.parse(
    await queryLab(db, {
      directory: 'write',
      command: { action: 'create', kind: 'contact', request_id: uuid(), project_id, fields },
    }),
  )
  const card = async (action: 'link' | 'unlink', revision: number) =>
    cardResult.parse(
      await queryLab(db, {
        directory: 'write',
        command: { action, request_id: uuid(), kind: 'contact', project_id, id, revision },
      }),
    )
  const verify = async (visible: boolean) => {
    assert.equal(
      (await read()).some((r) => r.id === id),
      visible,
    )
    assert.equal((await search('мастерская')).length > 0, visible)
    assert.equal((await timeline(project_id)).length > 0, visible)
  }
  await verify(true)
  assert.equal((await search('инженеры')).length, 1)
  assert.deepEqual(await search('мастерская', other), [])
  assert.ok(!JSON.stringify(await search('мастерская')).includes(fields.notes))
  await card('unlink', 1)
  await verify(false)
  assert.deepEqual(await write({ id, action: 'move', revision: 0, x: 1, y: 2 }), { error: 'MISSING' })
  await card('link', 2)
  await verify(true)
  await queryLab(db, {
    directory: 'write',
    command: { action: 'archive', kind: 'contact', request_id: uuid(), id, revision: 3 },
  })
  await verify(false)
  await queryLab(db, {
    directory: 'write',
    command: { action: 'erase', kind: 'contact', request_id: uuid(), id, revision: 4, confirm: 'УДАЛИТЬ' },
  })
  await verify(false)
})
