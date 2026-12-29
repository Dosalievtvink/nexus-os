import { createHash } from 'node:crypto'
import { z } from 'zod'
import { NextResponse, type NextRequest } from 'next/server'
import { commandFilter, commandRequest, scadaFilter, deviceFilter, deviceWrite } from '@nexus/core/devices'
import { cardFilter, cardWrite, uploadLimit } from '@nexus/core/directory'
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
  documentBucket,
  cookieName,
  refreshCookieName,
  refreshOwnerSession,
  isLab,
  signIn,
  signOut,
  setupOwner,
} from '@/lib/access'

export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ resource: string }> }
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/',
}

function clearAccess(response: NextResponse) {
  for (const name of [cookieName, refreshCookieName])
    response.cookies.set(name, '', { ...cookieOptions, maxAge: 0 })
}

function sessionReply(session: NonNullable<Awaited<ReturnType<typeof refreshOwnerSession>>>) {
  const response = reply({ ok: true })
  response.cookies.set(cookieName, session.token, { ...cookieOptions, maxAge: session.maxAge })
  response.cookies.set(refreshCookieName, session.refreshToken, { ...cookieOptions, maxAge: session.refreshMaxAge })
  return response
}
const writes = [
  ['PUT settings', settingsSchema],
  ['PUT layout', layoutChangeSchema],
  ['PUT notifications', markSchema],
  ['PUT channels', channelChangeSchema],
] as const
const counters = {
  login: { start: 0, count: 0 },
  refresh: { start: 0, count: 0 },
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

const fileId = /^[a-f0-9]{64}_[a-zA-Z0-9_-]{1,180}\.(pdf|png|jpg|txt|md)$/
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
async function vault(request: NextRequest) {
  const upload = request.method === 'POST'
  limit(upload ? 'write' : 'read', upload ? 20 : 120)
  if (upload) checkOrigin(request)
  const params = request.nextUrl.searchParams
  const doc = params.get('document') ?? ''
  const file = params.get('file')
  if (
    !z.uuid().safeParse(doc).success ||
    params.size !== (file === null ? 1 : 2) ||
    (upload && file !== null) ||
    (file !== null && !fileId.test(file))
  )
    throw new ApiError('INVALID')
  const { bucket, prefix } = await documentBucket(request, doc)
  if (upload) {
    const size = Number(request.headers.get('content-length'))
    if (!Number.isInteger(size) || size <= 0 || size > uploadLimit || !request.body)
      throw new ApiError('INVALID')
    let name: string
    try {
      name = decodeURIComponent(request.headers.get('x-filename') ?? '').normalize('NFC')
    } catch {
      throw new ApiError('INVALID')
    }
    if (!/^[\p{L}\p{N}_ .()-]+\.(pdf|png|jpg|txt|md)$/iu.test(name) || Buffer.byteLength(name) > 128)
      throw new ApiError('INVALID')
    const ext = name.split('.').at(-1)!.toLowerCase()
    const reader = request.body.getReader()
    const bytes = Buffer.alloc(size)
    let n = 0
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (n + chunk.value.length > size) {
        await reader.cancel()
        throw new ApiError('INVALID')
      }
      bytes.set(chunk.value, n)
      n += chunk.value.length
    }
    const magic =
      ext === 'pdf' ? '255044462d' : ext === 'png' ? '89504e470d0a1a0a' : ext === 'jpg' ? 'ffd8ff' : ''
    if (
      n !== size ||
      !bytes.subarray(0, 8).toString('hex').startsWith(magic) ||
      ((ext === 'txt' || ext === 'md') &&
        (bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes)))
    )
      throw new ApiError('INVALID')
    const hash = createHash('sha256').update(bytes).digest('hex')
    const key = hash + '_' + Buffer.from(name).toString('base64url') + '.' + ext
    const contentType =
      ext === 'png'
        ? 'image/png'
        : ext === 'jpg'
          ? 'image/jpeg'
          : ext === 'txt' || ext === 'md'
            ? 'text/plain'
            : 'application/pdf'
    const result = await bucket.upload(prefix + '/' + key, bytes, {
      contentType,
      upsert: false,
      cacheControl: '0',
    })
    if (
      result.error &&
      !['Duplicate', 'KeyAlreadyExists', 'ResourceAlreadyExists'].includes(result.error.name) &&
      (!('statusCode' in result.error) || String(result.error.statusCode) !== '409')
    )
      throw new ApiError('UNAVAILABLE')
    return reply({ file: key, created: !result.error }, result.error ? 200 : 201)
  }
  if (file !== null) {
    const { data, error } = await bucket.download(prefix + '/' + file)
    if (error || !data) throw new ApiError('MISSING')
    if (
      data.size > 5 * 1024 * 1024 ||
      createHash('sha256')
        .update(Buffer.from(await data.arrayBuffer()))
        .digest('hex') !== file.slice(0, 64)
    )
      throw new ApiError('UNAVAILABLE')
    const name = Buffer.from(file.slice(65, file.lastIndexOf('.')), 'base64url').toString()
    return new NextResponse(data, {
      headers: {
        ...privateHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    })
  }
  const { data, error } = await bucket.list(prefix, {
    limit: 100,
    sortBy: { column: 'created_at', order: 'desc' },
  })
  if (error) throw new ApiError('UNAVAILABLE')
  return reply(
    data
      .filter((x) => fileId.test(x.name))
      .map((x) => ({
        key: x.name,
        created: x.created_at,
        name: Buffer.from(x.name.slice(65, x.name.lastIndexOf('.')), 'base64url').toString(),
        size: x.metadata?.size,
      })),
  )
}

async function handle(request: NextRequest, context: Context) {
  const { resource } = await context.params
  const action = request.method + ' ' + resource
  const logout = action === 'DELETE session'
  let clearCookie = false
  try {
    if (action === 'GET files' || action === 'POST files') return await vault(request)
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
    if (action === 'GET scada') {
      limit('read', 180)
      const params = request.nextUrl.searchParams
      const input = scadaFilter.safeParse(Object.fromEntries(params))
      if (!input.success || params.size !== 2) throw new ApiError('INVALID')
      return reply(await readOrWrite(request, { scada: input.data }))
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
      const parsed = commandRequest.safeParse(await body(request))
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
      return sessionReply(await signIn(parsed.data))
    }
    if (action === 'POST refresh') {
      if (!request.cookies.has(refreshCookieName)) throw new ApiError('AUTH')
      limit('refresh', 20)
      const session = await refreshOwnerSession(request)
      return session ? sessionReply(session) : reply({ ok: true })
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
