import test from 'node:test'
import assert from 'node:assert/strict'
import { scanApplications, statusText } from '../src/discovery.js'

test('desktop bridge returns the contract rows without creating channels', async () => {
  const rows = [
    {
      id: 'codex',
      name: 'Codex',
      kind: 'local_cli',
      path: '/example/codex',
      version: 'test',
      status: 'detected',
      detail: '',
    },
    {
      id: 'grokbot',
      name: 'Grok Bot',
      kind: 'hosted',
      path: '',
      version: '',
      status: 'not_applicable',
      detail: '',
    },
  ]
  assert.deepEqual(
    await scanApplications({ ScanApplications: async () => rows }),
    rows,
  )
  assert.equal(statusText(rows[1]), '托管服务')
})
test('missing bridge and invalid response stay distinguishable from empty scan', async () => {
  await assert.rejects(scanApplications(null), /未连接/)
  await assert.rejects(
    scanApplications({ ScanApplications: async () => null }),
    /有效清单/,
  )
  assert.deepEqual(
    await scanApplications({ ScanApplications: async () => [] }),
    [],
  )
})
