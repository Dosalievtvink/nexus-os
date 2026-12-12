import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const e2e = process.argv.includes('--e2e')
process.env.NEXUS_LAB_ROOT = process.cwd()
process.env.NEXUS_E2E = e2e ? '1' : '0'
mkdirSync(resolve('.local'), { recursive: true })
process.chdir(resolve('apps/web'))
process.argv = [
  process.execPath,
  require.resolve('next/dist/bin/next'),
  'dev',
  '--webpack',
  '-H',
  '127.0.0.1',
  '-p',
  e2e ? '3217' : '3000',
]
require('next/dist/bin/next')
