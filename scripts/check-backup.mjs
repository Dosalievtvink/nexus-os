import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { migrateLab, queryLab, restoreLab, owner } from '../apps/web/lib/lab.ts'
import { snapshotSchema } from '@nexus/core'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, '.local', process.argv.includes('--e2e') ? 'e2e-backups' : 'lab-backups')
const names = await readdir(directory).catch((err) => {
  if (err.code === 'ENOENT') return []
  throw err
})
const latest = names
  .filter((name) => name.endsWith('.tar.gz'))
  .sort()
  .at(-1)
if (!latest)
  throw Error(
    'Нет автоматической копии для выбранной среды. Она создаётся перед обновлением существующей базы.',
  )
const db = await restoreLab(join(directory, latest))
try {
  const previous = await queryLab(db)
  // Versions 004–005 stored contacts and documents directly in project_resources.
  // Compare in memory only, keeping private values out of failure reports.
  const materials = async () =>
    (await db.query(
      'select id,workspace_id,project_id,kind,title,url,hidden,created_at,updated_at from public.project_resources order by project_id,id',
    )).rows
  const hadMaterials = (await db.query("select to_regclass('public.project_resources') is not null as present"))
    .rows[0].present
  const original = hadMaterials ? await materials() : undefined
  await migrateLab(db, root)
  if (original) {
    assert.ok(isDeepStrictEqual(original, await materials()), 'Изменились материалы или связи проектов')
    console.log('Материалы проектов и видимость связей совпадают с резервной копией.')
  }
  const restored = snapshotSchema.parse(await queryLab(db))
  for (const key of [
    'projects',
    'openTasks',
    'components',
    'settings',
    'events',
    'layout',
    'channels',
    'unread',
    'recent',
  ]) {
    if (key in previous) assert.ok(isDeepStrictEqual(previous[key], restored[key]), 'Изменилось поле ' + key)
  }
  assert.equal(await queryLab(db, undefined, owner, 'aal1'), null)
  console.log('Копия проверена в памяти. Восстановление, обновление и права доступа прошли проверку.')
} finally {
  await db.close()
}
