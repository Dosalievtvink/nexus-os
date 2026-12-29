import { z } from 'zod'
import { resourceFields } from '@nexus/core/projects'

// The default Vercel request limit is smaller than the private bucket limit.
export const edithMemoryTag = 'edith-memory'

export const uploadLimit = process.env.NODE_ENV === 'production' ? 4_500_000 : 5 * 1024 * 1024

export const contactCategories = [
  'Партнёры',
  'Инвесторы',
  'Клиенты',
  'Поставщики',
  'Разработчики',
  'Преподаватели',
  'Организации',
  'Потенциальные сотрудники',
]
export const documentCategories = [
  'Технические задания',
  'Документация',
  'Чертежи',
  'Datasheets',
  'Прошивки',
  '3D-модели',
  'Договоры',
  'Отчёты',
  'Презентации',
  'Резервные копии',
]
const id = z.uuid()
const revision = z.int().positive()
const kind = z.enum(['contact', 'document'])
const line = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .regex(/^[^\x00-\x1f\x7f]*$/)
const common = {
  title: resourceFields.shape.title,
  url: resourceFields.shape.url.refine((url) => !url || /^https:\/\/[^/@\s]+([/?#][^\s]*)?$/.test(url)),
  category: line(64),
  notes: z.string().trim().max(3000),
}
const personal = {
  organization: line(120),
  position: line(120),
  phone: line(40),
  email: line(254).refine((s) => s === '' || /^[^@\s]+@[^@\s]+$/.test(s)),
}
const filing = {
  folder: line(120),
  tags: z
    .array(
      line(32)
        .min(1)
        .regex(/^[^,]+$/),
    )
    .max(12)
    .refine((tags) => new Set(tags.map((t) => t.toLowerCase())).size === tags.length),
}
export const contactFields = z.strictObject({ ...common, ...personal })
export const documentFields = z.strictObject({ ...common, ...filing })
const request_id = z.uuidv4()
const scope = { id, revision, kind, request_id }
export const cardWrite = z.union([
  z.strictObject({
    action: z.literal('create'),
    kind: z.literal('contact'),
    request_id,
    project_id: id.nullable(),
    fields: contactFields,
  }),
  z.strictObject({
    action: z.literal('create'),
    kind: z.literal('document'),
    request_id,
    project_id: id.nullable(),
    fields: documentFields,
  }),
  z.strictObject({
    ...scope,
    action: z.literal('update'),
    kind: z.literal('contact'),
    fields: contactFields,
  }),
  z.strictObject({
    ...scope,
    action: z.literal('update'),
    kind: z.literal('document'),
    fields: documentFields,
  }),
  z.strictObject({ ...scope, action: z.enum(['link', 'unlink']), project_id: id }),
  z.strictObject({ ...scope, action: z.enum(['archive', 'restore']) }),
  z.strictObject({
    ...scope,
    action: z.literal('erase'),
    kind: z.literal('contact'),
    confirm: z.literal('УДАЛИТЬ'),
  }),
])
export const cardFilter = z
  .strictObject({ id: id.optional(), after: id.optional() })
  .refine((q) => !(q.id && q.after))
export const cardResult = z.strictObject({ id, revision, replayed: z.boolean() })
const timestamp = z.iso.datetime({ offset: true })
export const cardSchema = z.strictObject({
  id,
  kind,
  revision,
  ...common,
  ...personal,
  ...filing,
  created_at: timestamp,
  updated_at: timestamp,
  archived_at: timestamp.nullable(),
  projects: z.array(z.strictObject({ id, name: z.string(), hidden: z.boolean(), archived: z.boolean() })),
  activity: z.array(
    z.strictObject({ id, created_at: timestamp, type: z.string(), project_id: id.nullable() }),
  ),
})
export type Card = z.infer<typeof cardSchema>
export type CardKind = Card['kind']
export type CardPage = { items: Card[]; next: string | null }
export type CardWrite = z.infer<typeof cardWrite>
type NoKey<T> = T extends unknown ? Omit<T, 'request_id'> : never
export type CardCommand = NoKey<CardWrite>
export type CardResult = z.infer<typeof cardResult>
export type CardOperation =
  | { directory: 'read'; kind: CardKind; query: z.infer<typeof cardFilter> }
  | { directory: 'write'; command: CardWrite }
export function cardSection(kind: CardKind) {
  return kind === 'contact' ? '/contacts' : '/vault'
}
export function cardPath(kind: CardKind, id: string) {
  return cardSection(kind) + '?id=' + id
}
