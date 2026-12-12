import { setTimeout as wait } from 'node:timers/promises'
import type { MqttClient } from 'mqtt'
import { z } from 'zod'
import { parseIncoming, topic, outbound } from '@nexus/mqtt-contracts'

export type Query = (sql: string, args?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
export const sessionOptions = {
  clean: true,
  reconnectPeriod: 0,
  connectTimeout: 10000,
  keepalive: 20,
  resubscribe: false,
  queueQoSZero: false,
}
const routes = z.array(
  z.strictObject({ deviceId: z.uuid(), channel: z.enum(['status', 'events', 'ack', 'telemetry']) }),
)

async function deadline<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let stop: () => void
  let timer: NodeJS.Timeout
  const timeout = new Promise<never>((_, reject) => {
    stop = () => reject(Error('disconnected'))
    timer = setTimeout(stop, 8000)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([p, timeout])
  } finally {
    clearTimeout(timer!)
    signal.removeEventListener('abort', stop!)
  }
}

async function session(client: MqttClient, query: Query, shutdown: AbortSignal, interval: number) {
  const closed = new AbortController()
  const signal = AbortSignal.any([closed.signal, shutdown])
  const subscriptions = new Set<string>()
  client.on('error', () => closed.abort())
  client.once('close', () => closed.abort())
  client.handleMessage = (packet, done) => {
    const envelope = subscriptions.has(packet.topic)
      ? parseIncoming(
          packet.topic,
          typeof packet.payload === 'string' ? Buffer.from(packet.payload) : packet.payload,
          packet.retain,
        )
      : null
    if (!envelope || signal.aborted) {
      done()
      return
    }
    // Serialize incoming work and finish QoS 1 processing only after the transaction.
    query('select nexus_link.receive($1,$2::jsonb)', [envelope.channel, JSON.stringify(envelope.body)]).then(
      () => done(),
      () => {
        closed.abort()
        done(Error('storage unavailable'))
      },
    )
  }
  try {
    if (!client.connected)
      await deadline(new Promise<void>((resolve) => client.once('connect', () => resolve())), signal)
    let ready = false
    while (!signal.aborted) {
      const { rows } = await query('select nexus_link.poll($1) routes', [ready])
      const desired = new Set(routes.parse(rows[0].routes).map((r) => topic(r.deviceId, r.channel)))
      for (const path of subscriptions) {
        if (desired.has(path)) continue
        subscriptions.delete(path)
        await deadline(client.unsubscribeAsync(path), signal)
      }
      for (const path of desired) {
        if (subscriptions.has(path)) continue
        subscriptions.add(path)
        const qos = path.endsWith('/telemetry') ? 0 : 1
        const [grant] = await deadline(client.subscribeAsync(path, { qos }), signal)
        if (grant?.qos !== qos) throw Error('subscription denied')
      }
      if (!ready) {
        ready = true
        continue
      }
      signal.throwIfAborted()
      const job = (await query('select nexus_link.claim() job')).rows[0].job
      if (job) {
        const cmd = outbound.parse(job)
        if (
          client.connected &&
          !signal.aborted &&
          subscriptions.has(topic(cmd.deviceId, 'ack')) &&
          Date.parse(cmd.expiresAt) > Date.now()
        ) {
          await deadline(
            client.publishAsync(
              topic(cmd.deviceId, cmd.type === 'device.ping' ? 'command' : 'display'),
              JSON.stringify(cmd),
              {
                qos: 1,
                retain: false,
              },
            ),
            signal,
          )
          await query('select nexus_link.published($1)', [cmd.commandId])
        }
      }
      await wait(interval, undefined, { signal })
    }
  } finally {
    closed.abort()
    client.end(true)
    await query('select nexus_link.poll(false)').catch(() => {})
  }
}

export async function runGateway(
  query: Query,
  open: () => MqttClient,
  shutdown: AbortSignal,
  interval = 1000,
) {
  let backoff = interval
  while (!shutdown.aborted) {
    const start = Date.now()
    try {
      await session(open(), query, shutdown, interval)
    } catch {
      if (!shutdown.aborted) console.warn('Gateway · соединение прервано, ожидается повтор')
    }
    if (shutdown.aborted) break
    if (Date.now() - start > 60000) backoff = interval
    await wait(backoff * (0.8 + Math.random() * 0.4), undefined, { signal: shutdown }).catch(() => {})
    backoff = Math.min(30000, backoff * 2)
  }
}
