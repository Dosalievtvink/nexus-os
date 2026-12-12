// Built app, deliberately empty provider settings. No external service requests.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'

process.env.NODE_ENV = 'production'
process.env.NEXT_TELEMETRY_DISABLED = '1'
process.env.NEXUS_LAB_ROOT = process.cwd()
for (const name of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'NEXUS_OWNER_ID', 'NEXUS_ORIGIN']) {
  process.env[name] = ''
}
const { default: next } = await import('next')
const app = next({ dev: false, dir: 'apps/web' })
await app.prepare()
const server = createServer(app.getRequestHandler())
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/'
  const health = await fetch(base + 'health')
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: 'ok' })
  const setup = await fetch(base + 'setup', { method: 'POST' })
  assert.equal(setup.status, 403)
  const dashboard = await fetch(base + 'dashboard')
  assert.equal(dashboard.status, 503)
  assert.equal((await dashboard.json()).error.code, 'CONFIG')
  assert.match(dashboard.headers.get('cache-control'), /no-store/)
  for (const resource of [
    'notifications',
    'layout',
    'channels',
    'projects',
    'tasks',
    'components',
    'contacts',
    'documents',
    'files?document=' + crypto.randomUUID(),
    'devices',
    'scada?id=' + crypto.randomUUID() + '&hours=24',
    'commands?id=' + crypto.randomUUID(),
    'interactions',
    'graph',
    'timeline',
    'search?q=test',
    'relationships?entityId=' + crypto.randomUUID(),
  ]) {
    const result = await fetch(base + resource, {
      method: ['channels', 'layout'].includes(resource) ? 'PUT' : 'GET',
    })
    assert.equal(result.status, 503)
    assert.equal((await result.json()).error.code, 'CONFIG')
    assert.match(result.headers.get('cache-control'), /no-store/)
  }
  console.log('OK · Production health only, unconfigured private endpoints stay closed.')
} finally {
  server.close()
  await app.close()
}
