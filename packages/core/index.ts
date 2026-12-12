import { z } from 'zod'

export const timezones = ['Asia/Bishkek', 'Asia/Almaty', 'Europe/Moscow', 'UTC'] as const
export const settingsSchema = z.strictObject({
  display_name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  timezone: z.enum(timezones),
  clock_seconds: z.boolean(),
  show_catalog: z.boolean(),
  revision: z.int().positive().max(2147483647),
})
export const snapshotSchema = z.object({
  workspace: z.string(),
  settings: settingsSchema,
  projects: z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string().nullable() })),
  components: z.array(
    z.object({ id: z.uuid(), name: z.string(), quantity: z.int().nonnegative().nullable() }),
  ),
  events: z.array(z.object({ id: z.uuid(), type: z.string(), created_at: z.iso.datetime({ offset: true }) })),
})
export const loginSchema = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(512),
  code: z.string().regex(/^\d{6}$/),
})

export type Preferences = z.infer<typeof settingsSchema>
export type Snapshot = z.infer<typeof snapshotSchema>
export type Login = z.infer<typeof loginSchema>
export type Dashboard = Snapshot & { local: boolean; fetchedAt: string }
