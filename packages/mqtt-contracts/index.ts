import { z } from 'zod'

const uuid = z.uuid().refine((value) => value === value.toLowerCase())
const utc = z.iso
  .datetime({ offset: false })
  .refine((value) => value.endsWith('Z') && Number.isFinite(Date.parse(value)))
const fields = { schemaVersion: z.literal(1), deviceId: uuid, timestamp: utc }
const incoming = { ...fields, messageId: uuid }
const status = z.strictObject({
  ...incoming,
  sessionId: uuid,
  online: z.boolean(),
  heartbeatSeconds: z.int().min(5).max(3600),
})
const telemetry = z.strictObject({
  ...incoming,
  sessionId: uuid,
  firmwareVersion: z.string().regex(/^[\w.+-]{1,80}$/),
  uptimeSeconds: z.int().nonnegative(),
  rssi: z.int().min(-127).max(0),
  freeHeap: z.int().min(0).max(4294967295),
  displayMode: z.string().regex(/^[\w.-]{1,32}$/),
  online: z.literal(true),
})
const events = z.strictObject({
  ...incoming,
  code: z.enum(['boot', 'clock.synced', 'sensor.error', 'display.error']),
})
const ack = z.strictObject({
  ...incoming,
  commandId: uuid,
  revision: z.int().positive().optional(),
  status: z.enum(['accepted', 'completed', 'failed', 'rejected']),
})
export const inbound = { status, telemetry, events, ack }
export type Channel = keyof typeof inbound
// Separate preview and temporary message contracts.
const text = (size: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(size)
    .regex(/^[^\x00-\x1f\x7f]+$/)
export const displayConfig = z.strictObject({
  ...fields,
  revision: z.int().positive(),
  display: z.strictObject({
    enabled: z.boolean(),
    mode: z.enum(['clock', 'system', 'telemetry', 'message', 'sleep']),
    brightness: z.int().min(0).max(100),
    refreshIntervalMs: z.int().min(100).max(3600000),
    rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    animationEnabled: z.boolean(),
  }),
  clock: z.strictObject({
    timezone: z.enum(['Asia/Bishkek', 'Asia/Almaty', 'Europe/Moscow', 'UTC']),
    format: z.enum(['12h', '24h']),
    showDate: z.boolean(),
  }),
})
function validLifetime(c: { expiresAt: string; timestamp: string }) {
  const ttl = Date.parse(c.expiresAt) - Date.parse(c.timestamp)
  return ttl > 0 && ttl <= 30000
}
export const displayMessage = z
  .strictObject({
    ...fields,
    commandId: uuid,
    expiresAt: utc,
    type: z.literal('display.setMessage'),
    payload: z.strictObject({ title: text(64), message: text(256), durationMs: z.int().min(500).max(60000) }),
  })
  .refine(validLifetime)
export const ping = z
  .strictObject({
    ...fields,
    commandId: uuid,
    type: z.literal('device.ping'),
    expiresAt: utc,
    payload: z.strictObject({}),
  })
  .refine(validLifetime)
export const applyDisplay = z
  .strictObject({
    ...fields,
    commandId: uuid,
    type: z.literal('display.apply'),
    expiresAt: utc,
    payload: z
      .strictObject({
        revision: z.int().positive(),
        brightness: z.int().min(1).max(100),
        interval: z.int().min(1).max(60),
        animation: z.boolean(),
        mode: z.enum(['clock', 'system', 'telemetry', 'message', 'cycle', 'sleep']),
        text: z
          .string()
          .max(40)
          .regex(/^[ -~А-Яа-яЁё]*$/),
        timezone: z.enum(['Asia/Bishkek', 'Asia/Almaty', 'Europe/Moscow', 'UTC']),
      })
      .refine((s) => (s.mode === 'message' ? !!s.text.trim() : s.text === '')),
  })
  .refine(validLifetime)
export const outbound = z.union([ping, applyDisplay])
export type Ping = z.infer<typeof ping>
export type Inbound = { [K in Channel]: { channel: K; body: z.infer<(typeof inbound)[K]> } }[Channel]

const decoder = new TextDecoder('utf-8', { fatal: true })
export function topic(deviceId: string, channel: Channel | 'command' | 'config' | 'display') {
  return 'nexus/v1/devices/' + uuid.parse(deviceId) + '/' + channel
}
// Retained Online is only a broker snapshot. Wait for a live heartbeat.
// An LWT can be prepared long before it is delivered. The database checks its session.
export function parseIncoming(path: string, bytes: Uint8Array, retained = false): Inbound | null {
  if (bytes.byteLength > 4096 || !bytes.byteLength) return null
  const parts = /^nexus\/v1\/devices\/([a-f0-9-]{36})\/(status|telemetry|events|ack)$/.exec(path)
  if (!parts) return null
  const channel = parts[2] as Channel
  try {
    const body = inbound[channel].parse(JSON.parse(decoder.decode(bytes)))
    if (
      body.deviceId !== parts[1] ||
      (retained && (channel !== 'status' || !('online' in body) || body.online))
    )
      return null
    return { channel, body } as Inbound
  } catch {
    return null
  }
}
