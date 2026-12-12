// Development only. Never install this Auth fixture in Supabase.
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Operation } from '@nexus/core'
import { activityFilters } from '@nexus/core/interactions'
import { exploreArgs } from '@nexus/core/graph'

export const owner = '00000000-0000-4000-8000-000000000001'
const baseline = '202612120001_foundation.sql'
const baselineHash = 'ebd45a6118249ce052cd8e7bc15eb723b21b4ccf0c9a52d4ea6905ebe0841fc8'
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export async function archiveLab(db: PGlite, directory: string) {
  await mkdir(directory, { recursive: true })
  const data = Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer())
  const file = join(directory, Date.now() + '-' + randomUUID() + '.tar.gz')
  await writeFile(file, data, { flag: 'wx' })
  await writeFile(file + '.sha256', digest(data), { flag: 'wx' })
  return file
}
export async function restoreLab(file: string) {
  const data = await readFile(file)
  if (digest(data) !== (await readFile(file + '.sha256', 'utf8')).trim())
    throw Error('Backup checksum mismatch')
  const db = new PGlite({ loadDataDir: new Blob([new Uint8Array(data)]) })
  await db.waitReady
  return db
}

export async function migrateLab(db: PGlite, root: string, backupDir?: string) {
  const dir = join(root, 'supabase/migrations')
  const names = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort()
  const files = await Promise.all(
    names.map(async (name) => {
      const source = (await readFile(join(dir, name), 'utf8')).replace(/\r\n/g, '\n')
      const sql = /^\s*begin;([\s\S]+)commit;\s*$/i.exec(source)?.[1]
      if (!sql) throw Error('Missing transaction wrapper: ' + name)
      return { name, sql, hash: digest(source) }
    }),
  )
  if (files[0]?.name !== baseline || files[0].hash !== baselineHash)
    throw Error('Unexpected baseline migration')
  const {
    rows: [state],
  } = await db.query<{ legacy: boolean; tracked: boolean; auth: boolean }>(`
    select to_regclass('public.profiles') is not null as legacy,
           to_regclass('nexus_lab.migrations') is not null as tracked,
           to_regclass('auth.users') is not null as auth
  `)
  const history = state.tracked
    ? (
        await db.query<{ name: string; hash: string }>(
          'select name,hash from nexus_lab.migrations order by name',
        )
      ).rows
    : state.legacy
      ? [{ name: baseline, hash: baselineHash }]
      : []
  if (history.some((row, i) => files[i]?.name !== row.name || files[i].hash !== row.hash))
    throw Error('Applied migration changed, missing or out of order')
  if (state.tracked && history.length === files.length) return
  if (state.legacy && backupDir) await archiveLab(db, backupDir)
  await db.transaction(async (tx) => {
    if (!state.auth)
      await tx.exec(`
      create role authenticated;
      create role anon;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$ select current_setting('lab.user_id', true)::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as
        $$ select jsonb_build_object('aal',current_setting('lab.aal',true)) $$;
      grant usage on schema auth to authenticated;
    `)
    if (!state.tracked) {
      await tx.exec(`
        create schema nexus_lab;
        create table nexus_lab.migrations(name text primary key, hash text not null,
          applied_at timestamptz not null default now());
      `)
      if (state.legacy)
        await tx.query('insert into nexus_lab.migrations(name,hash) values($1,$2)', [baseline, baselineHash])
    }
    for (const { name, sql, hash } of files.slice(history.length)) {
      await tx.exec(sql)
      await tx.query('insert into nexus_lab.migrations(name,hash) values($1,$2)', [name, hash])
    }
  })
}
export async function createLab(root: string, directory?: string) {
  const db = new PGlite(directory)
  try {
    await migrateLab(db, root, directory ? directory + '-backups' : undefined)
    const { rows } = await db.query('select 1 from public.profiles where id=$1', [owner])
    if (!rows.length) await provision(db, root, owner)
    return db
  } catch (error) {
    await db.close()
    throw error
  }
}

export async function provision(db: PGlite, root: string, id: string) {
  const sql = await readFile(join(root, 'supabase/provision.sql'), 'utf8')
  await db.transaction(async (tx) => {
    await tx.query('insert into auth.users values ($1) on conflict do nothing', [id])
    await tx.query("select set_config('nexus.owner_id',$1,true)", [id])
    await tx.exec(sql)
  })
}

export async function queryLab(db: PGlite, edit?: Operation, id = owner, aal = 'aal2') {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('lab.user_id',$1,true), set_config('lab.aal',$2,true)", [id, aal])
    await tx.exec('set local role authenticated')
    if (!edit) {
      const { rows } = await tx.query<{ snapshot: unknown }>(
        'select public.foundation_snapshot() as snapshot',
      )
      return rows[0].snapshot
    }
    if ('explore' in edit) {
      const body = JSON.stringify(exploreArgs(edit))
      const { rows } =
        edit.explore === 'write'
          ? await tx.query<{ result: unknown }>('select public.change_graph($1::jsonb) as result', [body])
          : await tx.query<{ result: unknown }>('select public.explore_page($1,$2::jsonb) as result', [
              edit.explore,
              body,
            ])
      return rows[0].result
    }
    if ('stream' in edit) {
      const { rows } = await tx.query<{ result: unknown }>(
        'select public.activity_page($1,$2::jsonb) as result',
        [edit.stream, JSON.stringify(activityFilters(edit))],
      )
      return rows[0].result
    }
    if ('scada' in edit) {
      const { rows } = await tx.query<{ result: unknown }>('select public.scada_page($1,$2) as result', [
        edit.scada.id,
        Number(edit.scada.hours),
      ])
      return rows[0].result
    }
    if ('commands' in edit) {
      const { rows } =
        edit.commands === 'read'
          ? await tx.query<{ result: unknown }>('select public.command_page($1) as result', [edit.id])
          : await tx.query<{ result: unknown }>('select public.enqueue_command($1,$2,$3::jsonb) as result', [
              edit.command.deviceId,
              edit.command.request_id,
              edit.command.type === 'display.apply' ? JSON.stringify(edit.command.screen) : null,
            ])
      return rows[0].result
    }
    if ('devices' in edit) {
      const { rows } =
        edit.devices === 'read'
          ? await tx.query<{ result: unknown }>('select public.device_page($1,$2) as result', [
              edit.query.id ?? null,
              edit.query.after ?? null,
            ])
          : await tx.query<{ result: unknown }>(
              edit.command.action === 'limits'
                ? 'select public.set_thresholds($1::jsonb) as result'
                : 'select public.change_device($1::jsonb) as result',
              [JSON.stringify(edit.command)],
            )
      return rows[0].result
    }
    if ('directory' in edit) {
      const { rows } =
        edit.directory === 'read'
          ? await tx.query<{ result: unknown }>('select public.directory_page($1,$2,$3) as result', [
              edit.kind,
              edit.query.id ?? null,
              edit.query.after ?? null,
            ])
          : await tx.query<{ result: unknown }>('select public.change_card($1::jsonb) as result', [
              JSON.stringify(edit.command),
            ])
      return rows[0].result
    }
    if ('inventory' in edit) {
      const { rows } =
        edit.inventory === 'read'
          ? await tx.query<{ result: unknown }>('select public.inventory_page($1,$2) as result', [
              edit.query.id ?? null,
              edit.query.after ?? null,
            ])
          : await tx.query<{ result: unknown }>('select public.change_inventory($1::jsonb) as result', [
              JSON.stringify(edit.command),
            ])
      return rows[0].result
    }
    if ('list' in edit) {
      const { rows } = await tx.query<{ result: unknown }>('select public.project_page($1,$2,$3) as result', [
        edit.id ?? null,
        edit.list === 'tasks',
        edit.offset,
      ])
      return rows[0].result
    }
    if ('action' in edit) {
      const { rows } = await tx.query<{ result: unknown }>(
        'select public.change_project($1::jsonb) as result',
        [JSON.stringify(edit)],
      )
      return rows[0].result
    }
    if ('state' in edit) {
      const { rows } = await tx.query<{ page: unknown }>(
        'select public.notification_page($1,$2,$3) as page',
        [edit.level, edit.state, edit.before ?? null],
      )
      return rows[0].page
    }
    if ('read' in edit) {
      const { rows } = await tx.query(
        'update public.notifications set read_at=case when $1 then now() else null end where id=$2 returning id',
        [edit.read, edit.id],
      )
      return rows[0] ?? null
    }
    if ('channels' in edit) {
      const { rows } = await tx.query(
        `update public.settings set channels=$1::jsonb where revision=$2
        returning display_name,timezone,clock_seconds,show_catalog,revision`,
        [JSON.stringify(edit.channels), edit.revision],
      )
      return rows[0] ?? null
    }
    if ('layout' in edit) {
      const { rows } = await tx.query(
        `update public.settings set layout=$1::jsonb where revision=$2
        returning display_name,timezone,clock_seconds,show_catalog,revision`,
        [JSON.stringify(edit.layout), edit.revision],
      )
      return rows[0] ?? null
    }
    const { display_name, timezone, clock_seconds, show_catalog, revision } = edit
    const { rows } = await tx.query(
      `
      update public.settings set display_name=$1, timezone=$2, clock_seconds=$3, show_catalog=$4
      where revision=$5 returning display_name,timezone,clock_seconds,show_catalog,revision
    `,
      [display_name, timezone, clock_seconds, show_catalog, revision],
    )
    return rows[0] ?? null
  })
}

const local = globalThis as typeof globalThis & { nexusDb?: Promise<PGlite> }
export async function laboratory(edit?: Operation) {
  if (process.env.NODE_ENV !== 'development' || !process.env.NEXUS_LAB_ROOT) throw Error('Lab disabled')
  const root = process.env.NEXUS_LAB_ROOT
  const test = process.env.NEXUS_E2E === '1'
  const inMemory = test && process.env.NEXUS_E2E_MEMORY === '1'
  local.nexusDb ??= createLab(root, inMemory ? undefined : join(root, '.local', test ? 'e2e' : 'lab'))
  return queryLab(await local.nexusDb, edit)
}
