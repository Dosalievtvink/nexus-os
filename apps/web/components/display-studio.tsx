import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { eventNames, timezones } from '@nexus/core'
import { screenFields, type CommandStatus, type Device, type Screen } from '@nexus/core/devices'
import { api, Failure } from './api'

const modes = {
  clock: 'Часы',
  system: 'Состояние шлюза',
  telemetry: 'Телеметрия',
  message: 'Мой текст',
  cycle: 'Автосмена',
  sleep: 'Сон',
}
const initial: Screen = {
  mode: 'clock',
  text: '',
  brightness: 75,
  interval: 5,
  animation: false,
  timezone: 'Asia/Bishkek',
}
function Preview({ screen: s, d }: { screen: Screen; d?: Device }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const mode =
    s.mode === 'cycle'
      ? (['clock', 'system', 'telemetry'] as const)[Math.floor(now / 1000 / s.interval) % 3]
      : s.mode
  const clock = new Date(now).toLocaleTimeString('ru-RU', { timeZone: s.timezone })
  const lines =
    mode === 'message'
      ? [s.text.slice(0, 20), s.text.slice(20)]
      : mode === 'clock'
        ? [clock, new Date(now).toLocaleDateString('ru-RU', { timeZone: s.timezone })]
        : mode === 'system'
          ? ['NEXUS LINK', d?.gateway_online ? 'GATEWAY ONLINE' : 'NO GATEWAY']
          : mode === 'telemetry'
            ? ['RSSI ' + (d?.rssi ?? '—') + ' dBm', 'HEAP ' + (d?.last_heap ?? '—') + ' B']
            : []
  return (
    <svg className="oled" viewBox="0 0 128 64" aria-label="Симуляция OLED 128 на 64" role="img">
      <g fill="white" opacity={0.15 + s.brightness * 0.0085} fontSize="9" fontFamily="monospace">
        {lines.map((line, i) => (
          <text x="64" y={27 + i * 16} textAnchor="middle" key={i}>
            {line}
          </text>
        ))}
        {s.animation && lines.length > 0 && (
          <rect x={(Math.floor(now / 1000) % 31) * 4} y="60" width="4" height="2" />
        )}
      </g>
    </svg>
  )
}
export default function Studio({
  d,
  rows,
  disabled,
  refresh,
}: {
  d?: Device
  rows: Device[]
  disabled: boolean
  refresh: () => Promise<void>
}) {
  const [cfg, set] = useState<Screen>(d?.screens[0]?.screen ?? initial)
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const retry = useRef<{ body: string; key: string } | null>(null)
  const valid = screenFields.safeParse(cfg).success
  const pending = d?.last_command && ['queued', 'published', 'accepted'].includes(d.last_command.status)
  const permitted =
    d &&
    !d.archived_at &&
    d.allowed.includes('display') &&
    d.allowed.includes('command') &&
    d.allowed.includes('ack')
  async function send() {
    if (
      !d ||
      disabled ||
      !permitted ||
      !valid ||
      pending ||
      busy ||
      !window.confirm('Применить экран «' + modes[cfg.mode] + '» на устройстве «' + d.name + '»?')
    )
      return
    lock(true)
    fail('')
    const body = JSON.stringify(cfg)
    if (retry.current?.body !== body) retry.current = { body, key: crypto.randomUUID() }
    try {
      await api<CommandStatus>('commands', 'POST', {
        type: 'display.apply',
        deviceId: d.id,
        request_id: retry.current.key,
        screen: cfg,
      })
      retry.current = null
      await refresh()
    } catch (e) {
      if (e instanceof Failure && !['NETWORK', 'UNAVAILABLE'].includes(e.code)) retry.current = null
      fail(e instanceof Error ? e.message : 'Ошибка передачи')
    } finally {
      lock(false)
    }
  }
  return (
    <div className="stack">
      <div className="workTitle">
        <h1>Display Studio</h1>
        <Link className="action" href="/engineering/display-studio">
          Выбор устройства
        </Link>
      </div>
      {!d && (
        <div className="buttons">
          {rows
            .filter((x) => !x.archived_at && x.capabilities.includes('display'))
            .map((x) => (
              <Link key={x.id} className="ghost" href={'/engineering/display-studio?id=' + x.id}>
                {x.name}
              </Link>
            ))}
          <Link href="/engineering" className="action">
            Настроить устройства
          </Link>
        </div>
      )}
      <div className="directoryGrid">
        <section className="card stack">
          <h2>{d?.name ?? 'Симуляция'} · OLED 128×64</h2>
          <Preview screen={cfg} d={d} />
          <small>
            Предпросмотр · значения последнего замера. Фактическое применение подтверждает дисплей.
          </small>
          {d && !permitted && (
            <p className="notice">Для отправки нужны разрешения на дисплей, команды и подтверждения.</p>
          )}
          {d && (
            <Link className="action" href={'/engineering?id=' + d.id}>
              Связь и права устройства
            </Link>
          )}
          {d && !d.gateway_online && <small>Gateway недоступен. Срок команды 30 с.</small>}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {d && (
            <button
              className="primary"
              disabled={disabled || busy || !!pending || !permitted || !valid}
              onClick={() => void send()}
            >
              {pending ? 'Ждём ответа…' : 'Применить на устройстве'}
            </button>
          )}
        </section>
        <section className="card stack studio">
          <label>
            Источник и режим
            <select
              value={cfg.mode}
              onChange={(e) => set({ ...cfg, mode: e.target.value as Screen['mode'], text: '' })}
            >
              {Object.entries(modes).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {cfg.mode === 'message' && (
            <label>
              Сообщение · до 40 символов
              <input
                maxLength={40}
                value={cfg.text}
                onChange={(e) => set({ ...cfg, text: e.target.value })}
              />
              <small>
                Кириллица и печатные символы ASCII. Текст сохранится в истории. Не вводите секреты.
              </small>
            </label>
          )}
          <label>
            Контраст · {cfg.brightness}%
            <input
              type="range"
              min={1}
              max={100}
              value={cfg.brightness}
              onChange={(e) => set({ ...cfg, brightness: +e.target.value })}
            />
          </label>
          <label>
            Часовой пояс
            <select
              value={cfg.timezone}
              onChange={(e) => set({ ...cfg, timezone: e.target.value as Screen['timezone'] })}
            >
              {timezones.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Интервал автосмены · {cfg.interval} с
            <input
              type="range"
              min={1}
              max={60}
              value={cfg.interval}
              onChange={(e) => set({ ...cfg, interval: +e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={cfg.animation}
              onChange={(e) => set({ ...cfg, animation: e.target.checked })}
            />{' '}
            Анимация индикатора
          </label>
        </section>
      </div>
      {d && (
        <section className="card stack">
          <h2>История экранов</h2>
          {!d.screens.length && <small>Команд ещё нет</small>}
          {d.screens.map((c) => (
            <div className="row" key={c.commandId}>
              <div>
                <strong>
                  v{c.revision} · {modes[c.screen.mode]}
                </strong>{' '}
                · {new Date(c.createdAt).toLocaleString('ru-RU')}
                <p role="status">
                  <Link className="action" href={'/core/interactions?correlationId=' + c.commandId}>
                    {eventNames['display.' + c.status]}
                  </Link>
                </p>
              </div>
              <button className="ghost" onClick={() => set(c.screen)}>
                В редактор
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
