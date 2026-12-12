import { NextResponse, type NextRequest } from 'next/server'
import { commandFilter, pingRequest, deviceFilter, deviceWrite } from '@nexus/core/devices'
import { cardFilter, cardWrite } from '@nexus/core/directory'
import { exploreRead, graphWrite } from '@nexus/core/graph'
import { interactionFilter, relationFilter } from '@nexus/core/interactions'
import { inventoryWrite, inventoryFilter } from '@nexus/core/arsenal'
import { projectWriteSchema, taskWriteSchema, workFilter } from '@nexus/core/projects'
import {
  settingsSchema,
  loginSchema,
  layoutChangeSchema,
  channelChangeSchema,
  markSchema,
  filterSchema,
} from '@nexus/core'
import {
  ApiError,
  errors,
  readOrWrite,
  checkOrigin,
  cookieName,
  isLab,
  signIn,
  signOut,
  setupOwner,
} from '@/lib/access'

export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ resource: string }> }
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

function clearAccess(response: NextResponse) {
  response.cookies.set(cookieName, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  })
}
const writes = [
  ['PUT settings', settingsSchema],
  ['PUT layout', layoutChangeSchema],
  ['PUT notifications', markSchema],
  ['PUT channels', channelChangeSchema],
] as const
const counters = {
  login: { start: 0, count: 0 },
  read: { start: 0, count: 0 },
  write: { start: 0, count: 0 },
}
function limit(key: keyof typeof counters, count: number) {
  const bucket = counters[key]
  if (Date.now() - bucket.start >= 60000) {
    bucket.start = Date.now()
    bucket.count = 0
  }
  if (++bucket.count > count) throw new ApiError('LIMIT')
}

async function body(request: NextRequest, maxSize = 4096) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    throw new ApiError('INVALID')
  const reader = request.body?.getReader()
  if (!reader) throw new ApiError('INVALID')
  const decoder = new TextDecoder()
  let bytes = 0,
    text = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxSize) {
      await reader.cancel()
      throw new ApiError('INVALID')
    }
    text += decoder.decode(value, { stream: true })
  }
  try {
    return JSON.parse(text + decoder.decode()) as unknown
  } catch {
    throw new ApiError('INVALID')
  }
}

async function handle(request: NextRequest, context: Context) {
  const { resource } = await context.params
  const action = request.method + ' ' + resource
  const logout = action === 'DELETE session'
  let clearCookie = false
  try {
    if (action === 'GET health') return reply({ status: 'ok' })
    if (action === 'GET dashboard') {
      limit('read', 180)
      return reply(await readOrWrite(request))
    }
    if (request.method === 'GET' && ['graph', 'timeline', 'search'].includes(resource)) {
      limit('read', 180)
      const params = request.nextUrl.searchParams
      const input = exploreRead.safeParse({ explore: resource, query: Object.fromEntries(params) })
      if (!input.success || new Set(params.keys()).size !== params.size) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, input.data))
    }
    if (request.method === 'GET' && (resource === 'interactions' || resource === 'relationships')) {
      limit('read', 180)
      const params = request.nextUrl.searchParams
      if (new Set(params.keys()).size !== params.size) throw new ApiError('INVALID')
      const query = Object.fromEntries(params)
      if (resource === 'interactions') {
        const input = interactionFilter.safeParse(query)
        if (!input.success) throw new ApiError('INVALID')
        return reply(await readOrWrite(request, { stream: resource, query: input.data }))
      }
      const input = relationFilter.safeParse(query)
      if (!input.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { stream: resource, query: input.data }))
    }
    if (action === 'GET notifications') {
      limit('read', 180)
      const parsed = filterSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
      if (!parsed.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, parsed.data))
    }
    if (action === 'GET commands') {
      limit('read', 180)
      const params = request.nextUrl.searchParams
      const query = commandFilter.safeParse(Object.fromEntries(params))
      if (!query.success || params.size !== 1) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { commands: 'read', id: query.data.id }))
    }
    if (action === 'GET devices') {
      limit('read', 180)
      const params = request.nextUrl.searchParams
      const query = deviceFilter.safeParse(Object.fromEntries(params))
      if (!query.success || new Set(params.keys()).size !== params.size) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { devices: 'read', query: query.data }))
    }
    if (action === 'POST setup' && (process.env.NODE_ENV !== 'development' || process.env.NEXUS_LAB_ROOT))
      throw new ApiError('DENIED')
    if (request.method !== 'GET') checkOrigin(request)
    if (action === 'POST setup') {
      limit('login', 10)
      return reply(await setupOwner(request, await body(request, 10240)))
    }
    if (action === 'POST commands') {
      limit('write', 60)
      const parsed = pingRequest.safeParse(await body(request))
      if (!parsed.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { commands: 'ping', command: parsed.data }), 202)
    }
    if (action === 'POST devices') {
      limit('write', 60)
      const command = deviceWrite.safeParse(await body(request, 4096))
      if (!command.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { devices: 'write', command: command.data }))
    }
    if (action === 'POST graph') {
      limit('write', 60)
      const command = graphWrite.safeParse(await body(request, 4096))
      if (!command.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { explore: 'write', command: command.data }))
    }
    if (resource === 'contacts' || resource === 'documents') {
      const kind = resource === 'contacts' ? 'contact' : 'document'
      if (request.method === 'GET') {
        limit('read', 180)
        const query = cardFilter.safeParse(Object.fromEntries(request.nextUrl.searchParams))
        if (!query.success) throw new ApiError('INVALID')
        return reply(await readOrWrite(request, { directory: 'read', kind, query: query.data }))
      }
      if (request.method === 'POST') {
        limit('write', 60)
        const command = cardWrite.safeParse(await body(request, 24576))
        if (!command.success || command.data.kind !== kind) throw new ApiError('INVALID')
        return reply(await readOrWrite(request, { directory: 'write', command: command.data }))
      }
    }
    if (action === 'GET components') {
      limit('read', 180)
      const query = inventoryFilter.safeParse(Object.fromEntries(request.nextUrl.searchParams))
      if (!query.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { inventory: 'read', query: query.data }))
    }
    if (action === 'POST components') {
      limit('write', 60)
      const command = inventoryWrite.safeParse(await body(request, 24576))
      if (!command.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { inventory: 'write', command: command.data }))
    }
    if (resource === 'projects' || resource === 'tasks') {
      if (request.method === 'GET') {
        limit('read', 180)
        const query = workFilter.safeParse(Object.fromEntries(request.nextUrl.searchParams))
        if (!query.success) throw new ApiError('INVALID')
        return reply(await readOrWrite(request, { list: resource, ...query.data }))
      }
      if (request.method === 'POST') {
        limit('write', 60)
        const schema = resource === 'projects' ? projectWriteSchema : taskWriteSchema
        const parsed = schema.safeParse(await body(request, 12288))
        if (!parsed.success) throw new ApiError('INVALID')
        return reply(await readOrWrite(request, parsed.data))
      }
    }
    const schema = writes.find(([key]) => key === action)?.[1]
    if (schema) {
      limit('write', 60)
      const parsed = schema.safeParse(await body(request))
      if (!parsed.success) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, parsed.data))
    }
    if (action === 'POST session' && !isLab(request)) {
      limit('login', 10)
      const parsed = loginSchema.safeParse(await body(request))
      if (!parsed.success) throw new ApiError('INVALID')
      const session = await signIn(parsed.data)
      const response = reply({ ok: true })
      response.cookies.set(cookieName, session.token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: session.maxAge,
      })
      return response
    }
    if (logout) {
      clearCookie = true
      await signOut(request)
      const response = reply({ ok: true })
      clearAccess(response)
      return response
    }
    throw new ApiError('MISSING')
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'UNAVAILABLE'
    const [status, message] = errors[code]
    const response = reply({ error: { code, message } }, status)
    if (clearCookie) clearAccess(response)
    return response
  }
}
export { handle as GET, handle as POST, handle as PUT, handle as DELETE }
