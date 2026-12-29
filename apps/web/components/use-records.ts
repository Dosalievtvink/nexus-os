import { useCallback, useEffect, useRef, useState } from 'react'
import { Failure } from './api'

// Refresh a subview with the dashboard, keeping the previous read on a transient failure.
export function useRecords<T, C, R>(
  fetchedAt: string,
  reload: () => Promise<void>,
  load: () => Promise<T>,
  send: (command: C, key: string) => Promise<R>,
  isInteracting?: () => boolean,
) {
  const [rows, setRows] = useState<T>()
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  const pending = useRef<{ key: string; body: string } | undefined>(undefined)
  const lock = useRef(false)
  const loaded = useRef(false)
  const reading = useRef(0)
  const lastBackground = useRef(0)
  const mayRefresh = useCallback(
    () => !lock.current && !isInteracting?.() && navigator.onLine && document.visibilityState === 'visible',
    [isInteracting],
  )
  const read = useCallback(async (background = false) => {
    if (background) {
      // Coalesce focus/visibility with the timer, and let a foreground read finish first.
      if (reading.current || !mayRefresh() || Date.now() - lastBackground.current < 5000) return
      lastBackground.current = Date.now()
    }
    const token = ++seq.current
    reading.current++
    try {
      const next = await load()
      if (seq.current === token && (!background || mayRefresh())) {
        loaded.current = true
        setRows(next)
        setReadError('')
      }
    } catch (e) {
      if (token !== seq.current || (background && !mayRefresh())) return
      if (e instanceof Failure && ['AUTH', 'DENIED', 'MISSING', 'CONFIG'].includes(e.code)) {
        setRows(undefined)
      } else if (background) return // Keep the last successful read on transient failures.
      setReadError(e instanceof Error ? e.message : 'Не удалось загрузить данные')
    } finally {
      reading.current--
    }
  }, [load, mayRefresh])
  const refresh = useCallback(() => read(), [read])
  useEffect(() => {
    if (!lock.current) void read(Boolean(isInteracting && loaded.current))
  }, [read, fetchedAt, isInteracting])
  useEffect(() => {
    if (!isInteracting) return
    const check = () => { void read(true) }
    const timer = window.setInterval(check, 15000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [isInteracting, read])
  useEffect(
    () => () => {
      seq.current++
    },
    [],
  )
  async function execute(command: C) {
    if (lock.current) throw new Error('Дождитесь завершения записи.')
    lock.current = true
    seq.current++ // A read started before a local write must not replace its result.
    setBusy(true)
    try {
      const body = JSON.stringify(command)
      if (pending.current?.body !== body) pending.current = { key: crypto.randomUUID(), body }
      const result = await send(command, pending.current.key)
      pending.current = undefined
      await Promise.all([refresh(), reload()])
      return result
    } catch (e) {
      if (
        e instanceof Failure &&
        [
          'GRAPH_CONFLICT',
          'CARD_CONFLICT',
          'DEVICE_CONFLICT',
          'ALREADY_LINKED',
          'PROJECT_CONFLICT',
          'STOCK_CONFLICT',
          'MISSING',
          'ARCHIVED',
          'AUTH',
          'DENIED',
        ].includes(e.code)
      ) {
        await Promise.all([refresh(), reload()])
      }
      throw e
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return { rows, busy, readError, refresh, execute }
}
