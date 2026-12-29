import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dateInZone, taskContext, type Project, type Task } from '@nexus/core/projects'

const stamp = '2026-12-17T18:30:00.000Z'
const task = (id: string, due_on: string | null, priority: Task['priority'] = 'normal', stage: Task['stage'] = 'todo'): Task => ({
  id, title: id, due_on, priority, stage, description: 'private fixture description', milestone_id: null,
  completed_at: stage === 'done' ? stamp : null, created_at: stamp, updated_at: stamp,
})

test('Task context counts only open unarchived tasks and uses the owner local date', () => {
  const today = dateInZone('Asia/Bishkek', new Date(stamp))
  assert.equal(today, '2026-12-18')
  const active = {
    id: 'project-1', name: 'CORE', status: 'Planning' as Project['status'], archived_at: null,
    tasks: [task('future', '2026-12-22'), task('low', '2026-12-18', 'low'), task('urgent', '2026-12-18', 'urgent', 'doing'),
      task('overdue', '2026-12-17'), task('undated', null), task('done', '2026-12-16', 'urgent', 'done')],
  }
  const archived = { ...active, id: 'archived', archived_at: stamp, tasks: [task('hidden', '2026-12-01')] }
  const completed = { ...active, id: 'completed', status: 'Completed' as Project['status'],
    tasks: [task('closed-project', '2026-12-01')] }
  const result = taskContext([active, archived, completed], today)
  assert.equal(result.open, 5)
  assert.equal(result.overdue, 1)
  assert.equal(result.dueToday, 2)
  assert.equal(result.nextDeadline, '2026-12-18')
  assert.deepEqual(result.focus.map((row) => row.taskId), ['overdue', 'urgent', 'low'])
  assert.equal(result.focus[0].projectId, 'project-1')
  assert.equal('description' in result.focus[0], false)
  assert.equal(active.tasks[0].id, 'future')
})

test('Task context handles no deadlines, no tasks and overdue-only tasks', () => {
  const today = '2026-12-18'
  assert.deepEqual(taskContext([], today), { open: 0, overdue: 0, dueToday: 0, nextDeadline: null, focus: [] })
  const project = { id: 'one', name: 'Project', status: null, archived_at: null,
    tasks: [task('ordinary', null), task('high', null, 'high'), task('overdue', '2026-12-12')] }
  const result = taskContext([project], today)
  assert.equal(result.nextDeadline, null)
  assert.equal(result.overdue, 1)
  assert.deepEqual(result.focus.map((row) => row.taskId), ['overdue', 'high', 'ordinary'])
})
