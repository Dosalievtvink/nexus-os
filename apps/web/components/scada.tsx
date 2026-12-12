import { useState, useEffect } from 'react'
import type { Device, DeviceCommand, ScadaPage } from '@nexus/core/devices'
import { api } from './api'

function download(d: Device, page: ScadaPage, hours: string) {
  const lines = [
    'UTC,samples,rssi_min_dBm,rssi_avg_dBm,rssi_max_dBm,heap_min_B,heap_avg_B,heap_max_B',
    ...page.points.map((p) => [p.bucket, p.n, p.lo, p.avg, p.hi, p.low, p.mean, p.high].join(',')),
  ]
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  link.download = 'scada-' + d.id + '-' + hours + 'h.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
function Plot({
  page,
  heap,
  threshold,
  hours,
}: {
  page: ScadaPage
  heap: boolean
  threshold: number | null
  hours: number
}) {
  const min = heap ? page.low : page.lo,
    max = heap ? page.high : page.hi,
    avg = heap ? page.mean : page.avg
  if (min === null || max === null) return null
  const lo = Math.min(min, threshold ?? min),
    hi = Math.max(max, threshold ?? max)
  const y = (value: number) => (hi === lo ? 54 : 98 - (88 * (value - lo)) / (hi - lo))
  const unit = heap ? 'Б' : 'dBm'
  const start = Math.floor(Date.now() / (hours * 30000)) - 120
  const points = page.points.map((p) => ({
    x: 4 + Math.max(0, Math.min(120, Math.round(Date.parse(p.bucket) / (hours * 30000)) - start)) * 4,
    y: y(heap ? p.mean : p.avg),
    top: y(heap ? p.high : p.hi),
    bottom: y(heap ? p.low : p.lo),
    p,
  }))
  return (
    <div>
      <strong>
        {heap ? 'Свободная память' : 'RSSI'} · {avg} {unit}
      </strong>
      <svg
        role="img"
        aria-label={heap ? 'История памяти' : 'История уровня сигнала'}
        width="100%"
        viewBox="0 0 488 108"
      >
        {[10, 54, 98].map((v) => (
          <path key={v} d={'M4 ' + v + ' H484'} stroke="var(--line)" />
        ))}
        {threshold !== null && (
          <path d={'M4 ' + y(threshold) + ' H484'} stroke="#ff9973" strokeDasharray="5 4" />
        )}
        <path
          d={points.map(({ x, y }, i) => (i && x - points[i - 1].x <= 8 ? 'L' : 'M') + x + ' ' + y).join(' ')}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
        />
        {points.map(({ x, y, top, bottom, p }) => (
          <g key={p.bucket}>
            <title>
              {new Date(p.bucket).toLocaleString('ru-RU')} · {heap ? p.mean : p.avg} {unit} · {p.n} изм.
            </title>
            <path d={'M' + x + ' ' + top + ' V' + bottom} stroke="var(--muted)" />
            <circle cx={x} cy={y} r={2.5} fill="var(--accent)" />
          </g>
        ))}
      </svg>
      <div className="row">
        <small>
          −{hours} ч · мин. {min}
        </small>
        <small>макс. {max} · сейчас</small>
      </div>
    </div>
  )
}
export function Scada({
  d,
  disabled,
  run,
}: {
  d: Device
  disabled: boolean
  run: (cmd: DeviceCommand) => Promise<void>
}) {
  const [hours, setHours] = useState('24')
  const [page, set] = useState<ScadaPage>()
  const [error, fail] = useState('')
  const [nonce, retry] = useState(0)
  useEffect(() => {
    let active = true
    api<ScadaPage>('scada?id=' + d.id + '&hours=' + hours)
      .then((result) => {
        if (active) {
          set(result)
          fail('')
        }
      })
      .catch((e) => {
        if (active) {
          set(undefined)
          fail(e.message)
        }
      })
    return () => {
      active = false
    }
  }, [hours, d.id, d.measured_at, nonce])
  const stale =
    d.connection !== 'online' ||
    !d.measured_at ||
    Date.now() - Date.parse(d.measured_at) > Math.max(180, (d.configs[0]?.report_seconds ?? 60) * 3) * 1000
  return (
    <section className="card stack scada">
      <div className="row">
        <h2>SCADA</h2>
        <div className="buttons">
          <select
            aria-label="Период измерений"
            value={hours}
            onChange={(e) => {
              set(undefined)
              setHours(e.target.value)
            }}
          >
            <option value="1">1 час</option>
            <option value="24">Сутки</option>
            <option value="168">7 дней</option>
          </select>
          <button className="ghost" onClick={() => retry((v) => v + 1)}>
            Обновить
          </button>
          <button
            className="ghost"
            title="Агрегированные измерения в UTC"
            disabled={!page?.count}
            onClick={() => page && download(d, page, hours)}
          >
            CSV
          </button>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {d.alarm && (
        <p className="error" role="alert">
          Показатели ниже заданного порога. Ожидается новый замер.
        </p>
      )}
      {stale && !!page?.count && <p className="notice">Данные устарели. Показана история измерений.</p>}
      {page?.count ? (
        <>
          <div className="scadaPlots">
            <Plot page={page} heap={false} hours={Number(hours)} threshold={d.rssi_min} />
            <Plot page={page} heap hours={Number(hours)} threshold={d.heap_min} />
          </div>
          <small>
            Измерений · {page.count} · Среднее за период. График и CSV по интервалам {Number(hours) * 30} с.
          </small>
          <details>
            <summary>Последние измерения · до 20</summary>
            {page.latest.map((r, i) => (
              <div className="row" key={i}>
                <small>{new Date(r.measured_at).toLocaleString('ru-RU')}</small>
                <span>
                  {r.rssi} dBm · {r.free_heap} Б
                </span>
              </div>
            ))}
          </details>
        </>
      ) : page ? (
        <small>Нет измерений за выбранный период</small>
      ) : (
        !error && <small>Чтение телеметрии…</small>
      )}
      {!d.archived_at && (
        <form
          className="workToolbar"
          key={d.revision}
          onSubmit={(e) => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            const value = (name: string) => (fields.get(name) ? Number(fields.get(name)) : null)
            void run({
              id: d.id,
              revision: d.revision,
              action: 'limits',
              rssi_min: value('rssi'),
              heap_min: value('heap'),
            })
          }}
        >
          <label>
            Мин. RSSI, dBm
            <input
              type="number"
              name="rssi"
              defaultValue={d.rssi_min ?? ''}
              min="-127"
              max="0"
              placeholder="Выкл."
            />
          </label>
          <label>
            Мин. памяти, Б
            <input
              type="number"
              name="heap"
              defaultValue={d.heap_min ?? ''}
              min="0"
              max="4294967295"
              placeholder="Выкл."
            />
          </label>
          <button className="ghost" disabled={disabled}>
            Сохранить пороги
          </button>
        </form>
      )}
    </section>
  )
}
