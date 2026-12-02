import { projectWorkbench } from './project-workbench.js'
import { createSetupFlow } from './setup-flow.js'
import { scanApplications, statusText } from './discovery.js'
import { taskPanel, taskStatus, finished } from './tasks.js'
import { renderTimeline, taskTimeline } from './timeline.js'

const view = document.querySelector('#view')
const state = {
  page: 'setup',
  role: '总控',
  tab: '对话',
  expanded: false,
  scanning: false,
  apps: [],
  scanned: null,
  error: '',
  task: null,
  taskError: '',
  draft: '',
  starting: false,
}
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )
const button = (action, label, classes = '') =>
  `<button class="${classes}" data-action="${action}">${label}</button>`
const intro = (title, description) =>
  `<div class="intro"><h1>${title}</h1><p>${description}</p></div>`
const blank = (title, detail) =>
  `<section class="blank"><h3>${title}</h3><p>${detail}</p></section>`

const flow = createSetupFlow(
  () => window.go?.main?.Desktop,
  escape,
  render,
  async (type, id) => {
    state.page = 'work'
    if (type === 'project') {
      state.role = '项目'
      state.tab = '目标'
      await project.open(id)
      return
    }
    await project.open(flow.active()?.project_id || '')
    state.role = '员工'
    state.tab = flow.manager() ? '对话' : '任务'
  },
)

const project = projectWorkbench({
  api: () => window.go?.main?.Desktop,
  call: (req) => flow.projectCall(req),
  workspace: () => flow.workspace(),
  escape,
  redraw: render,
  visible: () => state.page === 'work',
})

function inventory() {
  const rows = state.apps
    .map((app) => {
      const hosted = app.kind === 'hosted'
      return `<tr><th scope="row">${escape(app.name)}<small>${hosted ? '托管服务' : '本机 CLI'}</small></th>
      <td class="mono">${escape(app.path || (hosted ? '不适用' : '未提供'))}${hosted ? '' : `<button class="path" data-pick="${escape(app.id)}" ${state.scanning ? 'disabled' : ''}>选择已有路径</button>`}</td>
      <td class="mono">${escape(app.version || (hosted ? '不适用' : '未提供'))}</td>
      <td><strong>${escape(statusText(app))}</strong><small>${escape(app.detail)}</small>${app.id === 'claude' && app.status === 'detected' ? '<button data-flow="claude-list-channel-claude">查看模型验证</button>' : ''}</td></tr>`
    })
    .join('')
  return `<article class="page wide">${intro('应用清单', '查看本机 CLI 的路径与版本，以及托管应用的检测状态。')}
    <div class="bar"><span role="status">${state.scanning ? '检测中…' : state.error ? escape(state.error) : state.scanned ? '最近检测 ' + state.scanned.toLocaleTimeString() : '等待检测'}</span>
    <button class="primary" data-action="scan" ${state.scanning ? 'disabled' : ''}>重新扫描</button></div>
    <div class="table-wrap"><table><thead><tr><th>应用</th><th>实际路径</th><th>本地版本</th><th>检测状态</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${!rows && !state.scanning && !state.error ? blank('暂无检测记录', '发现服务返回了空清单。') : ''}
    <p>发现应用后，仍需单独接入渠道。</p>${flow.claudePanel()}</article>`
}

function roleButton(role) {
  return `<button class="role" data-role="${role}" aria-pressed="${state.role === role}"><span>${role}</span><small>未配置</small></button>`
}

function workspace() {
  const local = state.role === '本机任务'
  const snap = state.task?.snapshot
  const employee = state.role === '员工' ? flow.active() : null
  const manager = employee ? flow.manager() : !local && state.role !== '执行者'
  const projectMode = state.role === '项目'
  const tabs = projectMode
    ? ['目标', '时间线']
    : manager
      ? employee?.archived ? ['对话', '任务', '时间线', '产物'] : ['对话', '时间线']
      : ['任务', '进度', '产物']
  const empty = {
    任务: ['暂无任务记录', '接入执行服务后，这里显示分配给该员工的任务。'],
    进度: ['暂无进度回报', '收到执行事件后，这里显示工作进展。'],
    产物: ['暂无产物记录', '收到任务回执后，这里显示关联产物。'],
  }
  let content
  if (projectMode) {
    content =
      state.tab === '时间线' ? project.timeRows() : project.projectView()
  } else if (employee && (!manager || employee.archived && ['任务', '产物'].includes(state.tab))) {
    content = project.employeePanel(employee, state.tab)
  } else if (employee && state.tab === '时间线') {
    content = employee.project_id
      ? project.managerTimeline(employee)
      : project.controllerTimeline() + renderTimeline(taskTimeline(snap))
  } else if (local) {
    content = taskPanel(state, state.tab, escape)
  } else if (employee && state.tab === '对话') {
    content = flow.chat()
  } else if (state.tab === '对话') {
    content = `<div class="chat" role="log" aria-label="Web Chat">${blank('尚未建立对话', '请先接入渠道、选择模型并配置管理角色。')}</div>
    <div class="composer"><textarea aria-label="消息" disabled placeholder="等待管理会话接入"></textarea><button disabled>发送</button></div>`
  } else if (state.tab === '时间线') {
    content = renderTimeline(
      state.role === '总控' || (employee && !employee.project_id)
        ? taskTimeline(snap)
        : [],
    )
  } else {
    content = blank(...empty[state.tab])
  }
  return `<div class="workspace"><aside class="left"><h2>组织</h2>${flow.tree(project.employeeStatus) || roleButton('总控') + '<h3>项目目录</h3><p>尚无项目</p>'}
    <button class="role" data-role="本机任务" aria-pressed="${local}">本机任务</button>
    ${
      !flow.workspace()?.employees?.length
        ? `<button class="disclosure" data-action="expand" aria-expanded="${state.expanded}">岗位视图 ${state.expanded ? '▾' : '▸'}</button>
    ${state.expanded ? '<div class="tree">' + roleButton('协调员') + roleButton('执行者') + '</div>' : ''}`
        : ''
    }
    </aside><section class="middle"><div class="intro"><h1>${escape(projectMode ? project.name() : employee?.name || state.role)}</h1><p>${projectMode ? '项目工作台' : employee ? escape(project.employeeStatus(employee)) : local ? (snap ? escape(taskStatus(snap)) : '暂无执行记录') : '岗位未配置 · 暂无工作摘要'}</p></div>
    <nav class="tabs" aria-label="岗位视图">${tabs.map((t) => `<button data-tab="${t}" aria-pressed="${t === state.tab}">${t}</button>`).join('')}</nav>
    ${content}</section><aside class="right">${employee && project.error() ? '<p role="alert">' + escape(project.error()) + '</p>' : ''}${employee?.project_id ? (employee.archived ? '<p>已归档 · 不再接收新派发</p>' : '<button data-flow="archive-selected">归档员工</button><small>归档后，进行中的执行会继续收尾。</small>') + flow.alert() : ''}${project.ownerPanel(employee)}<h2>CLI 实况</h2>${employee?.project_id ? project.employeeCLI(employee) : `<dl>${['绑定渠道', '模型', '思考强度', '健康状态', '上下文占用'].map((k) => `<div><dt>${local && k === '绑定渠道' ? '执行上游' : k}</dt><dd>${k === '绑定渠道' ? (local ? 'Codex CLI' : escape(employee?.config.channel_id || '未绑定')) : k === '模型' && employee ? escape(employee.config.model) : '未知'}</dd></div>`).join('')}</dl>`}
    <h3>原生会话</h3>${local && snap?.session ? '<p class="mono">' + escape(snap.session) + '</p>' : ''}${local && state.task?.nativeAvailable ? button('terminal', '打开原生终端') : '<p>尚无已验证的会话入口。</p><button disabled>打开原生终端</button>'}</aside></div>`
}

function render() {
  document
    .querySelectorAll('[data-page]')
    .forEach((el) =>
      el.setAttribute(
        'aria-current',
        el.dataset.page === state.page ? 'page' : 'false',
      ),
    )
  view.innerHTML =
    state.page === 'setup'
      ? flow.setup()
      : state.page === 'apps'
        ? inventory()
        : state.page === 'settings' ? flow.settings() : workspace()
}

async function scan() {
  if (state.scanning) return
  state.scanning = true
  state.error = ''
  render()
  try {
    state.apps = await scanApplications(window.go?.main?.Desktop)
    state.scanned = new Date()
  } catch (err) {
    state.apps = []
    state.scanned = null
    state.error = String(err.message || err)
  } finally {
    state.scanning = false
    render()
  }
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('button')
  if (!el || el.disabled) return
  if (el.dataset.proj) {
    project.action(el.dataset.proj, el.dataset.id)
    return
  }
  if (el.dataset.flow) {
    const action = el.dataset.flow
    flow.action(action).then(() => {
      if (action.startsWith('claude-list-')) document.querySelector('[data-claude-review]')?.focus()
    })
    return
  }
  if (el.closest('form')) return
  const page = el.dataset.page || el.dataset.action
  if (['setup', 'apps', 'work', 'settings'].includes(page)) {
    state.page = page
    if (page === 'settings') flow.action('refresh-settings')
    if (page === 'setup') flow.selectController()
    if (page === 'apps' && !state.scanned) return scan()
  } else if (page === 'scan') return scan()
  else if (el.dataset.pick) {
    const api = window.go?.main?.Desktop
    api
      ?.SelectApplication(el.dataset.pick)
      .then((changed) => {
        if (changed) scan()
      })
      .catch((err) => {
        state.error = String(err)
        render()
      })
    return
  } else if (page === 'terminal') {
    window.go.main.Desktop.OpenTerminal().catch((err) => {
      state.taskError = String(err)
      render()
    })
    return
  } else if (page === 'expand') state.expanded = !state.expanded
  else if (el.dataset.role) {
    state.role = el.dataset.role
    state.tab =
      el.dataset.tab ||
      (['执行者', '本机任务'].includes(state.role) ? '任务' : '对话')
  } else if (el.dataset.tab) state.tab = el.dataset.tab
  else return
  const key = ['role', 'tab', 'action'].find((k) => el.dataset[k])
  render()
  if (key) view.querySelector(`[data-${key}="${el.dataset[key]}"]`)?.focus()
})

render()

let pollTimer
async function observe(restore = false) {
  const api = window.go?.main?.Desktop
  if (!api?.CurrentTask) return
  try {
    state.task = await api.CurrentTask()
    state.taskError = ''
    if (restore && state.task)
      Object.assign(state, { page: 'work', role: '本机任务', tab: '进度' })
  } catch (e) {
    state.taskError = String(e.message || e)
  }
  if (
    restore ||
    (state.page === 'work' &&
      (state.role === '本机任务' || state.tab === '时间线'))
  )
    render()
  if ((state.task && !finished(state.task.snapshot)) || state.taskError) {
    pollTimer = setTimeout(() => observe(), 1500)
  }
}

document.addEventListener('input', (e) => {
  if (e.target.id === 'prompt') state.draft = e.target.value
})

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'task-form') return
  e.preventDefault()
  if (state.starting) return
  clearTimeout(pollTimer)
  state.starting = true
  state.taskError = ''
  render()
  try {
    const api = window.go?.main?.Desktop
    if (!api?.StartTask) throw new Error('请从桌面窗口启动任务。')
    state.task = await api.StartTask(state.draft)
    state.draft = ''
    state.tab = '进度'
  } catch (err) {
    state.taskError = String(err.message || err)
  } finally {
    state.starting = false
    render()
  }
  if (state.task && !finished(state.task.snapshot))
    pollTimer = setTimeout(() => observe(), 1000)
})
observe(true)

document.addEventListener('submit', (e) => {
  const form = e.target.dataset.flowForm
  if (!form) return
  e.preventDefault()
  const values = Object.fromEntries(new FormData(e.target))
  flow.submit(form, values).then(() => {
    if (form === 'named-channel' && values.app === 'claude') document.querySelector('[data-claude-review]')?.focus()
  })
})
document.addEventListener('input', (e) => {
  const form = e.target.closest('form')?.dataset.flowForm
  if (form) flow.change(form, e.target.name, e.target.value)
})
flow.init()

document.addEventListener('submit', (event) => {
  if (!event.target.dataset.projectForm) return
  event.preventDefault()
  project.submit(Object.fromEntries(new FormData(event.target)))
})
document.addEventListener('input', (event) => {
  if (event.target.closest('[data-project-form]'))
    project.change(event.target.name, event.target.value)
})
