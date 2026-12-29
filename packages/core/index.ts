import { z } from 'zod'

export const timezones = ['Asia/Bishkek', 'Asia/Almaty', 'Europe/Moscow', 'UTC'] as const
export const settingsSchema = z.strictObject({
  display_name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  timezone: z.enum(timezones),
  clock_seconds: z.boolean(),
  show_catalog: z.boolean(),
  revision: z.int().positive().max(2147483647),
})
export const widgets = {
  catalog: 'Каталог',
  connections: 'Подключения',
  events: 'Журнал событий',
  summary: 'Сводка',
  notifications: 'Уведомления',
} as const
const widgetSchema = z.strictObject({
  id: z.enum(Object.keys(widgets) as [keyof typeof widgets, ...(keyof typeof widgets)[]]),
  size: z.enum(['half', 'full']),
})
export const layoutSchema = z
  .strictObject({
    active: z.uuidv4(),
    profiles: z
      .array(
        z.strictObject({
          id: z.uuidv4(),
          name: z
            .string()
            .trim()
            .min(1)
            .max(32)
            .regex(/^[^\x00-\x1f\x7f]+$/),
          widgets: z
            .array(widgetSchema)
            .max(Object.keys(widgets).length)
            .refine((list) => new Set(list.map((w) => w.id)).size === list.length),
        }),
      )
      .min(1)
      .max(6),
  })
  .refine(
    ({ active, profiles }) =>
      profiles.some((p) => p.id === active) &&
      new Set(profiles.map((p) => p.id)).size === profiles.length &&
      new Set(profiles.map((p) => p.name.toLowerCase())).size === profiles.length,
  )
export const layoutChangeSchema = z.strictObject({
  layout: layoutSchema,
  revision: settingsSchema.shape.revision,
})
export type Layout = z.infer<typeof layoutSchema>
export type Widget = z.infer<typeof widgetSchema>
export const channelsSchema = z
  .strictObject({ inbox: z.boolean(), banner: z.boolean() })
  .refine((c) => c.inbox || !c.banner)
export const channelChangeSchema = z.strictObject({
  channels: channelsSchema,
  revision: settingsSchema.shape.revision,
})
export type Change = Preferences | z.infer<typeof layoutChangeSchema> | z.infer<typeof channelChangeSchema>
export const notificationSchema = z.object({
  id: z.uuid(),
  event_id: z.uuid(),
  type: z.string(),
  level: z.enum(['info', 'warning', 'critical']),
  created_at: z.iso.datetime({ offset: true }),
  read_at: z.iso.datetime({ offset: true }).nullable(),
})
export const markSchema = z.strictObject({ id: z.uuid(), read: z.boolean() })
export const filterSchema = z.strictObject({
  level: z.enum(['all', 'info', 'warning', 'critical']).default('all'),
  state: z.enum(['all', 'read', 'unread']).default('all'),
  before: z.uuid().optional(),
})
export type NotificationItem = z.infer<typeof notificationSchema>
export type MarkChange = z.infer<typeof markSchema>
export type InboxFilter = z.infer<typeof filterSchema>
export type Operation =
  | Change
  | MarkChange
  | InboxFilter
  | import('@nexus/core/projects').ProjectOperation
  | import('@nexus/core/arsenal').InventoryOperation
  | import('@nexus/core/devices').DeviceOperation
  | import('@nexus/core/directory').CardOperation
  | import('@nexus/core/interactions').ActivityOperation
  | import('@nexus/core/graph').ExploreOperation
export type InboxPage = { items: NotificationItem[]; next: string | null }

export const snapshotSchema = z.object({
  layout: layoutSchema,
  channels: channelsSchema,
  unread: z.int().nonnegative(),
  openTasks: z.int().nonnegative(),
  gatewayOnline: z.boolean().optional(),
  latestDevice: z.object({ id: z.uuid(), name: z.string() }).nullable().optional(),
  recent: z.array(notificationSchema),
  workspace: z.string(),
  settings: settingsSchema,
  projects: z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string().nullable() })),
  components: z.array(
    z.object({ id: z.uuid(), name: z.string(), quantity: z.int().nonnegative().nullable() }),
  ),
  events: z.array(z.object({ id: z.uuid(), type: z.string(), created_at: z.iso.datetime({ offset: true }) })),
})
export const loginSchema = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(512),
  code: z.string().regex(/^\d{6}$/),
})

// Parsing a callback only selects the first-run UI. Supabase and the server verify the owner.
export function setupLink(url: URL) {
  const fragment = new URLSearchParams(url.hash.slice(1))
  const kind = fragment.get('type')
  const access_token = fragment.get('access_token')
  const refresh_token = fragment.get('refresh_token')
  if (
    url.origin !== 'http://127.0.0.1:3000' ||
    url.pathname !== '/setup' ||
    url.searchParams.has('error') ||
    url.searchParams.has('error_code') ||
    fragment.has('error') ||
    fragment.has('error_code') ||
    (kind !== 'invite' && kind !== 'recovery') ||
    !access_token ||
    !refresh_token
  )
    return null
  return { kind, session: { access_token, refresh_token } }
}

export type Preferences = z.infer<typeof settingsSchema>
export type Snapshot = z.infer<typeof snapshotSchema>
export type Login = z.infer<typeof loginSchema>
export type Dashboard = Snapshot & { local: boolean; fetchedAt: string }

export interface NexusModule {
  id: string
  name: string
  description: string
  version: string
  enabled: boolean
  routes: string[]
  permissions: string[]
  eventSubscriptions: string[]
  widgets: Widget['id'][]
  commands: { label: string; href: string }[]
}
const ownerModule = {
  version: '1.0.0',
  enabled: true,
  permissions: ['owner'],
  eventSubscriptions: [],
  widgets: [],
  commands: [],
}
export const modules = [
  {
    ...ownerModule,
    id: 'dashboard',
    name: 'Command Center',
    description: 'Состояние рабочей среды',
    routes: ['/dashboard'],
    widgets: ['summary', 'connections'],
  },
  {
    ...ownerModule,
    id: 'projects',
    name: 'Проекты',
    description: 'Проекты и этапы',
    routes: ['/projects'],
    commands: [
      { label: 'Создать проект', href: '/projects?new=1' },
      { label: 'Архив проектов', href: '/projects?archive=1' },
    ],
  },
  {
    ...ownerModule,
    id: 'tasks',
    name: 'Задачи',
    description: 'Общая доска Kanban',
    routes: ['/tasks'],
    commands: [{ label: 'Создать задачу', href: '/tasks?new=1' }],
  },
  {
    ...ownerModule,
    id: 'arsenal',
    name: 'Arsenal',
    description: 'Оборудование, партии и выдачи',
    routes: ['/arsenal'],
    commands: [{ label: 'Добавить компонент', href: '/arsenal?new=1' }],
  },
  {
    ...ownerModule,
    id: 'engineering',
    name: 'Устройства',
    description: 'Engineering Lab',
    routes: ['/engineering'],
    commands: [{ label: 'Новое устройство', href: '/engineering?new=1' }],
  },
  {
    ...ownerModule,
    id: 'contacts',
    name: 'Контакты',
    description: 'Люди и организации',
    routes: ['/contacts'],
    commands: [{ label: 'Новый контакт', href: '/contacts?new=1' }],
  },
  {
    ...ownerModule,
    id: 'vault',
    name: 'The Vault',
    description: 'Документы и ссылки',
    routes: ['/vault'],
    commands: [{ label: 'Новый документ', href: '/vault?new=1' }],
  },
  {
    ...ownerModule,
    id: 'catalog',
    name: 'Каталог',
    description: 'Проекты и оборудование',
    routes: ['/catalog'],
    widgets: ['catalog'],
    commands: [{ label: 'Найти оборудование', href: '/catalog?view=equipment' }],
  },
  {
    ...ownerModule,
    id: 'graph',
    name: 'Граф связей',
    description: 'Neural Database',
    routes: ['/core/graph'],
  },
  {
    ...ownerModule,
    id: 'timeline',
    name: 'Хронология',
    description: 'Digital Timeline',
    routes: ['/timeline'],
  },
  {
    ...ownerModule,
    id: 'interactions',
    name: 'Взаимодействия',
    description: 'Interaction Engine · история объектов и связи',
    routes: ['/core/interactions'],
  },
  {
    ...ownerModule,
    id: 'radar',
    name: 'Радар',
    description: 'Важные сигналы NEXUS',
    routes: ['/radar'],
  },
  {
    ...ownerModule,
    id: 'events',
    name: 'Журнал событий',
    description: 'Последние действия',
    routes: ['/events'],
    widgets: ['events'],
  },
  {
    ...ownerModule,
    id: 'notifications',
    name: 'Уведомления',
    description: 'Входящие события',
    routes: ['/notifications'],
    eventSubscriptions: [
      'workspace.created',
      'settings.updated',
      'layout.updated',
      'deployment.completed',
      'deployment.failed',
      'device.disconnected',
      'device.threshold.critical',
      'backup.failed',
    ],
    widgets: ['notifications'],
    commands: [{ label: 'Непрочитанные', href: '/notifications?state=unread' }],
  },
  {
    ...ownerModule,
    id: 'settings',
    name: 'Настройки',
    description: 'Профиль и каналы',
    routes: ['/settings'],
    commands: [{ label: 'Каналы уведомлений', href: '/settings?view=channels' }],
  },
] satisfies NexusModule[]
export const activeModules = modules.filter((m) => m.enabled)
export const eventNames: Record<string, string> = {
  'relationship.linked': 'Установлена связь',
  'relationship.unlinked': 'Скрыта связь',
  'workspace.created': 'Среда создана',
  'contact.created': 'Контакт создан',
  'contact.updated': 'Контакт изменён',
  'contact.linked': 'Контакт связан с проектом',
  'contact.unlinked': 'Связь с контактом скрыта',
  'contact.archived': 'Контакт в архиве',
  'contact.restored': 'Контакт восстановлен',
  'contact.erased': 'Данные контакта удалены',
  'device.created': 'Устройство зарегистрировано',
  'device.component.added': 'Компонент добавлен в устройство',
  'device.component.updated': 'Количество компонентов изменено',
  'device.component.removed': 'Компонент исключён из устройства',
  'device.updated': 'Сведения об устройстве изменены',
  'device.linked': 'Устройство связано с проектом',
  'device.unlinked': 'Связь с устройством скрыта',
  'device.archived': 'Устройство в архиве, права отозваны',
  'device.restored': 'Устройство восстановлено',
  'device.permissions': 'Возможности и права изменены',
  'device.configured': 'Сохранена версия конфигурации',
  'document.created': 'Документ создан',
  'document.uploaded': 'Загружена версия файла',
  'document.updated': 'Документ изменён',
  'document.linked': 'Документ связан с проектом',
  'document.unlinked': 'Связь с документом скрыта',
  'document.archived': 'Документ в архиве',
  'document.restored': 'Документ восстановлен',
  'component.created': 'Добавлена модель',
  'component.updated': 'Модель обновлена',
  'batch.created': 'Партия добавлена',
  'batch.updated': 'Партия изменена',
  'stock.reserved': 'Зарезервировано',
  'stock.issued': 'Выдано в проект',
  'stock.released': 'Резерв снят',
  'stock.returned': 'Возвращено из проекта',
  'project.created': 'Проект создан',
  'project.updated': 'Проект обновлён',
  'project.archived': 'Проект в архиве',
  'project.restored': 'Проект восстановлен',
  'task.created': 'Задача создана',
  'task.updated': 'Задача изменена',
  'task.completed': 'Задача выполнена',
  'task.reopened': 'Задача возобновлена',
  'task.moved': 'Задача перемещена',
  'milestone.created': 'Этап создан',
  'milestone.updated': 'Этап изменён',
  'component.linked': 'Компонент связан с проектом',
  'component.unlinked': 'Связь с компонентом снята',
  'resource.created': 'Материал добавлен',
  'resource.updated': 'Материал изменён',
  'resource.hidden': 'Материал скрыт',
  'resource.restored': 'Материал восстановлен',
  'settings.updated': 'Настройки сохранены',
  'layout.updated': 'Раскладка сохранена',
  'channels.updated': 'Каналы уведомлений изменены',
  'deployment.completed': 'Деплой завершён',
  'deployment.failed': 'Ошибка деплоя',
  'device.connected': 'Устройство подключилось',
  'device.boot': 'Запуск устройства',
  'device.clock.synced': 'Время синхронизировано',
  'device.display.error': 'Ошибка дисплея',
  'device.sensor.error': 'Ошибка датчика',
  'device.threshold.updated': 'Изменены пороги SCADA',
  'device.threshold.normal': 'Показатели вернулись в норму',
  'notification.read': 'Уведомление прочитано',
  'notification.unread': 'Уведомление отмечено непрочитанным',
  'display.queued': 'Экран в очереди',
  'display.published': 'Экран передан брокеру',
  'display.accepted': 'Контроллер принял экран',
  'display.completed': 'Экран применён',
  'display.failed': 'Ошибка дисплея',
  'display.rejected': 'Экран отклонён',
  'display.expired': 'Истёк срок отправки экрана',
  'display.timed_out': 'Нет ответа дисплея',
  'display.cancelled': 'Отправка экрана отменена',
  'device.command.queued': 'Проверка связи в очереди',
  'device.command.published': 'Запрос связи передан брокеру',
  'device.command.accepted': 'Устройство приняло запрос',
  'device.command.completed': 'Устройство ответило',
  'device.command.failed': 'Ошибка проверки связи',
  'device.command.rejected': 'Проверка отклонена',
  'device.command.cancelled': 'Проверка отменена',
  'device.command.expired': 'Истёк срок запроса',
  'device.command.timed_out': 'Ответ не получен в срок',
  'device.command.late': 'Ответ пришёл после срока',
  'device.disconnected': 'Устройство отключилось',
  'device.threshold.critical': 'Превышен критический порог',
  'backup.failed': 'Ошибка резервного копирования',
}
