import { z } from 'zod'

export const projectStates = [
  'Idea',
  'Planning',
  'In Development',
  'Testing',
  'Operational',
  'On Hold',
  'Completed',
] as const
export const activeStates: readonly string[] = ['Planning', 'In Development', 'Testing', 'Operational']
export const priorities = { low: 'Низкий', normal: 'Обычный', high: 'Высокий', urgent: 'Срочный' } as const
export const stages = { todo: 'К выполнению', doing: 'В работе', done: 'Готово' } as const
export const resourceKinds = {
  device: 'Устройства',
  document: 'Документы',
  repository: 'Репозитории',
  contact: 'Контакты',
  experiment: 'Эксперименты',
  link: 'Ссылки',
} as const

const id = z.uuid()
const revision = z.int().positive()
const priority = z.enum(['low', 'normal', 'high', 'urgent'])
const stage = z.enum(['todo', 'doing', 'done'])
const title = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f\x7f]+$/)
const due = z.iso
  .date()
  .refine((d) => d.slice(0, 4) !== '0000')
  .nullable()
const money = z
  .string()
  .regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/)
  .nullable()
const text = z.string().trim().max(1500)
export const projectFields = z.strictObject({
  name: title,
  description: text,
  category: z
    .string()
    .trim()
    .max(48)
    .regex(/^[^\x00-\x1f\x7f]*$/),
  priority: priority.nullable(),
  status: z.enum(projectStates).nullable(),
  due_on: due,
  budget: money,
})
export const taskFields = z.strictObject({
  title,
  description: text,
  priority,
  stage,
  due_on: due,
  milestone_id: id.nullable(),
})
export const milestoneFields = z.strictObject({ title, due_on: due, completed: z.boolean() })
export const resourceFields = z.strictObject({
  kind: z.enum(['device', 'document', 'repository', 'contact', 'experiment', 'link']),
  title,
  url: z
    .url({ protocol: /^https$/ })
    .max(600)
    .refine((value) => {
      const url = new URL(value)
      return !url.username && !url.password
    })
    .nullable(),
})
const base = { request_id: z.uuidv4() }
const scope = { ...base, project_id: id, revision }
const target = { ...scope, id }
export const projectWriteSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('project.create'), fields: projectFields }),
  z.strictObject({ ...scope, action: z.literal('project.update'), fields: projectFields }),
  z.strictObject({ ...scope, action: z.literal('project.archive') }),
  z.strictObject({ ...scope, action: z.literal('project.restore') }),
  z.strictObject({ ...scope, action: z.literal('milestone.create'), fields: milestoneFields }),
  z.strictObject({ ...target, action: z.literal('milestone.update'), fields: milestoneFields }),
  z.strictObject({ ...scope, action: z.literal('resource.create'), fields: resourceFields }),
  z.strictObject({ ...target, action: z.literal('resource.update'), fields: resourceFields }),
  z.strictObject({ ...target, action: z.literal('resource.hide') }),
  z.strictObject({ ...target, action: z.literal('resource.restore') }),
  z.strictObject({ ...target, action: z.literal('component.link') }),
  z.strictObject({ ...target, action: z.literal('component.unlink') }),
])
export const taskWriteSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...scope, action: z.literal('task.create'), fields: taskFields }),
  z.strictObject({ ...target, action: z.literal('task.update'), fields: taskFields }),
  z.strictObject({ ...target, action: z.literal('task.move'), stage }),
])
export const workFilter = z.strictObject({
  id: id.optional(),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
})
export type WorkspaceQuery = { list: 'projects' | 'tasks' } & z.infer<typeof workFilter>
export type WorkWrite = z.infer<typeof projectWriteSchema> | z.infer<typeof taskWriteSchema>
type WithoutKey<T> = T extends unknown ? Omit<T, 'request_id'> : never
export type Command = WithoutKey<WorkWrite>
export type ProjectOperation = WorkspaceQuery | WorkWrite

const timestamp = z.iso.datetime({ offset: true })
const identity = { id, created_at: timestamp, updated_at: timestamp }
export const projectSchema = projectFields.extend({
  id,
  revision,
  status: z.enum([...projectStates, 'Archived']).nullable(),
  archived_at: timestamp.nullable(),
  open: z.int().nonnegative(),
  total: z.int().nonnegative(),
  tasks: z.array(taskFields.extend({ ...identity, completed_at: timestamp.nullable() })),
  milestones: z.array(milestoneFields.extend(identity)),
  resources: z.array(resourceFields.extend({ ...identity, hidden: z.boolean() })),
  components: z.array(id),
  stock: z
    .array(
      z.strictObject({ component_id: id, reserved: z.int().nonnegative(), issued: z.int().nonnegative() }),
    )
    .default([]),
  activity: z.array(z.object({ id, type: z.string(), created_at: timestamp, subject_id: id })),
})
export type Project = z.infer<typeof projectSchema>
export type ProjectEdit = z.infer<typeof projectFields>
export type Task = Project['tasks'][number]
export type Milestone = Project['milestones'][number]
export type Resource = Project['resources'][number]
export type Stage = Task['stage']
export type Priority = Task['priority']
export const resultSchema = z.object({ id, project_id: id, revision, replayed: z.boolean() })
export type WorkResult = z.infer<typeof resultSchema>
export type WorkPage = { items: Project[]; next: number | null }

export function taskCounts(tasks: Task[]) {
  const done = tasks.filter((t) => t.stage === 'done').length
  return { done, open: tasks.length - done, total: tasks.length }
}
type TaskContextProject = Pick<Project, 'id' | 'name' | 'status' | 'archived_at' | 'tasks'>
const priorityRank: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 }

// Project/task inputs must come from the caller's authorized CORE read.
export function taskContext(projects: readonly TaskContextProject[], today: string) {
  const tasks = projects
    .filter((project) =>
      !project.archived_at && project.status !== 'Archived' && project.status !== 'Completed',
    )
    .flatMap((project) =>
      project.tasks
        .filter((task) => task.stage !== 'done')
        .map((task) => ({
          taskId: task.id,
          projectId: project.id,
          projectName: project.name,
          title: task.title,
          dueOn: task.due_on,
          priority: task.priority,
        })),
    )
  tasks.sort((a, b) => {
    if (a.dueOn !== b.dueOn) {
      if (a.dueOn === null) return 1
      if (b.dueOn === null) return -1
      return a.dueOn.localeCompare(b.dueOn)
    }
    return priorityRank[a.priority] - priorityRank[b.priority] || a.taskId.localeCompare(b.taskId)
  })
  return {
    open: tasks.length,
    overdue: tasks.filter((task) => task.dueOn !== null && task.dueOn < today).length,
    dueToday: tasks.filter((task) => task.dueOn === today).length,
    nextDeadline: tasks.find((task) => task.dueOn !== null && task.dueOn >= today)?.dueOn ?? null,
    focus: tasks.slice(0, 3),
  }
}

export function dateInZone(timezone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  return ['year', 'month', 'day'].map((kind) => parts.find((p) => p.type === kind)?.value).join('-')
}
