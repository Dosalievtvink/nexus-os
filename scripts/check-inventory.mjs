// Optional Windows integration test. Only the fresh cluster created here can be used.
import { randomBytes, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { mkdtempDisposable, realpath, writeFile, unlink } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { migrateLab, owner, provision, queryLab } from '../apps/web/lib/lab.ts'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('This optional PostgreSQL fixture requires Windows x64.')
const root = process.cwd()
const base = join(root, '.local', 'pg-check')
if (!existsSync(join(base, 'node_modules', 'pg')))
  throw Error('Prepare .local/pg-check as documented in README.md.')
const { Client } = createRequire(join(base, 'package.json'))('pg')
const bin = join(base, 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin')
const host = '127.0.0.1'
const user = 'nexus_lab'
const password = randomBytes(32).toString('hex')
const probe = createServer()
await new Promise((ok, fail) => probe.on('error', fail).listen(0, host, ok))
const { port } = probe.address()
await new Promise((ok) => probe.close(ok))
const temp = await mkdtempDisposable(join(base, 'race-'))
assert.equal(dirname(await realpath(temp.path)), await realpath(base))
const database = join(temp.path, 'db')
const clients = []
const run = (tool, ...args) => {
  const proc = spawnSync(join(bin, tool + '.exe'), args, {
    windowsHide: true,
    cwd: base,
    stdio: tool === 'pg_ctl' ? 'ignore' : 'pipe',
    encoding: 'utf8',
    timeout: 35000,
  })
  if (proc.error) throw proc.error
  if (proc.status !== 0) throw Error(tool + ' failed (exit ' + proc.status + '). ' + (proc.stderr ?? ''))
}
async function connect() {
  const client = new Client({
    host,
    port,
    user,
    password,
    database: 'postgres',
    ssl: false,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  })
  await client.connect()
  clients.push(client)
  return client
}
// Reuse the same test Auth fixture and migration/provision code as PGlite.
function adapter(client) {
  const sql = client.query.bind(client)
  return {
    exec: sql,
    query: sql,
    async transaction(callback) {
      await sql('BEGIN')
      try {
        const result = await callback({ query: sql, exec: sql })
        await sql('COMMIT')
        return result
      } catch (error) {
        await sql('ROLLBACK')
        throw error
      }
    },
  }
}
// The second transaction stays open for repeat and conflict checks.
async function race(admin, a, b, firstWrite, secondWrite) {
  for (const client of [a, b]) {
    await client.query('BEGIN')
    await client.query("select set_config('lab.user_id',$1,true),set_config('lab.aal','aal2',true)", [owner])
    await client.query('set local role authenticated')
  }
  const firstResult = await firstWrite(a)
  const pending = secondWrite(b)
  // Wait for an actual lock dependency before committing the first transaction.
  let blocked = false
  try {
    for (let i = 0; i < 100; i++) {
      const { rows } = await admin.query('select $1::integer = any(pg_blocking_pids($2)) waiting', [
        a.processID,
        b.processID,
      ])
      if (rows[0].waiting) {
        blocked = true
        break
      }
      await delay(20)
    }
  } finally {
    await a.query('COMMIT')
  }
  const secondResult = await pending
  assert.equal(blocked, true)
  return [firstResult, secondResult]
}
async function checkCardRace(admin, a, b, db, project_id) {
  const fields = {
    title: 'Test contact',
    category: '',
    url: null,
    notes: '',
    phone: '',
    email: '',
    organization: '',
    position: '',
  }
  const { id, revision } = await queryLab(db, {
    directory: 'write',
    command: {
      kind: 'contact',
      action: 'create',
      request_id: randomUUID(),
      project_id,
      fields,
    },
  })
  assert.ok(id)
  const project = async () => (await queryLab(db, { list: 'projects', id: project_id, offset: 0 }))[0]
  const hide = {
    action: 'resource.hide',
    id,
    project_id,
    revision: (await project()).revision,
    request_id: randomUUID(),
  }
  const update = {
    kind: 'contact',
    action: 'update',
    id,
    revision,
    fields: { ...fields, title: 'Pending edit' },
    request_id: randomUUID(),
  }
  const [hidden, stale] = await race(
    admin,
    a,
    b,
    async (client) =>
      (await client.query('select public.change_project($1::jsonb) result', [hide])).rows[0].result,
    async (client) =>
      (await client.query('select public.change_card($1::jsonb) result', [update])).rows[0].result,
  )
  assert.equal(hidden.revision, hide.revision + 1)
  assert.deepEqual(stale, { error: 'CARD_CONFLICT' })
  await b.query('COMMIT')
  const read = async () => (await queryLab(db, { directory: 'read', kind: 'contact', query: { id } }))[0]
  const kept = await read()
  assert.equal(kept.title, fields.title)
  assert.equal(kept.projects[0].hidden, true)
  assert.equal(kept.revision, revision + 1)
  const saved = await queryLab(db, {
    directory: 'write',
    command: { ...update, revision: kept.revision, request_id: randomUUID() },
  })
  assert.equal(saved.revision, kept.revision + 1)
  const [resource] = (await project()).resources
  assert.equal(resource.hidden, true)
  assert.equal(resource.title, update.fields.title)
  assert.equal((await read()).activity.filter((e) => e.type === 'contact.updated').length, 1)
  console.log(
    'PostgreSQL · project hide won, stale shared card edit blocked, fresh edit preserved hidden link.',
  )
}
// A dedicated login on this throwaway cluster only.
async function checkGateway(admin, db, version) {
  const gatewayPassword = randomBytes(32).toString('hex')
  await admin.query("create role local_gateway login password '" + gatewayPassword + "'")
  await admin.query(`grant usage on schema nexus_link to local_gateway;
    grant execute on function nexus_link.poll(boolean), nexus_link.claim(), nexus_link.published(uuid),
      nexus_link.receive(text,jsonb) to local_gateway;`)
  const worker = new Client({
    host,
    port,
    user: 'local_gateway',
    password: gatewayPassword,
    database: 'postgres',
    ssl: false,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  })
  await worker.connect()
  clients.push(worker)
  await assert.rejects(worker.query('select nexus_link.poll(true)'), { code: '42501' })
  await admin.query(
    "insert into nexus_link.bindings select 'local_gateway', id from public.workspaces where owner_id=$1",
    [owner],
  )
  await assert.rejects(worker.query('select * from public.devices'), { code: '42501' })
  const { id } = await queryLab(db, {
    devices: 'write',
    command: {
      action: 'create',
      request_id: randomUUID(),
      project_id: null,
      fields: { name: 'Test node', url: null, controller: '', firmware: '' },
    },
  })
  const allowed = ['status', 'ack', 'command']
  await queryLab(db, {
    devices: 'write',
    command: {
      action: 'policy',
      request_id: randomUUID(),
      id,
      revision: 1,
      confirm: true,
      capabilities: allowed,
      allowed,
    },
  })
  const routes = (await worker.query('select nexus_link.poll(true) routes')).rows[0].routes
  assert.deepEqual(
    routes.map((r) => r.channel),
    ['ack', 'status'],
  )
  const command = await queryLab(db, {
    commands: 'ping',
    command: { deviceId: id, request_id: randomUUID(), type: 'device.ping' },
  })
  const job = (await worker.query('select nexus_link.claim() job')).rows[0].job
  assert.equal(job.commandId, command.commandId)
  await worker.query('select nexus_link.published($1)', [job.commandId])
  await worker.query("select nexus_link.receive('ack',$1::jsonb)", [
    {
      schemaVersion: 1,
      deviceId: id,
      commandId: job.commandId,
      messageId: randomUUID(),
      timestamp: new Date().toISOString(),
      status: 'completed',
    },
  ])
  assert.equal((await queryLab(db, { commands: 'read', id: job.commandId })).status, 'completed')
  await admin.query('delete from nexus_link.bindings where principal=$1', ['local_gateway'])
  await assert.rejects(worker.query('select nexus_link.poll(true)'), { code: '42501' })
  console.log(
    'PostgreSQL ' + version + ' · separate Gateway login, RPC-only access, delivery, ACK and revocation OK.',
  )
}
async function check() {
  const admin = await connect()
  const info = (
    await admin.query(
      "select current_setting('data_directory') as dir, current_setting('server_version') as version",
    )
  ).rows[0]
  assert.equal(await realpath(resolve(info.dir)), await realpath(database))
  const db = adapter(admin)
  await migrateLab(db, root)
  await provision(db, root, owner)
  if (process.argv.includes('--gateway')) return checkGateway(admin, db, info.version)
  const data = await queryLab(db)
  const component_id = data.components[0].id
  const added = await queryLab(db, {
    inventory: 'write',
    command: {
      action: 'batch.create',
      request_id: randomUUID(),
      component_id,
      revision: 1,
      fields: {
        label: 'Race test',
        condition: 'good',
        quantity: 5,
        location: '',
        unit_cost: null,
        purchased_on: null,
      },
    },
  })
  assert.ok(added.batch_id)
  const a = await connect(),
    b = await connect()
  assert.notEqual(a.processID, b.processID)
  const write = (client, cmd) =>
    client
      .query('select public.change_inventory($1::jsonb) result', [JSON.stringify(cmd)])
      .then((r) => r.rows[0].result)
  const issue = (project) => ({
    action: 'stock.allocate',
    request_id: randomUUID(),
    component_id,
    batch_id: added.batch_id,
    revision: added.revision,
    state: 'issued',
    quantity: 4,
    project_id: project.id,
  })
  const first = issue(data.projects[0]),
    second = issue(data.projects[1])
  const [firstResult, secondResult] = await race(
    admin,
    a,
    b,
    (client) => write(client, first),
    (client) => write(client, second),
  )
  assert.equal(firstResult.revision, 3)
  assert.deepEqual(secondResult, { error: 'STOCK_CONFLICT' })
  assert.deepEqual(await write(b, { ...second, request_id: randomUUID(), revision: 3 }), {
    error: 'STOCK_SHORT',
  })
  assert.deepEqual(await write(b, first), { ...firstResult, replayed: true })
  await b.query('COMMIT')
  const [row] = await queryLab(db, { inventory: 'read', query: { id: component_id } })
  assert.deepEqual([row.quantity, row.available, row.issued, row.allocations.length], [5, 1, 4, 1])
  assert.equal(row.history.filter((e) => e.type === 'stock.issued').length, 1)
  console.log(
    'PostgreSQL ' +
      info.version +
      ' · two sessions, observed blocking, conflict, insufficient stock, replay OK. Issued 4/5 once.',
  )
  await checkCardRace(admin, a, b, db, data.projects[2].id)
}
try {
  const pw = join(temp.path, 'init.pw')
  await writeFile(pw, password + '\n', { flag: 'wx', mode: 0o600 })
  try {
    run(
      'initdb',
      '-D',
      database,
      '-U',
      user,
      '-A',
      'scram-sha-256',
      '--pwfile=' + pw,
      '--no-locale',
      '-E',
      'UTF8',
    )
  } finally {
    await unlink(pw)
  }
  run(
    'pg_ctl',
    '-D',
    database,
    '-l',
    join(temp.path, 'postgres.log'),
    '-w',
    '-t',
    '20',
    '-o',
    '-h ' + host + ' -p ' + port,
    'start',
  )
  await check()
} finally {
  await Promise.allSettled(clients.map((client) => client.end()))
  if (existsSync(join(database, 'postmaster.pid')))
    run('pg_ctl', '-D', database, '-m', 'fast', '-w', '-t', '20', 'stop')
  await temp.remove()
}
