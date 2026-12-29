import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ownerSessionWindow } from '../apps/web/lib/session-policy.ts'

const verifiedAt = 1_800_000_000
const week = 604800
const claims = { aal: 'aal2', amr: [{ method: 'totp', timestamp: verifiedAt }] }

test('owner renewal keeps a short access cookie and the original seven-day deadline', () => {
  assert.deepEqual(ownerSessionWindow(claims, 7200, verifiedAt), { maxAge: 3600, refreshMaxAge: week })
  assert.deepEqual(ownerSessionWindow(claims, 7200, verifiedAt + week - 45), { maxAge: 45, refreshMaxAge: 45 })
  assert.equal(ownerSessionWindow(claims, 3600, verifiedAt + week), null)
})

test('no owner renewal without timely TOTP and AAL2', () => {
  assert.equal(ownerSessionWindow({ ...claims, aal: 'aal1' }, 3600, verifiedAt), null)
  assert.equal(ownerSessionWindow({ ...claims, amr: [{ method: 'password', timestamp: verifiedAt }] }, 3600, verifiedAt), null)
  assert.equal(ownerSessionWindow(claims, 3600, verifiedAt - 61), null)
  assert.equal(ownerSessionWindow(claims, 0, verifiedAt), null)
})
