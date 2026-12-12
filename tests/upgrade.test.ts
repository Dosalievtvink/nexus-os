import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { copyFile, mkdir, mkdtempDisposable, readdir, writeFile } from 'node:fs/promises'
import { createLab, migrateLab, queryLab, restoreLab, owner } from '../apps/web/lib/lab.ts'

test('Upgrade legacy v1 in place, reopen backup in isolation and reject modified history', async () => {
  const root = process.cwd()
  const fixture = await mkdtempDisposable(join(tmpdir(), 'nexus-upgrade-'))
  const tmp = fixture.path
  const dir = join(tmp, 'supabase/migrations')
  const backups = join(tmp, 'backups')
  await mkdir(dir, { recursive: true })
  const first = '202612120001_foundation.sql'
  await copyFile(join(root, 'supabase/migrations', first), join(dir, first))
  await copyFile(join(root, 'supabase/provision.sql'), join(tmp, 'supabase/provision.sql'))
  const db = await createLab(tmp)
  try {
    const original = (await queryLab(db)) as { settings: Record<string, unknown> }
    await queryLab(db, {
      ...original.settings,
      display_name: 'До обновления',
      show_catalog: false,
    } as import('@nexus/core').Preferences)
    // Simulate one legacy known quantity among otherwise unknown balances.
    await db.exec(
      'update public.components set quantity=3 where id=(select id from public.components order by id limit 1)',
    )
    // Reproduce the original untracked v1 database in a disposable in-memory fixture.
    await db.exec('drop schema nexus_lab cascade')
    const before = (await queryLab(db)) as Record<string, unknown>
    await migrateLab(db, root, backups)
    const after = (await queryLab(db)) as Record<string, unknown>
    for (const field of ['projects', 'components', 'settings', 'events'])
      assert.deepEqual(after[field], before[field])
    const legacy = await db.query('select quantity, condition, available from public.batch_balance')
    assert.deepEqual(legacy.rows, [{ quantity: 3, condition: 'unknown', available: 0 }])
    await migrateLab(db, root, backups)
    assert.deepEqual(await queryLab(db), after)
    const files = await readdir(backups)
    assert.equal(files.length, 2)
    const file = join(backups, files.find((name) => name.endsWith('.tar.gz'))!)
    const restored = await restoreLab(file)
    try {
      assert.deepEqual(await queryLab(restored), before)
      assert.equal(await queryLab(restored, undefined, owner, 'aal1'), null)
    } finally {
      await restored.close()
    }
    await writeFile(file + '.sha256', 'invalid')
    await assert.rejects(restoreLab(file), /checksum/)
    await db.exec("update nexus_lab.migrations set hash='tampered'")
    await assert.rejects(migrateLab(db, root), /Applied migration/)
  } finally {
    await db.close()
    await fixture.remove()
  }
})
