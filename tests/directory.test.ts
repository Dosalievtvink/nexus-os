import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { copyFile, mkdir, mkdtempDisposable, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLab, provision, owner, queryLab, migrateLab } from '../apps/web/lib/lab.ts'
import { snapshotSchema } from '@nexus/core'
import { projectSchema } from '@nexus/core/projects'
import { cardSchema, cardResult, cardWrite, type CardCommand, type CardKind } from '@nexus/core/directory'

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
const cards = async (kind: CardKind, id?: string, conn = db, actor = owner) =>
  cardSchema.array().parse(await queryLab(conn, { directory: 'read', kind, query: { id } }, actor))
const command = (cmd: CardCommand, request_id = crypto.randomUUID()) => ({
  directory: 'write' as const,
  command: { ...cmd, request_id },
})
const run = async (cmd: CardCommand) => {
  const result = await queryLab(db, command(cmd))
  assert.ok(!result || typeof result !== 'object' || !('error' in result), JSON.stringify(result))
  return cardResult.parse(result)
}
const base = {
  title: 'Испытательная запись',
  notes: 'Сверить протокол',
  category: 'Проверка',
  url: 'https://example.org/test',
}
const person = {
  ...base,
  organization: 'Бюро',
  position: 'Конструктор',
  phone: '',
  email: 'test@example.org',
}
const doc = { ...base, folder: 'Измерения', tags: ['отчёт', 'датчики'] }

test('Upgrade 005 preserves same-name contacts, hidden documents, archive and legacy links exactly once', async () => {
  const fixture = await mkdtempDisposable(join(tmpdir(), 'nexus-cards-'))
  const dir = join(fixture.path, 'supabase/migrations')
  await mkdir(dir, { recursive: true })
  for (const file of await readdir(join(root, 'supabase/migrations'))) {
    if (file.endsWith('.sql') && file < '202612120006')
      await copyFile(join(root, 'supabase/migrations', file), join(dir, file))
  }
  await copyFile(join(root, 'supabase/provision.sql'), join(fixture.path, 'supabase/provision.sql'))
  const conn = await createLab(fixture.path)
  try {
    const project_id = (await snapshot(owner, conn)).projects[0].id
    let revision = 1
    for (const kind of ['contact', 'contact', 'document', 'link'] as const) {
      const created = (await queryLab(conn, {
        action: 'resource.create',
        project_id,
        request_id: crypto.randomUUID(),
        revision: revision++,
        fields: { kind, title: 'Общее название', url: base.url },
      })) as { id: string }
      if (kind === 'document')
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
    const rows = await cards('contact', undefined, conn)
    assert.equal(rows.length, 2)
    assert.ok(rows.every((c) => c.projects[0].archived && c.url === base.url))
    const [document] = await cards('document', undefined, conn)
    assert.equal(document.id, before.resources.find((r) => r.kind === 'document')?.id)
    assert.ok(document.projects[0].hidden)
    assert.equal((await conn.query('select * from public.project_materials')).rows.length, 1)
  } finally {
    await conn.close()
    await fixture.remove()
  }
})
test('Quick-add and per-project hiding preserve complete shared card and revision', async () => {
  const [p, q] = (await snapshot()).projects
  const first = await getProject(p.id)
  const { id } = (await queryLab(db, {
    action: 'resource.create',
    project_id: p.id,
    revision: first.revision,
    request_id: crypto.randomUUID(),
    fields: { kind: 'document', title: base.title, url: base.url },
  })) as { id: string }
  const [initial] = await cards('document', id)
  assert.equal(initial.projects[0].id, p.id)
  await run({ action: 'update', kind: 'document', id, revision: 1, fields: doc })
  await run({ action: 'link', kind: 'document', id, revision: 2, project_id: q.id })
  const proj = await getProject(p.id)
  assert.equal((await getProject(q.id)).resources[0].id, id)
  const attempt = await queryLab(db, {
    action: 'resource.update',
    request_id: crypto.randomUUID(),
    project_id: p.id,
    revision: proj.revision,
    id,
    fields: { kind: 'document', title: 'Локально', url: null },
  })
  assert.deepEqual(attempt, { error: 'INVALID' })
  await queryLab(db, {
    action: 'resource.hide',
    request_id: crypto.randomUUID(),
    project_id: p.id,
    revision: proj.revision,
    id,
  })
  const [card] = await cards('document', id)
  assert.equal(card.revision, 4)
  assert.deepEqual(card.tags, doc.tags)
  assert.equal(card.projects.filter((p) => p.hidden).length, 1)
  assert.equal((await getProject(q.id)).resources[0].hidden, false)
  await run({ action: 'archive', kind: 'document', id, revision: 4 })
  assert.equal((await getProject(q.id)).resources.length, 0)
  await run({ action: 'restore', kind: 'document', id, revision: 5 })
  assert.ok((await getProject(p.id)).resources[0].hidden)
  await run({ action: 'link', kind: 'document', id, revision: 6, project_id: p.id })
  assert.equal((await getProject(p.id)).resources[0].hidden, false)
  await run({ action: 'unlink', kind: 'document', id, revision: 7, project_id: q.id })
  assert.ok((await getProject(q.id)).resources[0].hidden)
  assert.equal((await getProject(q.id)).activity[0].type, 'document.unlinked')
})
test('A retry reuses the card, revision conflict preserves the first change and event history has no contact details', async () => {
  const project_id = (await snapshot()).projects[2].id
  const payload = command({ kind: 'contact', action: 'create', fields: person, project_id })
  const a = cardResult.parse(await queryLab(db, payload))
  assert.deepEqual(await queryLab(db, payload), { ...a, replayed: true })
  const { id, revision } = a
  assert.deepEqual(
    await queryLab(db, command({ action: 'link', kind: 'contact', id, revision, project_id })),
    { error: 'ALREADY_LINKED' },
  )
  const edit: CardCommand = {
    kind: 'contact',
    action: 'update',
    id,
    revision,
    fields: { ...person, title: 'Новая запись' },
  }
  const results = await Promise.all([queryLab(db, command(edit)), queryLab(db, command(edit))])
  assert.equal(results.filter((r) => cardResult.safeParse(r).success).length, 1)
  assert.deepEqual(
    results.find((r) => !cardResult.safeParse(r).success),
    { error: 'CARD_CONFLICT' },
  )
  assert.deepEqual(await queryLab(db, command(edit, payload.command.request_id)), { error: 'KEY_REUSED' })
  assert.equal((await getProject(project_id)).resources[0].title, edit.fields.title)
  const events = await db.query("select payload from public.events where payload->>'subject_id'=$1", [id])
  assert.equal(events.rows.length, 2)
  for (const value of [person.email, person.organization, person.notes, person.title, base.url])
    assert.ok(!JSON.stringify(events.rows).includes(value))
})
test('Cards are isolated by owner, role, kind, project and MFA. Invalid links cannot leave partial writes', async () => {
  const p = (await snapshot(other)).projects[0]
  const cmd: CardCommand = { action: 'create', kind: 'contact', fields: person, project_id: p.id }
  const count = (await cards('contact')).length
  assert.deepEqual(await queryLab(db, command(cmd)), { error: 'MISSING' })
  assert.equal((await cards('contact')).length, count)
  const { id, revision } = await run({ ...cmd, project_id: null })
  const link = command({ action: 'link', kind: 'contact', id, revision, project_id: p.id })
  assert.deepEqual(await queryLab(db, link), { error: 'MISSING' })
  assert.deepEqual(await queryLab(db, link, other), { error: 'MISSING' })
  assert.deepEqual(await queryLab(db, link, owner, 'aal1'), { error: 'DENIED' })
  assert.deepEqual(await cards('contact', id, db, other), [])
  assert.deepEqual(await cards('document', id), [])
  assert.equal(await queryLab(db, { directory: 'read', kind: 'contact', query: {} }, owner, 'aal1'), null)
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role authenticated')
      await tx.exec("update public.directory_cards set title='X'")
    }),
    /permission denied/,
  )
  for (const fields of [
    { ...doc, tags: ['x', 'X'] },
    { ...doc, url: 'http://example.org' },
    { ...doc, tags: ['a,b'] },
  ]) {
    const bad = command({ action: 'create', kind: 'document', project_id: null, fields })
    assert.equal(cardWrite.safeParse(bad.command).success, false)
    assert.deepEqual(await queryLab(db, bad), { error: 'INVALID' })
  }
})
test('Erasure requires archive and exact confirmation, removes personal fields without leaving copies', async () => {
  const project_id = (await snapshot()).projects[3].id
  const { id } = await run({
    kind: 'contact',
    action: 'create',
    fields: { ...person, email: 'deleted@example.org' },
    project_id,
  })
  const erase = {
    kind: 'contact' as const,
    action: 'erase' as const,
    id,
    confirm: 'УДАЛИТЬ' as const,
    revision: 1,
  }
  assert.deepEqual(await queryLab(db, command(erase)), { error: 'ARCHIVED' })
  await run({ action: 'archive', kind: 'contact', id, revision: 1 })
  const request = command({ ...erase, revision: 2 })
  const invalid = { ...request.command, confirm: 'no' }
  assert.equal(cardWrite.safeParse(invalid).success, false)
  assert.deepEqual(await queryLab(db, { ...request, command: invalid as typeof request.command }), {
    error: 'INVALID',
  })
  const result = cardResult.parse(await queryLab(db, request))
  assert.deepEqual(await queryLab(db, request), { ...result, replayed: true })
  assert.deepEqual(await cards('contact', id), [])
  assert.equal((await getProject(project_id)).resources.length, 0)
  const matches = await db.query(
    'select id from public.directory_cards where id=$1 union all select id from public.project_materials where id=$1',
    [id],
  )
  assert.equal(matches.rows.length, 0)
})
test('Cursor returns every document once and an archived project cannot receive a new link', async () => {
  const p = (await snapshot()).projects[5]
  const { revision } = await getProject(p.id)
  await queryLab(db, {
    action: 'project.archive',
    request_id: crypto.randomUUID(),
    project_id: p.id,
    revision,
  })
  const make = { kind: 'document' as const, action: 'create' as const, fields: doc, project_id: p.id }
  assert.deepEqual(await queryLab(db, command(make)), { error: 'ARCHIVED' })
  for (let i = 0; i < 41; i++) await run({ ...make, project_id: null })
  const first = await cards('document')
  assert.equal(first.length, 41)
  const more = cardSchema
    .array()
    .parse(await queryLab(db, { directory: 'read', kind: 'document', query: { after: first[39].id } }))
  assert.equal(first[40].id, more[0].id)
  assert.equal(new Set([...first.slice(0, 40), ...more].map((c) => c.id)).size, 40 + more.length)
})
