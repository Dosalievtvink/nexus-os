import Link from 'next/link'
import { useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { eventNames, type Dashboard } from '@nexus/core'
import { cardPath, type CardResult, type CardWrite } from '@nexus/core/directory'
import { api } from './api'

const signalTypes: Partial<Record<string, string>> = {
  'deployment.failed': 'Предупреждение',
  'device.disconnected': 'Предупреждение',
  'device.threshold.critical': 'Критическое',
  'backup.failed': 'Критическое',
}

type Props = {
  data: Dashboard
  offline: boolean
  unavailable: boolean
  loading: boolean
  onRefresh: () => Promise<void>
}

type RadarEvent = Dashboard['events'][number]
const eventSource = (id: string) => '/events#event-' + id

// A namespace prevents this request ID from colliding with other CORE operations.
async function saveKey(id: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('nexus/radar/v1:' + id)))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
}

export function Radar({ data, offline, unavailable, loading, onRefresh }: Props) {
  const [saved, setSaved] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<string | null>(null)
  const [saveError, setSaveError] = useState('')
  const saving = useRef(false)
  async function save(event: RadarEvent) {
    if (saving.current || offline || saved[event.id]) return
    saving.current = true
    setPending(event.id)
    setSaveError('')
    try {
      const command: CardWrite = {
        kind: 'document', action: 'create', request_id: await saveKey(event.id), project_id: null,
        fields: {
          title: eventNames[event.type] ?? event.type,
          category: 'Сигналы «Радара»',
          folder: 'Радар',
          tags: ['radar-signal'],
          url: 'https://nexusosv1.vercel.app' + eventSource(event.id),
          notes: 'Событие NEXUS: ' + event.type + '\nВремя: ' + new Date(event.created_at).toISOString(),
        },
      }
      const result = await api<CardResult>('documents', 'POST', command)
      setSaved((previous) => ({ ...previous, [event.id]: result.id }))
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Не удалось сохранить сигнал.')
    } finally {
      saving.current = false
      setPending(null)
    }
  }
  const seen = new Set<string>()
  const signals = data.events.slice(0, 20).filter((event) => {
    if (!Object.hasOwn(signalTypes, event.type) || seen.has(event.id)) return false
    seen.add(event.id)
    return true
  })
  const format = (time: string) => new Date(time).toLocaleString('ru-RU', {
    timeZone: data.settings.timezone, dateStyle: 'short', timeStyle: 'medium',
  })
  return (
    <div className="workRoot stack">
      <div className="workTitle">
        <div>
          <h1>Радар</h1>
          <p className="muted">Важные сигналы из последних 20 событий NEXUS.</p>
        </div>
        <button className="ghost" type="button" disabled={offline || loading} onClick={() => void onRefresh()}>
          Обновить радар
        </button>
      </div>
      <section className="card" aria-label="Сигналы радара">
        <p className="muted">Последнее успешное обновление: <time dateTime={data.fetchedAt}>{format(data.fetchedAt)}</time></p>
        {(offline || unavailable) && <p className="notice">Источник недоступен. Показаны последние полученные данные.</p>}
        {data.local && <p className="muted">Локальная тестовая среда.</p>}
        {saveError && <p className="error" role="alert">{saveError}</p>}
        {signals.map((event) => (
          <article key={event.id} className="event">
            <span className="recordIcon"><CircleAlert size={16} /></span>
            <div>
              <strong>{eventNames[event.type] ?? event.type}</strong>
              <small>{signalTypes[event.type]} · <time dateTime={event.created_at}>{format(event.created_at)}</time></small>
              <div className="buttons">
                <Link className="action" href={eventSource(event.id)}>Источник в журнале</Link>
                {saved[event.id] ? (
                  <Link className="action" href={cardPath('document', saved[event.id])}>Открыть в Vault и привязать</Link>
                ) : (
                  <button className="ghost" type="button" disabled={offline || pending !== null} onClick={() => void save(event)}>
                    {pending === event.id ? 'Сохраняю…' : 'Сохранить в Vault'}
                  </button>
                )}
              </div>
            </div>
          </article>
        ))}
        {!signals.length && <p className="empty">В полученных событиях важных сигналов нет.</p>}
      </section>
    </div>
  )
}
