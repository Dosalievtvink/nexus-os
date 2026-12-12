import { test, expect } from '@playwright/test'
import type { Dashboard } from '@nexus/core'
import type { Interaction, ActivityPage } from '@nexus/core/interactions'

test('Activity API validates filters, rejects writes, keeps event payloads private and pages by cursor', async ({
  request,
  baseURL,
}) => {
  const get = (query = '') => request.get('/api/v1/interactions' + query)
  const id = crypto.randomUUID()
  for (const invalid of [
    '?extra=1',
    '?source=other',
    '?source=projects&source=inventory',
    '?entityId=1',
    '?id=' + id + '&after=' + id,
  ]) {
    expect((await get(invalid)).status()).toBe(400)
  }
  expect((await get('?id=' + id)).status()).toBe(404)
  expect((await request.get('/api/v1/relationships')).status()).toBe(400)
  expect(
    (await request.post('/api/v1/interactions', { headers: { origin: baseURL! }, data: {} })).status(),
  ).toBe(404)
  const initial = await get()
  expect(initial.headers()['cache-control']).toContain('no-store')
  const start: ActivityPage<Interaction> = await initial.json()
  expect(start.items.map((e) => e.action)).toEqual(['workspace.created'])
  expect(start.next).toBeNull()
  const headers = { origin: baseURL! }
  for (let i = 0; i < 31; i++) {
    const response = await request.post('/api/v1/documents', {
      headers,
      data: {
        action: 'create',
        request_id: crypto.randomUUID(),
        kind: 'document',
        project_id: null,
        fields: {
          title: 'Протокол ' + (i + 1),
          category: '',
          notes: 'Не включать в историю',
          url: null,
          folder: '',
          tags: [],
        },
      },
    })
    expect(response.status()).toBe(200)
  }
  const page: ActivityPage<Interaction> = await (await get()).json()
  expect(page.items.length).toBe(30)
  expect(page.next).toBe(page.items[29].id)
  expect(JSON.stringify(page.items)).not.toMatch(/fingerprint|payload|Не включать/)
  const tail = await (await get('?after=' + page.next)).json()
  expect(tail.items.length).toBe(2)
  expect(tail.items[1].action).toBe('workspace.created')
  expect(tail.next).toBeNull()
  expect(page.items.some((x) => x.id === tail.items[0].id)).toBe(false)
})

test('One correlated workflow, search, directed links, object navigation, reload and recovery on mobile', async ({
  request,
  baseURL,
  page,
  context,
}, info) => {
  test.setTimeout(100000)
  const snapshot: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const project = snapshot.projects[1]
  const request_id = crypto.randomUUID()
  const headers = { origin: baseURL! }
  const doc = await request.post('/api/v1/documents', {
    headers,
    data: {
      action: 'create',
      request_id,
      kind: 'document',
      project_id: project.id,
      fields: {
        title: 'Схема питания стенда',
        category: 'Чертежи',
        notes: '',
        url: null,
        tags: [],
        folder: '',
      },
    },
  })
  expect(doc.status()).toBe(200)
  const { id } = await doc.json()
  const task = await request.post('/api/v1/tasks', {
    headers,
    data: {
      action: 'task.create',
      request_id,
      project_id: project.id,
      revision: 2,
      fields: {
        title: 'Проверить напряжение',
        description: '',
        priority: 'normal',
        stage: 'todo',
        due_on: null,
        milestone_id: null,
      },
    },
  })
  expect(task.status()).toBe(200)
  const taskId = (await task.json()).id
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const link = (name: string) => page.getByRole('link', { name, exact: true })
  const entries = page.locator('.flowEntry')
  const fits = () =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/events')
  await page.getByRole('navigation').getByRole('link', { name: 'Взаимодействия' }).click()
  await expect(entries).toHaveCount(30)
  await button('Далее').click()
  await expect(entries).toHaveCount(4)
  await button('Назад').click()
  await expect(entries).toHaveCount(30)
  await page.getByLabel('Модуль', { exact: true }).selectOption('inventory')
  await expect(page.getByText('Действий по этим условиям нет')).toBeVisible()
  await button('Сбросить').click()
  await page.getByLabel('Поиск действий').fill('питания')
  await button('Найти').click()
  await expect(entries).toHaveCount(1)
  await entries.locator('summary').click()
  await link('Вся цепочка').click()
  await page.waitForURL('**/core/interactions?correlationId=' + request_id)
  await page.reload()
  await expect(entries).toHaveCount(2)
  await expect(entries.first().locator('summary')).toContainText('Документ создан')
  await expect(entries.last().locator('summary')).toContainText('Задача создана')
  await entries.first().locator('summary').click()
  await fits()
  if (process.env.NEXUS_SCREENSHOTS === '1')
    await page.screenshot({ path: info.outputPath('interactions.png'), animations: 'disabled' })
  await entries.first().getByRole('link', { name: 'История объекта' }).first().click()
  await expect(entries).toHaveCount(2)
  await link('Связи объекта').click()
  await expect(page.getByRole('heading', { name: 'Связи объекта', exact: true })).toBeVisible()
  await expect(entries).toHaveCount(2)
  await expect(entries.filter({ hasText: 'Схема питания стенда' })).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 844 })
  const rel = entries.filter({ has: page.locator('summary').filter({ hasText: 'Описан документом' }) })
  await rel.locator('summary').click()
  await expect(rel).toHaveAttribute('open', '')
  await fits()
  await rel.getByRole('link', { name: 'Схема питания стенда' }).click()
  await expect(page.getByRole('heading', { name: 'Схема питания стенда' })).toBeVisible()
  await expect(page).toHaveURL(new RegExp('/vault\\?id=' + id))
  await page.locator('.card').getByRole('link', { name: 'Взаимодействия' }).click()
  await expect(entries).toHaveCount(1)
  await context.setOffline(true)
  await expect(page.locator('.notice').filter({ hasText: 'Нет сети' })).toBeVisible()
  await expect(entries).toHaveCount(1)
  await context.setOffline(false)
  await expect(page.locator('.notice').filter({ hasText: 'Нет сети' })).toHaveCount(0)
  await page.goto('/dashboard')
  await button('Ещё').click()
  let failed = true
  await page.route('**/api/v1/interactions**', (r) =>
    failed
      ? r.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Ошибка загрузки' } } })
      : r.continue(),
  )
  await page.getByRole('dialog').getByRole('link', { name: 'Взаимодействия' }).click()
  await expect(page.locator('.flowRoot [role=alert]')).toContainText('Ошибка загрузки')
  failed = false
  await button('Повторить').click()
  await expect(entries.first()).toContainText('Задача создана')
  await entries.first().locator('summary').click()
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 })
    await fits()
  }
  await entries.first().getByRole('link', { name: 'Проверить напряжение' }).click()
  await expect(page.locator('#task-' + taskId)).toBeVisible()
})
