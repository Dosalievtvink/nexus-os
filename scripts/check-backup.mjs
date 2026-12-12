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
  await migrateLab(db, root)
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
