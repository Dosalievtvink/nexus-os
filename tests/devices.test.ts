import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { copyFile, mkdir, mkdtempDisposable, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLab, provision, owner, queryLab, migrateLab } from '../apps/web/lib/lab.ts'
import { snapshotSchema } from '@nexus/core'
import { projectSchema } from '@nexus/core/projects'
import { deviceSchema, deviceReceipt, deviceWrite, type DeviceCommand } from '@nexus/core/devices'
import { interactionSchema } from '@nexus/core/interactions'
import { modelSchema } from '@nexus/core/arsenal'
import { graphNode, searchHit } from '@nexus/core/graph'
type DB = Awaited<ReturnType<typeof createLab>>
const root = process.cwd(),
  other = crypto.randomUUID()
let db: DB
before(async () => {
  db = await createLab(root)
  await provision(db, root, other)
})
after(async () => {
  await db?.close()
})
const snapshot = async (actor = owner, conn = db) =>
  snapshotSchema.parse(await queryLab(conn, undefined, actor))
const getProject = async (id: string, conn = db) =>
  projectSchema.array().parse(await queryLab(conn, { list: 'projects', id, offset: 0 }))[0]

const uuid = () => crypto.randomUUID()
const read = async (id?: string, conn = db, actor = owner) =>
  deviceSchema.array().parse(await queryLab(conn, { devices: 'read', query: { id } }, actor))
const write = (cmd: DeviceCommand, request_id = uuid(), actor = owner, aal = 'aal2') =>
  queryLab(db, { devices: 'write', command: { ...cmd, request_id } }, actor, aal)
const fields = {
  name: 'Лабораторный модуль',
  controller: 'ESP32',
  firmware: '1.0',
  url: 'https://example.org/test',
}
const create = { action: 'create', fields, project_id: null } as const
const config = { heartbeat_seconds: 30, report_seconds: 5, timezone: 'Asia/Bishkek' } as const
test('Upgrade 008 moves devices without merging names or losing IDs, hidden links or history', async () => {
  const fixture = await mkdtempDisposable(join(tmpdir(), 'nexus-devices-'))
  const dir = join(fixture.path, 'supabase/migrations')
  await mkdir(dir, { recursive: true })
  for (const file of await readdir(join(root, 'supabase/migrations'))) {
    if (file.endsWith('.sql') && file < '202612130009')
      await copyFile(join(root, 'supabase/migrations', file), join(dir, file))
  }
  await copyFile(join(root, 'supabase/provision.sql'), join(fixture.path, 'supabase/provision.sql'))
  const conn = await createLab(fixture.path)
  try {
    const project_id = (await snapshot(owner, conn)).projects[0].id
    let revision = 1
    for (const kind of ['device', 'device', 'link'] as const) {
      const created = (await queryLab(conn, {
        action: 'resource.create',
        project_id,
        request_id: crypto.randomUUID(),
        revision: revision++,
        fields: { kind, title: 'Общее название', url: fields.url },
      })) as { id: string }
      if (revision === 2)
        await queryLab(conn, {
          action: 'resource.hide',
          project_id,
          request_id: crypto.randomUUID(),
          revision: revision++,
          id: created.id,
        })
    }
    await queryLab(conn, { action: 'project.archive', request_id: crypto.randomUUID(), project_id, revision })
    const before = await getProject(project_id, conn)
    await migrateLab(conn, root)
    await migrateLab(conn, root)
    const after = await getProject(project_id, conn)
    assert.equal(after.status, 'Archived')
    assert.equal(after.revision, before.revision)
    assert.deepEqual(after.activity, before.activity)
    assert.deepEqual(
      after.resources.sort((a, b) => a.id.localeCompare(b.id)),
      before.resources.sort((a, b) => a.id.localeCompare(b.id)),
    )

    const devices = await read(undefined, conn)
    assert.equal(devices.length, 2)
    assert.equal(devices.filter((d) => d.projects[0].hidden).length, 1)
    for (const d of devices) {
      assert.equal(
        d.id,
        before.resources.find((r) => r.kind === 'device' && r.hidden === d.projects[0].hidden)?.id,
      )
      assert.ok(d.projects[0].archived)
      assert.equal(d.url, fields.url)
      assert.deepEqual(d.allowed, [])
      assert.equal((await read(d.id, conn))[0].activity.length, d.projects[0].hidden ? 2 : 1)
    }
    assert.equal((await conn.query('select * from public.project_materials')).rows.length, 1)
  } finally {
    await conn.close()
    await fixture.remove()
  }
})

test('Owner + MFA only, no direct writes, no client measurements or cross-workspace links', async () => {
  const { id, revision } = deviceReceipt.parse(await write(create))
  const [d] = await read(id)
  assert.deepEqual([d.connection, d.rssi, d.last_seen_at, d.uptime_seconds], ['unknown', null, null, null])
  assert.deepEqual(d.capabilities, [])
  assert.deepEqual(await read(id, db, other), [])
  const edit = { id, revision, action: 'update', fields } as const
  assert.deepEqual(await write(edit, uuid(), other), { error: 'MISSING' })
  assert.deepEqual(await write(edit, uuid(), owner, 'aal1'), { error: 'DENIED' })
  assert.equal(await queryLab(db, { devices: 'read', query: {} }, owner, 'aal1'), null)
  assert.deepEqual(
    await write({ action: 'link', id, revision, project_id: (await snapshot(other)).projects[0].id }),
    { error: 'MISSING' },
  )
  const spoof = { ...edit, fields: { ...fields, rssi: 0, connection: 'online' } }
  assert.ok(!deviceWrite.safeParse({ ...spoof, request_id: uuid() }).success)
  assert.deepEqual(await write(spoof), { error: 'INVALID' })
  for (const table of ['devices', 'device_capabilities', 'device_configs']) {
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.exec('set local role authenticated')
        await tx.exec('delete from public.' + table)
      }),
      /permission denied/,
    )
  }
  assert.equal((await read(id))[0].revision, 1)
})

test('Policy per ID, explicit grants, immutable versions, safe retries and revocation on archive', async () => {
  const { id } = deviceReceipt.parse(await write(create))
  const second = deviceReceipt.parse(await write(create))
  const configure = { action: 'configure' as const, id, revision: 1, fields: config }
  assert.deepEqual(await write(configure), { error: 'INVALID' })
  const policy: DeviceCommand = {
    action: 'policy',
    id,
    revision: 1,
    capabilities: ['config'],
    allowed: ['config'],
    confirm: false,
  }
  assert.deepEqual(await write(policy), { error: 'INVALID' })
  assert.deepEqual(await write({ ...policy, confirm: true, allowed: ['command'] }), { error: 'INVALID' })
  assert.deepEqual(await write({ ...policy, capabilities: ['config', 'config'] }), { error: 'INVALID' })
  assert.equal(deviceReceipt.parse(await write({ ...policy, confirm: true })).revision, 2)
  assert.deepEqual(await write({ ...configure, revision: 2 }), { error: 'INVALID' })
  assert.deepEqual(await write({ ...policy, revision: 2, capabilities: ['config', 'telemetry'] }), {
    id,
    revision: 3,
    replayed: false,
  })
  assert.deepEqual(await write({ ...configure, revision: 3, fields: { ...config, heartbeat_seconds: 0 } }), {
    error: 'INVALID',
  })
  const request_id = uuid()
  const save = { ...configure, revision: 3 }
  assert.deepEqual(await write(save, request_id), { id, revision: 4, replayed: false })
  assert.deepEqual(await write(save, request_id), { id, revision: 4, replayed: true })
  assert.deepEqual(await write({ ...save, revision: 4 }, request_id), { error: 'KEY_REUSED' })
  assert.deepEqual(await write(save), { error: 'DEVICE_CONFLICT' })
  assert.equal(
    deviceReceipt.parse(await write({ ...save, revision: 4, fields: { ...config, heartbeat_seconds: 10 } }))
      .revision,
    5,
  )
  const [d] = await read(id)
  assert.deepEqual(
    d.configs.map((c) => [c.version, c.heartbeat_seconds]),
    [
      [2, 10],
      [1, 30],
    ],
  )
  assert.deepEqual(d.allowed, ['config'])
  assert.equal(d.activity.length, 5)
  assert.deepEqual((await read(second.id))[0].allowed, [])
  assert.equal(deviceReceipt.parse(await write({ action: 'archive', id, revision: 5 })).revision, 6)
  assert.deepEqual(await write({ ...save, revision: 6 }), { error: 'ARCHIVED' })
  assert.equal(deviceReceipt.parse(await write({ action: 'restore', id, revision: 6 })).revision, 7)
  const [restored] = await read(id)
  assert.deepEqual(restored.allowed, [])
  assert.deepEqual(restored.configs, d.configs)
  assert.deepEqual(restored.capabilities, d.capabilities)
})

test('Project quick-add, graph, history, hidden links and shared metadata stay in sync', async () => {
  const [p, q] = (await snapshot()).projects
  const project_id = p.id
  const { id } = (await queryLab(db, {
    action: 'resource.create',
    project_id,
    request_id: uuid(),
    revision: (await getProject(p.id)).revision,
    fields: { kind: 'device', title: 'Контрольный узел', url: null },
  })) as { id: string }
  const graph = async () =>
    graphNode
      .array()
      .parse(await queryLab(db, { explore: 'graph', query: {} }))
      .some((n) => n.id === id)
  assert.ok(await graph())
  assert.deepEqual((await snapshot()).latestDevice, { id, name: 'Контрольный узел' })
  assert.equal((await snapshot(other)).latestDevice, null)
  const hits = searchHit
    .array()
    .parse(await queryLab(db, { explore: 'search', query: { q: 'Контрольный узел' } }))
  assert.deepEqual(
    hits.filter((h) => 'object' in h).map((h) => h.id),
    [id],
  )
  assert.equal((await read(id))[0].name, 'Контрольный узел')
  const hide = {
    action: 'resource.hide',
    project_id,
    request_id: uuid(),
    id,
    revision: (await getProject(p.id)).revision,
  } as const
  await queryLab(db, hide)
  assert.ok(!(await graph()))
  assert.notEqual((await snapshot()).latestDevice?.id, id)
  assert.deepEqual(await write({ action: 'update', revision: 1, id, fields }), { error: 'DEVICE_CONFLICT' })
  await write({ action: 'link', id, revision: 2, project_id: q.id })
  assert.ok(await graph())
  await write({ action: 'link', id, revision: 3, project_id })
  assert.deepEqual(await write({ action: 'link', id, revision: 4, project_id }), { error: 'ALREADY_LINKED' })
  await write({ action: 'update', id, revision: 4, fields })
  for (const project of [p, q])
    assert.equal((await getProject(project.id)).resources.find((r) => r.id === id)?.title, fields.name)
  const events = interactionSchema
    .array()
    .parse(await queryLab(db, { stream: 'interactions', query: { entityId: id, source: 'devices' } }))
  assert.equal(events.length, 3)
  assert.ok(
    events.some((e) => e.origin.id === p.id && e.destination?.id === id && e.relationshipType === 'contains'),
  )
  assert.ok(events.some((e) => e.origin.id === id && e.destination === null))
  await write({ action: 'unlink', id, revision: 5, project_id })
  assert.ok((await getProject(p.id)).resources.find((r) => r.id === id)?.hidden)
  await write({ action: 'archive', id, revision: 6 })
  assert.ok(!(await getProject(q.id)).resources.some((r) => r.id === id))
  assert.ok(!(await graph()))
  await write({ action: 'restore', id, revision: 7 })
  assert.ok((await getProject(p.id)).resources.find((r) => r.id === id)?.hidden)
  assert.ok(await graph())
})

test('Device composition shares one edge with Arsenal and tracks quantities without moving stock', async () => {
  const { id } = deviceReceipt.parse(await write(create))
  const { id: component_id, name } = (await snapshot()).components[0]
  const inventory = async () =>
    modelSchema.array().parse(await queryLab(db, { inventory: 'read', query: { id: component_id } }))[0]
  const beforeModel = await inventory()
  const cmd = { action: 'component.set', id, revision: 1, component_id, quantity: 2 } as const
  const key = uuid()
  assert.deepEqual(await write(cmd, uuid(), owner, 'aal1'), { error: 'DENIED' })
  assert.deepEqual(await write({ ...cmd, component_id: (await snapshot(other)).components[0].id }), {
    error: 'MISSING',
  })
  assert.deepEqual(await write({ ...cmd, quantity: 0 }), { error: 'INVALID' })
  assert.deepEqual(await write(cmd, key), { id, revision: 2, replayed: false })
  assert.deepEqual(await write(cmd, key), { id, revision: 2, replayed: true })
  assert.deepEqual(await write({ ...cmd, quantity: 3 }, key), { error: 'KEY_REUSED' })
  assert.deepEqual(await write(cmd), { error: 'DEVICE_CONFLICT' })
  assert.deepEqual((await read(id))[0].parts, [
    { id: component_id, name, quantity: 2, available: beforeModel.available },
  ])
  assert.deepEqual(await inventory(), { ...beforeModel, devices: [{ id, name: fields.name, quantity: 2 }] })
  const edge = async () =>
    graphNode
      .array()
      .parse(await queryLab(db, { explore: 'graph', query: {} }))
      .find((n) => n.id === id)
      ?.edges.find((e) => e.target === component_id && e.type === 'uses')
  const original = await edge()
  assert.ok(original)
  await write({ ...cmd, revision: 2, quantity: 4 })
  const remove = { action: 'component.remove', id, revision: 3, component_id } as const
  assert.deepEqual(await write(remove), { id, revision: 4, replayed: false })
  assert.equal(await edge(), undefined)
  assert.deepEqual(await inventory(), beforeModel)
  const history = interactionSchema
    .array()
    .parse(
      await queryLab(db, { stream: 'interactions', query: { entityId: component_id, source: 'devices' } }),
    )
  assert.deepEqual(
    history
      .filter(
        (e) => e.origin.id === id && e.destination?.id === component_id && e.relationshipType === 'uses',
      )
      .map((e) => [e.action, e.previousQuantity, e.quantity]),
    [
      ['device.component.removed', 4, 0],
      ['device.component.updated', 2, 4],
      ['device.component.added', 0, 2],
    ],
  )
  await write({ ...cmd, revision: 4 })
  assert.deepEqual(await edge(), original)
  await write({ action: 'archive', id, revision: 5 })
  assert.deepEqual(await write({ ...remove, revision: 6 }), { error: 'ARCHIVED' })
  assert.deepEqual(await inventory(), beforeModel)
})
