import { test, expect } from '@playwright/test'

test('API rejects invalid origins, malformed settings and stale revisions', async ({ request, baseURL }) => {
  const res = await request.get('/api/v1/dashboard')
  expect(res.status()).toBe(200)
  expect(res.headers()['cache-control']).toContain('no-store')
  const current = await res.json()
  expect(current.local).toBe(true)
  const change = (data: unknown, origin = baseURL!) =>
    request.put('/api/v1/settings', { headers: { origin }, data })
  expect((await change(current.settings, 'https://example.org')).status()).toBe(403)
  expect((await change({ ...current.settings, display_name: ' ' })).status()).toBe(400)
  expect((await change({ ...current.settings, revision: current.settings.revision + 1 })).status()).toBe(409)
})

for (const [width, height] of [
  [1440, 940],
  [390, 844],
  [320, 700],
]) {
  test('Command Center ' + width, async ({ page, context, request, baseURL }, info) => {
    await page.setViewportSize({ width, height })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const snapshot = await (await request.get('/api/v1/dashboard')).json()
    const initial = {
      ...snapshot.settings,
      display_name: 'Инженер',
      timezone: 'Asia/Bishkek',
      show_catalog: true,
    }
    expect(
      (await request.put('/api/v1/settings', { data: initial, headers: { origin: baseURL! } })).ok(),
    ).toBeTruthy()
    await page.goto('/dashboard')
    await expect(page.getByText('Локальная демо-среда')).toBeVisible()
    await expect(page.getByRole('heading', { name: /Инженер/ })).toBeVisible()
    await expect(page.getByText('PGlite')).toBeVisible()
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await fits()
    await page.screenshot({ path: info.outputPath('overview.png'), fullPage: true })
    await page.getByRole('button', { name: /Оборудование/ }).click()
    await page.getByRole('link', { name: 'Все записи' }).click()
    await expect(page.getByText('ESP32-S3-N16R8')).toBeVisible()
    await fits()
    await page.getByRole('searchbox').fill('Пустой поиск 123')
    await expect(page.getByText('Совпадений нет')).toBeVisible()
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByText('Настройки').click()
    await page.getByLabel('Имя для приветствия').fill('Тест ' + width)
    await page.getByLabel('Часовой пояс').selectOption('UTC')
    await page.getByLabel('Каталог на главном экране').uncheck()
    await page.getByRole('button', { name: 'Сохранить' }).click()
    await expect(page.getByText('Сохранено', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Имя для приветствия')).toHaveValue('Тест ' + width)
    await expect(page.getByLabel('Часовой пояс')).toHaveValue('UTC')
    await expect(page.getByLabel('Каталог на главном экране')).not.toBeChecked()
    await fits()
    await page.getByRole('link', { name: 'Command Center' }).click()
    await expect(page.getByText('Настройки сохранены').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Каталог' })).toHaveCount(0)
    await context.setOffline(true)
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Нет сети')
    await context.setOffline(false)
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

test('Empty snapshot and recoverable error', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/v1/dashboard')).json()
  let unavailable = true
  await page.route('**/api/v1/dashboard', (route) =>
    unavailable
      ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Нет соединения' } } })
      : route.fulfill({
          json: {
            ...snapshot,
            layout: {
              ...snapshot.layout,
              profiles: snapshot.layout.profiles.map((p: { id: string }) => ({
                ...p,
                widgets: [
                  { id: 'catalog', size: 'half' },
                  { id: 'events', size: 'half' },
                ],
              })),
            },
            events: [],
            projects: [],
            settings: { ...snapshot.settings, show_catalog: true },
          },
        }),
  )
  await page.goto('/dashboard')
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('Нет соединения')
  unavailable = false
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByText('В каталоге пока нет записей')).toBeVisible()
  await expect(page.getByText('Событий пока нет')).toBeVisible()
})
