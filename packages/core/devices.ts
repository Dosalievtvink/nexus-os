import { z } from 'zod'
import { timezones } from '@nexus/core'
import { resourceFields } from '@nexus/core/projects'

export const capabilityNames = {
  status: 'Состояние связи',
  telemetry: 'Телеметрия',
  events: 'События',
  ack: 'Подтверждения',
  config: 'Конфигурация',
  display: 'Дисплей',
  command: 'Команды',
}
export type Capability = keyof typeof capabilityNames
export const capabilities = Object.keys(capabilityNames) as Capability[]
const scopes = z
  .array(z.enum(capabilities))
  .max(capabilities.length)
  .refine((items) => new Set(items).size === items.length)
const id = z.uuid()
const revision = z.int().positive()
const request_id = z.uuidv4()
const scope = { id, revision, request_id }
const line = (length: number) =>
  z
    .string()
    .trim()
    .max(length)
    .regex(/^[^\x00-\x1f\x7f]*$/)
export const deviceFields = z.strictObject({
  name: resourceFields.shape.title,
  controller: line(120),
  firmware: line(80),
  url: resourceFields.shape.url.refine((url) => !url || /^https:\/\/[^/@\s]+([/?#][^\s]*)?$/.test(url)),
})
export const configFields = z.strictObject({
  heartbeat_seconds: z.int().min(5).max(3600),
  report_seconds: z.int().min(1).max(86400).nullable(),
  timezone: z.enum(timezones),
})
export const thresholdFields = {
  rssi_min: z.int().min(-127).max(0).nullable(),
  heap_min: z.int().min(0).max(4294967295).nullable(),
}
export const deviceWrite = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    request_id,
    project_id: id.nullable(),
    fields: deviceFields,
  }),
  z.strictObject({ ...scope, action: z.literal('update'), fields: deviceFields }),
  z.strictObject({
    ...scope,
    action: z.literal('component.set'),
    component_id: id,
    quantity: z.int().min(1).max(1000000),
  }),
  z.strictObject({ ...scope, action: z.literal('component.remove'), component_id: id }),
  z.strictObject({ ...scope, action: z.enum(['link', 'unlink']), project_id: id }),
  z.strictObject({ ...scope, action: z.enum(['archive', 'restore']) }),
  z
    .strictObject({
      ...scope,
      action: z.literal('policy'),
      capabilities: scopes,
      allowed: scopes,
      confirm: z.boolean(),
    })
    .refine((c) => c.allowed.every((v) => c.capabilities.includes(v))),
  z.strictObject({ ...scope, action: z.literal('limits'), ...thresholdFields }),
  z.strictObject({ ...scope, action: z.literal('configure'), fields: configFields }),
])
export const deviceFilter = z
  .strictObject({ id: id.optional(), after: id.optional() })
  .refine((q) => !(q.id && q.after))
export const deviceReceipt = z.strictObject({ id, revision, replayed: z.boolean() })
const timestamp = z.iso.datetime({ offset: true })
export const pingRequest = z.strictObject({ type: z.literal('device.ping'), deviceId: id, request_id })
export const screenFields = z
  .strictObject({
    mode: z.enum(['clock', 'system', 'telemetry', 'message', 'cycle', 'sleep']),
    brightness: z.int().min(1).max(100),
    interval: z.int().min(1).max(60),
    animation: z.boolean(),
    text: z
      .string()
      .max(40)
      .regex(/^[ -~А-Яа-яЁё]*$/),
    timezone: z.enum(timezones),
  })
  .refine((s) => (s.mode === 'message' ? !!s.text.trim() : s.text === ''))
export type Screen = z.infer<typeof screenFields>
export const commandRequest = z.discriminatedUnion('type', [
  pingRequest,
  z.strictObject({
    type: z.literal('display.apply'),
    deviceId: id,
    request_id,
    screen: screenFields,
  }),
])
export type CommandRequest = z.infer<typeof commandRequest>
export const scadaFilter = z.strictObject({ id, hours: z.enum(['1', '24', '168']) })
const metrics = {
  lo: z.number(),
  avg: z.number(),
  hi: z.number(),
  low: z.number(),
  mean: z.number(),
  high: z.number(),
}
export const scadaSchema = z.strictObject({
  count: z.int().nonnegative(),
  lo: z.number().nullable(),
  avg: z.number().nullable(),
  hi: z.number().nullable(),
  low: z.number().nullable(),
  mean: z.number().nullable(),
  high: z.number().nullable(),
  points: z.array(z.strictObject({ bucket: timestamp, n: z.int().positive(), ...metrics })).max(122),
  latest: z.array(z.strictObject({ measured_at: timestamp, rssi: z.int(), free_heap: z.int() })).max(20),
})
export type ScadaPage = z.infer<typeof scadaSchema>
export const commandFilter = z.strictObject({ id })
export const commandSchema = z.strictObject({
  commandId: id,
  type: z.enum(['device.ping', 'display.apply']).default('device.ping'),
  revision: revision.nullable().default(null),
  deviceId: id,
  createdAt: timestamp,
  expiresAt: timestamp,
  attempts: z.int().min(0).max(3),
  status: z.enum([
    'queued',
    'published',
    'accepted',
    'completed',
    'failed',
    'rejected',
    'cancelled',
    'expired',
    'timed_out',
  ]),
})
export type PingRequest = z.infer<typeof pingRequest>
export type CommandStatus = z.infer<typeof commandSchema>
export const deviceSchema = z.strictObject({
  id,
  revision,
  kind: z.literal('device'),
  ...deviceFields.shape,
  created_at: timestamp,
  updated_at: timestamp,
  archived_at: timestamp.nullable(),
  connection: z.enum(['unknown', 'online', 'offline', 'stale']),
  gateway_online: z.boolean(),
  status_at: timestamp.nullable(),
  measured_at: timestamp.nullable(),
  reported_firmware: z.string().nullable(),
  heartbeat_seconds: z.int().positive().nullable(),
  ...thresholdFields,
  alarm: z.boolean(),
  last_heap: z.int().nullable(),
  screens: z.array(commandSchema.extend({ screen: screenFields })).default([]),
  last_command: commandSchema.nullable(),
  last_seen_at: timestamp.nullable(),
  rssi: z.int().nullable(),
  uptime_seconds: z.int().nonnegative().nullable(),
  projects: z.array(z.strictObject({ id, name: z.string(), hidden: z.boolean(), archived: z.boolean() })),
  parts: z
    .array(
      z.strictObject({
        id,
        name: z.string(),
        quantity: z.int().positive(),
        available: z.int().nonnegative().nullable(),
      }),
    )
    .default([]),
  capabilities: scopes,
  allowed: scopes,
  config_version: revision.nullable(),
  configs: z.array(configFields.extend({ version: revision, created_at: timestamp })),
  activity: z.array(
    z.strictObject({ id, type: z.string(), created_at: timestamp, project_id: id.nullable() }),
  ),
})
export type Device = z.infer<typeof deviceSchema>
export type DevicePage = { items: Device[]; next: string | null }
export type DeviceWrite = z.infer<typeof deviceWrite>
type NoKey<T> = T extends unknown ? Omit<T, 'request_id'> : never
export type DeviceCommand = NoKey<DeviceWrite>
export type DeviceReceipt = z.infer<typeof deviceReceipt>
export type DeviceOperation =
  | { commands: 'read'; id: string }
  | { commands: 'ping'; command: CommandRequest }
  | { scada: z.infer<typeof scadaFilter> }
  | { devices: 'read'; query: z.infer<typeof deviceFilter> }
  | { devices: 'write'; command: DeviceWrite }
