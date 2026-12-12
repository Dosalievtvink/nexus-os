import { test, expect, type APIRequestContext } from '@playwright/test'
import type { Dashboard } from '@nexus/core'

async function load(request: APIRequestContext): Promise<Dashboard> {
  const response = await request.get('/api/v1/dashboard')
  expect(response.status()).toBe(200)
  const result = await response.json()
  expect(result.local).toBe(true)
  return result
}

for (const width of [1440, 390, 320]) {
  test('Widgets, profiles and notifications ' + width, async ({ page, baseURL, request }, info) => {
    const start = await load(request)
    const headers = { origin: baseURL! }
    const put = (path: string, data: unknown) => request.put('/api/v1/' + path, { headers, data })
    const original = start.layout
    const prefs = start.settings
    await page.setViewportSize({ width, height: 900 })
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const testName = 'Работа ' + width
    try {
      await page.goto('/dashboard')
      await page.getByRole('button', { name: 'Виджеты', exact: true }).click()
      const editor = page.getByRole('dialog', { name: 'Настройка виджетов' })
      await editor.getByRole('button', { name: 'Создать' }).click()
      await editor.getByLabel('Название профиля').fill(testName)
      await editor.getByRole('button', { name: 'Добавить · Сводка' }).click()
      await editor.getByRole('button', { name: 'Добавить · Уведомления' }).click()
      await editor.getByRole('button', { name: 'Скрыть · Подключения' }).click()
      const up = editor.getByRole('button', { name: 'Выше · Сводка' })
      await up.focus()
      await page.keyboard.press('Enter')
      await editor.getByRole('button', { name: 'На всю ширину · Сводка' }).click()
      await fits()
      await expect.poll(() => editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.screenshot({ path: info.outputPath('editor.png') })
      await editor.getByRole('button', { name: 'Сохранить профиль' }).click()
      await expect(editor).toHaveCount(0)
      await page.reload()
      const picker = page.getByLabel('Профиль рабочего стола')
      await expect(picker.locator('option:checked')).toHaveText(testName)
      const summary = page.getByRole('region', { name: 'Виджет · Сводка' })
      await expect(summary).toBeVisible()
      await expect(summary).toHaveClass(/full/)
      await expect(page.getByRole('heading', { name: 'Подключения' })).toHaveCount(0)
      const widgets = await page
        .locator('[data-widget]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-widget')))
      expect(widgets.indexOf('summary')).toBeLessThan(widgets.indexOf('events'))
      await fits()
      await picker.selectOption(original.active)
      await expect(summary).toHaveCount(0)
      await page.reload()
      await expect(picker).toHaveValue(original.active)
      await page.getByRole('link', { name: /Уведомления ·/ }).click()
      await page.getByLabel('Статус прочтения').selectOption('unread')
      await page.getByLabel('Важность').selectOption('info')
      await page.locator('button.inboxItem').first().click()
      const details = page.getByRole('dialog', { name: 'Детали уведомления' })
      await expect(details.getByText('Связанное событие')).toBeVisible()
      const id = await details.locator('code').last().textContent()
      await page.screenshot({ path: info.outputPath('details.png') })
      await details.getByRole('button', { name: 'Отметить прочитанным' }).click()
      await expect(details).toHaveCount(0)
      await page.reload()
      await page.getByLabel('Статус прочтения').selectOption('read')
      await page.locator('button.inboxItem').first().click()
      await expect(details.locator('code').last()).toHaveText(id!)
      await details.getByRole('button', { name: 'Отметить непрочитанным' }).click()
      await expect(details).toHaveCount(0)
      await page.getByLabel('Важность').selectOption('critical')
      await expect(page.getByText('Нет уведомлений по выбранным фильтрам')).toBeVisible()
      await fits()
      await page.getByRole('link', { name: 'Каналы' }).click()
      const banner = page.getByLabel('Баннеры в открытом приложении')
      await banner.uncheck()
      await expect(banner).toBeEnabled()
      await expect(banner).not.toBeChecked()
      await expect(page.getByText(/Загружена новая версия/)).toHaveCount(0)
      await page.reload()
      await expect(banner).not.toBeChecked()
      await fits()
    } finally {
      const last = await load(request)
      expect((await put('layout', { revision: last.settings.revision, layout: original })).ok()).toBeTruthy()
      const restored = await load(request)
      expect(
        (await put('channels', { revision: restored.settings.revision, channels: start.channels })).ok(),
      ).toBeTruthy()
      expect((await load(request)).settings.show_catalog).toBe(prefs.show_catalog)
    }
  })
}

test('An older editor cannot silently overwrite a newer revision', async ({ page, request, baseURL }) => {
  const current = await load(request)
  await page.goto('/dashboard')
  await page.getByRole('button', { name: 'Виджеты', exact: true }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Название профиля').fill('Черновик')
  const saved = await request.put('/api/v1/settings', {
    headers: { origin: baseURL! },
    data: { ...current.settings, clock_seconds: !current.settings.clock_seconds },
  })
  expect(saved.ok()).toBeTruthy()
  await form.getByRole('button', { name: 'Сохранить профиль' }).click()
  await expect(form.getByText(/черновик не применён/)).toBeVisible()
  await expect(form.getByLabel('Название профиля')).toHaveValue('Черновик')
  await form.getByRole('button', { name: 'Загрузить новую версию' }).click()
  await expect(form.getByLabel('Название профиля')).not.toHaveValue('Черновик')
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
})

test('Failed refresh preserves widgets and labels the old snapshot', async ({ page }) => {
  await page.clock.install()
  await page.goto('/dashboard')
  const events = page.getByRole('region', { name: 'Виджет · Журнал событий' })
  await expect(events).toHaveAttribute('data-status', 'online')
  await expect(events).toHaveAttribute('data-demo', 'true')
  await page.route('**/api/v1/dashboard', (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Источник недоступен' } } }),
  )
  await page.getByRole('button', { name: 'Обновить данные' }).click()
  await expect(events).toHaveAttribute('data-status', 'error')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Источник недоступен')
  await page.clock.fastForward(91000)
  await expect(events).toHaveAttribute('data-status', 'stale')
  await expect(events.getByText('Данные устарели')).toBeVisible()
  await page.unroute('**/api/v1/dashboard')
  await page.getByRole('button', { name: 'Обновить данные' }).click()
  await expect(events).toHaveAttribute('data-status', 'online')
})
