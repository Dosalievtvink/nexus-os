import { test, expect } from '@playwright/test'
import type { Dashboard } from '@nexus/core'
import type { GraphNode } from '@nexus/core/graph'

test('Graph API validates ownership input, allowed edge kinds, replay and versions', async ({
  request,
  baseURL,
}) => {
  const get = async () => request.get('/api/v1/graph')
  const submit = (data: unknown, origin = baseURL!) =>
    request.post('/api/v1/graph', { headers: { origin }, data })
  const response = await get()
  expect(response.headers()['cache-control']).toContain('no-store')
  const { items }: { items: GraphNode[] } = await response.json()
  const [a, b] = items.filter((r) => r.kind === 'component')
  const command = {
    action: 'link',
    id: a.id,
    target: b.id,
    type: 'connected_to',
    revision: 0,
    request_id: crypto.randomUUID(),
  }
  expect((await submit(command, 'https://example.org')).status()).toBe(403)
  for (const bad of [{ type: 'assigned_to' }, { type: 'belongs_to' }, { target: a.id }, { owner_id: a.id }])
    expect((await submit({ ...command, ...bad })).status()).toBe(400)
  expect((await submit(command)).status()).toBe(200)
  expect((await (await submit(command)).json()).replayed).toBe(true)
  expect((await submit({ ...command, action: 'unlink', request_id: crypto.randomUUID() })).status()).toBe(409)
  expect((await request.get('/api/v1/search?q=')).status()).toBe(400)
  expect((await request.get('/api/v1/search?q=x&q=y')).status()).toBe(400)
  expect((await request.get('/api/v1/timeline?id=' + crypto.randomUUID())).status()).toBe(404)
})

test('Project graph saves dragged coordinates and manual links, supports multiple hops, search and timeline', async ({
  page,
  request,
  context,
  baseURL,
}, info) => {
  test.setTimeout(105000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const headers = { origin: baseURL! }
  const create = async (resource: string, body: object) => {
    const result = await request.post('/api/v1/' + resource, {
      headers,
      data: { request_id: crypto.randomUUID(), ...body },
    })
    expect(result.status()).toBe(200)
    return (await result.json()).id as string
  }
  const snapshot: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const project = snapshot.projects[0]
  const project_id = project.id
  const docTitle = 'Схема узла измерений'
  const docId = await create('documents', {
    action: 'create',
    kind: 'document',
    project_id,
    fields: { title: docTitle, url: null, category: '', notes: '', folder: '', tags: ['калибровка'] },
  })
  await create('contacts', {
    action: 'create',
    kind: 'contact',
    project_id,
    fields: {
      title: 'Лаборатория сенсоров',
      url: null,
      category: '',
      notes: '',
      organization: '',
      email: '',
      phone: '',
      position: '',
    },
  })
  await create('tasks', {
    action: 'task.create',
    project_id,
    revision: 3,
    fields: {
      title: 'Проверить датчик',
      priority: 'normal',
      description: '',
      due_on: null,
      milestone_id: null,
      stage: 'todo',
    },
  })
  const model = snapshot.components[0]
  await create('projects', { action: 'component.link', project_id, revision: 4, id: model.id })
  const second = snapshot.projects[1]
  await create('graph', { action: 'link', id: docId, revision: 0, target: second.id, type: 'depends_on' })
  const fits = () =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const nodes = page.locator('.react-flow__node')
  const node = nodes.filter({ hasText: project.name })
  const select = page.getByLabel('Отображение графа')
  await page.setViewportSize({ width: 1440, height: 960 })
  let failed = true
  await page.route('**/api/v1/graph**', (r) =>
    failed
      ? r.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Ошибка загрузки' } } })
      : r.continue(),
  )
  await page.goto('/core/graph?id=' + project.id)
  await expect(page.locator('.graphRoot [role=alert]')).toContainText('Ошибка загрузки')
  failed = false
  await button('Повторить').click()
  await expect(nodes).toHaveCount(5)
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
  await select.selectOption('2')
  await expect(nodes.filter({ hasText: second.name })).toHaveCount(1)
  await expect(page.locator('.react-flow__edge')).toHaveCount(5)
  await fits()
  await page.screenshot({ path: info.outputPath('graph.png'), animations: 'disabled' })
  await select.selectOption('1')
  await expect(nodes).toHaveCount(5)
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
  await button('Увеличить масштаб').click()
  await button('Вместить граф').click()
  const box = await node.boundingBox()
  if (!box) throw Error('Missing focus node')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 38, box.y + box.height / 2 + 50, { steps: 10 })
  await page.mouse.up()
  await expect(page.getByText('Положение сохранено')).toBeVisible()
  const read = async (): Promise<GraphNode> =>
    ((await (await request.get('/api/v1/graph')).json()).items as GraphNode[]).find(
      (x) => x.id === project.id,
    )!
  const saved = await read()
  expect(saved.y).toBeGreaterThan(0)
  await page.reload()
  await expect(node).toBeVisible()
  await expect
    .poll(() => node.evaluate((el) => (el as HTMLElement).style.transform))
    .toContain(saved.y + 'px')
  await page.getByLabel('Связать с объектом').selectOption(second.id)
  await button('Связать').click()
  await expect(page.getByText('Связь добавлена')).toBeVisible()
  await expect(nodes).toHaveCount(6)
  page.once('dialog', (d) => void d.accept())
  await button('Скрыть связь с ' + second.name).click()
  await expect(page.getByText('Связь скрыта')).toBeVisible()
  await expect(nodes).toHaveCount(5)
  await context.setOffline(true)
  await expect(page.getByLabel('Связать с объектом')).toBeDisabled()
  await context.setOffline(false)
  await expect(page.getByLabel('Связать с объектом')).toBeEnabled()
  await select.selectOption('group')
  await page.getByLabel('Тип узлов').selectOption('document')
  await expect(nodes).toHaveCount(1)
  await page.getByLabel('Поиск узла').fill('узла измерений')
  await page.locator('.mapChoices button').first().click()
  await expect(page.locator('.mapPanel h2')).toHaveText(docTitle)
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await fits()
  }
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Найти раздел').fill('калибровка')
  await dialog.getByRole('link', { name: new RegExp(docTitle) }).click()
  await expect(page.getByRole('heading', { name: docTitle })).toBeVisible()
  await button('Ещё').click()
  await dialog.getByRole('link', { name: 'Хронология' }).click()
  await page.getByLabel('Фильтр по проекту').selectOption(project.id)
  await expect(page.locator('.timeItem').filter({ hasText: docTitle })).toHaveCount(1)
  await fits()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: info.outputPath('timeline.png'), animations: 'disabled' })
  await page.keyboard.press('Control+k')
  await dialog.getByLabel('Найти раздел').fill('Документ создан')
  await dialog
    .getByRole('link', { name: /Документ создан/ })
    .first()
    .click()
  await expect(page.getByRole('heading', { name: 'Событие', exact: true })).toBeVisible()
  await expect(page.locator('.timeItem')).toHaveCount(1)
  expect(errors).toEqual([])
})
