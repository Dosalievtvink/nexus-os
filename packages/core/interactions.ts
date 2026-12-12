import { z } from 'zod'
import { eventNames } from '@nexus/core'

export const sources = {
  settings: 'Настройки',
  core: 'NEXUS CORE',
  notifications: 'Уведомления',
  gateway: 'IoT Gateway',
  devices: 'Устройства',
  graph: 'Граф',
  projects: 'Проекты и задачи',
  inventory: 'Arsenal',
  directory: 'Контакты и документы',
}
export const kinds = {
  workspace: 'Рабочая среда',
  device: 'Устройство',
  project: 'Проект',
  component: 'Компонент',
  task: 'Задача',
  contact: 'Контакт',
  document: 'Документ',
}
export const relations: Record<string, string> = {
  depends_on: 'Зависит от',
  connected_to: 'Связан с',
  belongs_to: 'Относится к проекту',
  related_to: 'Связан с контактом',
  documented_by: 'Описан документом',
  contains: 'Содержит устройство',
  uses: 'Использует',
  assigned_to: 'Назначен проекту',
}
const uuid = z.uuid()
const source = z.enum([
  'projects',
  'inventory',
  'directory',
  'graph',
  'devices',
  'gateway',
  'settings',
  'core',
  'notifications',
])
export const interactionFilter = z
  .strictObject({
    id: uuid.optional(),
    entityId: uuid.optional(),
    correlationId: uuid.optional(),
    source: source.optional(),
    q: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\x00-\x1f\x7f]+$/)
      .optional(),
    after: uuid.optional(),
  })
  .refine((q) => !q.id || Object.keys(q).length === 1)
export const relationFilter = z.strictObject({
  entityId: uuid,
  includeArchived: z.enum(['0', '1']).optional(),
  after: uuid.optional(),
})
export type ActivityOperation =
  | { stream: 'interactions'; query: z.infer<typeof interactionFilter> }
  | { stream: 'relationships'; query: z.infer<typeof relationFilter> }

export function activityFilters(op: ActivityOperation) {
  const term = op.stream === 'interactions' && op.query.q?.toLowerCase()
  if (!term) return op.query
  const actions = Object.keys(eventNames).filter((key) => eventNames[key].toLowerCase().includes(term))
  return { ...op.query, actions }
}

export const entitySchema = z.strictObject({
  id: uuid,
  kind: z.enum(['project', 'component', 'task', 'contact', 'document', 'device', 'workspace']),
  title: z.string(),
  archived: z.boolean(),
  project_id: uuid.nullable(),
})
const row = { id: uuid, timestamp: z.iso.datetime({ offset: true }), origin: entitySchema }
export const interactionSchema = z.strictObject({
  ...row,
  destination: entitySchema.nullable(),
  relationshipType: z.string().nullable(),
  previousQuantity: z.int().nonnegative().optional(),
  quantity: z.int().nonnegative().optional(),
  source,
  action: z.string(),
  correlationId: uuid,
  status: z.enum(['success', 'pending', 'failed']),
})
export const relationshipSchema = z.strictObject({
  ...row,
  destination: entitySchema,
  relationshipType: z.string(),
  hidden: z.boolean(),
  inactive: z.boolean(),
})
export type Entity = z.infer<typeof entitySchema>
export type Interaction = z.infer<typeof interactionSchema>
export type Relationship = z.infer<typeof relationshipSchema>
export type ActivityPage<T> = { items: T[]; next: string | null }
export function objectUrl(item: Entity) {
  switch (item.kind) {
    case 'workspace':
      return '/settings'
    case 'device':
      return '/engineering?id=' + item.id
    case 'task':
      return '/projects?id=' + item.project_id + '&tab=tasks#task-' + item.id
    case 'project':
      return '/projects?id=' + item.id
    case 'component':
      return '/arsenal?id=' + item.id
    case 'contact':
      return '/contacts?id=' + item.id
    case 'document':
      return '/vault?id=' + item.id
  }
}
