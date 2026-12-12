import { test, expect, type Page } from '@playwright/test'
import type { Dashboard } from '@nexus/core'

async function fits(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0)
  await expect
    .poll(() =>
      page
        .locator('nav a, nav button, dialog[open]')
        .evaluateAll((els) => els.every((n) => n.scrollWidth <= n.clientWidth + 1)),
    )
    .toBeTruthy()
}

test('Directory endpoints validate scope, shape, version and repeated writes', async ({
  request,
  baseURL,
}) => {
  const post = (data: unknown, origin = baseURL!) =>
    request.post('/api/v1/documents', { headers: { origin }, data })
  const get = (suffix: string) => request.get('/api/v1/documents' + suffix)
  const fields = { title: 'Архив испытаний', category: 'Отчёты', notes: '', tags: [], folder: '', url: null }
  const command = {
    action: 'create',
    kind: 'document',
    fields,
    project_id: null,
    request_id: crypto.randomUUID(),
  }
  expect((await post(command, 'https://example.org')).status()).toBe(403)
  expect((await post({ ...command, fields: { ...fields, url: 'http://example.org' } })).status()).toBe(400)
  expect(
    (await request.post('/api/v1/contacts', { headers: { origin: baseURL! }, data: command })).status(),
  ).toBe(400)
  expect((await get('?id=' + crypto.randomUUID())).status()).toBe(404)
  expect((await get('?unknown=1')).status()).toBe(400)
  const created = await post(command)
  expect(created.status()).toBe(200)
  const { id, revision } = await created.json()
  expect((await (await post(command)).json()).replayed).toBe(true)
  expect((await get('?id=' + id + '&after=' + id)).status()).toBe(400)
  expect((await request.get('/api/v1/contacts?id=' + id)).status()).toBe(404)
  const update = {
    action: 'update',
    kind: 'document',
    id,
    revision,
    fields: { ...fields, title: 'Программа испытаний' },
    request_id: crypto.randomUUID(),
  }
  expect((await post(update)).status()).toBe(200)
  expect((await post({ ...update, request_id: crypto.randomUUID() })).status()).toBe(409)
})

test('Shared contact across two projects, scoped visibility, archive, restore and confirmed erasure', async ({
  page,
  request,
}, info) => {
  test.setTimeout(110000)
  const data: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const [a, b] = data.projects
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const save = async () => {
    await button('Сохранить').click()
    await expect(dialog).toHaveCount(0)
  }
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/contacts')
  await expect(page.getByText('Добавьте первый контакт')).toBeVisible()
  await button('Новый контакт').click()
  const name = 'Лаборатория связи'
  await dialog.getByLabel('Имя или организация').fill(name)
  await dialog.getByLabel('Организация', { exact: true }).fill('Тестовый стенд')
  await dialog.getByLabel('Должность').fill('Инженер')
  await dialog.getByLabel('Категория').fill('Поставщики')
  await dialog.getByLabel('Электронная почта').fill('lab@example.org')
  await dialog.getByLabel('Проект').selectOption(a.id)
  await dialog.getByLabel('Заметки').fill('Обсудить параметры датчиков перед испытаниями.')
  await save()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  const id = new URL(page.url()).searchParams.get('id')
  await page.getByLabel('Связать с проектом').selectOption(b.id)
  await button('Связать').click()
  await expect(button('Скрыть связь')).toHaveCount(2)
  await button('Изменить').click()
  await expect(dialog.getByText(/Правка общей карточки/)).toBeVisible()
  await dialog.getByLabel('Имя или организация').fill('Лаборатория электроники')
  await save()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Лаборатория электроники' })).toBeVisible()
  await expect(button('Скрыть связь')).toHaveCount(2)
  await fits(page)
  await page.screenshot({ path: info.outputPath('contact.png'), animations: 'disabled' })
  await page.locator('.directoryProjects a').filter({ hasText: a.name }).click()
  await page.getByRole('link', { name: 'Лаборатория электроники' }).click()
  await page.locator('.directoryProjects .material').filter({ hasText: a.name }).getByRole('button').click()
  await expect(button('Вернуть связь')).toBeVisible()
  await expect(button('Скрыть связь')).toHaveCount(1)
  const archive = async () => {
    page.once('dialog', (d) => void d.accept())
    await button('В архив').click()
    await expect(button('Восстановить')).toBeVisible()
  }
  await archive()
  await button('Восстановить').click()
  await expect(button('Вернуть связь')).toBeVisible()
  await archive()
  await button('Удалить данные').click()
  await dialog.getByLabel('Введите УДАЛИТЬ').fill('Нет')
  await button('Удалить навсегда').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByLabel('Введите УДАЛИТЬ').fill('УДАЛИТЬ')
  await button('Удалить навсегда').click()
  await expect(page.getByText('Добавьте первый контакт')).toBeVisible()
  expect((await request.get('/api/v1/contacts?id=' + id)).status()).toBe(404)
  expect(errors).toEqual([])
})

test('Vault on mobile and tablet, retry, tags, offline, project picker and hidden links', async ({
  page,
  context,
  request,
}, info) => {
  test.setTimeout(110000)
  const data: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const project = data.projects[2]
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/dashboard')
  await button('Ещё').click()
  await fits(page)
  let failed = true
  await page.route('**/api/v1/documents**', (r) =>
    failed
      ? r.fulfill({ status: 503, json: { error: { code: 'NETWORK', message: 'Повторите запрос' } } })
      : r.continue(),
  )
  await dialog.getByRole('link', { name: 'The Vault' }).click()
  await expect(page.locator('.directory [role=alert]')).toContainText('Повторите запрос')
  failed = false
  await page.locator('.directory').getByRole('button', { name: 'Повторить' }).click()
  await button('Новый документ').click()
  await fits(page)
  const name = 'Схема подключения датчиков'
  await dialog.getByLabel('Название документа').fill(name)
  await dialog.getByLabel('Папка').fill('Электроника')
  await dialog.getByLabel('Категория').fill('Чертежи')
  await dialog.getByLabel('Ссылка на документ').fill('https://example.org/schematic')
  await dialog.getByLabel('Теги через запятую').fill('BME280, bme280')
  await button('Сохранить').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByLabel('Теги через запятую').fill('BME280, прототип')
  await button('Сохранить').click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть документ' })).toHaveAttribute(
    'href',
    'https://example.org/schematic',
  )
  await context.setOffline(true)
  await expect(button('Изменить')).toBeDisabled()
  await context.setOffline(false)
  await expect(button('Изменить')).toBeEnabled()
  await page.goto('/projects?id=' + project.id + '&tab=document')
  await page.getByRole('link', { name: 'Выбрать существующую карточку' }).click()
  await page.getByLabel('По папке').selectOption({ label: 'Электроника' })
  await page.getByLabel('Поиск по карточкам').fill('bme280')
  await expect(page.locator('.directoryRow')).toHaveCount(1)
  await button('Связать').click()
  await expect(page.getByText('Уже связан')).toBeVisible()
  await page.getByRole('link', { name: /К проекту ·/ }).click()
  await page.getByRole('link', { name: 'Изменить', exact: true }).click()
  await expect(dialog.getByLabel('Название документа')).toHaveValue(name)
  await dialog.getByLabel('Описание').fill('Схема для испытаний на стенде')
  await button('Сохранить').click()
  await expect(page.getByText('Схема для испытаний на стенде')).toBeVisible()
  await page.getByRole('link', { name: /К проекту ·/ }).click()
  await page.getByRole('link', { name }).click()
  await expect(button('Скрыть связь')).toBeVisible()
  await fits(page)
  await page.setViewportSize({ width: 414, height: 920 })
  await page.screenshot({ path: info.outputPath('vault.png'), animations: 'disabled' })
  await button('Скрыть связь').click()
  await expect(button('Вернуть связь')).toBeVisible()
  await page.goto('/vault')
  await expect(page.getByLabel('Статус карточек')).toBeVisible()
  await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveCount(0)
  await page.getByLabel('Статус карточек').selectOption('hidden')
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await button('Вернуть связь').click()
  await expect(button('Скрыть связь')).toBeVisible()
  for (const width of [320, 768, 916, 1280]) {
    await page.setViewportSize({ width, height: 820 })
    await fits(page)
  }
})
