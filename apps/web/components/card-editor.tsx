import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Save, Trash2, X } from 'lucide-react'
import type { Dashboard } from '@nexus/core'
import {
  contactFields,
  documentFields,
  contactCategories,
  documentCategories,
  type Card,
  type CardKind,
  type CardCommand,
  type CardResult,
} from '@nexus/core/directory'

export type Editor = { mode: 'create' } | { mode: 'edit' | 'erase'; card: Card }
type Props = {
  item: Editor
  kind: CardKind
  projectId: string
  projects: Dashboard['projects']
  disabled: boolean
  execute: (cmd: CardCommand) => Promise<CardResult>
  close: (to?: string) => void
}
function read(item: Editor, kind: CardKind, data: FormData): CardCommand {
  const get = (key: string) => String(data.get(key) ?? '').trim()
  const project_id = get('project_id') || null
  if (item.mode === 'erase') {
    if (kind !== 'contact' || get('confirm') !== 'УДАЛИТЬ') throw Error()
    return { action: 'erase', kind, id: item.card.id, revision: item.card.revision, confirm: 'УДАЛИТЬ' }
  }
  const base = {
    title: get('title'),
    notes: get('notes'),
    url: get('url') || null,
    category: get('category'),
  }
  if (kind === 'contact') {
    const fields = contactFields.parse({
      ...base,
      organization: get('organization'),
      position: get('position'),
      email: get('email'),
      phone: get('phone'),
    })
    return item.mode === 'create'
      ? { kind, action: 'create', fields, project_id }
      : { kind, action: 'update', fields, id: item.card.id, revision: item.card.revision }
  }
  const fields = documentFields.parse({
    ...base,
    folder: get('folder'),
    tags: get('tags')
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
  })
  return item.mode === 'create'
    ? { kind, action: 'create', fields, project_id }
    : { kind, action: 'update', fields, id: item.card.id, revision: item.card.revision }
}

export function CardEditor({ item, kind, projects, projectId, disabled, execute, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const card = item.mode === 'create' ? undefined : item.card
  const contact = kind === 'contact'
  const erase = item.mode === 'erase'
  const heading = erase
    ? 'Удаление данных контакта'
    : card
      ? contact
        ? 'Изменить контакт'
        : 'Изменить документ'
      : contact
        ? 'Новый контакт'
        : 'Новый документ'
  const projectCount = card?.projects.length ?? 0
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (saving || disabled) return
    let command: CardCommand
    try {
      command = read(item, kind, new FormData(e.currentTarget))
    } catch {
      setError(
        erase
          ? 'Для подтверждения введите УДАЛИТЬ.'
          : contact
            ? 'Проверьте имя, почту и адрес HTTPS без данных для входа.'
            : 'Проверьте название, адрес HTTPS и теги. Можно указать до 12 разных тегов по 32 символа.',
      )
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await execute(command)
      close(erase ? 'removed' : command.action === 'create' ? result.id : undefined)
    } catch (e) {
      setSaving(false)
      setError(e instanceof Error ? e.message : 'Не удалось сохранить карточку')
    }
  }
  return (
    <dialog
      className="drawer workEditor cardEditor"
      aria-label={heading}
      ref={ref}
      onClose={() => close()}
      onCancel={(e) => {
        if (saving) e.preventDefault()
      }}
    >
      <div className="row">
        <h2>{heading}</h2>
        <button className="icon" disabled={saving} aria-label="Закрыть" onClick={() => ref.current?.close()}>
          <X size={18} />
        </button>
      </div>
      <form onSubmit={save}>
        <fieldset className="stack" disabled={saving}>
          {erase ? (
            <>
              <strong>{card?.title}</strong>
              <p>
                Поля этой карточки будут удалены без возможности восстановления из приложения. Записи о
                действиях останутся без содержимого карточки. Уже созданные резервные копии и отдельные
                заметки не изменятся.
              </p>
              <label>
                Введите УДАЛИТЬ
                <input name="confirm" required autoComplete="off" autoFocus />
              </label>
            </>
          ) : (
            <>
              {projectCount > 1 && (
                <p className="notice">Правка общей карточки отразится во всех связанных проектах · {projectCount}</p>
              )}
              <label>
                {contact ? 'Имя или организация' : 'Название документа'}
                <input autoFocus required name="title" maxLength={120} defaultValue={card?.title} />
              </label>
              {contact ? (
                <>
                  <div className="workPair">
                    <label>
                      Организация
                      <input name="organization" maxLength={120} defaultValue={card?.organization} />
                    </label>
                    <label>
                      Должность
                      <input name="position" maxLength={120} defaultValue={card?.position} />
                    </label>
                    <label>
                      Телефон
                      <input name="phone" type="tel" maxLength={40} defaultValue={card?.phone} />
                    </label>
                    <label>
                      Электронная почта
                      <input name="email" type="email" maxLength={254} defaultValue={card?.email} />
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <label>
                    Папка
                    <input
                      name="folder"
                      maxLength={120}
                      defaultValue={card?.folder}
                      placeholder="Например, Инженерия"
                    />
                  </label>
                  <label>
                    Теги через запятую
                    <input
                      name="tags"
                      maxLength={420}
                      defaultValue={card?.tags.join(', ')}
                      placeholder="датчики, отчёт"
                    />
                  </label>
                </>
              )}
              <label>
                Категория
                <input
                  list="categories"
                  name="category"
                  maxLength={64}
                  defaultValue={card?.category}
                  placeholder="Выберите или укажите свою"
                />
              </label>
              <datalist id="categories">
                {(contact ? contactCategories : documentCategories).map((c) => (
                  <option value={c} key={c} />
                ))}
              </datalist>
              <label>
                {contact ? 'Сайт или профиль' : 'Ссылка на документ'}
                <input
                  type="url"
                  name="url"
                  maxLength={600}
                  defaultValue={card?.url ?? ''}
                  placeholder="https://"
                />
              </label>
              {!card && (
                <label>
                  Проект
                  <select name="project_id" defaultValue={projectId}>
                    <option value="">Без проекта</option>
                    {projects.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {contact ? 'Заметки' : 'Описание'}
                <textarea name="notes" rows={4} maxLength={3000} defaultValue={card?.notes} />
              </label>
              <small>
                {contact
                  ? 'Сохраняйте только необходимые данные.'
                  : 'Здесь сохраняются описание и ссылка. Сам файл остаётся на исходном сайте.'}{' '}
                Не добавляйте пароли и ссылки с ключами доступа.
              </small>
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="buttons">
            <button className={erase ? 'ghost erase' : 'primary'} disabled={disabled || saving}>
              {erase ? <Trash2 size={15} /> : <Save size={15} />}
              {saving ? 'Сохранение…' : erase ? 'Удалить навсегда' : 'Сохранить'}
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
