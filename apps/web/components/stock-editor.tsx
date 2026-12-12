import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Save, X } from 'lucide-react'
import type { Dashboard } from '@nexus/core'
import {
  batchFields,
  categories,
  conditions,
  inventoryWrite,
  modelFields,
  type Allocation,
  type Batch,
  type InventoryCommand,
  type InventoryResult,
  type StockModel,
} from '@nexus/core/arsenal'

export type StockDialog =
  | { kind: 'model'; row?: StockModel }
  | { kind: 'batch'; row: StockModel; batch?: Batch }
  | { kind: 'allocate'; row: StockModel; batch: Batch }
  | { kind: 'issue' | 'release'; row: StockModel; allocation: Allocation }

function ModelInputs({ row }: { row?: StockModel }) {
  return (
    <>
      <label>
        Название компонента
        <input autoFocus name="name" required maxLength={160} defaultValue={row?.name} />
      </label>
      <div className="workPair">
        <label>
          Модель
          <input name="model" maxLength={120} defaultValue={row?.model} />
        </label>
        <label>
          Производитель
          <input name="manufacturer" maxLength={120} defaultValue={row?.manufacturer} />
        </label>
      </div>
      <label>
        Категория
        <input
          name="category"
          list="stockCategories"
          placeholder="Выберите или укажите свою"
          maxLength={64}
          defaultValue={row?.category}
        />
      </label>
      <datalist id="stockCategories">
        {categories.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <label>
        Технические характеристики
        <textarea name="specs" rows={3} maxLength={1500} defaultValue={row?.specs} />
      </label>
      <label>
        Datasheet
        <input
          name="datasheet"
          type="url"
          placeholder="https://"
          maxLength={600}
          defaultValue={row?.datasheet ?? ''}
        />
      </label>
      <label>
        Фотография
        <input
          name="photo"
          type="url"
          placeholder="https://"
          maxLength={600}
          defaultValue={row?.photo ?? ''}
        />
      </label>
      <small>Только HTTPS-ссылки без данных для входа и ключей. Файлы остаются на исходном сайте.</small>
      <label>
        Заметки
        <textarea name="notes" rows={3} maxLength={1500} defaultValue={row?.notes} />
      </label>
    </>
  )
}
function BatchInputs({ batch: b }: { batch?: Batch }) {
  const busy = b ? b.reserved + b.issued : 0
  return (
    <>
      <label>
        Название партии
        <input
          name="label"
          autoFocus
          required
          maxLength={80}
          defaultValue={b?.label}
          placeholder="Например, поставка 01"
        />
      </label>
      <div className="workPair">
        <label>
          Всего в партии
          <input
            name="quantity"
            inputMode="numeric"
            type="number"
            min={busy}
            max={2147483647}
            step={1}
            required
            defaultValue={b?.quantity}
          />
        </label>
        <label>
          Цена за шт., сом
          <input
            name="unit_cost"
            inputMode="decimal"
            maxLength={15}
            placeholder="Не указана"
            defaultValue={b?.unit_cost ?? ''}
          />
        </label>
        <label>
          Дата покупки
          <input name="purchased_on" type="date" max="9999-12-31" defaultValue={b?.purchased_on ?? ''} />
        </label>
        <label>
          Состояние
          <select name="condition" defaultValue={b?.condition ?? 'unknown'}>
            {Object.entries(conditions).map(([key, label]) => (
              <option value={key} key={key} disabled={busy > 0 && !['good', 'new'].includes(key)}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Место хранения
        <input name="location" maxLength={120} defaultValue={b?.location} />
      </label>
      <small>
        {busy
          ? 'В проектах и резерве · ' +
            busy +
            ' шт. Сначала оформите возврат, чтобы уменьшить количество ниже этого значения.'
          : 'Выдавать и резервировать можно только новые или исправные экземпляры.'}
      </small>
    </>
  )
}
function heading(item: StockDialog) {
  switch (item.kind) {
    case 'model':
      return item.row ? 'Изменить компонент' : 'Новый компонент'
    case 'batch':
      return item.batch ? 'Изменить партию' : 'Новая партия'
    case 'allocate':
      return 'Распределить партию'
    case 'issue':
      return 'Выдать резерв'
    case 'release':
      return item.allocation.state === 'issued' ? 'Вернуть на склад' : 'Снять резерв'
  }
}
function toCommand(item: StockDialog, data: FormData): InventoryCommand {
  const value = (name: string) => String(data.get(name) ?? '').trim()
  if (item.kind === 'model') {
    const fields = modelFields.parse({
      name: value('name'),
      model: value('model'),
      manufacturer: value('manufacturer'),
      category: value('category'),
      specs: value('specs'),
      notes: value('notes'),
      datasheet: value('datasheet') || null,
      photo: value('photo') || null,
    })
    return item.row
      ? { action: 'component.update', component_id: item.row.id, revision: item.row.revision, fields }
      : { action: 'component.create', fields }
  }
  const scope = { component_id: item.row.id, revision: item.row.revision }
  const quantity = Number(value('quantity'))
  if (item.kind === 'batch') {
    const fields = batchFields.parse({
      label: value('label'),
      quantity,
      unit_cost: value('unit_cost').replace(',', '.') || null,
      purchased_on: value('purchased_on') || null,
      location: value('location'),
      condition: value('condition'),
    })
    return item.batch
      ? { ...scope, action: 'batch.update', batch_id: item.batch.id, fields }
      : { ...scope, action: 'batch.create', fields }
  }
  if (item.kind === 'allocate')
    return {
      ...scope,
      action: 'stock.allocate',
      batch_id: item.batch.id,
      project_id: value('project_id'),
      quantity,
      state: value('state') === 'issued' ? 'issued' : 'reserved',
    }
  const allocation_id = item.allocation.id
  return item.kind === 'issue'
    ? { ...scope, action: 'stock.issue', allocation_id }
    : { ...scope, action: 'stock.release', allocation_id, quantity }
}

type EditorProps = {
  item: StockDialog
  projectId: string
  projects: Dashboard['projects']
  disabled: boolean
  execute: (command: InventoryCommand) => Promise<InventoryResult>
  close: (created?: string) => void
}
export function StockEditor({ item, projectId, projects, execute, disabled, close }: EditorProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || disabled) return
    let command: InventoryCommand
    try {
      command = toCommand(item, new FormData(e.currentTarget))
      inventoryWrite.parse({ ...command, request_id: crypto.randomUUID() })
    } catch {
      setError(
        item.kind === 'batch'
          ? 'Проверьте название, количество, дату и цену. Допустимо до 12 цифр и 2 знаков после запятой.'
          : item.kind === 'model'
            ? 'Укажите название и проверьте адреса. Допустимы только HTTPS-ссылки без данных для входа.'
            : 'Укажите проект и допустимое количество.',
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await execute(command)
      close(command.action === 'component.create' ? result.component_id : undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка сохранения')
      setBusy(false)
    }
  }
  const title = heading(item)
  return (
    <dialog
      className="drawer workEditor"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        if (busy) e.preventDefault()
      }}
      onClose={() => close()}
    >
      <div className="row">
        <h2>{title}</h2>
        <button className="icon" aria-label="Закрыть" disabled={busy} onClick={() => ref.current?.close()}>
          <X size={18} />
        </button>
      </div>
      <form onSubmit={save}>
        <fieldset className="stack" disabled={busy}>
          {item.row && <strong className="stockContext">{item.row.name}</strong>}
          {item.kind === 'model' && <ModelInputs row={item.row} />}
          {item.kind === 'batch' && <BatchInputs batch={item.batch} />}
          {item.kind === 'allocate' && (
            <>
              <p>
                {item.batch.label} · Доступно {item.batch.available} шт.
              </p>
              <label>
                Проект
                <select
                  name="project_id"
                  required
                  defaultValue={projects.some((p) => p.id === projectId) ? projectId : ''}
                >
                  <option value="" disabled>
                    Выберите проект
                  </option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Действие
                <select name="state">
                  <option value="reserved">Зарезервировать</option>
                  <option value="issued">Выдать сразу</option>
                </select>
              </label>
              <label>
                Количество
                <input
                  name="quantity"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={item.batch.available}
                  step={1}
                  required
                  defaultValue={1}
                />
              </label>
            </>
          )}
          {(item.kind === 'issue' || item.kind === 'release') && (
            <>
              <p>
                {item.allocation.name} ·{' '}
                {item.row.batches.find((b) => b.id === item.allocation.batch_id)?.label}
              </p>
              {item.kind === 'issue' ? (
                <p>Передать в проект весь резерв из этой партии ({item.allocation.quantity} шт.)?</p>
              ) : (
                <label>
                  Количество
                  <input
                    name="quantity"
                    type="number"
                    min={1}
                    step={1}
                    required
                    inputMode="numeric"
                    max={item.allocation.quantity}
                    defaultValue={item.allocation.quantity}
                  />
                </label>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="buttons">
            <button className="primary" disabled={busy || disabled}>
              <Save size={16} />
              {busy
                ? 'Сохранение…'
                : item.kind === 'issue' || item.kind === 'release'
                  ? 'Подтвердить'
                  : 'Сохранить'}
            </button>
            <button type="button" className="ghost" onClick={() => ref.current?.close()}>
              Отмена
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  )
}
