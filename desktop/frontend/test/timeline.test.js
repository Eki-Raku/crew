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

test('reconnection shows a distinct observation interval, recovered receipt and stable replay', () => {
  const from = '2026-12-02T12:00:00.000000001Z'
  const to = '2026-12-02T12:00:03Z'
  const data = {
    request: { task: 'task', run: 'run', prompt: '工作' },
    events: [
      { source: 'host', type: 'started', time: '2026-12-02T11:59:59Z' },
      { source: 'host', type: 'delivered', time: '2026-12-02T12:00:02Z' },
    ],
    gaps: [
      { from, to },
      { from, to },
      { from: to, to },
    ],
  }
  const rows = taskTimeline(data)
  assert.deepEqual(
    rows.map((r) => r.type),
    ['派发已启动', '观测空窗', '交付回执'],
  )
  assert.deepEqual(rows[1].rawTimes, [from, to])
  assert.deepEqual(rows[2].rawTimes, [data.events[1].time])
  assert.ok(
    !rows[1].time.includes(from) && !rows[2].time.includes(data.events[1].time),
  )
  assert.match(rows[1].source, /检查点/)
  assert.match(rows[2].source, /回补/)
  assert.deepEqual(taskTimeline(data), rows)
})
