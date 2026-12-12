import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createLab, provision, queryLab, owner } from '../apps/web/lib/lab.ts'
import {
  setupLink,
  snapshotSchema,
  settingsSchema,
  layoutChangeSchema,
  channelsSchema,
  activeModules,
  widgets,
  type NotificationItem,
} from '@nexus/core'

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

test('First setup accepts only local invitation and recovery callbacks before owner verification', () => {
  const base = 'http://127.0.0.1:3000/setup'
  const fragment = '#access_token=fixture&refresh_token=fixture&type='
  for (const kind of ['invite', 'recovery']) {
    assert.equal(setupLink(new URL(base + fragment + kind))?.kind, kind)
  }
  for (const invalid of [
    base + '#error_code=otp_expired',
    base + '?error=access_denied' + fragment + 'invite',
    base + fragment + 'recovery&error=access_denied',
    base + '#type=recovery&access_token=fixture',
    base + fragment + 'signup',
    'https://example.org/setup' + fragment + 'recovery',
  ])
    assert.equal(setupLink(new URL(invalid)), null)
})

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
  const grants = await db.query(`
    select proname from pg_proc where pronamespace='public'::regnamespace
      and has_function_privilege('anon',oid,'execute')
  `)
  assert.deepEqual(grants.rows, [])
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

test('Layout and legacy catalog switch stay consistent under concurrent changes', async () => {
  const s = await snapshot()
  const layout = structuredClone(s.layout)
  const next = {
    ...layout.profiles[0],
    id: crypto.randomUUID(),
    name: 'Лаборатория',
    widgets: [{ id: 'summary' as const, size: 'full' as const }],
  }
  layout.profiles.push(next)
  layout.active = next.id
  const edit = { revision: s.settings.revision, layout }
  const result = await Promise.all([queryLab(db, edit), queryLab(db, edit)])
  assert.equal(result.filter(Boolean).length, 1)
  const changed = await snapshot()
  assert.deepEqual(changed.layout, layout)
  assert.equal(changed.settings.show_catalog, false)
  await queryLab(db, { ...changed.settings, show_catalog: true })
  const current = await snapshot()
  assert.equal(current.layout.profiles[1].widgets[0].id, 'catalog')
  assert.deepEqual(current.layout.profiles[0], s.layout.profiles[0])
  const other = snapshotSchema.parse(await queryLab(db, undefined, second))
  assert.equal(other.layout.profiles.length, 1)
  assert.equal(await queryLab(db, { ...edit, revision: current.settings.revision }, owner, 'aal1'), null)
})

test('Unknown widgets, duplicates and missing active profile fail in API schema and SQL', async () => {
  const s = await snapshot()
  const first = s.layout.profiles[0]
  const badLayouts = [
    { ...s.layout, active: crypto.randomUUID() },
    { ...s.layout, profiles: [first, first] },
    { ...s.layout, profiles: [{ ...first, widgets: [first.widgets[0], first.widgets[0]] }] },
    { ...s.layout, profiles: [{ ...first, widgets: [{ id: 'unknown' as const, size: 'full' as const }] }] },
  ]
  for (const layout of badLayouts) {
    const change = { layout, revision: s.settings.revision }
    assert.equal(layoutChangeSchema.safeParse(change).success, false)
    await assert.rejects(
      queryLab(db, change as Parameters<typeof queryLab>[1]),
      /check constraint|Missing active/,
    )
  }
  assert.deepEqual(await snapshot(), s)
})

test('Notifications respect owner, delivery channels, priority, read state and pagination', async () => {
  const page = async (state: 'unread' | 'read' | 'all' = 'all', before?: string) =>
    (await queryLab(db, { level: 'all', state, before })) as NotificationItem[]
  const s = await snapshot()
  const first = s.recent[0]
  assert.ok(first)
  assert.equal(await queryLab(db, { id: first.id, read: true }, second), null)
  await queryLab(db, { id: first.id, read: true })
  const [read] = await page('read')
  assert.equal(read.id, first.id)
  assert.equal((await snapshot()).unread, s.unread - 1)
  await queryLab(db, { id: first.id, read: true })
  assert.equal((await page('read'))[0].read_at, read.read_at)
  await queryLab(db, { id: first.id, read: false })
  assert.equal((await snapshot()).unread, s.unread)
  assert.equal(channelsSchema.safeParse({ inbox: false, banner: true }).success, false)
  await queryLab(db, { revision: s.settings.revision, channels: { inbox: false, banner: false } })
  const emit = async (type: string, n = 1) =>
    db.query(
      `insert into events(workspace_id,type,source)
    select id,$1,'fixture' from workspaces,generate_series(1,$2::integer) where owner_id=$3`,
      [type, n, owner],
    )
  await emit('device.disconnected')
  assert.equal((await snapshot()).unread, s.unread)
  await emit('backup.failed')
  assert.equal((await snapshot()).unread, s.unread + 1)
  const critical = (await queryLab(db, { level: 'critical', state: 'unread' })) as NotificationItem[]
  assert.equal(critical.length, 1)
  assert.equal(critical[0].type, 'backup.failed')
  const updated = await snapshot()
  await queryLab(db, { revision: updated.settings.revision, channels: { inbox: true, banner: false } })
  await emit('deployment.failed', 24)
  const list = await page()
  assert.equal(list.length, 21)
  assert.equal(list[0].level, 'warning')
  const older = await page('all', list[19].id)
  assert.equal(older[0].id, list[20].id)
  assert.ok(!older.some((i) => list.slice(0, 20).some((n) => n.id === i.id)))
  const b = snapshotSchema.parse(await queryLab(db, undefined, second))
  assert.equal(b.unread, 1)
})

test('Trusted module routes, commands and widget registrations are coherent', () => {
  const routes = activeModules.flatMap((m) => m.routes)
  assert.equal(new Set(routes).size, routes.length)
  for (const cmd of activeModules.flatMap((m) => m.commands))
    assert.ok(routes.includes(cmd.href.split('?')[0]))
  assert.deepEqual(activeModules.flatMap((m) => m.widgets).sort(), Object.keys(widgets).sort())
})
