import { useEffect, useState, useRef, type FormEvent } from 'react'
import { Save, X } from 'lucide-react'
import { timezones, type Dashboard } from '@nexus/core'
import {
  capabilities,
  capabilityNames,
  deviceFields,
  configFields,
  type Capability,
  type Device,
  type DeviceCommand,
  type DeviceReceipt,
} from '@nexus/core/devices'

export type DeviceEditorState = { mode: 'create' } | { mode: 'edit' | 'policy' | 'configure'; device: Device }
type Props = {
  editor: DeviceEditorState
  data: Dashboard
  projectId?: string
  disabled: boolean
  execute: (cmd: DeviceCommand) => Promise<DeviceReceipt>
  close: (created?: string) => void
}
const titles = {
  create: 'Новое устройство',
  edit: 'Изменить устройство',
  policy: 'Возможности и права',
  configure: 'Новая конфигурация',
}

function Policy({ device }: { device: Device }) {
  const [supported, setSupported] = useState(device.capabilities)
  const [allowed, setAllowed] = useState(device.allowed)
  function toggle(items: Capability[], cap: Capability) {
    return items.includes(cap) ? items.filter((item) => item !== cap) : [...items, cap]
  }
  return (
    <>
      <p className="muted">
        Отметьте функции устройства. Разрешения для Gateway действуют отдельно. Для проверки связи нужны
        «Команды» и «Подтверждения».
      </p>
      <div className="devicePolicy">
        <small>Функция</small>
        <small>Есть</small>
        <small>Разрешить</small>
        {capabilities.map((cap) => (
          <div key={cap}>
            <span>
              {capabilityNames[cap]}
              <small>{cap}</small>
            </span>
            <label>
              <input
                type="checkbox"
                name="capabilities"
                value={cap}
                aria-label={'Есть · ' + capabilityNames[cap]}
                checked={supported.includes(cap)}
                onChange={() => {
                  setSupported(toggle(supported, cap))
                  setAllowed(allowed.filter((item) => item !== cap))
                }}
              />
            </label>
            <label>
              <input
                type="checkbox"
                name="allowed"
                value={cap}
                aria-label={'Разрешить · ' + capabilityNames[cap]}
                disabled={!supported.includes(cap)}
                checked={allowed.includes(cap)}
                onChange={() => setAllowed(toggle(allowed, cap))}
              />
            </label>
          </div>
        ))}
      </div>
      <button className="ghost" type="button" disabled={!allowed.length} onClick={() => setAllowed([])}>
        Снять все разрешения
      </button>
    </>
  )
}

function Configuration({ device, timezone }: { device: Device; timezone: string }) {
  const [version, choose] = useState(device.config_version)
  const base = device.configs.find((c) => c.version === version)
  return (
    <>
      <p className="muted">
        Версия {1 + (device.config_version ?? 0)} сохранится в реестре. Отправка на устройство пока
        недоступна.
      </p>
      {device.configs.length > 0 && (
        <label>
          Взять за основу
          <select value={version ?? ''} onChange={(e) => choose(Number(e.target.value))}>
            {device.configs.map((c) => (
              <option key={c.version} value={c.version}>
                Версия {c.version} · {new Date(c.created_at).toLocaleString('ru-RU', { timeZone: timezone })}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="stack" key={version}>
        <label>
          Интервал проверки связи, с
          <input
            type="number"
            name="heartbeat"
            min={5}
            max={3600}
            required
            defaultValue={base?.heartbeat_seconds ?? 30}
          />
        </label>
        {device.capabilities.includes('telemetry') && (
          <label>
            Интервал телеметрии, с
            <input
              type="number"
              min={1}
              max={86400}
              name="report"
              placeholder="Не задан"
              defaultValue={base?.report_seconds ?? ''}
            />
          </label>
        )}
        <label>
          Часовой пояс
          <select name="timezone" defaultValue={base?.timezone ?? timezone}>
            {timezones.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
      </div>
    </>
  )
}

function command(editor: DeviceEditorState, form: FormData): DeviceCommand | null {
  const get = (k: string) => String(form.get(k) ?? '').trim()
  if (editor.mode === 'policy') {
    const { id, revision, name } = editor.device
    const supported = capabilities.filter((c) => form.getAll('capabilities').includes(c))
    const allowed = capabilities.filter((c) => form.getAll('allowed').includes(c))
    const added = allowed.filter((c) => !editor.device.allowed.includes(c))
    if (
      added.length &&
      !window.confirm(
        'Выдать устройству «' + name + '» права на обмен? ' + added.map((c) => capabilityNames[c]).join(', '),
      )
    )
      return null
    return { action: 'policy', id, revision, capabilities: supported, allowed, confirm: added.length > 0 }
  }
  if (editor.mode === 'configure') {
    const { id, revision } = editor.device
    return {
      action: 'configure',
      id,
      revision,
      fields: configFields.parse({
        heartbeat_seconds: Number(get('heartbeat')),
        report_seconds: get('report') ? Number(get('report')) : null,
        timezone: get('timezone'),
      }),
    }
  }
  const fields = deviceFields.parse({
    name: get('name'),
    controller: get('controller'),
    firmware: get('firmware'),
    url: get('url') || null,
  })
  if (editor.mode === 'create') return { action: 'create', fields, project_id: get('project') || null }
  return { action: 'update', id: editor.device.id, revision: editor.device.revision, fields }
}

export function DeviceEditor({ editor, data, projectId, disabled, execute, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, fail] = useState('')
  const [saving, setSaving] = useState(false)
  const d = editor.mode === 'create' ? undefined : editor.device
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (disabled || saving) return
    let cmd
    try {
      cmd = command(editor, new FormData(e.currentTarget))
    } catch {
      fail('Проверьте значения полей. Ссылка должна использовать HTTPS без данных для входа.')
      return
    }
    if (!cmd) return
    setSaving(true)
    fail('')
    try {
      const result = await execute(cmd)
      close(cmd.action === 'create' ? result.id : undefined)
    } catch (err) {
      setSaving(false)
      fail(err instanceof Error ? err.message : 'Не удалось сохранить изменения')
    }
  }
  return (
    <dialog
      ref={ref}
      className="drawer workEditor cardEditor"
      aria-label={titles[editor.mode]}
      onClose={() => close()}
      onCancel={(e) => {
        if (saving) e.preventDefault()
      }}
    >
      <div className="row">
        <h2>{titles[editor.mode]}</h2>
        <button className="icon" disabled={saving} aria-label="Закрыть" onClick={() => ref.current?.close()}>
          <X size={18} />
        </button>
      </div>
      <form onSubmit={save}>
        <fieldset className="stack" disabled={saving}>
          {editor.mode === 'policy' ? (
            <Policy device={editor.device} />
          ) : editor.mode === 'configure' ? (
            <Configuration device={editor.device} timezone={data.settings.timezone} />
          ) : (
            <>
              {d && d.projects.length > 1 && (
                <p className="notice">Изменения будут видны во всех связанных проектах.</p>
              )}
              <label>
                Название устройства
                <input name="name" required autoFocus maxLength={120} defaultValue={d?.name} />
              </label>
              <label>
                Модель контроллера
                <input name="controller" maxLength={120} defaultValue={d?.controller} />
              </label>
              <label>
                Версия прошивки
                <input name="firmware" maxLength={80} defaultValue={d?.firmware} />
              </label>
              <label>
                Ссылка HTTPS
                <input type="url" name="url" maxLength={600} defaultValue={d?.url ?? ''} />
              </label>
              {!d && (
                <>
                  <label>
                    Проект
                    <select name="project" defaultValue={projectId ?? ''}>
                      <option value="">Без проекта</option>
                      {data.projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="muted">
                    Система назначит ID автоматически. Обмен данными по умолчанию запрещён.
                  </p>
                </>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {disabled && !saving && <p role="status">Сохранение временно недоступно</p>}
          <button className="primary" type="submit" disabled={disabled || saving}>
            <Save size={16} />
            {saving ? 'Сохранение…' : editor.mode === 'configure' ? 'Сохранить версию' : 'Сохранить'}
          </button>
        </fieldset>
      </form>
    </dialog>
  )
}
