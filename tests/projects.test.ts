import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createLab, provision, queryLab, owner } from '../apps/web/lib/lab.ts'
import { snapshotSchema } from '@nexus/core'
import {
  projectSchema,
  projectWriteSchema,
  taskWriteSchema,
  resultSchema,
  dateInZone,
  type Command,
  type WorkWrite,
  type ProjectEdit,
  type Stage,
} from '@nexus/core/projects'

const other = crypto.randomUUID()
let db: Awaited<ReturnType<typeof createLab>>
before(async () => {
  db = await createLab(process.cwd())
  await provision(db, process.cwd(), other)
})
after(async () => {
  await db?.close()
})
const snapshot = async () => snapshotSchema.parse(await queryLab(db))
const list = async (id?: string, actor = owner) =>
  projectSchema.array().parse(await queryLab(db, { list: 'projects', id, offset: 0 }, actor))
const read = async (id: string) => (await list(id))[0]
const fields: ProjectEdit = {
  name: 'Испытания',
  category: 'Инженерия',
  priority: 'high',
  status: 'Testing',
  description: 'Стенд',
  budget: '12.50',
  due_on: '2027-01-01',
}
const issue = (data: Command): WorkWrite => ({ ...data, request_id: crypto.randomUUID() })
async function run(cmd: Command) {
  const output = await queryLab(db, issue(cmd))
  assert.ok(!output || typeof output !== 'object' || !('error' in output), JSON.stringify(output))
  return resultSchema.parse(output)
}
const create = async (name: string) =>
  read((await run({ action: 'project.create', fields: { ...fields, name } })).id)
const task = (stage: Stage = 'todo') => ({
  title: 'Калибровка',
  stage,
  description: '',
  due_on: null,
  priority: 'normal' as const,
  milestone_id: null,
})

test('Create retries are idempotent and reject altered payloads, duplicate names and unknown fields', async () => {
  const cmd = issue({ action: 'project.create', fields })
  const [a, b] = await Promise.all([queryLab(db, cmd), queryLab(db, cmd)])
  const created = resultSchema.parse(a)
  assert.deepEqual(b, { ...created, replayed: true })
  const p = await read(created.id)
  assert.equal(p.budget, '12.50')
  assert.equal(p.activity.length, 1)
  assert.equal(cmd.action, 'project.create')
  const change = { ...cmd, fields: { ...fields, name: 'Другое' } }
  assert.deepEqual(await queryLab(db, change), { error: 'KEY_REUSED' })
  assert.deepEqual(await queryLab(db, issue({ action: 'project.create', fields })), { error: 'NAME_TAKEN' })
  assert.equal(projectWriteSchema.safeParse({ ...cmd, owner_id: other }).success, false)
  for (const patch of [
    { budget: '-1.00' },
    { due_on: '2027-02-29' },
    { status: 'Archived' },
    { name: ' ' },
  ]) {
    assert.equal(projectWriteSchema.safeParse({ ...cmd, fields: { ...fields, ...patch } }).success, false)
  }
  assert.equal(dateInZone('Asia/Bishkek', new Date('2026-12-12T19:00:00Z')), '2026-12-13')
})

test('Eight initial projects are editable, re-provisioning does not overwrite edits, obsolete revision fails', async () => {
  const rows = await list()
  const initial = rows.filter((p) => p.status === null)
  assert.equal(initial.length, 8)
  for (const p of initial) {
    const edit = issue({
      action: 'project.update',
      revision: p.revision,
      project_id: p.id,
      fields: { ...fields, name: p.name },
    })
    const [a, b] = await Promise.all([
      queryLab(db, edit),
      queryLab(db, { ...edit, request_id: crypto.randomUUID() }),
    ])
    assert.equal(resultSchema.parse(a).revision, 2)
    assert.deepEqual(b, { error: 'PROJECT_CONFLICT' })
  }
  await provision(db, process.cwd(), owner)
  assert.equal((await list()).filter((p) => p.status === 'Testing').length, 9)
})

test('Project mutations require MFA and ownership and cannot register foreign references', async () => {
  const p = await create('Область доступа')
  const archive = issue({ action: 'project.archive', project_id: p.id, revision: 1 })
  assert.deepEqual(await queryLab(db, archive, other), { error: 'MISSING' })
  assert.deepEqual(await queryLab(db, archive, owner, 'aal1'), { error: 'DENIED' })
  assert.equal((await list(p.id, other)).length, 0)
  const foreign = snapshotSchema.parse(await queryLab(db, undefined, other)).components[0].id
  assert.deepEqual(
    await queryLab(db, issue({ action: 'component.link', project_id: p.id, revision: 1, id: foreign })),
    { error: 'MISSING' },
  )
  assert.equal((await read(p.id)).revision, 1)
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role authenticated')
      await tx.exec("update public.projects set name='X'")
    }),
    /permission denied/,
  )
})

test('Milestones, task transitions, activity, project archive and restoration stay consistent', async () => {
  const p = await create('Команда')
  const project_id = p.id
  const milestone = await run({
    action: 'milestone.create',
    project_id,
    revision: 1,
    fields: { title: 'Тестирование', due_on: '2027-01-08', completed: false },
  })
  const otherProject = await create('Другой')
  const wrong = issue({
    action: 'task.create',
    project_id: otherProject.id,
    revision: 1,
    fields: { ...task(), milestone_id: milestone.id },
  })
  assert.deepEqual(await queryLab(db, wrong), { error: 'INVALID' })
  assert.equal((await read(otherProject.id)).total, 0)
  const { id } = await run({
    action: 'task.create',
    project_id,
    revision: 2,
    fields: { ...task(), milestone_id: milestone.id },
  })
  assert.equal((await snapshot()).openTasks, 1)
  const move = issue({ action: 'task.move', project_id, revision: 3, id, stage: 'done' })
  assert.ok(taskWriteSchema.safeParse(move).success)
  assert.equal(resultSchema.parse(await queryLab(db, move)).revision, 4)
  assert.equal(resultSchema.parse(await queryLab(db, move)).replayed, true)
  await run({ action: 'task.move', project_id, revision: 4, id, stage: 'done' })
  const finished = await read(project_id)
  assert.equal(finished.activity.filter((e) => e.type === 'task.completed').length, 1)
  assert.ok(finished.tasks[0].completed_at)
  assert.equal((await snapshot()).openTasks, 0)
  await run({
    action: 'task.update',
    project_id,
    revision: 4,
    id,
    fields: { ...task('doing'), milestone_id: milestone.id },
  })
  assert.equal((await read(project_id)).tasks[0].completed_at, null)
  const component = (await snapshot()).components[0].id
  await run({ action: 'component.link', project_id, revision: 5, id: component })
  await run({ action: 'project.archive', project_id, revision: 6 })
  assert.equal((await read(project_id)).status, 'Archived')
  const archived = await snapshot()
  assert.equal(archived.openTasks, 0)
  assert.ok(!archived.projects.some((row) => row.id === project_id))
  assert.deepEqual(
    await queryLab(db, issue({ action: 'task.create', project_id, revision: 7, fields: task() })),
    { error: 'ARCHIVED' },
  )
  await run({ action: 'project.restore', project_id, revision: 7 })
  const restored = await read(project_id)
  assert.equal(restored.status, 'Testing')
  assert.equal(restored.tasks[0].milestone_id, milestone.id)
  assert.deepEqual(restored.components, [component])
  assert.equal((await snapshot()).openTasks, 1)
  await run({ action: 'component.unlink', project_id, revision: 8, id: component })
  assert.deepEqual((await read(project_id)).components, [])
})

test('Manual references are reversible and reject unsafe URLs', async () => {
  const { id: project_id } = await create('Ссылки')
  const data = { kind: 'repository' as const, title: 'Исходники', url: 'https://example.org/project' }
  for (const url of ['http://example.org', 'javascript:void(0)', 'https://name@example.org']) {
    assert.equal(
      projectWriteSchema.safeParse(
        issue({ action: 'resource.create', project_id, revision: 1, fields: { ...data, url } }),
      ).success,
      false,
    )
  }
  const { id } = await run({ action: 'resource.create', project_id, revision: 1, fields: data })
  await run({ action: 'resource.update', project_id, revision: 2, id, fields: { ...data, title: 'Ссылка' } })
  await run({ action: 'resource.hide', project_id, revision: 3, id })
  assert.ok((await read(project_id)).resources[0].hidden)
  await run({ action: 'resource.restore', project_id, revision: 4, id })
  assert.equal((await read(project_id)).resources[0].title, 'Ссылка')
})

test('The project list includes the next row for paging and the board omits archived projects', async () => {
  const ids = []
  for (let i = 0; i < 34; i++)
    ids.push(
      (await run({ action: 'project.create', fields: { ...fields, name: 'Проверка списка ' + i } })).id,
    )
  const first = await list()
  assert.equal(first.length, 41)
  const second = projectSchema.array().parse(await queryLab(db, { list: 'projects', offset: 40 }))
  assert.equal(first[40].id, second[0].id)
  const all = [...first.slice(0, 40), ...second]
  assert.equal(new Set(all.map((p) => p.id)).size, all.length)
  assert.ok(ids.every((id) => all.some((p) => p.id === id)))
  await run({ action: 'project.archive', project_id: ids[0], revision: 1 })
  assert.deepEqual(await queryLab(db, { list: 'tasks', id: ids[0], offset: 0 }), [])
  assert.equal((await read(ids[0])).status, 'Archived')
})
