import { createClient } from '@supabase/supabase-js'
import { ownerSessionWindow } from './session-policy'
import { scadaSchema, commandSchema, deviceSchema, deviceReceipt } from '@nexus/core/devices'
import { cardSchema, cardResult } from '@nexus/core/directory'
import { activityFilters, interactionSchema, relationshipSchema } from '@nexus/core/interactions'
import { z } from 'zod'
import { exploreArgs, graphNode, graphReceipt, searchHit, timelineRow } from '@nexus/core/graph'
import {
  loginSchema,
  settingsSchema,
  snapshotSchema,
  notificationSchema,
  type Login,
  type Operation,
} from '@nexus/core'
import type { NextRequest } from 'next/server'
import { projectSchema, resultSchema } from '@nexus/core/projects'
import { inventoryResult, modelSchema } from '@nexus/core/arsenal'

export const errors = {
  GRAPH_CONFLICT: [409, 'Граф изменился. Данные обновлены, повторите действие.'],
  INVALID: [400, 'Проверьте поля запроса.'],
  DEVICE_CONFLICT: [409, 'Устройство изменилось. Проверьте актуальные данные и повторите действие.'],
  CARD_CONFLICT: [409, 'Карточка изменилась. Сверьте данные и откройте форму заново.'],
  ALREADY_LINKED: [409, 'Такая связь уже существует.'],
  STOCK_CONFLICT: [409, 'Остатки или модель изменились. Откройте форму заново и проверьте количество.'],
  STOCK_BUSY: [409, 'Сначала верните выданные экземпляры и снимите лишний резерв.'],
  STOCK_SHORT: [409, 'Недостаточно экземпляров для этой операции. Проверьте доступное количество.'],
  MODEL_TAKEN: [409, 'Компонент с этим названием уже есть в Arsenal.'],
  BATCH_TAKEN: [409, 'Для этой модели уже есть партия с таким названием.'],
  AUTH: [401, 'Требуется вход в NEXUS OS.'],
  DENIED: [403, 'Доступ закрыт.'],
  CONFLICT: [409, 'Настройки уже изменились. Обновите данные и повторите правку.'],
  LIMIT: [429, 'Слишком много запросов. Повторите через минуту.'],
  ENROLLED: [409, 'Второй фактор уже настроен. Используйте обычный вход.'],
  SETUP_EXPIRED: [410, 'Время настройки истекло. Введите сохранённый пароль, чтобы получить новый QR-код.'],
  PASSWORD: [400, 'Не удалось задать пароль. Проверьте требования Supabase к паролю.'],
  CONFIG: [503, 'Подключение к Supabase не настроено.'],
  UNAVAILABLE: [503, 'Не удалось связаться с сервисом. Повторите позже.'],
  MISSING: [404, 'Запись не найдена.'],
  NAME_TAKEN: [409, 'Проект с этим названием уже есть. Проверьте и архив.'],
  PROJECT_CONFLICT: [409, 'Проект изменился. Обновите карточку перед повторной правкой.'],
  ARCHIVED: [409, 'Статус архива изменился. Сначала обновите карточку.'],
  KEY_REUSED: [409, 'Этот запрос уже использован для другой операции.'],
} as const
export class ApiError extends Error {
  constructor(public code: keyof typeof errors) {
    super(code)
  }
}
export const cookieName = process.env.NODE_ENV === 'production' ? '__Host-nexus' : 'nexus'
export const refreshCookieName = cookieName + '-refresh'
// Invoke only with a Supabase-issued token after authenticated owner verification.
function ownerSession(token: string, refreshToken: string, expiresIn: number) {
  const claims: unknown = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'))
  const window = ownerSessionWindow(claims, expiresIn)
  if (!window) throw new ApiError('AUTH')
  return { token, refreshToken, ...window }
}

const envSchema = z.object({
  SUPABASE_URL: z.url({ protocol: /^https$/ }),
  SUPABASE_PUBLISHABLE_KEY: z.string().startsWith('sb_publishable_'),
  NEXUS_OWNER_ID: z.uuid(),
  NEXUS_ORIGIN: z.url({ protocol: process.env.NODE_ENV === 'production' ? /^https$/ : /^https?$/ }),
})
function configuration() {
  const parsed = envSchema.safeParse(process.env)
  if (!parsed.success) throw new ApiError('CONFIG')
  return parsed.data
}
export function isLab(request: NextRequest) {
  if (process.env.NODE_ENV !== 'development' || !process.env.NEXUS_LAB_ROOT) return false
  if (!/^127\.0\.0\.1:(3000|3217)$/.test(request.headers.get('host') || '')) throw new ApiError('DENIED')
  return true
}
export function checkOrigin(request: NextRequest) {
  const allowed = isLab(request) ? 'http://' + request.headers.get('host') : configuration().NEXUS_ORIGIN
  if (request.headers.get('origin') !== allowed) throw new ApiError('DENIED')
}

function client(jwt?: string) {
  const cfg = configuration()
  return createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: jwt ? { Authorization: 'Bearer ' + jwt } : {},
      fetch: (input, init) =>
        fetch(input, { ...init, cache: 'no-store', signal: AbortSignal.timeout(10000) }),
    },
  })
}
async function ownerClient(token: string) {
  const db = client(token)
  const { data, error } = await db.auth.getUser(token)
  if (error || !data.user) throw new ApiError(error?.status && error.status >= 500 ? 'UNAVAILABLE' : 'AUTH')
  if (data.user.id !== configuration().NEXUS_OWNER_ID) throw new ApiError('DENIED')
  return db
}

export async function documentBucket(request: NextRequest, id: string) {
  if (isLab(request)) throw new ApiError('CONFIG')
  configuration()
  const jwt = request.cookies.get(cookieName)?.value
  if (!jwt) throw new ApiError('AUTH')
  const db = await ownerClient(jwt)
  const { data, error } = await db
    .from('visible_objects')
    .select('workspace_id')
    .eq('id', id)
    .eq('kind', 'document')
    .maybeSingle()
  if (error) throw new ApiError('UNAVAILABLE')
  if (!data) throw new ApiError('MISSING')
  return { bucket: db.storage.from('nexus-vault'), prefix: z.uuid().parse(data.workspace_id) + '/' + id }
}

async function remote(token: string, edit?: Operation) {
  const db = await ownerClient(token)
  if (edit && 'explore' in edit) {
    const args = exploreArgs(edit)
    const result =
      edit.explore === 'write'
        ? await db.rpc('change_graph', { command: args })
        : await db.rpc('explore_page', { section: edit.explore, filters: args })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'stream' in edit) {
    const result = await db.rpc('activity_page', { stream: edit.stream, filters: activityFilters(edit) })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'scada' in edit) {
    const result = await db.rpc('scada_page', { selected: edit.scada.id, hours: Number(edit.scada.hours) })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'commands' in edit) {
    const result =
      edit.commands === 'read'
        ? await db.rpc('command_page', { selected: edit.id })
        : await db.rpc('enqueue_command', {
            screen: edit.command.type === 'display.apply' ? edit.command.screen : null,
            target: edit.command.deviceId,
            request_key: edit.command.request_id,
          })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'devices' in edit) {
    const result =
      edit.devices === 'read'
        ? await db.rpc('device_page', { selected: edit.query.id ?? null, after_id: edit.query.after ?? null })
        : await db.rpc(edit.command.action === 'limits' ? 'set_thresholds' : 'change_device', {
            command: edit.command,
          })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'directory' in edit) {
    const result =
      edit.directory === 'read'
        ? await db.rpc('directory_page', {
            card_kind: edit.kind,
            selected: edit.query.id ?? null,
            after_id: edit.query.after ?? null,
          })
        : await db.rpc('change_card', { command: edit.command })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'inventory' in edit) {
    const result =
      edit.inventory === 'read'
        ? await db.rpc('inventory_page', {
            selected: edit.query.id ?? null,
            after_id: edit.query.after ?? null,
          })
        : await db.rpc('change_inventory', { command: edit.command })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && ('action' in edit || 'list' in edit)) {
    const result =
      'list' in edit
        ? await db.rpc('project_page', {
            selected: edit.id ?? null,
            board: edit.list === 'tasks',
            start_at: edit.offset,
          })
        : await db.rpc('change_project', { command: edit })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'state' in edit) {
    const result = await db.rpc('notification_page', {
      p_level: edit.level,
      p_state: edit.state,
      p_before: edit.before ?? null,
    })
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit && 'read' in edit) {
    const result = await db
      .from('notifications')
      .update({ read_at: edit.read ? new Date().toISOString() : null })
      .eq('id', edit.id)
      .select('id')
      .maybeSingle()
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  if (edit) {
    const { revision, ...fields } = edit
    const result = await db
      .from('settings')
      .update(fields)
      .eq('revision', revision)
      .select('display_name,timezone,clock_seconds,show_catalog,revision')
      .maybeSingle()
    if (result.error) throw new ApiError('UNAVAILABLE')
    return result.data
  }
  const result = await db.rpc('foundation_snapshot')
  if (result.error) throw new ApiError('UNAVAILABLE')
  return result.data
}

export async function readOrWrite(request: NextRequest, edit?: Operation) {
  const local = isLab(request)
  let data: unknown
  if (process.env.NODE_ENV === 'development' && local) {
    const { laboratory } = await import('./lab')
    data = await laboratory(edit)
  } else {
    configuration()
    const jwt = request.cookies.get(cookieName)?.value
    if (!jwt) throw new ApiError('AUTH')
    data = await remote(jwt, edit)
  }
  if (edit && 'explore' in edit) {
    if (!data) throw new ApiError('DENIED')
    if (edit.explore === 'write') {
      const failure = z
        .object({
          error: z.enum(['GRAPH_CONFLICT', 'ALREADY_LINKED', 'KEY_REUSED', 'MISSING', 'DENIED', 'INVALID']),
        })
        .safeParse(data)
      if (failure.success) throw new ApiError(failure.data.error)
      return graphReceipt.parse(data)
    }
    const items =
      edit.explore === 'graph'
        ? graphNode.array().parse(data)
        : edit.explore === 'search'
          ? searchHit.array().parse(data)
          : timelineRow.array().parse(data)
    if (edit.explore === 'timeline' && edit.query.id && !items.length) throw new ApiError('MISSING')
    const limit = edit.explore === 'search' ? 20 : 50
    return { items: items.slice(0, limit), next: items.length > limit ? items[limit - 1].id : null }
  }
  if (edit && 'stream' in edit) {
    if (!data) throw new ApiError('DENIED')
    const items =
      edit.stream === 'interactions'
        ? interactionSchema.array().parse(data)
        : relationshipSchema.array().parse(data)
    if (edit.stream === 'interactions' && edit.query.id && !items.length) throw new ApiError('MISSING')
    return { items: items.slice(0, 30), next: items.length > 30 ? items[29].id : null }
  }
  if (edit && ('commands' in edit || 'scada' in edit)) {
    if (!data) throw new ApiError('DENIED')
    const failure = z
      .object({ error: z.enum(['INVALID', 'MISSING', 'DENIED', 'KEY_REUSED', 'LIMIT']) })
      .safeParse(data)
    if (failure.success) throw new ApiError(failure.data.error)
    return 'scada' in edit ? scadaSchema.parse(data) : commandSchema.parse(data)
  }
  if (edit && 'devices' in edit) {
    if (!data) throw new ApiError('DENIED')
    if (edit.devices === 'write') {
      const failure = z
        .object({
          error: z.enum([
            'DEVICE_CONFLICT',
            'ALREADY_LINKED',
            'MISSING',
            'ARCHIVED',
            'DENIED',
            'INVALID',
            'KEY_REUSED',
          ]),
        })
        .safeParse(data)
      if (failure.success) throw new ApiError(failure.data.error)
      return deviceReceipt.parse(data)
    }
    const items = deviceSchema.array().parse(data)
    if (edit.query.id && !items.length) throw new ApiError('MISSING')
    return { items: items.slice(0, 40), next: items.length > 40 ? items[39].id : null }
  }
  if (edit && 'directory' in edit) {
    if (!data) throw new ApiError('DENIED')
    if (edit.directory === 'write') {
      const failure = z
        .object({
          error: z.enum([
            'CARD_CONFLICT',
            'ALREADY_LINKED',
            'MISSING',
            'ARCHIVED',
            'DENIED',
            'INVALID',
            'KEY_REUSED',
          ]),
        })
        .safeParse(data)
      if (failure.success) throw new ApiError(failure.data.error)
      return cardResult.parse(data)
    }
    const items = cardSchema.array().parse(data)
    if (edit.query.id && !items.length) throw new ApiError('MISSING')
    return { items: items.slice(0, 40), next: items.length > 40 ? items[39].id : null }
  }
  if (edit && 'inventory' in edit) {
    if (!data) throw new ApiError('DENIED')
    if (edit.inventory === 'write') {
      const failure = z
        .object({
          error: z.enum([
            'STOCK_CONFLICT',
            'STOCK_BUSY',
            'STOCK_SHORT',
            'MODEL_TAKEN',
            'BATCH_TAKEN',
            'MISSING',
            'ARCHIVED',
            'DENIED',
            'INVALID',
            'KEY_REUSED',
          ]),
        })
        .safeParse(data)
      if (failure.success) throw new ApiError(failure.data.error)
      return inventoryResult.parse(data)
    }
    const items = z.array(modelSchema).parse(data)
    if (edit.query.id && !items.length) throw new ApiError('MISSING')
    return { items: items.slice(0, 40), next: items.length > 40 ? items[39].id : null }
  }
  if (edit && 'action' in edit) {
    const failure = z
      .object({
        error: z.enum([
          'INVALID',
          'NAME_TAKEN',
          'MISSING',
          'PROJECT_CONFLICT',
          'ARCHIVED',
          'DENIED',
          'KEY_REUSED',
        ]),
      })
      .safeParse(data)
    if (failure.success) throw new ApiError(failure.data.error)
    return resultSchema.parse(data)
  }
  if (edit && 'list' in edit) {
    if (!data) throw new ApiError('DENIED')
    const items = z.array(projectSchema).parse(data)
    if (edit.id && !items.length) throw new ApiError('MISSING')
    return { items: items.slice(0, 40), next: items.length > 40 ? edit.offset + 40 : null }
  }
  if (edit && 'read' in edit) {
    if (!data) throw new ApiError('MISSING')
    return { ok: true }
  }
  if (edit && 'state' in edit) {
    const items = z.array(notificationSchema).parse(data)
    return { items: items.slice(0, 20), next: items.length > 20 ? items[19].id : null }
  }
  if (!data) throw new ApiError(edit ? 'CONFLICT' : 'DENIED')
  if (edit) return settingsSchema.parse(data)
  return { ...snapshotSchema.parse(data), local, fetchedAt: new Date().toISOString() }
}

const setupInput = z.discriminatedUnion('step', [
  z.strictObject({
    step: z.literal('enroll'),
    email: loginSchema.shape.email,
    invite: z
      .strictObject({ access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(512) })
      .optional(),
    password: z
      .string()
      .min(12)
      .max(128)
      .refine((value) => new TextEncoder().encode(value).length <= 72),
  }),
  z.strictObject({ step: z.literal('verify'), ticket: z.uuidv4(), code: loginSchema.shape.code }),
])

// One owner, one dev process. Keep the SDK session server-side after the email callback.
type Enrollment = { db: ReturnType<typeof client>; factorId: string; ticket: string; expires: number }
let pending: Enrollment | undefined
export async function setupOwner(request: NextRequest, input: unknown) {
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.NEXUS_LAB_ROOT ||
    request.headers.get('host') !== '127.0.0.1:3000' ||
    configuration().NEXUS_ORIGIN !== 'http://127.0.0.1:3000'
  )
    throw new ApiError('DENIED')
  const parsed = setupInput.safeParse(input)
  if (!parsed.success) throw new ApiError('INVALID')
  const command = parsed.data
  if (command.step === 'verify') {
    const entry = pending
    if (!entry || entry.ticket !== command.ticket || entry.expires <= Date.now())
      throw new ApiError('SETUP_EXPIRED')
    const { error } = await entry.db.auth.mfa.challengeAndVerify({
      factorId: entry.factorId,
      code: command.code,
    })
    if (error) throw new ApiError(error.status === 429 ? 'LIMIT' : 'AUTH')
    pending = undefined
    try {
      const { data, error: readError } = await entry.db.rpc('foundation_snapshot')
      if (readError || !snapshotSchema.safeParse(data).success) throw new ApiError('UNAVAILABLE')
      return { ok: true }
    } finally {
      await entry.db.auth.signOut({ scope: 'local' })
    }
  }
  const { email, invite, password } = command
  const db = client()
  const auth = invite
    ? await db.auth.setSession(invite)
    : await db.auth.signInWithPassword({ email, password })
  const user = auth.data.user
  try {
    if (auth.error || !auth.data.session || !user || user.id !== configuration().NEXUS_OWNER_ID)
      throw new ApiError(auth.error?.status === 429 ? 'LIMIT' : 'AUTH')
    if (invite && (!user.invited_at || user.email?.toLowerCase() !== email.toLowerCase()))
      throw new ApiError('DENIED')
    if (user.factors?.some((f) => f.status === 'verified')) throw new ApiError('ENROLLED')
    const denied = await db.rpc('foundation_snapshot')
    if (denied.error || denied.data !== null) throw new ApiError('DENIED')
    if (invite) {
      const updated = await db.auth.updateUser({ password })
      if (updated.error) throw new ApiError('PASSWORD')
    }
    const enrollment = await db.auth.mfa.enroll({ factorType: 'totp', issuer: 'NEXUS OS' })
    if (enrollment.error) throw new ApiError('UNAVAILABLE')
    const ticket = crypto.randomUUID()
    const entry = { ticket, db, factorId: enrollment.data.id, expires: Date.now() + 300000 }
    pending = entry
    setTimeout(() => {
      if (pending === entry) {
        pending = undefined
        void db.auth.signOut({ scope: 'local' }).catch(() => {})
      }
    }, 300000).unref()
    return { ticket, qr: enrollment.data.totp.qr_code }
  } catch (err) {
    if (auth.data.session && !(invite && err instanceof ApiError && err.code === 'PASSWORD'))
      await db.auth.signOut({ scope: 'local' })
    throw err
  }
}

export async function signIn({ email, password, code }: Login) {
  const db = client()
  const result = await db.auth.signInWithPassword({ email, password })
  const user = result.data.user
  const factor = user?.factors?.find((f) => f.factor_type === 'totp' && f.status === 'verified')
  if (!user || user.id !== configuration().NEXUS_OWNER_ID || !factor) {
    if (result.data.session) await db.auth.signOut({ scope: 'local' })
    throw new ApiError(result.error?.status === 429 ? 'LIMIT' : 'AUTH')
  }
  const { data, error } = await db.auth.mfa.challengeAndVerify({ factorId: factor.id, code })
  if (error || !data) {
    await db.auth.signOut({ scope: 'local' })
    throw new ApiError(error?.status === 429 ? 'LIMIT' : 'AUTH')
  }
  try {
    if (!(await remote(data.access_token))) throw new ApiError('DENIED')
    return ownerSession(data.access_token, data.refresh_token, data.expires_in)
  } catch (e) {
    await db.auth.signOut({ scope: 'local' })
    throw e
  }
}

async function rotateOwnerSession(request: NextRequest) {
  const refreshToken = request.cookies.get(refreshCookieName)?.value
  if (!refreshToken) throw new ApiError('AUTH')
  const { data, error } = await client().auth.refreshSession({ refresh_token: refreshToken })
  if (error?.status === 429) throw new ApiError('LIMIT')
  if (error && (!error.status || error.status >= 500)) throw new ApiError('UNAVAILABLE')
  if (error || !data.session) throw new ApiError('AUTH')
  const session = data.session
  if (!(await remote(session.access_token))) throw new ApiError('DENIED')
  return ownerSession(session.access_token, session.refresh_token, session.expires_in)
}

export async function refreshOwnerSession(request: NextRequest) {
  if (isLab(request)) throw new ApiError('AUTH')
  const token = request.cookies.get(cookieName)?.value
  if (token) {
    try {
      if (!(await remote(token))) throw new ApiError('DENIED')
      return null // A different tab may already have renewed the shared cookies.
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'AUTH')) throw error
    }
  }
  return rotateOwnerSession(request)
}

export async function signOut(request: NextRequest) {
  if (isLab(request)) return
  let token = request.cookies.get(cookieName)?.value
  if (!token && request.cookies.has(refreshCookieName)) {
    try {
      token = (await rotateOwnerSession(request)).token
    } catch (error) {
      if (!(error instanceof ApiError && (error.code === 'AUTH' || error.code === 'DENIED'))) throw error
    }
  }
  if (token) {
    const { error } = await client().auth.admin.signOut(token, 'local')
    if (error && error.status !== 401 && error.status !== 403) throw new ApiError('UNAVAILABLE')
  }
}
