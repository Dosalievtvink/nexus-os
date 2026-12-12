import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createLab, queryLab, provision, owner } from '../apps/web/lib/lab.ts'
import { snapshotSchema } from '@nexus/core'
import {
  modelSchema,
  inventoryWrite,
  inventoryResult,
  totalPrice,
  type InventoryCommand,
} from '@nexus/core/arsenal'
import { projectSchema } from '@nexus/core/projects'

let db: Awaited<ReturnType<typeof createLab>>
const other = crypto.randomUUID()
before(async () => {
  db = await createLab(process.cwd())
  await provision(db, process.cwd(), other)
})
after(async () => {
  await db?.close()
})
const summary = async (actor = owner) => snapshotSchema.parse(await queryLab(db, undefined, actor))
const detail = async (id: string) =>
  projectSchema.array().parse(await queryLab(db, { list: 'projects', id, offset: 0 }))[0]
const list = async (query: { id?: string; after?: string } = {}, actor = owner) =>
  modelSchema.array().parse(await queryLab(db, { inventory: 'read', query }, actor))
const read = async (id: string) => (await list({ id }))[0]
const write = (cmd: InventoryCommand, request_id = crypto.randomUUID()) => ({
  inventory: 'write' as const,
  command: { ...cmd, request_id },
})
const run = async (cmd: InventoryCommand) => {
  const data = await queryLab(db, write(cmd))
  assert.ok(!data || typeof data !== 'object' || !('error' in data), JSON.stringify(data))
  return inventoryResult.parse(data)
}
const model = {
  name: 'Тест',
  model: 'S-20',
  manufacturer: '',
  category: 'Датчики',
  notes: '',
  specs: '3 В',
  datasheet: null,
  photo: null,
}
const batch = {
  label: 'Поставка 1',
  quantity: 5,
  condition: 'good' as const,
  unit_cost: '12.35',
  purchased_on: '2026-01-01',
  location: 'Бокс 1',
}
const create = async (name: string) =>
  (await run({ action: 'component.create', fields: { ...model, name } })).component_id
async function fixture(name: string) {
  const component_id = await create(name)
  const { batch_id, revision } = await run({
    action: 'batch.create',
    component_id,
    revision: 1,
    fields: batch,
  })
  assert.ok(batch_id)
  return { component_id, batch_id, revision }
}
test('Arsenal edits all 18 original models without fabricating stock or breaking uses links', async () => {
  const initial = await list()
  assert.equal(initial.length, 18)
  const p = (await summary()).projects[0]
  const id = initial[0].id
  await queryLab(db, {
    action: 'component.link',
    request_id: crypto.randomUUID(),
    project_id: p.id,
    id,
    revision: 1,
  })
  for (const item of initial) {
    assert.deepEqual(
      [item.quantity, item.available, item.issued, item.reserved, item.known_cost],
      [null, null, null, null, null],
    )
    await run({
      action: 'component.update',
      component_id: item.id,
      revision: item.revision,
      fields: { ...model, name: item.name, model: 'MR-11' },
    })
  }
  await provision(db, process.cwd(), owner)
  assert.equal((await list()).filter((item) => item.model === 'MR-11').length, 18)
  assert.equal((await read(id)).links[0].id, p.id)
  assert.deepEqual((await detail(p.id)).stock, [])
  assert.deepEqual((await detail(p.id)).components, [id])
})
test('Units, price precision, batch correction, quarantine and retry preserve catalog totals', async () => {
  const component_id = await create('Модуль')
  const request = write({ action: 'batch.create', component_id, revision: 1, fields: batch })
  const result = inventoryResult.parse(await queryLab(db, request))
  assert.ok(result.batch_id)
  assert.deepEqual(await queryLab(db, request), { ...result, replayed: true })
  const changed = write(
    { action: 'batch.create', component_id, revision: 1, fields: { ...batch, quantity: 1 } },
    request.command.request_id,
  )
  assert.deepEqual(await queryLab(db, changed), { error: 'KEY_REUSED' })
  await run({
    action: 'batch.create',
    component_id,
    revision: 2,
    fields: { ...batch, label: 'Неизвестная цена', quantity: 2, unit_cost: null, condition: 'repair' },
  })
  const row = await read(component_id)
  assert.deepEqual([row.quantity, row.available, row.known_cost, row.unpriced], [7, 5, '61.75', 2])
  assert.equal(totalPrice([row, { ...row, known_cost: '9999999999999999999.95' }]), '10000000000000000061.70')
  assert.equal(row.history.length, 3)
  await run({
    action: 'batch.update',
    component_id,
    batch_id: result.batch_id,
    revision: 3,
    fields: { ...batch, quantity: 0, unit_cost: '0' },
  })
  assert.equal((await summary()).components.find((c) => c.id === component_id)?.quantity, 2)
  assert.equal((await read(component_id)).available, 0)
  const quarantine = row.batches.find((b) => b.condition === 'repair')!
  const bad = write({
    action: 'stock.allocate',
    state: 'issued',
    component_id,
    batch_id: quarantine.id,
    project_id: (await summary()).projects[1].id,
    quantity: 1,
    revision: 4,
  })
  assert.deepEqual(await queryLab(db, bad), { error: 'STOCK_SHORT' })
})
test('Simultaneous issue attempts cannot overspend. Stale writes fail and returns restore availability', async () => {
  const scope = await fixture('Параллельные выдачи')
  const projects = (await summary()).projects.slice(1, 3)
  const commands = projects.map((p) =>
    write({ action: 'stock.allocate', ...scope, project_id: p.id, state: 'issued', quantity: 4 }),
  )
  const responses = await Promise.all(commands.map((c) => queryLab(db, c)))
  const winner = responses.findIndex((r) => inventoryResult.safeParse(r).success)
  assert.ok(winner >= 0)
  assert.deepEqual(responses[1 - winner], { error: 'STOCK_CONFLICT' })
  const success = inventoryResult.parse(responses[winner])
  const allocation_id = success.allocation_id!
  assert.deepEqual(await queryLab(db, commands[winner]), { ...success, replayed: true })
  const project = await detail(projects[winner].id)
  const { component_id, batch_id } = scope
  assert.deepEqual(project.stock, [{ component_id, reserved: 0, issued: 4 }])
  assert.equal(project.activity.filter((e) => e.type === 'stock.issued').length, 1)
  const stillShort = write({
    action: 'stock.allocate',
    ...scope,
    revision: 3,
    project_id: projects[1 - winner].id,
    state: 'issued',
    quantity: 2,
  })
  assert.deepEqual(await queryLab(db, stillShort), { error: 'STOCK_SHORT' })
  const item = await read(component_id)
  assert.deepEqual([item.quantity, item.available, item.issued, item.reserved], [5, 1, 4, 0])
  for (const fields of [
    { ...batch, quantity: 3 },
    { ...batch, condition: 'broken' as const },
  ]) {
    assert.deepEqual(
      await queryLab(db, write({ action: 'batch.update', fields, component_id, batch_id, revision: 3 })),
      { error: 'STOCK_BUSY' },
    )
  }
  const release = { action: 'stock.release' as const, component_id, allocation_id, revision: 3, quantity: 1 }
  assert.deepEqual(await queryLab(db, write({ ...release, quantity: 5 })), { error: 'STOCK_SHORT' })
  await run(release)
  assert.equal((await read(component_id)).available, 2)
  await run({ ...release, quantity: 3, revision: 4 })
  const available = await read(component_id)
  assert.equal(available.allocations.length, 0)
  assert.equal(available.available, 5)
  assert.equal((await detail(project.id)).stock.length, 0)
})
test('Reservation conversion counts once, archived projects retain assignments and accept returns only', async () => {
  const scope = await fixture('Резерв')
  const { component_id } = scope
  const p = await detail((await summary()).projects[3].id)
  const allocation = {
    action: 'stock.allocate' as const,
    ...scope,
    project_id: p.id,
    state: 'reserved' as const,
    quantity: 2,
  }
  const a = await run(allocation)
  const b = await run({ ...allocation, revision: 3, quantity: 1 })
  await run({ action: 'stock.issue', component_id, revision: 4, allocation_id: a.allocation_id! })
  const item = await read(component_id)
  assert.deepEqual([item.available, item.issued, item.reserved], [2, 2, 1])
  const archive = async (action: 'project.archive' | 'project.restore') =>
    queryLab(db, {
      action,
      request_id: crypto.randomUUID(),
      project_id: p.id,
      revision: (await detail(p.id)).revision,
    })
  await archive('project.archive')
  assert.ok((await read(component_id)).allocations.every((a) => a.archived))
  assert.deepEqual(await queryLab(db, write({ ...allocation, revision: 5 })), { error: 'ARCHIVED' })
  assert.deepEqual(
    await queryLab(
      db,
      write({ action: 'stock.issue', component_id, revision: 5, allocation_id: b.allocation_id! }),
    ),
    { error: 'ARCHIVED' },
  )
  await run({
    action: 'stock.release',
    component_id,
    revision: 5,
    allocation_id: b.allocation_id!,
    quantity: 1,
  })
  await archive('project.restore')
  const restored = await read(component_id)
  assert.equal(restored.available, 3)
  assert.equal(restored.allocations[0].archived, false)
  assert.deepEqual((await detail(p.id)).stock, [{ component_id, issued: 2, reserved: 0 }])
})
test('Inventory permissions, cross-workspace references, input bounds and unsafe URLs', async () => {
  const scope = await fixture('Права')
  const cmd = {
    action: 'stock.allocate' as const,
    ...scope,
    project_id: (await summary(other)).projects[0].id,
    quantity: 1,
    state: 'issued' as const,
  }
  assert.deepEqual(await queryLab(db, write(cmd)), { error: 'MISSING' })
  assert.deepEqual(await queryLab(db, write(cmd), other), { error: 'MISSING' })
  assert.deepEqual(await queryLab(db, write(cmd), owner, 'aal1'), { error: 'DENIED' })
  assert.deepEqual(await list({ id: scope.component_id }, other), [])
  assert.equal(await queryLab(db, { inventory: 'read', query: {} }, owner, 'aal1'), null)
  for (const quantity of [-1, 0, 0.5, 2147483648]) {
    const bad = write({ ...cmd, quantity })
    assert.equal(inventoryWrite.safeParse(bad.command).success, false)
    assert.deepEqual(await queryLab(db, bad), { error: 'INVALID' })
  }
  for (const photo of ['http://example.org', 'data:text/plain,hi', 'https://name@example.org']) {
    const bad = write({ action: 'component.create', fields: { ...model, photo } })
    assert.equal(inventoryWrite.safeParse(bad.command).success, false)
    assert.deepEqual(await queryLab(db, bad), { error: 'INVALID' })
  }
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role authenticated')
      await tx.exec('update public.component_batches set quantity=0')
    }),
    /permission denied/,
  )
  assert.equal((await read(scope.component_id)).revision, 2)
})
test('UUID cursor has no overlap between pages', async () => {
  for (let i = 0; i < 24; i++) await create('Модель ' + i)
  const rows = await list()
  assert.equal(rows.length, 41)
  const next = await list({ after: rows[39].id })
  assert.equal(next[0].id, rows[40].id)
  assert.equal([...rows.slice(0, 40), ...next].length, (await summary()).components.length)
})
