import { expect, test } from '@playwright/test'
import type { Dashboard } from '@nexus/core'

test('Radar reads real-shaped journal signals, drops duplicates and retains the last snapshot on failure', async ({ page, request }) => {
  const baseline = await request.get('/api/v1/dashboard')
  expect(baseline.ok()).toBeTruthy()
  const data: Dashboard = await baseline.json()
  const id = crypto.randomUUID()
  const recordedAt = '2026-12-17T10:00:00.000Z'
  let failed = false
  await page.route('**/api/v1/dashboard', async (route) => {
    if (failed) {
      await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Источник недоступен' } } })
      return
    }
    const signal = { id, created_at: recordedAt, type: 'device.threshold.critical' }
    const routine = { id: crypto.randomUUID(), created_at: recordedAt, type: 'workspace.created' }
    await route.fulfill({
      json: { ...data, events: page.url().endsWith('/radar') ? [signal, signal, routine] : [signal, routine] },
    })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/radar')
  const radar = page.getByRole('region', { name: 'Сигналы радара' })
  const source = radar.getByRole('link', { name: 'Источник в журнале' })
  await expect(source).toHaveCount(1)
  await expect(radar.getByText('Превышен критический порог')).toBeVisible()
  await expect(radar.getByText('Рабочее пространство создано')).toHaveCount(0)
  await expect(radar.locator('time').last()).toHaveAttribute('datetime', recordedAt)
  failed = true
  await page.getByRole('button', { name: 'Обновить радар' }).click()
  await expect(radar.getByText(/Показаны последние полученные данные/)).toBeVisible()
  await expect(source).toHaveCount(1)
  failed = false
  await source.click()
  await expect(page).toHaveURL(new RegExp('/events#event-' + id + '$'))
  await expect(page.locator('#event-' + id)).toBeVisible()

  await page.goto('/radar')
  await radar.getByRole('button', { name: 'Сохранить в Vault' }).click()
  const saved = radar.getByRole('link', { name: 'Открыть в Vault и привязать' })
  await expect(saved).toHaveAttribute('href', /\/vault\?id=/)
  const savedHref = await saved.getAttribute('href')
  await page.reload()
  await radar.getByRole('button', { name: 'Сохранить в Vault' }).click()
  await expect(saved).toHaveAttribute('href', savedHref!)
  await saved.click()
  await expect(page.getByRole('heading', { name: 'Превышен критический порог' })).toBeVisible()
  const picker = page.getByLabel('Связать с проектом')
  const option = picker.locator('option').nth(1)
  await expect(option).toHaveAttribute('value', /[a-f0-9-]{36}/)
  await picker.selectOption((await option.getAttribute('value'))!)
  await page.getByRole('button', { name: 'Связать', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Скрыть связь' })).toBeVisible()
})
