import test from 'node:test'
import assert from 'node:assert/strict'
import { taskTimeline } from '../src/timeline.js'

test('management timeline links actual host dispatch and delivery to the same run', () => {
  const request = { task: 'a', run: 'b', prompt: '工作摘要' }
  const events = ['started', 'upstream_started', 'delivered'].map((type) => ({
    time: '2024-01-01T00:00:00Z',
    source: 'host',
    type,
  }))
  const rows = taskTimeline({ request, events, artifact: '/example/report' })
  assert.deepEqual(
    rows.map((e) => [e.type, e.task, e.run, e.artifact]),
    [
      ['派发已启动', 'a', 'b', ''],
      ['交付回执', 'a', 'b', '/example/report'],
    ],
  )
  assert.deepEqual(taskTimeline(null), [])
})
