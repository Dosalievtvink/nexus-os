import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createLab, provision, queryLab, owner } from '../apps/web/lib/lab.ts'
import { snapshotSchema, settingsSchema } from '@nexus/core'

const root = process.cwd()
const second = '00000000-0000-4000-8000-000000000002'
let db: Awaited<ReturnType<typeof createLab>>
before(async () => {
  db = await createLab(root)
})
after(async () => {
  await db?.close()
})
const snapshot = async () => snapshotSchema.parse(await queryLab(db))

test('Initial import is idempotent with no invented statuses or quantities', async () => {
  await provision(db, root, owner)
  const s = await snapshot()
  assert.equal(s.projects.length, 8)
  assert.equal(s.components.length, 18)
  assert.ok(s.projects.every((p) => p.status === null))
  assert.ok(s.components.every((c) => c.quantity === null))
  assert.equal(s.events.length, 1)
})
test('Unknown, inactive, anonymous and single-factor users cannot read private rows', async () => {
  assert.equal(await queryLab(db, undefined, second), null)
  assert.equal(await queryLab(db, undefined, owner, 'aal1'), null)
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role anon')
      await tx.exec('select * from public.projects')
    }),
    /permission denied/,
  )
  await provision(db, root, second)
  await db.query('update profiles set active=false where id=$1', [second])
  assert.equal(await queryLab(db, undefined, second), null)
  await assert.rejects(provision(db, root, second), /Owner disabled/)
  await db.query('update profiles set active=true where id=$1', [second])
})
test('Concurrent edits have one winner, no-op is silent, other workspace untouched', async () => {
  const original = (await snapshot()).settings
  const edited = { ...original, display_name: 'Тест' }
  const updates = await Promise.all([queryLab(db, edited), queryLab(db, edited)])
  assert.equal(updates.filter(Boolean).length, 1)
  const s = await snapshot()
  assert.equal(s.settings.revision, 2)
  await queryLab(db, s.settings)
  assert.equal((await snapshot()).events.length, 2)
  const other = snapshotSchema.parse(await queryLab(db, undefined, second))
  assert.deepEqual(other.settings, original)
  assert.equal(other.events.length, 1)
})
test('Bad settings are rejected by both contract and database without extra events', async () => {
  const s = await snapshot()
  assert.equal(settingsSchema.safeParse({ ...s.settings, owner_id: second }).success, false)
  assert.equal(settingsSchema.safeParse({ ...s.settings, display_name: '  ' }).success, false)
  await assert.rejects(queryLab(db, { ...s.settings, display_name: '' }), /check constraint/)
  assert.deepEqual(await snapshot(), s)
})
test('Event forgery and cross-workspace graph edges are denied', async () => {
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role authenticated')
      await tx.exec("insert into public.events(type,source) values ('x','y')")
    }),
    /permission denied/,
  )
  const a = await snapshot()
  const b = snapshotSchema.parse(await queryLab(db, undefined, second))
  await assert.rejects(
    db.query(
      `insert into relationships(workspace_id,source_id,target_id,type)
    select workspace_id,id,$2,'uses' from projects where id=$1`,
      [a.projects[0].id, b.components[0].id],
    ),
    /foreign key/,
  )
})
