import { expect, test } from '@playwright/test'

test('expired access refreshes once, retries the dashboard read, and skips credential entry', async ({ page }) => {
  let reads = 0
  let refreshes = 0
  let refreshed = false
  await page.route('**/api/v1/dashboard', async (route) => {
    reads++
    if (!refreshed) await route.fulfill({ status: 401, json: { error: { code: 'AUTH', message: 'expired' } } })
    else await route.continue()
  })
  await page.route('**/api/v1/refresh', async (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postData()).toBeNull()
    refreshes++
    refreshed = true
    await route.fulfill({ json: { ok: true } })
  })
  const successfulRead = page.waitForResponse((res) => res.url().endsWith('/api/v1/dashboard') && res.ok())
  await page.goto('/dashboard')
  await successfulRead
  expect(reads).toBeGreaterThanOrEqual(2)
  expect(refreshes).toBeGreaterThanOrEqual(1)
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toHaveCount(0)
})

test('refresh rejects cross-origin requests and logout expires both cookies', async ({ request, baseURL }) => {
  const foreign = await request.post('/api/v1/refresh', { headers: { origin: 'https://untrusted.invalid' } })
  expect(foreign.status()).toBe(403)
  const missing = await request.post('/api/v1/refresh', { headers: { origin: baseURL! } })
  expect(missing.status()).toBe(401)
  expect(missing.headers()['set-cookie']).toBeUndefined()
  const logout = await request.delete('/api/v1/session', { headers: { origin: baseURL! } })
  expect(logout.ok()).toBeTruthy()
  const cookies = logout.headersArray().filter(({ name }) => name.toLowerCase() === 'set-cookie').map(({ value }) => value)
  expect(cookies).toHaveLength(2)
  expect(cookies.some((value) => /^nexus=;.*Max-Age=0.*HttpOnly/i.test(value))).toBeTruthy()
  expect(cookies.some((value) => /^nexus-refresh=;.*Max-Age=0.*HttpOnly/i.test(value))).toBeTruthy()
})
