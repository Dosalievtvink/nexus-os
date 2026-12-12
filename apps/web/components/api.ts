import type { Change, Login, MarkChange } from '@nexus/core'
export class Failure extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
export async function api<T>(
  path: string,
  method = 'GET',
  body?:
    | Change
    | MarkChange
    | Login
    | {
        step: 'enroll'
        email: string
        password: string
        invite?: { access_token: string; refresh_token: string }
      }
    | { step: 'verify'; ticket: string; code: string }
    | import('@nexus/core/projects').WorkWrite
    | import('@nexus/core/arsenal').InventoryWrite
    | import('@nexus/core/devices').DeviceWrite
    | import('@nexus/core/devices').CommandRequest
    | import('@nexus/core/directory').CardWrite
    | import('@nexus/core/graph').GraphWrite,
): Promise<T> {
  try {
    const res = await fetch('/api/v1/' + path, {
      method,
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json()
    if (!res.ok) throw new Failure(data.error.code, data.error.message)
    return data as T
  } catch (e) {
    if (e instanceof Failure) throw e
    throw new Failure('NETWORK', 'Нет ответа от сервера. Проверьте соединение.')
  }
}
