import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createLab, owner, provision, queryLab } from '../apps/web/lib/lab.ts'
import { type Operation, snapshotSchema } from '@nexus/core'
import { interactionSchema, relationshipSchema, type ActivityOperation } from '@nexus/core/interactions'
import { cardResult } from '@nexus/core/directory'
import { resultSchema } from '@nexus/core/projects'

const uuid = () => crypto.randomUUID()
let db: Awaited<ReturnType<typeof createLab>>
const other = uuid()
let project_id: string, contact: string, task: string
const correlationId = uuid()
const interactions = (
  query: Extract<ActivityOperation, { stream: 'interactions' }>['query'] = {},
  user = owner,
) =>
  queryLab(db, { stream: 'interactions', query }, user).then((rows) => interactionSchema.array().parse(rows))
const links = (entityId: string, all = false, user = owner) =>
  queryLab(db, { stream: 'relationships', query: { entityId, includeArchived: all ? '1' : '0' } }, user).then(
    (rows) => relationshipSchema.array().parse(rows),
  )
const send = (op: Operation) => queryLab(db, op)
const fields = {
  title: 'Диспетчер стенда',
  organization: '',
  position: '',
  phone: '',
  email: 'private@example.org',
  notes: 'Не передавать в ленту',
  category: '',
  url: null,
}
before(async () => {
  db = await createLab(process.cwd())
  await provision(db, process.cwd(), other)
  project_id = snapshotSchema.parse(await queryLab(db)).projects[0].id
  const start: Operation = { stream: 'interactions', query: {} }
  const initial = interactionSchema.array().parse(await send(start))
  assert.deepEqual(
    initial.map((e) => [e.source, e.action, e.origin.kind]),
    [['core', 'workspace.created', 'workspace']],
  )
  assert.deepEqual(await interactions({ source: 'projects' }), [])
  const create: Operation = {
    directory: 'write',
    command: { kind: 'contact', action: 'create', fields, project_id, request_id: correlationId },
  }
  contact = cardResult.parse(await send(create)).id
  assert.equal(cardResult.parse(await send(create)).replayed, true)
  task = resultSchema.parse(
    await send({
      action: 'task.create',
      request_id: correlationId,
      project_id,
      revision: 2,
      fields: {
        title: 'Проверить связь',
        priority: 'normal',
        stage: 'todo',
        description: '',
        milestone_id: null,
        due_on: null,
      },
    }),
  ).id
})
after(async () => {
  await db?.close()
})

test('A chain is chronological, scoped and searchable without copying contact fields', async () => {
  const chain = await interactions({ correlationId })
  assert.equal(chain.length, 2)
  assert.deepEqual(
    chain.map((x) => [x.origin.id, x.relationshipType, x.destination?.id]),
    [
      [project_id, 'related_to', contact],
      [task, 'belongs_to', project_id],
    ],
  )
  assert.equal(chain[1].origin.project_id, project_id)
  assert.deepEqual(
    (await interactions({ entityId: project_id })).map((e) => e.id),
    chain.map((e) => e.id).reverse(),
  )
  assert.deepEqual(await interactions({ source: 'projects', correlationId }), [chain[1]])
  assert.deepEqual(await interactions({ id: chain[0].id }), [chain[0]])
  assert.deepEqual(await interactions({ q: 'диспетчер' }), [chain[0]])
  assert.deepEqual(await interactions({ q: 'Задача создана' }), [chain[1]])
  assert.deepEqual(await interactions({ q: fields.email }), [])
  assert.equal(JSON.stringify(chain).includes(fields.email), false)
  assert.equal(JSON.stringify(chain).includes(fields.notes), false)
  assert.equal((await links(project_id)).length, 2)
})
test('Activity and edges follow owner RLS and MFA, including lookups by exact id', async () => {
  const [item] = await interactions({ entityId: contact })
  for (const op of [
    { stream: 'interactions', query: { id: item.id } },
    { stream: 'relationships', query: { entityId: project_id } },
  ] as const) {
    assert.equal(await queryLab(db, op, owner, 'aal1'), null)
    assert.deepEqual(await queryLab(db, op, other), [])
    assert.equal(await queryLab(db, op, uuid()), null)
  }
  assert.deepEqual(await interactions({ correlationId }, other), [])
  assert.deepEqual(await links(contact, true, other), [])
})
test('Project archive, restoration, link hiding, contact archive and erasure preserve the right visibility', async () => {
  const alter = async (action: 'project.archive' | 'project.restore', revision: number) =>
    resultSchema.parse(await send({ action, project_id, revision, request_id: uuid() }))
  const archived = await alter('project.archive', 3)
  assert.deepEqual(await links(project_id), [])
  assert.equal((await links(task, true))[0].inactive, true)
  assert.equal((await interactions({ entityId: task }))[0].origin.archived, true)
  await alter('project.restore', archived.revision)
  assert.equal((await links(project_id)).length, 2)
  await send({
    directory: 'write',
    command: { kind: 'contact', action: 'unlink', project_id, id: contact, revision: 1, request_id: uuid() },
  })
  assert.deepEqual(await links(contact), [])
  assert.equal((await links(contact, true))[0].hidden, true)
  const archive = await send({
    directory: 'write',
    command: { kind: 'contact', action: 'archive', id: contact, revision: 2, request_id: uuid() },
  })
  assert.equal((await interactions({ entityId: contact }))[0].origin.archived, true)
  await send({
    directory: 'write',
    command: {
      kind: 'contact',
      action: 'erase',
      confirm: 'УДАЛИТЬ',
      id: contact,
      revision: cardResult.parse(archive).revision,
      request_id: uuid(),
    },
  })
  assert.deepEqual(await links(contact, true), [])
  assert.deepEqual(await interactions({ entityId: contact }), [])
  assert.deepEqual(await interactions({ q: fields.title }), [])
  assert.equal((await interactions({ correlationId })).length, 1)
})
test('Cursor uses event time and UUID even on ties', async () => {
  const batch = uuid()
  await db.query(
    `insert into public.events(workspace_id,project_id,type,source,correlation_id,payload)
 select p.workspace_id,p.id,'project.updated','projects',gen_random_uuid(),jsonb_build_object('subject_id',p.id)
 from public.projects p cross join generate_series(1,34) where p.id=$1`,
    [project_id],
  )
  const rows = await interactions({ entityId: project_id })
  assert.equal(rows.length, 31)
  const next = await interactions({ entityId: project_id, after: rows[29].id })
  assert.equal(next[0].id, rows[30].id)
  assert.equal(new Set([...rows.slice(0, 30), ...next].map((e) => e.id)).size, 30 + next.length)
  assert.deepEqual(await interactions({ after: batch }), [])
})
