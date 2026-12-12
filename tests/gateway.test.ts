import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type AddressInfo } from 'node:net'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { Aedes } from 'aedes'
import { connect, connectAsync, type MqttClient } from 'mqtt'
import {
  applyDisplay,
  displayConfig,
  displayMessage,
  parseIncoming,
  topic,
  ping,
  type Channel,
  type Ping,
} from '@nexus/mqtt-contracts'
import { interactionSchema } from '@nexus/core/interactions'
import { commandSchema, deviceSchema, deviceReceipt, type Capability } from '@nexus/core/devices'
import { runGateway, sessionOptions, type Query } from '../apps/iot-gateway/gateway.ts'
import { createLab, provision, owner, queryLab } from '../apps/web/lib/lab.ts'

const uuid = () => crypto.randomUUID()
const other = uuid()
let db: Awaited<ReturnType<typeof createLab>>
before(async () => {
  db = await createLab(process.cwd())
  await provision(db, process.cwd(), other)
  await db.exec(`
  create role test_link login;
  grant usage on schema nexus_link to test_link;
  grant execute on function nexus_link.poll(boolean),nexus_link.claim(),nexus_link.published(uuid),
    nexus_link.receive(text,jsonb) to test_link;
 `)
  // PGlite has a single connection. Bind its session login and switch the effective role per transaction.
  await db.query(
    'insert into nexus_link.bindings select session_user,id from public.workspaces where owner_id=$1',
    [owner],
  )
})
after(async () => {
  await db?.close()
})
const gateway: Query = async (sql, args = []) =>
  db.transaction(async (tx) => {
    await tx.exec('set local role test_link')
    return tx.query<Record<string, unknown>>(sql, args)
  })
const call = async (fn: string, args: unknown[] = []) =>
  (await gateway('select nexus_link.' + fn + ' result', args)).rows[0].result
const receive = (channel: Channel, value: unknown) =>
  call('receive($1,$2::jsonb)', [channel, JSON.stringify(value)])
const registry = async (id: string) =>
  deviceSchema.array().parse(await queryLab(db, { devices: 'read', query: { id } }))[0]
const policy = (id: string, revision: number, allowed: Capability[], actor = owner) =>
  queryLab(
    db,
    {
      devices: 'write',
      command: {
        action: 'policy',
        id,
        revision,
        request_id: uuid(),
        allowed,
        capabilities: allowed,
        confirm: true,
      },
    },
    actor,
  )
const create = async (allowed: Capability[], actor = owner) => {
  const { id } = deviceReceipt.parse(
    await queryLab(
      db,
      {
        devices: 'write',
        command: {
          action: 'create',
          request_id: uuid(),
          project_id: null,
          fields: { name: 'Тестовый узел', url: null, controller: '', firmware: '' },
        },
      },
      actor,
    ),
  )
  deviceReceipt.parse(await policy(id, 1, allowed, actor))
  return id
}
const queue = (id: string, request_id = uuid(), actor = owner, aal = 'aal2') =>
  queryLab(db, { commands: 'ping', command: { deviceId: id, request_id, type: 'device.ping' } }, actor, aal)
const read = async (id: string) => commandSchema.parse(await queryLab(db, { commands: 'read', id }))
const iso = (delta = 0) => new Date(Date.now() + delta).toISOString()
const base = (deviceId: string) => ({ schemaVersion: 1, deviceId, messageId: uuid(), timestamp: iso() })
const status = (id: string, sessionId = uuid()) => ({
  ...base(id),
  sessionId,
  online: true,
  heartbeatSeconds: 5,
})
const sample = (id: string, sessionId: string) => ({
  ...base(id),
  sessionId,
  online: true,
  rssi: -42,
  uptimeSeconds: 10,
  freeHeap: 2000,
  displayMode: 'clock',
  firmwareVersion: '1.0',
})
const bytes = (v: unknown) => Buffer.from(JSON.stringify(v))

test('MQTT rejects mismatched subjects, wrong direction, invalid UTF-8, retained Online and untyped fields', () => {
  const id = uuid(),
    path = topic(id, 'status'),
    body = status(id)
  assert.equal(parseIncoming(path, bytes(body))?.channel, 'status')
  for (const value of [
    { ...body, deviceId: uuid() },
    { ...body, heartbeatSeconds: 0 },
    { ...body, schemaVersion: 2 },
    { ...body, online: 1 },
    { ...body, extra: 1 },
    { ...body, timestamp: 'yesterday' },
  ])
    assert.equal(parseIncoming(path, bytes(value)), null)
  for (const input of [Buffer.alloc(4097), Buffer.from([255]), Buffer.from('{')])
    assert.equal(parseIncoming(path, input), null)
  for (const invalid of [path + '/more', topic(id, 'command'), path.replace(id, '+')])
    assert.equal(parseIncoming(invalid, bytes(body)), null)
  assert.equal(parseIncoming(path, bytes(body), true), null)
  assert.ok(parseIncoming(path, bytes({ ...body, online: false }), true))
  assert.equal(
    parseIncoming(topic(id, 'telemetry'), bytes({ ...sample(id, body.sessionId), rssi: 25 })),
    null,
  )
})

test('Display preview validates the configuration and bounded message separately from dispatch', () => {
  const fields = { schemaVersion: 1, deviceId: uuid(), timestamp: iso() }
  const config = {
    ...fields,
    revision: 1,
    display: {
      enabled: true,
      mode: 'clock',
      brightness: 100,
      refreshIntervalMs: 1000,
      rotation: 0,
      animationEnabled: true,
    },
    clock: { timezone: 'Asia/Bishkek', format: '24h', showDate: true },
  }
  assert.ok(displayConfig.safeParse(config).success)
  assert.ok(!displayConfig.safeParse({ ...config, display: { ...config.display, brightness: 101 } }).success)
  const message = {
    ...fields,
    commandId: uuid(),
    expiresAt: iso(10000),
    type: 'display.setMessage',
    payload: { title: 'NEXUS', message: 'Тест', durationMs: 5000 },
  }
  assert.ok(displayMessage.safeParse(message).success)
  assert.ok(!displayMessage.safeParse({ ...message, expiresAt: fields.timestamp }).success)
  assert.ok(!ping.safeParse(message).success)
})

test('Scoped worker and MFA boundaries, session freshness, LWT, telemetry and event deduplication', async () => {
  const id = await create(['status', 'telemetry', 'events'])
  const foreign = await create(['status'], other)
  await assert.rejects(gateway('select * from public.devices'), /permission denied/)
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role authenticated;select nexus_link.claim()')
    }),
    /permission denied/,
  )
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.exec('set local role anon;select public.command_page(null)')
    }),
    /permission denied/,
  )
  await call('poll(true)')
  assert.equal(await receive('status', status(foreign)), 'denied')
  const fresh = status(id)
  assert.equal(await receive('status', { ...fresh, timestamp: iso(-17000) }), 'stale')
  assert.equal(await receive('status', { ...fresh, timestamp: iso(60000) }), 'stale')
  assert.equal(await receive('status', fresh), 'stored')
  assert.equal(await receive('status', fresh), 'stale')
  assert.equal((await registry(id)).connection, 'online')
  const reading = sample(id, fresh.sessionId)
  assert.equal(await receive('telemetry', reading), 'stored')
  assert.equal(await receive('telemetry', reading), 'duplicate')
  assert.equal(
    await receive('telemetry', { ...reading, messageId: uuid(), timestamp: iso(-1000), rssi: -73 }),
    'stored',
  )
  assert.equal((await registry(id)).rssi, -42)
  assert.equal((await db.query('select * from public.telemetry where device_id=$1', [id])).rows.length, 2)
  const event = { ...base(id), code: 'clock.synced' }
  assert.equal(await receive('events', event), 'stored')
  assert.equal(await receive('events', event), 'duplicate')
  assert.equal((await registry(id)).activity.filter((e) => e.type === 'device.clock.synced').length, 1)
  await db.query("update public.devices set last_seen_at=now()-interval '16 seconds' where id=$1", [id])
  assert.equal((await registry(id)).connection, 'stale')
  assert.equal(await receive('telemetry', sample(id, fresh.sessionId)), 'stale')
  const next = status(id)
  assert.equal(await receive('status', next), 'stored')
  assert.equal((await registry(id)).rssi, null)
  assert.equal(await receive('status', { ...fresh, messageId: uuid(), online: false }), 'stale')
  assert.equal(
    await receive('status', { ...next, messageId: uuid(), timestamp: iso(-600000), online: false }),
    'stored',
  )
  assert.equal(await receive('status', status(id, next.sessionId)), 'stale')
  assert.equal((await registry(id)).connection, 'offline')
  await policy(id, 2, [])
  assert.equal(await receive('status', status(id)), 'denied')
  assert.equal((await registry(id)).connection, 'unknown')
})

test('Durable ping queue, bounded retries, ACK ownership, timeout and cancellation on revocation', async () => {
  const id = await create(['command', 'ack']),
    second = await create(['ack', 'command']),
    key = uuid()
  assert.deepEqual(await queue(id, key, owner, 'aal1'), { error: 'DENIED' })
  assert.deepEqual(await queue(id, key, other), { error: 'MISSING' })
  const cmd = commandSchema.parse(await queue(id, key))
  assert.deepEqual(await queue(id, key), cmd)
  assert.deepEqual(await queue(second, key), { error: 'KEY_REUSED' })
  assert.deepEqual(await queryLab(db, { commands: 'read', id: cmd.commandId }, other), { error: 'MISSING' })
  assert.deepEqual(await queue(id), { error: 'LIMIT' })
  const job = ping.parse(await call('claim()'))
  assert.equal(job.commandId, cmd.commandId)
  assert.equal(await call('claim()'), null)
  await call('published($1)', [job.commandId])
  assert.equal((await read(job.commandId)).status, 'published')
  for (let i = 0; i < 2; i++) {
    await db.query('update public.device_commands set retry_at=now() where id=$1', [job.commandId])
    assert.deepEqual(await call('claim()'), job)
  }
  await db.query('update public.device_commands set retry_at=now() where id=$1', [job.commandId])
  assert.equal(await call('claim()'), null)
  const ack = { ...base(id), commandId: job.commandId, status: 'completed' }
  assert.equal(await receive('ack', { ...ack, deviceId: second }), 'denied')
  assert.equal(await receive('ack', { ...ack, messageId: uuid(), status: 'accepted' }), 'stored')
  assert.equal(await receive('ack', ack), 'stored')
  assert.equal(await receive('ack', ack), 'duplicate')
  await call('published($1)', [job.commandId])
  assert.equal((await read(job.commandId)).status, 'completed')
  const chain = interactionSchema.array().parse(
    await queryLab(db, {
      stream: 'interactions',
      query: { correlationId: job.commandId, source: 'gateway' },
    }),
  )
  assert.deepEqual(
    chain.map((e) => e.status),
    ['pending', 'pending', 'pending', 'success'],
  )
  assert.ok(chain.every((e) => e.origin.id === id))
  const late = commandSchema.parse(await queue(second))
  await call('claim()')
  await db.query("update public.device_commands set expires_at=now()-interval '1 second' where id=$1", [
    late.commandId,
  ])
  assert.equal((await read(late.commandId)).status, 'timed_out')
  await call('poll(true)')
  assert.equal(
    await receive('ack', { ...base(second), commandId: late.commandId, status: 'completed' }),
    'ignored',
  )
  assert.equal((await read(late.commandId)).status, 'timed_out')
  const third = await create(['command', 'ack'])
  const cancelled = commandSchema.parse(await queue(third))
  await policy(third, 2, ['ack'])
  assert.equal((await read(cancelled.commandId)).status, 'cancelled')
  assert.equal(await call('claim()'), null)
  assert.deepEqual(await queue(third), { error: 'DENIED' })
  const fourth = await create(['command', 'ack'])
  const expired = commandSchema.parse(await queue(fourth))
  await db.query("update public.device_commands set expires_at=now()-interval '1 second' where id=$1", [
    expired.commandId,
  ])
  assert.equal(await call('claim()'), null)
  assert.equal((await read(expired.commandId)).status, 'expired')
  await policy(fourth, 2, [])
  assert.equal((await read(expired.commandId)).status, 'expired')
  await call('poll(false)')
})

async function until(check: () => Promise<boolean>, why: string) {
  const deadline = Date.now() + 9000
  while (Date.now() < deadline) {
    if (await check()) return
    await wait(70)
  }
  assert.fail(why)
}
test('SCADA filters and limits isolate workspaces, preserve alarm edges and suppress repeated samples', async () => {
  const id = await create(['status', 'telemetry'])
  const live = status(id)
  assert.equal(await receive('status', live), 'stored')
  const change = {
    devices: 'write',
    command: { id, action: 'limits', request_id: uuid(), revision: 2, rssi_min: -80, heap_min: 1000 },
  } as const
  assert.deepEqual(await queryLab(db, change, owner, 'aal1'), { error: 'DENIED' })
  assert.equal(deviceReceipt.parse(await queryLab(db, change)).revision, 3)
  assert.equal(deviceReceipt.parse(await queryLab(db, change)).replayed, true)
  const send = (n: number, rssi: number) =>
    receive('telemetry', { ...sample(id, live.sessionId), timestamp: iso(n), rssi })
  assert.equal(await send(-80000, -45), 'stored')
  assert.equal(await send(-74000, -90), 'stored')
  assert.equal(await send(-72000, -94), 'sampled')
  assert.equal(await send(-40000, -94), 'stored')
  assert.equal((await registry(id)).alarm, true)
  assert.equal(await send(-35000, -51), 'stored')
  assert.equal((await registry(id)).alarm, false)
  const q = { scada: { id, hours: '1' } } as const
  const { scadaSchema } = await import('@nexus/core/devices')
  const page = scadaSchema.parse(await queryLab(db, q))
  assert.deepEqual([page.count, page.lo, page.avg, page.hi], [4, -94, -70, -45])
  assert.equal(
    page.points.reduce((a, p) => a + p.n, 0),
    4,
  )
  assert.deepEqual(await queryLab(db, q, other), { error: 'MISSING' })
  assert.equal(await queryLab(db, q, owner, 'aal1'), null)
  const { rows } = await db.query(
    "select n.id from public.notifications n join public.events e on e.id=n.event_id where e.subject_entity=$1 and n.level='critical'",
    [id],
  )
  assert.equal(rows.length, 1)
  const project = (
    await db.query<{ id: string }>(
      'select p.id from public.projects p join public.workspaces w on p.workspace_id=w.id where w.owner_id=$1 limit 1',
      [owner],
    )
  ).rows[0].id
  await queryLab(db, {
    devices: 'write',
    command: { action: 'link', id, revision: 3, project_id: project, request_id: uuid() },
  })
  const events = interactionSchema
    .array()
    .parse(await queryLab(db, { stream: 'interactions', query: { entityId: project, source: 'gateway' } }))
  assert.equal(events.filter((e) => e.action === 'device.threshold.critical' && e.origin.id === id).length, 1)
  const timeline = await queryLab(db, { explore: 'timeline', query: { projectId: project } })
  assert.ok(Array.isArray(timeline) && timeline.some((e) => e.action === 'device.threshold.normal'))
})

test('Local MQTT broker reconnect, fresh heartbeat, delivery retry, real LWT and ACK', async () => {
  const id = await create(['status', 'telemetry', 'command', 'ack', 'display'])
  const broker = await Aedes.createBroker()
  const server = createServer(broker.handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = 'mqtt://127.0.0.1:' + (server.address() as AddressInfo).port
  const online = status(id)
  const path = topic(id, 'status')
  const abort = new AbortController()
  let link: MqttClient | undefined, node: MqttClient | undefined, loop: Promise<void> | undefined
  let connects = 0
  const jobs: Ping[] = []
  try {
    node = await connectAsync(address, {
      ...sessionOptions,
      will: {
        topic: path,
        payload: bytes({ ...online, messageId: uuid(), online: false }),
        qos: 1,
        retain: true,
      },
    })
    await node.subscribeAsync(topic(id, 'command'), { qos: 1 })
    await node.subscribeAsync(topic(id, 'display'), { qos: 1 })
    let screenJob: ReturnType<typeof applyDisplay.parse> | undefined
    node.on('message', (_topic, payload) => {
      if (_topic === topic(id, 'display')) {
        screenJob = applyDisplay.parse(JSON.parse(payload.toString()))
        return
      }
      jobs.push(ping.parse(JSON.parse(payload.toString())))
    })
    await node.publishAsync(path, bytes(online), { qos: 1, retain: true })
    loop = runGateway(
      gateway,
      () => {
        connects++
        link = connect(address, sessionOptions)
        return link
      },
      abort.signal,
      75,
    )
    await until(async () => (await registry(id)).gateway_online, 'subscriptions not ready')
    assert.equal((await registry(id)).connection, 'unknown')
    await node.publishAsync(path, bytes(status(id, online.sessionId)), { qos: 1, retain: true })
    await until(async () => (await registry(id)).connection === 'online', 'live status missing')
    await node.publishAsync(topic(id, 'telemetry'), bytes(sample(id, online.sessionId)), { qos: 0 })
    await until(async () => (await registry(id)).rssi === -42, 'reading missing')
    const cmd = commandSchema.parse(await queue(id))
    await until(
      async () => jobs.length === 1 && (await read(cmd.commandId)).status === 'published',
      'command missing',
    )
    link?.stream.destroy()
    await until(async () => connects > 1 && (await registry(id)).gateway_online, 'gateway did not reconnect')
    await until(async () => jobs.length >= 2, 'unacknowledged diagnostic did not retry')
    assert.deepEqual(jobs[0], jobs[1])
    await node.publishAsync(
      topic(id, 'ack'),
      bytes({ ...base(id), commandId: cmd.commandId, status: 'completed' }),
      { qos: 1 },
    )
    await until(async () => (await read(cmd.commandId)).status === 'completed', 'ACK missing')
    await db.query("update public.device_commands set created_at=now()-interval '6 seconds' where id=$1", [
      cmd.commandId,
    ])
    const screen = {
      mode: 'message',
      text: 'Тест',
      timezone: 'Asia/Bishkek',
      brightness: 70,
      interval: 5,
      animation: false,
    } as const
    const command = { type: 'display.apply', deviceId: id, request_id: uuid(), screen } as const
    const sendScreen = { commands: 'ping', command } as const
    assert.deepEqual(await queryLab(db, sendScreen, owner, 'aal1'), { error: 'DENIED' })
    const next = commandSchema.parse(await queryLab(db, sendScreen))
    assert.deepEqual(
      await queryLab(db, {
        commands: 'ping',
        command: { ...command, screen: { ...screen, text: 'Другое' } },
      }),
      { error: 'KEY_REUSED' },
    )
    await until(async () => !!screenJob, 'screen command missing')
    assert.deepEqual(screenJob?.payload, { ...screen, revision: 1 })
    const ack = { ...base(id), commandId: next.commandId, status: 'completed' }
    assert.equal(await receive('ack', { ...ack, revision: 2 }), 'denied')
    await node.publishAsync(topic(id, 'ack'), bytes({ ...ack, revision: 1 }), { qos: 1 })
    await until(async () => (await read(next.commandId)).status === 'completed', 'display ACK missing')
    assert.equal((await registry(id)).screens[0].screen.text, 'Тест')
    node.stream.destroy()
    await until(async () => (await registry(id)).connection === 'offline', 'last will missing')
    assert.equal((await registry(id)).activity.filter((e) => e.type === 'device.disconnected').length, 1)
  } finally {
    abort.abort()
    await loop
    node?.end(true)
    await new Promise<void>((resolve) => broker.close(resolve))
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  assert.equal((await registry(id)).gateway_online, false)
})
