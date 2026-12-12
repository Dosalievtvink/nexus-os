import { test, expect, type Page } from '@playwright/test'
import type { InventoryPage } from '@nexus/core/arsenal'
import type { Dashboard } from '@nexus/core'

async function fits(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0)
  await expect
    .poll(() =>
      page
        .locator('nav a, dialog[open]')
        .evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1)),
    )
    .toBeTruthy()
}
test('Inventory API validates origin and count, rejects competing requests, supports safe retries', async ({
  request,
  baseURL,
}) => {
  const get = (query = '') => request.get('/api/v1/components' + query)
  const submit = (data: unknown, origin = baseURL!) =>
    request.post('/api/v1/components', { headers: { origin }, data })
  const initial: InventoryPage = await (await get()).json()
  const component_id = initial.items[0].id
  const snapshot: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  expect((await get('?after=1')).status()).toBe(400)
  expect((await get('?id=' + component_id + '&after=' + component_id)).status()).toBe(400)
  expect((await get('?id=' + crypto.randomUUID())).status()).toBe(404)
  const fields = {
    label: 'Контроль',
    condition: 'good',
    location: 'Тест',
    purchased_on: null,
    unit_cost: '4.25',
    quantity: 3,
  }
  const batch = { action: 'batch.create', component_id, revision: 1, request_id: crypto.randomUUID(), fields }
  expect((await submit(batch, 'https://example.org')).status()).toBe(403)
  expect((await submit({ ...batch, fields: { ...fields, quantity: -1 } })).status()).toBe(400)
  const added = await submit(batch)
  expect(added.status()).toBe(200)
  const { batch_id, revision } = await added.json()
  const requests = snapshot.projects
    .slice(0, 2)
    .map((p) => ({
      action: 'stock.allocate',
      component_id,
      batch_id,
      project_id: p.id,
      revision,
      state: 'issued',
      quantity: 2,
      request_id: crypto.randomUUID(),
    }))
  const responses = await Promise.all(requests.map((r) => submit(r)))
  expect(responses.map((r) => r.status()).sort()).toEqual([200, 409])
  const winner = responses.findIndex((r) => r.ok())
  expect((await responses[1 - winner].json()).error.code).toBe('STOCK_CONFLICT')
  expect((await (await submit(requests[winner])).json()).replayed).toBe(true)
  const detail: InventoryPage = await (await get('?id=' + component_id)).json()
  expect(detail.items[0]).toMatchObject({
    quantity: 3,
    issued: 2,
    available: 1,
    reserved: 0,
    known_cost: '12.75',
  })
  expect(detail.items[0].allocations).toHaveLength(1)
})

test('Arsenal from model to partial return, project totals, catalog and history', async ({
  page,
  request,
}, info) => {
  test.setTimeout(110000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const snapshot: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const project = snapshot.projects[4]
  const name = 'Датчик микроклимата'
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const save = async (name = 'Сохранить') => {
    await dialog.getByRole('button', { name, exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  const stats = page.getByRole('group', { name: 'Итоги по партиям' })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/arsenal')
  await expect(button('Новый компонент')).toBeVisible()
  await button('Новый компонент').click()
  await dialog.getByLabel('Название компонента').fill(name)
  await dialog.getByLabel('Модель').fill('Тестовый модуль')
  await dialog.getByLabel('Категория').fill('Датчики')
  await dialog.getByLabel('Технические характеристики').fill('Температура и влажность')
  await dialog.getByLabel('Datasheet').fill('http://example.org')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByLabel('Datasheet').fill('https://example.org/spec')
  await save()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(page.getByText(/Остаток пока неизвестен/)).toBeVisible()
  await button('Изменить').click()
  await dialog.getByLabel('Заметки').fill('Для проверки микроклимата на стенде')
  await save()
  await button('Новая партия').click()
  await dialog.getByLabel('Название партии').fill('Первая поставка')
  await dialog.getByLabel('Всего в партии').fill('6')
  await dialog.getByLabel('Цена за шт.').fill('125,50')
  await dialog.getByLabel('Место хранения').fill('Стеллаж 2')
  await dialog.getByLabel('Дата покупки').fill('2026-11-11')
  await dialog.getByLabel('Состояние').selectOption('good')
  await save()
  await expect(stats.getByText('753,00 сом')).toBeVisible()
  await button('Изменить партию').click()
  await dialog.getByLabel('Всего в партии').fill('7')
  await save()
  await expect(stats.getByText('878,50 сом')).toBeVisible()
  await button('Распределить').click()
  await dialog.getByLabel('Проект').selectOption(project.id)
  await dialog.getByLabel('Количество').fill('3')
  await save()
  await expect(button('Выдать резерв')).toBeVisible()
  await button('Выдать резерв').click()
  await save('Подтвердить')
  await page.reload()
  await expect(page.getByText('Выдано · 3 шт.', { exact: true })).toBeVisible()
  await expect(page.getByText('Доступно · 4', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Datasheet' })).toHaveAttribute(
    'href',
    'https://example.org/spec',
  )
  await fits(page)
  await page.screenshot({ path: info.outputPath('detail.png'), fullPage: true })
  await page.getByRole('link', { name: project.name, exact: true }).click()
  await expect(page.getByText('Резерв · 0 / Выдано · 3')).toBeVisible()
  await page.getByRole('link', { name, exact: true }).click()
  await button('Вернуть на склад').click()
  await dialog.getByLabel('Количество').fill('2')
  await save('Подтвердить')
  await expect(page.getByText('Доступно · 6')).toBeVisible()
  await expect(page.getByText('Возвращено из проекта · 2 шт.')).toBeVisible()
  await button('Распределить').click()
  await expect(dialog.getByLabel('Проект')).toHaveValue(project.id)
  await dialog.getByLabel('Количество').fill('2')
  await save()
  await expect(button('Снять резерв')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await fits(page)
  await page.screenshot({ path: info.outputPath('handset.png') })
  await button('Снять резерв').click()
  await save('Подтвердить')
  await expect(button('Снять резерв')).toHaveCount(0)
  await page.getByRole('link', { name: 'Все компоненты' }).click()
  await page.getByLabel('Категория').selectOption('Датчики')
  await page.getByLabel('Наличие').selectOption('inUse')
  await expect(page.getByRole('link', { name: /Открыть компонент/ })).toHaveCount(1)
  await page.getByRole('navigation').getByRole('link', { name: 'Каталог' }).click()
  await page.getByRole('button', { name: /Оборудование/ }).click()
  await page.getByRole('searchbox').fill(name)
  await expect(page.getByText('7 шт.', { exact: true })).toBeVisible()
  await page.getByRole('link', { name, exact: true }).click()
  await expect(page.getByText('Доступно · 6')).toBeVisible()
  expect(errors).toEqual([])
})

test('Inventory search, compact screens, loss of connection and retry', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1440, height: 965 })
  let failed = true
  await page.route('**/api/v1/components**', (route) =>
    failed
      ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Нет ответа склада' } } })
      : route.continue(),
  )
  await page.goto('/arsenal')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Нет ответа склада')
  failed = false
  await page.getByRole('button', { name: 'Повторить' }).click()
  const newButton = page.getByRole('button', { name: 'Новый компонент' })
  await expect(newButton).toBeEnabled()
  await page.screenshot({ path: info.outputPath('arsenal.png') })
  const search = page.getByLabel('Поиск оборудования')
  await search.fill('ничего не найдено 900')
  await expect(page.getByText('Совпадений нет')).toBeVisible()
  await search.clear()
  await context.setOffline(true)
  await expect(newButton).toBeDisabled()
  await context.setOffline(false)
  await expect(newButton).toBeEnabled()
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await fits(page)
    await newButton.click()
    await expect(page.getByLabel('Название компонента')).toBeVisible()
    await fits(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await page
    .getByRole('link', { name: /Открыть компонент/ })
    .first()
    .click()
  await page.getByRole('button', { name: 'Новая партия' }).click()
  await expect(page.getByLabel('Название партии')).toBeVisible()
  await fits(page)
})
