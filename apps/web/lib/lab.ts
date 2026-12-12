// Development only. Never install this Auth fixture in Supabase.
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Preferences } from '@nexus/core'

export const owner = '00000000-0000-4000-8000-000000000001'
export async function createLab(root: string, directory?: string) {
  const db = new PGlite(directory)
  const { rows } = await db.query("select to_regclass('public.profiles') as present")
  if (!(rows[0] as { present: string | null }).present) {
    await db.exec(`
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
    const dir = join(root, 'supabase/migrations')
    for (const file of (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(join(dir, file), 'utf8'))
    }
    await provision(db, root, owner)
  }
  return db
}

export async function provision(db: PGlite, root: string, id: string) {
  const sql = await readFile(join(root, 'supabase/provision.sql'), 'utf8')
  await db.transaction(async (tx) => {
    await tx.query('insert into auth.users values ($1) on conflict do nothing', [id])
    await tx.query("select set_config('nexus.owner_id',$1,true)", [id])
    await tx.exec(sql)
  })
}

export async function queryLab(db: PGlite, edit?: Preferences, id = owner, aal = 'aal2') {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('lab.user_id',$1,true), set_config('lab.aal',$2,true)", [id, aal])
    await tx.exec('set local role authenticated')
    if (!edit) {
      const { rows } = await tx.query<{ snapshot: unknown }>(
        'select public.foundation_snapshot() as snapshot',
      )
      return rows[0].snapshot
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
export async function laboratory(edit?: Preferences) {
  if (process.env.NODE_ENV !== 'development' || !process.env.NEXUS_LAB_ROOT) throw Error('Lab disabled')
  const root = process.env.NEXUS_LAB_ROOT
  local.nexusDb ??= createLab(root, join(root, '.local', process.env.NEXUS_E2E === '1' ? 'e2e' : 'lab'))
  return queryLab(await local.nexusDb, edit)
}
