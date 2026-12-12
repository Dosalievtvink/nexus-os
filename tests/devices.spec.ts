import { test, expect } from '@playwright/test'
import type { Dashboard } from '@nexus/core'

test('Devices API validates origin, typed input, permissions, retry and conflict', async ({
  request,
  baseURL,
}) => {
  const endpoint = '/api/v1/devices'
  const post = (data: unknown, origin = baseURL!) => request.post(endpoint, { data, headers: { origin } })
  const fields = { name: 'Тест API', controller: '', firmware: '', url: null }
  const create = { action: 'create', project_id: null, fields, request_id: crypto.randomUUID() }
  expect((await post(create, 'https://example.org')).status()).toBe(403)
  expect((await post({ ...create, fields: { ...fields, rssi: -50 } })).status()).toBe(400)
  expect((await post({ ...create, fields: { ...fields, url: 'http://example.org' } })).status()).toBe(400)
  const response = await post(create)
  expect(response.status()).toBe(200)
  const { id, revision } = await response.json()
  expect((await (await post(create)).json()).replayed).toBe(true)
  expect((await post({ ...create, fields: { ...fields, name: 'Повтор' } })).status()).toBe(409)
  expect((await request.get(endpoint + '?id=' + id + '&after=' + id)).status()).toBe(400)
  expect((await request.get(endpoint + '?id=' + id + '&id=' + id)).status()).toBe(400)
  expect((await request.get(endpoint + '?id=' + crypto.randomUUID())).status()).toBe(404)
  const policy = {
    id,
    revision,
    request_id: crypto.randomUUID(),
    action: 'policy',
    capabilities: ['status'],
    allowed: ['status'],
    confirm: false,
  }
  expect((await post(policy)).status()).toBe(400)
  expect((await post({ ...policy, confirm: true, allowed: ['command'] })).status()).toBe(400)
  expect((await post({ ...policy, confirm: true })).status()).toBe(200)
  expect((await post({ ...policy, request_id: crypto.randomUUID() })).status()).toBe(409)
  const ping = { type: 'device.ping', deviceId: id, request_id: crypto.randomUUID() }
  const enqueue = (data: unknown, origin = baseURL!) =>
    request.post('/api/v1/commands', { headers: { origin }, data })
  expect((await enqueue(ping, 'https://example.org')).status()).toBe(403)
  expect((await enqueue({ ...ping, type: 'unsupported' })).status()).toBe(400)
  expect((await enqueue({ ...ping, payload: {} })).status()).toBe(400)
  expect((await enqueue(ping)).status()).toBe(403)
  const result = await request.get(endpoint + '?id=' + id)
  expect(result.headers()['cache-control']).toContain('no-store')
  expect((await result.json()).items[0]).toMatchObject({
    id,
    connection: 'unknown',
    rssi: null,
    allowed: ['status'],
    config_version: null,
  })
  expect((await request.get('/api/v1/scada?id=' + id + '&hours=12')).status()).toBe(400)
  const history = await request.get('/api/v1/scada?id=' + id + '&hours=24')
  expect(await history.json()).toMatchObject({ count: 0, points: [], latest: [] })
  const both = ['ack', 'command']
  expect(
    (
      await post({
        ...policy,
        revision: 2,
        request_id: crypto.randomUUID(),
        confirm: true,
        capabilities: both,
        allowed: both,
      })
    ).status(),
  ).toBe(200)
  expect(
    (
      await enqueue({
        ...ping,
        type: 'display.apply',
        screen: { mode: 'clock', text: '', timezone: 'UTC', interval: 5, brightness: 20, animation: false },
      })
    ).status(),
  ).toBe(403)
  const queued = await enqueue(ping)
  expect(queued.status()).toBe(202)
  const { commandId } = await queued.json()
  expect((await (await enqueue(ping)).json()).commandId).toBe(commandId)
  const state = await request.get('/api/v1/commands?id=' + commandId)
  expect(await state.json()).toMatchObject({ status: 'queued', attempts: 0, deviceId: id })
  expect((await request.get('/api/v1/commands?id=' + crypto.randomUUID())).status()).toBe(404)
  expect((await request.get('/api/v1/commands?id=' + commandId + '&id=' + commandId)).status()).toBe(400)
})

test('Engineering Lab registers a device, configures versions, survives reload and revokes access', async ({
  page,
  context,
  request,
}, info) => {
  test.setTimeout(115000)
  const data: Dashboard = await (await request.get('/api/v1/dashboard')).json()
  const project = data.projects[0]
  const name = 'Стенд климата'
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const fits = async () => {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0)
    await expect
      .poll(() =>
        page
          .locator('nav a,nav button,dialog[open]')
          .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
      )
      .toBeTruthy()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/dashboard')
  await button('Ещё').click()
  let fail = true
  await page.route('**/api/v1/devices**', (r) =>
    fail
      ? r.fulfill({ status: 503, json: { error: { code: 'NETWORK', message: 'Повторите запрос' } } })
      : r.continue(),
  )
  await dialog.getByRole('link', { name: 'Устройства' }).click()
  await expect(page.locator('.devices [role=alert]')).toContainText('Повторите запрос')
  fail = false
  await page.locator('.devices').getByRole('button', { name: 'Повторить' }).click()
  await button('Новое устройство').click()
  await dialog.getByLabel('Название устройства').fill(name)
  await dialog.getByLabel('Модель контроллера').fill('ESP32-S3')
  await dialog.getByLabel('Версия прошивки').fill('0.1.0')
  await dialog.getByLabel('Проект').selectOption(project.id)
  await fits()
  await button('Сохранить').click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await expect(page.locator('.deviceStatus')).toContainText('Нет данных')
  const part = data.components[0]
  const composition = page.locator('.composition')
  await page.getByLabel('Компонент из Arsenal').selectOption(part.id)
  await page.getByLabel('Количество в устройстве').fill('2')
  await button('Добавить в состав').click()
  await expect(composition).toContainText('В составе · 2 шт.')
  await composition.getByRole('button', { name: 'Изменить', exact: true }).click()
  await page.getByLabel('Количество в устройстве').fill('3')
  await button('Изменить количество').click()
  await expect(composition).toContainText('В составе · 3 шт.')
  await page.reload()
  await composition.getByRole('link', { name: part.name }).click()
  await page.getByRole('link', { name: name + ' · 3 шт.' }).click()
  await expect(composition).toContainText('В составе · 3 шт.')
  await expect(button('Новая версия')).toHaveCount(0)
  await button('Настроить права').click()
  await page.setViewportSize({ width: 320, height: 780 })
  await fits()
  const grant = dialog.getByLabel('Разрешить · Телеметрия')
  await expect(grant).toBeDisabled()
  for (const cap of ['Телеметрия', 'Конфигурация', 'Состояние связи', 'Команды', 'Подтверждения'])
    await dialog.getByLabel('Есть · ' + cap).check()
  await grant.check()
  await dialog.getByLabel('Разрешить · Команды').check()
  await dialog.getByLabel('Разрешить · Подтверждения').check()
  page.once('dialog', (d) => d.dismiss())
  await button('Сохранить').click()
  await expect(dialog).toBeVisible()
  page.once('dialog', (d) => d.accept())
  await button('Сохранить').click()
  await expect(page.getByText('Разрешено', { exact: true })).toHaveCount(3)
  await page.getByLabel('Мин. RSSI, dBm').fill('-85')
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/devices') && r.request().method() === 'POST',
  )
  await button('Сохранить пороги').click()
  expect((await saved).ok()).toBeTruthy()
  await page.reload()
  await expect(page.getByLabel('Мин. RSSI, dBm')).toHaveValue('-85')
  await button('Новая версия').click()
  await dialog.getByLabel('Интервал телеметрии, с').fill('15')
  await button('Сохранить версию').click()
  await expect(page.getByText('Версия 1', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('Телеметрия каждые 15 с')).toBeVisible()
  await context.setOffline(true)
  await expect(button('Настроить права')).toBeDisabled()
  await expect(composition.getByRole('button', { name: 'Убрать' })).toBeDisabled()
  await context.setOffline(false)
  await expect(button('Настроить права')).toBeEnabled()
  await button('Новая версия').click()
  await dialog.getByLabel('Интервал проверки связи, с').fill('60')
  await button('Сохранить версию').click()
  await expect(page.getByText('Версия 2', { exact: true })).toBeVisible()
  for (const width of [320, 390, 916, 1440]) {
    await page.setViewportSize({ width, height: 960 })
    await fits()
    if (process.env.NEXUS_SCREENSHOTS === '1' && (width === 390 || width === 1440)) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({
        path: info.outputPath(width === 390 ? 'devices-mobile.png' : 'devices.png'),
        animations: 'disabled',
        fullPage: width === 1440,
      })
    }
  }
  await page.goto('/dashboard')
  await page.locator('.latestDevice').filter({ hasText: name }).click()
  await page.locator('.directoryProjects a').filter({ hasText: project.name }).click()
  await page.getByRole('link', { name, exact: true }).click()
  await expect(button('Скрыть связь')).toBeVisible()
  await button('Проверить связь').click()
  await expect(page.locator('.deviceProbe')).toContainText('в очереди')
  page.once('dialog', (d) => d.accept())
  await button('В архив').click()
  await expect(button('Восстановить')).toBeVisible()
  await expect(page.locator('.deviceProbe')).toContainText('Проверка отменена')
  await button('Восстановить').click()
  await expect(button('Настроить права')).toBeVisible()
  await expect(page.getByText('Разрешено', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Версия 2', { exact: true })).toBeVisible()
  await page.locator('.devices').getByRole('link', { name: 'Реестр устройств' }).click()
  await page.getByLabel('Поиск устройств').fill('esp32')
  await expect(page.locator('.directoryRow')).toHaveCount(1)
  await page.locator('.devices').getByRole('link', { name: 'Display Studio' }).click()
  await page.getByLabel('Источник и режим').selectOption('message')
  await page.getByLabel('Сообщение · до 40 символов').fill('Дисплей')
  await expect(page.locator('.oled')).toContainText('Дисплей')
  await expect(button('Применить на устройстве')).toHaveCount(0)
})
