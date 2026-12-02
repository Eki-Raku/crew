const states = {
  launch_unconfirmed: '待确认启动',
  started: '宿主已启动',
  upstream_started: '已启动上游',
  delivered: '已交付',
  failed: '执行失败',
}
const date = (value) => new Date(value).toLocaleString()
export const taskStatus = (snapshot) =>
  states[snapshot.last_confirmed_state] || snapshot.last_confirmed_state
export const finished = (snapshot) =>
  ['delivered', 'failed'].includes(snapshot?.last_confirmed_state)

export function taskPanel(state, tab, escape) {
  const view = state.task
  const snap = view?.snapshot
  const err = state.taskError
    ? `<p role="alert">${escape(state.taskError)}</p>`
    : ''
  if (tab === '进度') {
    if (!snap) return err + '<p>暂无执行记录。</p>'
    const gap = (snap.gaps || [])
      .map((g) => `<p>观测空窗 · ${date(g.from)} 至 ${date(g.to)}</p>`)
      .join('')
    const rows = snap.events
      .map(
        (e) =>
          `<li><time>${date(e.time)}</time> · ${escape(e.type)} <small>${escape(e.source)}${e.pid ? ' · PID ' + e.pid : ''}</small></li>`,
      )
      .join('')
    return err + gap + `<ol class="events">${rows}</ol>`
  }
  if (tab === '产物')
    return (
      err +
      (snap?.artifact
        ? `<section class="card"><h2>交付文本</h2><p class="mono">${escape(snap.artifact)}</p><pre>${escape(view.preview)}</pre></section>`
        : '<p>尚无已交付产物。</p>')
    )
  const summary = snap
    ? `<section class="card"><h2>当前任务</h2><p>${escape(snap.request.prompt)}</p><strong>${escape(taskStatus(snap))}</strong><p class="mono">${escape(snap.request.task)}<br>${escape(snap.request.run)}</p></section>`
    : ''
  const form =
    !snap || finished(snap)
      ? `<form id="task-form" class="card"><h2>新建只读任务</h2><p>交给本机 Codex 在独立目录执行，交付文本保存到本机。</p>
    <label for="prompt">任务要求</label><textarea id="prompt" name="prompt" rows="3" maxlength="4000" required ${state.starting ? 'disabled' : ''}>${escape(state.draft)}</textarea>
    <button class="primary" ${state.starting ? 'disabled' : ''}>${state.starting ? '正在启动…' : '启动任务'}</button></form>`
      : ''
  return err + summary + form
}

export function legacyNativePanel(projectEmployee, local, task, escape, button) {
  if (projectEmployee) return ''
  const session = local && task?.snapshot?.session
  return '<h3>原生会话</h3>' +
    (session ? '<p class="mono">' + escape(session) + '</p>' : '') +
    (local && task?.nativeAvailable
      ? button('terminal', '打开原生终端')
      : '<p>尚无已验证的会话入口。</p><button disabled>打开原生终端</button>')
}
