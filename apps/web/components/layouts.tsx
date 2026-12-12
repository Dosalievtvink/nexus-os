import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Copy,
  EyeOff,
  LayoutGrid,
  Plus,
  RectangleHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { layoutSchema, widgets, type Dashboard, type Layout, type Widget, type Change } from '@nexus/core'

export type Update = (edit: Change) => Promise<void>
export function activeProfile(layout: Layout) {
  return layout.profiles.find((p) => p.id === layout.active)!
}

export function LayoutEditor({
  data,
  save,
  close,
  disabled,
}: {
  data: Dashboard
  save: Update
  close: () => void
  disabled: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [revision, setRevision] = useState(data.settings.revision)
  const [layout, setLayout] = useState(data.layout)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const profile = activeProfile(layout)
  const list = profile.widgets
  const available = (Object.keys(widgets) as Widget['id'][]).filter((id) => !list.some((w) => w.id === id))
  const outdated = revision !== data.settings.revision
  const valid = layoutSchema.safeParse(layout).success
  const changed = JSON.stringify(data.layout) !== JSON.stringify(layout)
  function update(fields: Partial<typeof profile>) {
    setLayout({
      ...layout,
      profiles: layout.profiles.map((p) => (p.id === profile.id ? { ...p, ...fields } : p)),
    })
    setError('')
  }
  function create() {
    let n = layout.profiles.length + 1
    while (layout.profiles.some((p) => p.name === 'Профиль ' + n)) n++
    const id = crypto.randomUUID()
    setLayout({ active: id, profiles: [...layout.profiles, { ...profile, id, name: 'Профиль ' + n }] })
  }
  function remove() {
    if (!window.confirm('Убрать профиль «' + profile.name + '»? Изменения вступят в силу после сохранения.'))
      return
    const profiles = layout.profiles.filter((p) => p.id !== profile.id)
    setLayout({ active: profiles[0].id, profiles })
  }
  function move(i: number, by: number) {
    if (!list[i + by]) return
    const next = list.slice()
    const [item] = next.splice(i, 1)
    next.splice(i + by, 0, item)
    update({ widgets: next })
    setAnnouncement(widgets[item.id] + ' · позиция ' + (i + by + 1))
  }
  async function commit() {
    setSaving(true)
    setError('')
    try {
      await save({ layout, revision })
      ref.current?.close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка сохранения')
    } finally {
      setSaving(false)
    }
  }
  return (
    <dialog
      className="drawer layoutEditor"
      ref={ref}
      aria-label="Настройка виджетов"
      onClose={close}
      onCancel={(e) => {
        if (saving) e.preventDefault()
      }}
    >
      <div className="row">
        <h2>Настройка виджетов</h2>
        <button className="icon" disabled={saving} aria-label="Закрыть" onClick={() => ref.current?.close()}>
          <X size={20} />
        </button>
      </div>
      <fieldset className="stack" disabled={saving}>
        <div className="profileTools">
          <select
            aria-label="Редактируемый профиль"
            value={layout.active}
            onChange={(e) => setLayout({ ...layout, active: e.target.value })}
          >
            {layout.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || 'Без названия'}
              </option>
            ))}
          </select>
          <button
            className="ghost"
            onClick={create}
            disabled={layout.profiles.length >= 6 || !valid}
            title="Скопировать текущий профиль"
          >
            <Copy size={16} />
            Создать
          </button>
          <button
            className="icon"
            onClick={remove}
            disabled={layout.profiles.length === 1}
            aria-label="Удалить профиль"
          >
            <Trash2 size={17} />
          </button>
        </div>
        <label>
          Название профиля
          <input value={profile.name} maxLength={32} onChange={(e) => update({ name: e.target.value })} />
        </label>
        {!valid && <p className="warning">Введите уникальное название для каждого профиля.</p>}
        <div className="preview" aria-label="Предпросмотр на компьютере">
          {list.map((w) => (
            <div key={w.id} className={w.size}>
              {widgets[w.id]}
            </div>
          ))}
          {!list.length && <small>Добавьте виджет ниже</small>}
        </div>
        <div>
          <h3>Порядок и ширина</h3>
          <small>На телефоне все виджеты занимают всю ширину.</small>
          {list.map(({ id, size }, i) => (
            <div
              className="widgetLine"
              key={id}
              onKeyDown={(e) => {
                if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                  e.preventDefault()
                  move(i, e.key === 'ArrowUp' ? -1 : 1)
                }
              }}
            >
              <span>{widgets[id]}</span>
              <button
                className="icon"
                disabled={!i}
                aria-label={'Выше · ' + widgets[id]}
                onClick={() => move(i, -1)}
              >
                <ArrowUp size={16} />
              </button>
              <button
                className="icon"
                disabled={i === list.length - 1}
                aria-label={'Ниже · ' + widgets[id]}
                onClick={() => move(i, 1)}
              >
                <ArrowDown size={16} />
              </button>
              <button
                className="icon"
                aria-label={'На всю ширину · ' + widgets[id]}
                title="Изменить ширину"
                aria-pressed={size === 'full'}
                onClick={() =>
                  update({
                    widgets: list.map((w) =>
                      w.id === id ? { id, size: size === 'half' ? 'full' : 'half' } : w,
                    ),
                  })
                }
              >
                {size === 'full' ? <RectangleHorizontal size={18} /> : <Columns2 size={17} />}
              </button>
              <button
                className="icon"
                aria-label={'Скрыть · ' + widgets[id]}
                onClick={() => update({ widgets: list.filter((w) => w.id !== id) })}
              >
                <EyeOff size={17} />
              </button>
            </div>
          ))}
          <span role="status" className="srOnly">
            {announcement}
          </span>
        </div>
        {available.length > 0 && (
          <div className="buttons">
            {available.map((id) => (
              <button
                key={id}
                className="ghost"
                aria-label={'Добавить · ' + widgets[id]}
                onClick={() => update({ widgets: [...list, { id, size: 'half' }] })}
              >
                <Plus size={15} />
                {widgets[id]}
              </button>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {outdated && !saving && (
          <div className="stack">
            <p className="warning">В другой вкладке уже сохранена новая версия. Ваш черновик не применён.</p>
            <button
              className="ghost"
              onClick={() => {
                setLayout(data.layout)
                setRevision(data.settings.revision)
                setError('')
              }}
            >
              Загрузить новую версию
            </button>
          </div>
        )}
        <div className="buttons">
          <button className="primary" onClick={commit} disabled={disabled || outdated || !valid || !changed}>
            {saving ? 'Сохранение…' : 'Сохранить профиль'}
          </button>
          <button className="ghost" onClick={() => ref.current?.close()}>
            Отмена
          </button>
        </div>
      </fieldset>
    </dialog>
  )
}

export function LayoutBar({
  data,
  save,
  disabled,
  open,
}: {
  data: Dashboard
  save: Update
  disabled: boolean
  open: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function switchTo(active: string) {
    setBusy(true)
    setError('')
    try {
      await save({ layout: { ...data.layout, active }, revision: data.settings.revision })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка выбора профиля')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="layoutBar">
        <LayoutGrid size={17} />
        <select
          aria-label="Профиль рабочего стола"
          disabled={busy || disabled}
          value={data.layout.active}
          onChange={(e) => switchTo(e.target.value)}
        >
          {data.layout.profiles.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button className="ghost" onClick={open}>
          Виджеты
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}
