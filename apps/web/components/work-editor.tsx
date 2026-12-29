import { useRef, useEffect, useState, type FormEvent } from 'react'
import { Save, X } from 'lucide-react'
import {
  projectStates,
  priorities,
  stages,
  resourceKinds,
  projectFields,
  taskFields,
  milestoneFields,
  resourceFields,
  type Command,
  type Project,
  type Task,
  type Milestone,
  type Resource,
  type WorkResult,
} from '@nexus/core/projects'

export type Editor =
  | { kind: 'project'; project?: Project }
  | { kind: 'task'; project: Project; task?: Task; milestoneId?: string; draftTitle?: string }
  | { kind: 'milestone'; project: Project; milestone?: Milestone }
  | { kind: 'resource'; project: Project; type: Resource['kind']; resource?: Resource }

export type Execute = (cmd: Command) => Promise<WorkResult>
export type Controls = { execute: Execute; edit: (dialog: Editor) => void; disabled: boolean; today: string }

function PriorityField({ value, optional = false }: { value?: string | null; optional?: boolean }) {
  return (
    <label>
      Приоритет
      <select name="priority" defaultValue={value ?? (optional ? '' : 'normal')}>
        {optional && <option value="">Не задан</option>}
        {Object.entries(priorities).map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}
function Due({ value }: { value?: string | null }) {
  return (
    <label>
      Срок
      <input type="date" name="due_on" max="9999-12-31" defaultValue={value ?? ''} />
    </label>
  )
}
function Description({ value }: { value?: string }) {
  return (
    <label>
      Описание
      <textarea maxLength={1500} name="description" rows={4} defaultValue={value} />
    </label>
  )
}
function ProjectInputs({ project: p }: { project?: Project }) {
  return (
    <>
      <label>
        Название проекта
        <input autoFocus required name="name" maxLength={120} defaultValue={p?.name} />
      </label>
      <label>
        Категория
        <input
          name="category"
          placeholder="Например, робототехника"
          maxLength={48}
          defaultValue={p?.category}
        />
      </label>
      <div className="workPair">
        <label>
          Статус
          <select name="status" defaultValue={p?.status ?? ''}>
            <option value="">Без статуса</option>
            {projectStates.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <PriorityField optional value={p?.priority} />
        <Due value={p?.due_on} />
        <label>
          Бюджет, сом
          <input
            name="budget"
            inputMode="decimal"
            placeholder="Не задан"
            maxLength={15}
            defaultValue={p?.budget ?? ''}
          />
        </label>
      </div>
      <Description value={p?.description} />
    </>
  )
}
function TaskInputs({
  item,
  options,
  projectId,
  select,
}: {
  item: Extract<Editor, { kind: 'task' }>
  options: Project[]
  projectId: string
  select: (id: string) => void
}) {
  const task = item.task
  const selected = options.find((p) => p.id === projectId) ?? item.project
  return (
    <>
      <label>
        Название задачи
        <input autoFocus required maxLength={120} name="title" defaultValue={task?.title ?? item.draftTitle} />
      </label>
      <label>
        Проект
        <select
          value={projectId}
          disabled={!!task || options.length === 1}
          onChange={(e) => select(e.target.value)}
        >
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <div className="workPair">
        <label>
          Колонка
          <select name="stage" defaultValue={task?.stage ?? 'todo'}>
            {Object.entries(stages).map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <PriorityField value={task?.priority} />
        <Due value={task?.due_on} />
        <label>
          Этап
          <select
            key={projectId}
            name="milestone_id"
            defaultValue={task?.milestone_id ?? item.milestoneId ?? ''}
          >
            <option value="">Без этапа</option>
            {selected.milestones.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Description value={task?.description} />
    </>
  )
}
function parse(item: Editor, form: FormData, project: Project | undefined): Command {
  const field = (key: string) => String(form.get(key) ?? '').trim()
  const due_on = field('due_on') || null
  const title = field('title')
  const description = field('description')
  if (item.kind === 'project') {
    const fields = projectFields.parse({
      name: field('name'),
      category: field('category'),
      priority: field('priority') || null,
      status: field('status') || null,
      due_on,
      budget: field('budget').replace(',', '.') || null,
      description,
    })
    return item.project
      ? { action: 'project.update', project_id: item.project.id, revision: item.project.revision, fields }
      : { action: 'project.create', fields }
  }
  const { id: project_id, revision } = project ?? item.project
  const scope = { project_id, revision }
  if (item.kind === 'task') {
    const fields = taskFields.parse({
      title,
      description,
      due_on,
      stage: field('stage'),
      priority: field('priority'),
      milestone_id: field('milestone_id') || null,
    })
    return item.task
      ? { ...scope, action: 'task.update', id: item.task.id, fields }
      : { ...scope, action: 'task.create', fields }
  }
  if (item.kind === 'milestone') {
    const fields = milestoneFields.parse({ title, due_on, completed: form.has('completed') })
    return item.milestone
      ? { ...scope, action: 'milestone.update', id: item.milestone.id, fields }
      : { ...scope, action: 'milestone.create', fields }
  }
  const fields = resourceFields.parse({ title, kind: item.type, url: field('url') || null })
  return item.resource
    ? { ...scope, action: 'resource.update', id: item.resource.id, fields }
    : { ...scope, action: 'resource.create', fields }
}

export function WorkEditor({
  item,
  projects,
  execute,
  close,
  disabled,
}: {
  item: Editor
  projects: Project[]
  execute: Execute
  close: (id?: string) => void
  disabled: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [options] = useState(() =>
    item.kind === 'task' && !item.task ? projects : item.project ? [item.project] : [],
  )
  const [projectId, select] = useState(item.project?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading =
    item.kind === 'project'
      ? item.project
        ? 'Изменить проект'
        : 'Новый проект'
      : item.kind === 'task'
        ? item.task
          ? 'Изменить задачу'
          : 'Новая задача'
        : item.kind === 'milestone'
          ? item.milestone
            ? 'Изменить этап'
            : 'Новый этап'
          : resourceKinds[item.type]
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (disabled || busy) return
    let cmd: Command
    try {
      cmd = parse(
        item,
        new FormData(e.currentTarget),
        options.find((p) => p.id === projectId),
      )
    } catch {
      setError(
        item.kind === 'project'
          ? 'Проверьте название, дату и бюджет. Допустимо до 12 цифр и 2 знаков после запятой.'
          : item.kind === 'resource'
            ? 'Укажите название и корректную HTTPS-ссылку без данных для входа. Ссылку можно оставить пустой.'
            : 'Проверьте название и срок.',
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await execute(cmd)
      close(cmd.action === 'project.create' ? result.project_id : undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить')
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={ref}
      className="drawer workEditor"
      aria-label={heading}
      onCancel={(e) => {
        if (busy) e.preventDefault()
      }}
      onClose={() => close()}
    >
      <div className="row">
        <h2>{heading}</h2>
        <button className="icon" disabled={busy} onClick={() => ref.current?.close()} aria-label="Закрыть">
          <X size={18} />
        </button>
      </div>
      <form onSubmit={submit}>
        <fieldset className="stack" disabled={busy}>
          {item.kind === 'project' && <ProjectInputs project={item.project} />}
          {item.kind === 'task' && (
            <TaskInputs item={item} options={options} projectId={projectId} select={select} />
          )}
          {item.kind === 'milestone' && (
            <>
              <label>
                Название этапа
                <input name="title" autoFocus required maxLength={120} defaultValue={item.milestone?.title} />
              </label>
              <Due value={item.milestone?.due_on} />
              <label className="check">
                <input type="checkbox" name="completed" defaultChecked={item.milestone?.completed} />
                Этап завершён
              </label>
            </>
          )}
          {item.kind === 'resource' && (
            <>
              <label>
                Название
                <input name="title" autoFocus required maxLength={120} defaultValue={item.resource?.title} />
              </label>
              <label>
                Ссылка
                <input
                  type="url"
                  name="url"
                  placeholder="https://"
                  maxLength={600}
                  defaultValue={item.resource?.url ?? ''}
                />
              </label>
              <small>
                {item.type === 'device'
                  ? 'Устройство появится в реестре с закрытыми правами.'
                  : 'Сохраняются название и адрес.'}{' '}
                Не добавляйте секреты и ссылки с ключами доступа.
              </small>
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="buttons">
            <button className="primary" disabled={disabled || busy}>
              <Save size={16} />
              {busy ? 'Сохранение…' : 'Сохранить'}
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
