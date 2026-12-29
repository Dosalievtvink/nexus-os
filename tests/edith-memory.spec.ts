import { test, expect } from '@playwright/test'
import type { Dashboard } from '@nexus/core'
import { edithMemoryTag } from '@nexus/core/directory'

test('Vault memory is opt-in, scoped by project, editable and removable without erasing the source', async ({ page, request, baseURL }) => {
  const dashboard: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const [a, b] = dashboard.projects
  const create = async (title: string, project_id: string, tags: string[]) => {
    const response = await request.post('/api/v1/documents', {
      headers: { origin: baseURL! },
      data: {
        action: 'create', kind: 'document', project_id, request_id: crypto.randomUUID(),
        fields: { title, notes: 'Private trial record', category: '', folder: '', url: null, tags },
      },
    })
    expect(response.ok()).toBeTruthy()
    return (await response.json()).id as string
  }
  const aId = await create('Первая заметка', a.id, [])
  await create('Заметка другого проекта', b.id, [edithMemoryTag])
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/vault?id=' + aId)
  await page.getByRole('button', { name: 'Добавить в память Эдит' }).click()
  await expect(page.getByRole('button', { name: 'Убрать из памяти Эдит' })).toBeVisible()
  await page.goto('/vault?memory=1&project=' + a.id)
  await expect(page.getByRole('heading', { name: 'Память Эдит' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Заметка другого проекта/ })).toHaveCount(0)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Экспорт памяти' }).click()
  expect((await download).suggestedFilename()).toBe('edith-memory.json')
  await page.getByRole('link', { name: /Первая заметка/ }).click()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[name=title]').fill('Обновлённая заметка')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('heading', { name: 'Обновлённая заметка' })).toBeVisible()
  await page.getByRole('button', { name: 'Убрать из памяти Эдит' }).click()
  await expect(page.getByRole('button', { name: 'Добавить в память Эдит' })).toBeVisible()
  await page.goto('/vault?memory=1&project=' + a.id)
  await expect(page.getByRole('link', { name: /Обновлённая заметка/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Экспорт памяти' })).toBeDisabled()
  expect((await request.get('/api/v1/documents?id=' + aId)).ok()).toBeTruthy()
})
