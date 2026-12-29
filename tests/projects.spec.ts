import { test, expect, type Page } from '@playwright/test'
import type { Project, WorkPage } from '@nexus/core/projects'

const fits = async (page: Page) => {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0)
  await expect
    .poll(() =>
      page.locator('dialog[open]').evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth)),
    )
    .toBe(true)
}

test('Projects API validates requests and protects existing versions', async ({ request, baseURL }) => {
  const get = async (query = '') => request.get('/api/v1/projects' + query)
  const post = (data: unknown, origin = baseURL!) =>
    request.post('/api/v1/projects', { data, headers: { origin } })
  expect((await get('?offset=-1')).status()).toBe(400)
  expect((await get('?id=' + crypto.randomUUID())).status()).toBe(404)
  const { items }: WorkPage = await (await get()).json()
  const project = items.find((p) => !p.archived_at)!
  const edit = {
    action: 'project.archive',
    project_id: project.id,
    revision: project.revision + 1,
    request_id: crypto.randomUUID(),
  }
  expect((await post(edit, 'https://example.org')).status()).toBe(403)
  expect((await post({ ...edit, extra: 'x'.repeat(13000) })).status()).toBe(400)
  expect((await post({ ...edit, action: 'task.create' })).status()).toBe(400)
  expect((await post(edit)).status()).toBe(409)
  const again = await (await get('?id=' + project.id)).json()
  expect(again.items[0].revision).toBe(project.revision)
})

test('Project, roadmap, board, history and reversible archive', async ({ page, request, baseURL }, info) => {
  test.setTimeout(120000)
  await page.setViewportSize({ width: 1440, height: 940 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const tab = (name: string) =>
    page.getByRole('group', { name: 'Разделы проекта' }).getByRole('link', { name, exact: true })
  const form = page.getByRole('dialog')
  const save = async () => {
    await form.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(form).toHaveCount(0)
  }
  const snapshot = async () => (await (await request.get('/api/v1/dashboard')).json()).openTasks
  const before = await snapshot()
  const name = 'Испытательный стенд · ' + crypto.randomUUID().slice(0, 6)
  const project = async (): Promise<Project> => {
    const id = new URL(page.url()).searchParams.get('id')
    return (await (await request.get('/api/v1/projects?id=' + id)).json()).items[0]
  }
  let id = ''
  try {
    await page.goto('/projects')
    await expect(button('Новый проект')).toBeVisible()
    await fits(page)
    await page.screenshot({ path: info.outputPath('projects.png'), fullPage: true })
    await button('Новый проект').click()
    await form.getByLabel('Название проекта').fill(name)
    await form.getByLabel('Категория').fill('Электроника')
    await form.getByLabel('Статус').selectOption('Planning')
    await form.getByLabel('Приоритет').selectOption('high')
    await form.getByLabel('Срок').fill('2027-03-12')
    await form.getByLabel('Бюджет').fill('-1')
    await form.getByRole('button', { name: 'Сохранить' }).click()
    await expect(form.getByRole('alert')).toBeVisible()
    await form.getByLabel('Бюджет').fill('2400,50')
    await form.getByLabel('Описание').fill('Проверка питания и калибровка датчиков.')
    await save()
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    id = (await project()).id
    await expect(page.getByText('2400,50 сом')).toBeVisible()
    await button('Изменить').click()
    await form.getByLabel('Статус').selectOption('In Development')
    await save()
    await expect(page.getByText('In Development', { exact: true })).toBeVisible()
    await tab('Документы').click()
    await button('Добавить').click()
    await form.getByLabel('Название').fill('Протокол испытаний')
    await save()
    await expect(page.getByText('Протокол испытаний')).toBeVisible()
    await tab('Компоненты').click()
    await button('Связать').click()
    await expect(button('Отвязать')).toBeVisible()
    await tab('Дорожная карта').click()
    await button('Новый этап').click()
    await form.getByLabel('Название этапа').fill('Сборка прототипа')
    await form.getByLabel('Срок').fill('2027-02-01')
    await save()
    const task = 'Калибровка датчиков'
    await button('Добавить задачу').click()
    await form.getByLabel('Название задачи').fill(task)
    await form.getByLabel('Приоритет').selectOption('high')
    await form.getByLabel('Срок').fill('2027-01-15')
    await form.getByLabel('Описание').fill('Сверить показания с эталоном и сохранить замеры.')
    await save()
    await expect(page.getByText('Выполнено задач · 0 из 1')).toBeVisible()
    expect(await snapshot()).toBe(before + 1)
    await tab('Задачи').click()
    await page
      .locator('article.taskCard')
      .filter({ hasText: task })
      .dragTo(page.getByRole('region', { name: 'В работе' }))
    await expect(page.getByRole('region', { name: 'В работе' }).getByText(task)).toBeVisible()
    for (const [title, stage] of [
      ['Подготовить протокол', 'todo'],
      ['Проверить питание', 'done'],
    ]) {
      await button('Новая задача').click()
      await form.getByLabel('Название задачи').fill(title)
      await form.getByLabel('Колонка').selectOption(stage)
      await save()
    }
    await page.reload()
    await expect(button(task)).toBeVisible()
    await fits(page)
    await page.screenshot({ path: info.outputPath('kanban.png'), fullPage: true })
    await page.getByRole('navigation').getByRole('link', { name: 'Задачи', exact: true }).click()
    await page.getByLabel('Фильтр по проекту').selectOption(id)
    await page.getByLabel('Статус задачи · ' + task).selectOption('done')
    await expect(page.getByRole('region', { name: 'Готово' }).getByText(task)).toBeVisible()
    expect(await snapshot()).toBe(before + 1)
    await page.goto('/projects?id=' + id + '&tab=activity')
    await expect(page.getByText('Задача выполнена · ' + task, { exact: true })).toHaveCount(1)
    await tab('Дорожная карта').click()
    await expect(page.getByText('Выполнено задач · 1 из 1')).toBeVisible()
    page.once('dialog', (dialog) => dialog.accept())
    await button('В архив').click()
    await expect(button('Восстановить')).toBeVisible()
    expect(await snapshot()).toBe(before)
    await page.getByRole('link', { name: 'К архиву' }).click()
    await page.getByLabel('Поиск по проектам').fill(name)
    await page.getByRole('link', { name: 'Открыть проект · ' + name }).click()
    await button('Восстановить').click()
    await expect(button('В архив')).toBeVisible()
    const restored = await project()
    expect(restored.status).toBe('In Development')
    expect(restored.components).toHaveLength(1)
    expect(restored.tasks).toHaveLength(3)
    expect(restored.resources[0].title).toBe('Протокол испытаний')
    expect(await snapshot()).toBe(before + 1)
    expect(errors).toEqual([])
  } finally {
    if (id) {
      const p: Project = (await (await request.get('/api/v1/projects?id=' + id)).json()).items[0]
      if (!p.archived_at)
        expect(
          (
            await request.post('/api/v1/projects', {
              headers: { origin: baseURL! },
              data: {
                action: 'project.archive',
                request_id: crypto.randomUUID(),
                project_id: id,
                revision: p.revision,
              },
            })
          ).ok(),
        ).toBeTruthy()
    }
  }
})

test('Task board syncs a second client, retries quietly and preserves a draft', async ({ page, browser }) => {
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const phone = await phoneContext.newPage()
  const draft = 'Несохранённый черновик'
  const suffix = crypto.randomUUID().slice(0, 6)
  const original = 'Задача · ' + suffix
  const edited = 'Изменено с телефона · ' + suffix
  const third = 'Повторно изменено · ' + suffix
  const dialog = page.getByRole('dialog')
  const saveOnPhone = async (name: string) => {
    const form = phone.getByRole('dialog')
    await form.getByLabel('Название задачи').fill(name)
    await form.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(form).toHaveCount(0)
    await expect(phone.getByRole('button', { name, exact: true })).toBeVisible()
  }
  try {
    await page.clock.install()
    await page.goto('/tasks')
    await expect(page.getByRole('button', { name: 'Новая задача' })).toBeEnabled()
    await phone.clock.install()
    await phone.goto(page.url())
    await phone.getByRole('button', { name: 'Новая задача' }).click()
    await saveOnPhone(original)
    const task = (title: string) => page.getByRole('button', { name: title, exact: true })
    await page.clock.fastForward(15000)
    await expect(task(original)).toBeVisible()

    // Drop one background read; the old board stays usable and the next interval recovers.
    let reads = 0
    let fail = true
    await page.route('**/api/v1/tasks?*', async (route) => {
      reads++
      if (!fail) return route.continue()
      fail = false
      await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Нет соединения' } } })
    })
    await phone.getByRole('button', { name: original, exact: true }).click()
    await saveOnPhone(edited)
    const failedRead = page.waitForResponse((r) => r.status() === 503 && r.url().includes('/api/v1/tasks?'))
    await page.clock.fastForward(15000)
    await failedRead
    await expect(task(original)).toBeVisible()
    await expect(page.locator('.workRoot').getByRole('alert')).toHaveCount(0)
    await page.clock.fastForward(15000)
    await expect(task(edited)).toBeVisible()

    await task(edited).click()
    await dialog.getByLabel('Название задачи').fill(draft)
    await phone.getByRole('button', { name: edited, exact: true }).click()
    await saveOnPhone(third)
    const before = reads
    await page.clock.fastForward(15000)
    expect(reads).toBe(before)
    await expect(dialog.getByLabel('Название задачи')).toHaveValue(draft)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.clock.fastForward(15000)
    await expect(task(third)).toBeVisible()

    // Verify the reverse direction: a desktop status change reaches the phone.
    await page.getByLabel('Статус задачи · ' + third).selectOption('done')
    const doneOnDesktop = page.getByRole('region', { name: 'Готово' })
    const doneOnPhone = phone.getByRole('region', { name: 'Готово' })
    await expect(doneOnDesktop.getByText(third, { exact: true })).toBeVisible()
    await phone.clock.fastForward(15000)
    await expect(doneOnPhone.getByText(third, { exact: true })).toBeVisible()
  } finally {
    await phoneContext.close()
  }
})

test('Small screens, offline, retry, filtering and forms', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let unavailable = true
  await page.route('**/api/v1/projects?*', (r) =>
    unavailable
      ? r.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Нет соединения' } } })
      : r.continue(),
  )
  await page.goto('/projects')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Нет соединения')
  unavailable = false
  await page.getByRole('button', { name: 'Повторить' }).click()
  const search = page.getByLabel('Поиск по проектам')
  await search.fill('отсутствующий проект 123')
  await expect(page.getByText('Совпадений нет')).toBeVisible()
  await search.clear()
  await context.setOffline(true)
  await expect(page.getByRole('button', { name: 'Новый проект' })).toBeDisabled()
  await context.setOffline(false)
  await expect(page.getByRole('button', { name: 'Новый проект' })).toBeEnabled()
  await page.screenshot({ path: info.outputPath('mobile.png') })
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({ width, height: 844 })
    await fits(page)
    await page.getByRole('button', { name: 'Новый проект' }).click()
    await expect(page.getByLabel('Название проекта')).toBeVisible()
    await fits(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await page.setViewportSize({ width: 320, height: 700 })
  await page
    .getByRole('link', { name: /Открыть проект/ })
    .first()
    .click()
  await page.getByRole('group', { name: 'Разделы проекта' }).getByRole('link', { name: 'Задачи' }).click()
  await page.getByRole('button', { name: 'Новая задача' }).click()
  await expect(page.getByLabel('Название задачи')).toBeVisible()
  await fits(page)
})
