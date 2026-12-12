import { z } from 'zod'
import { entitySchema } from '@nexus/core/interactions'
import { eventNames } from '@nexus/core'

const uuid = z.uuid()
const coordinate = z.int().min(-100000).max(100000)
const base = { id: uuid, revision: z.int().nonnegative(), request_id: z.uuidv4() }
export const graphWrite = z
  .discriminatedUnion('action', [
    z.strictObject({ ...base, action: z.literal('move'), x: coordinate, y: coordinate }),
    z.strictObject({
      ...base,
      action: z.enum(['link', 'unlink']),
      target: uuid,
      type: z.enum(['depends_on', 'connected_to']),
    }),
  ])
  .refine((c) => c.action === 'move' || c.id !== c.target)
const after = uuid.optional()
export const exploreRead = z.discriminatedUnion('explore', [
  z.strictObject({ explore: z.literal('graph'), query: z.strictObject({ after }) }),
  z.strictObject({
    explore: z.literal('timeline'),
    query: z
      .strictObject({ id: uuid.optional(), projectId: uuid.optional(), after })
      .refine((q) => !q.id || Object.keys(q).length === 1),
  }),
  z.strictObject({
    explore: z.literal('search'),
    query: z.strictObject({
      q: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[^\x00-\x1f\x7f]+$/),
      after,
    }),
  }),
])
export type GraphWrite = z.infer<typeof graphWrite>
type NoKey<T> = T extends unknown ? Omit<T, 'request_id'> : never
export type GraphCommand = NoKey<GraphWrite>
export type ExploreOperation = z.infer<typeof exploreRead> | { explore: 'write'; command: GraphWrite }
export function exploreArgs(op: ExploreOperation) {
  if (op.explore === 'write') return op.command
  if (op.explore !== 'search') return op.query
  const term = op.query.q.toLowerCase()
  return {
    ...op.query,
    actions: Object.keys(eventNames).filter((key) => eventNames[key].toLowerCase().includes(term)),
  }
}
export const graphNode = entitySchema.extend({
  kind: entitySchema.shape.kind.exclude(['workspace']),
  revision: z.int().nonnegative(),
  x: coordinate.nullable(),
  y: coordinate.nullable(),
  edges: z.array(z.strictObject({ id: uuid, target: uuid, type: z.string() })),
})
export const graphReceipt = z.strictObject({ revision: z.int().positive(), replayed: z.boolean() })
const timestamp = z.iso.datetime({ offset: true })
export const timelineRow = z.strictObject({
  id: uuid,
  created_at: timestamp,
  source: z.string(),
  correlation_id: uuid,
  action: z.string(),
  origin: entitySchema.nullable(),
  destination: entitySchema.nullable(),
})
export const searchHit = z.union([
  z.strictObject({ id: uuid, object: entitySchema }),
  z.strictObject({ id: uuid, action: z.string(), timestamp, title: z.string().nullable() }),
])
export type GraphNode = z.infer<typeof graphNode>
export type SearchHit = z.infer<typeof searchHit>
export type TimelineRow = z.infer<typeof timelineRow>
export type GraphReceipt = z.infer<typeof graphReceipt>

// Neighbourhood traversal follows both directions. The arrows retain the recorded direction.
export function neighbourhood(nodes: GraphNode[], focus: string, depth: number) {
  const distance = new Map([[focus, 0]])
  for (let level = 1; level <= depth; level++) {
    for (const node of nodes)
      for (const { target } of node.edges) {
        if (distance.get(node.id) === level - 1 && !distance.has(target)) distance.set(target, level)
        if (distance.get(target) === level - 1 && !distance.has(node.id)) distance.set(node.id, level)
      }
  }
  return distance
}
