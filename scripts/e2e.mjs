import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'

// Each suite starts its own server with the normal request limits. Keep the Foundation
// database on disk for upgrade tests. Other fixtures live for a single server run.
const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
const args = process.argv.slice(2)
const specs = readdirSync('tests').filter((name) => name.endsWith('.spec.ts')).sort()
const focused = args.filter((arg) => arg.includes('.spec.ts'))
const suites = focused.length ? focused : specs
if (!suites.length) throw Error('Нет браузерных тестов')
for (const suite of suites) {
  const name = specs.find((file) => suite.includes(file))
  if (!name) throw Error('Неизвестный тест ' + suite)
  const flags = args.filter((arg) => !focused.includes(arg))
  const result = spawnSync(process.execPath, [cli, 'test', suite, '--output=test-results/' + name, ...flags], {
    stdio: 'inherit',
    env: { ...process.env, NEXUS_E2E_MEMORY: name === 'foundation.spec.ts' ? '0' : '1' },
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
