import type { Change, Login, MarkChange } from '@nexus/core'
export class Failure extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
async function withSessionLock<T>(action: () => Promise<T>): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks
    ? await navigator.locks.request('nexus-owner-session', action)
    : await action()
}

let pendingRefresh: Promise<Response> | null = null
function refreshOnce() {
  if (!pendingRefresh) {
    pendingRefresh = withSessionLock(() => fetch('/api/v1/refresh', {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })).finally(() => { pendingRefresh = null })
  }
  return pendingRefresh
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
    const send = () => fetch('/api/v1/' + path, {
      method,
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    let res = path === 'session' ? await withSessionLock(send) : await send()
    // AUTH is returned by the server before a protected operation runs.
    if (res.status === 401 && path !== 'session' && path !== 'setup') {
      const decoded = await res.clone().json()
      if (decoded.error?.code === 'AUTH') {
        const refresh = await refreshOnce()
        // Retry only once, after the new HttpOnly cookies have arrived.
        res = refresh.ok ? await send() : refresh.clone()
      }
    }
    const data = await res.json()
    if (!res.ok) throw new Failure(data.error.code, data.error.message)
    return data as T
  } catch (e) {
    if (e instanceof Failure) throw e
    throw new Failure('NETWORK', 'Нет ответа от сервера. Проверьте соединение.')
  }
}
