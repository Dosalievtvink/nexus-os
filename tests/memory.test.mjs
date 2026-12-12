import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'

const docs =
  'MASTER_SPEC ARCHITECTURE DATABASE API MQTT HARDWARE DESIGN_SYSTEM SECURITY ROADMAP CHANGELOG DECISIONS PROJECT_STATE TASKS KNOWN_ISSUES HANDOFF USER_REQUIREMENTS'.split(
    ' ',
  )
test('Original export is byte-identical to the owner attachment', () => {
  const bytes = readFileSync('docs/MASTER_SPEC.md')
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '073f56a59b83ba24ce79542c2de5439180b1cd5167126275bc6c73606d3aaf17',
  )
  assert.equal(bytes.toString().match(/^# \d{2}\./gm)?.length, 42)
})
test('Development memory is complete and relative Markdown links resolve', () => {
  for (const path of ['AGENTS.md', 'README.md', ...docs.map((d) => 'docs/' + d + '.md')]) {
    const content = readFileSync(path, 'utf8')
    assert.ok(content.trim(), path)
    for (const [, link] of content.matchAll(/\]\(([^):#]+\.md)(?:#.*?)?\)/g)) {
      assert.ok(readFileSync(resolve(dirname(path), link)).length, path + ' -> ' + link)
    }
  }
})
test('Backlog identifiers are unique', () => {
  const ids = [...readFileSync('docs/TASKS.md', 'utf8').matchAll(/^\| ((?:0|[IVX]+)-\d+)/gm)].map((m) => m[1])
  assert.ok(ids.length)
  assert.equal(ids.length, new Set(ids).size)
})
