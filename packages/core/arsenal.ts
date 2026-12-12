import { z } from 'zod'
import { projectFields, resourceFields } from '@nexus/core/projects'

export const categories = [
  'Микроконтроллеры',
  'Датчики',
  'Дисплеи',
  'Двигатели',
  'Сервоприводы',
  'Модули связи',
  'Источники питания',
  'Инструменты',
  'Механические детали',
  'Компьютерное оборудование',
]
export const conditions = {
  unknown: 'Требует проверки',
  new: 'Новое',
  good: 'Исправно',
  repair: 'В ремонте',
  broken: 'Неисправно',
} as const
const line = (length: number) =>
  z
    .string()
    .trim()
    .max(length)
    .regex(/^[^\x00-\x1f\x7f]*$/)
const id = z.uuid()
const revision = z.int().positive()
const count = z.int().min(0).max(2147483647)
const positive = count.min(1)
const state = z.enum(['reserved', 'issued'])
const address = resourceFields.shape.url.refine(
  (url) => !url || /^https:\/\/[^/@\s]+([/?#][^\s]*)?$/.test(url),
)
export const modelFields = z.strictObject({
  name: line(160).min(1),
  model: line(120),
  manufacturer: line(120),
  category: line(64),
  specs: projectFields.shape.description,
  notes: projectFields.shape.description,
  datasheet: address,
  photo: address,
})
export const batchFields = z.strictObject({
  label: line(80).min(1),
  quantity: count,
  unit_cost: projectFields.shape.budget,
  purchased_on: projectFields.shape.due_on,
  location: line(120),
  condition: z.enum(['unknown', 'new', 'good', 'repair', 'broken']),
})
const key = { request_id: z.uuidv4() }
const scope = { ...key, component_id: id, revision }
export const inventoryWrite = z.discriminatedUnion('action', [
  z.strictObject({ ...key, action: z.literal('component.create'), fields: modelFields }),
  z.strictObject({ ...scope, action: z.literal('component.update'), fields: modelFields }),
  z.strictObject({ ...scope, action: z.literal('batch.create'), fields: batchFields }),
  z.strictObject({ ...scope, action: z.literal('batch.update'), batch_id: id, fields: batchFields }),
  z.strictObject({
    ...scope,
    action: z.literal('stock.allocate'),
    batch_id: id,
    project_id: id,
    quantity: positive,
    state,
  }),
  z.strictObject({ ...scope, action: z.literal('stock.issue'), allocation_id: id }),
  z.strictObject({ ...scope, action: z.literal('stock.release'), allocation_id: id, quantity: positive }),
])
export const inventoryFilter = z
  .strictObject({ id: id.optional(), after: id.optional() })
  .refine((q) => !(q.id && q.after))
export const inventoryResult = z.strictObject({
  component_id: id,
  batch_id: id.nullable(),
  allocation_id: id.nullable(),
  revision,
  replayed: z.boolean(),
})
const balances = { available: count, reserved: count, issued: count }
const link = { name: z.string(), archived: z.boolean() }
const stock = z.strictObject({ id, batch_id: id, project_id: id, ...link, state, quantity: positive })
const lot = batchFields.extend({ id, ...balances })
const history = z.object({
  id,
  type: z.string(),
  project_id: id.nullable(),
  project_name: z.string().nullable(),
  batch_id: id.nullable(),
  quantity: count.nullable(),
  created_at: z.iso.datetime({ offset: true }),
})
export const modelSchema = modelFields.extend({
  id,
  revision,
  quantity: count.nullable(),
  available: count.nullable(),
  reserved: count.nullable(),
  issued: count.nullable(),
  known_cost: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .nullable(),
  unpriced: count,
  batches: z.array(lot),
  allocations: z.array(stock),
  links: z.array(z.object({ id, ...link })),
  devices: z.array(z.strictObject({ id, name: z.string(), quantity: z.int().positive() })).default([]),
  history: z.array(history),
})
export type StockModel = z.infer<typeof modelSchema>
export type Batch = z.infer<typeof lot>
export type Allocation = z.infer<typeof stock>
export type InventoryPage = { items: StockModel[]; next: string | null }
export type InventoryWrite = z.infer<typeof inventoryWrite>
type NoKey<T> = T extends unknown ? Omit<T, 'request_id'> : never
export type InventoryCommand = NoKey<InventoryWrite>
export type InventoryResult = z.infer<typeof inventoryResult>
export type InventoryOperation =
  | { inventory: 'read'; query: z.infer<typeof inventoryFilter> }
  | { inventory: 'write'; command: InventoryWrite }

// Sum integer tyiyn even when the total exceeds the range of JS safe integers.
export function totalPrice(items: StockModel[]) {
  let sum = 0n,
    priced = false
  for (const item of items) {
    if (item.known_cost === null) continue
    const [whole, fraction = ''] = item.known_cost.split('.')
    sum += BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
    priced = true
  }
  return priced ? String(sum / 100n) + '.' + String(sum % 100n).padStart(2, '0') : null
}
