import { useCallback, useEffect, useRef, useState } from 'react'
import { Failure } from './api'

// Refresh a subview with the dashboard, keeping the previous read on a transient failure.
export function useRecords<T, C, R>(
  fetchedAt: string,
  reload: () => Promise<void>,
  load: () => Promise<T>,
  send: (command: C, key: string) => Promise<R>,
) {
  const [rows, setRows] = useState<T>()
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  const pending = useRef<{ key: string; body: string } | undefined>(undefined)
  const lock = useRef(false)
  const refresh = useCallback(async () => {
    const token = ++seq.current
    try {
      const next = await load()
      if (seq.current === token) {
        setRows(next)
        setReadError('')
      }
    } catch (e) {
      if (token !== seq.current) return
      if (e instanceof Failure && ['AUTH', 'DENIED', 'MISSING', 'CONFIG'].includes(e.code)) setRows(undefined)
      setReadError(e instanceof Error ? e.message : 'Не удалось загрузить данные')
    }
  }, [load])
  useEffect(() => {
    if (!lock.current) void refresh()
  }, [refresh, fetchedAt])
  useEffect(
    () => () => {
      seq.current++
    },
    [],
  )
  async function execute(command: C) {
    if (lock.current) throw new Error('Дождитесь завершения записи.')
    lock.current = true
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
