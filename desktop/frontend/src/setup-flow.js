import {
  command,
  controllerOf,
  verifiedChannels,
  controllerCommand,
  teamCommands,
  parseReply,
} from './onboarding.js'

export function createSetupFlow(api, escape, redraw, navigate) {
  let claudeReview
  let channelDraft
  let configDraft
  let ws,
    apps = [],
    draft = {},
    turns = [],
    employeeID = '',
    pending = false,
    error = '',
    timer,
    selectedProject = '',
    loaded = false
  const selectedRoles = new Set()
  const messages = new Map()
  const active = () => ws?.employees.find((e) => e.id === employeeID)
  const controller = () => controllerOf(ws)
  const channels = () => verifiedChannels(ws)
  const call = async (req) => {
    if (!api()?.CallOrganization) throw Error('桌面组织服务尚未连接。')
    const response = JSON.parse(
      await api().CallOrganization(JSON.stringify(req)),
    )
    if (!response.ok) {
      const failure = Error(
        response.error?.detail || response.error?.code || '组织操作失败',
      )
      failure.code = response.error?.code
      failure.reason = response.error?.detail
      failure.rejected = true
      throw failure
    }
    return response.data
  }
  const refresh = async () => {
    ws = await call(command('workspace.read', {}))
  }
  const save = () => api().SaveSetupDraft(JSON.stringify(draft))
  const busy = async (fn) => {
    if (pending) return
    pending = true
    error = ''
    redraw()
    try {
      await fn()
    } catch (e) {
      error = String(e.message || e)
    } finally {
      pending = false
      redraw()
    }
  }
  const btn = (action, label, disabled = false) =>
    `<button type="button" data-flow="${escape(action)}" ${pending || disabled ? 'disabled' : ''}>${escape(label)}</button>`
  const select = (name, opts, placeholder, chosen = '') =>
    `<select required name="${name}"><option value="">${escape(placeholder)}</option>${opts.map(([v, l]) => `<option value="${escape(v)}" ${v === chosen ? 'selected' : ''}>${escape(l)}</option>`).join('')}</select>`
  const field = (name, label, value = '') =>
    `<label>${escape(label)}<input name="${name}" value="${escape(value)}" required></label>`
  const alert = () => (error ? `<p role="alert">${escape(error)}</p>` : '')
  const waiting = () => (pending ? '<p role="status">正在处理…</p>' : '')
  const last = () => turns.at(-1)
  const running = () =>
    last() && !['delivered', 'failed'].includes(last().state)
  function claudeError(code, fallback) {
    const reasons = {
      native_login_unverified: '未确认原生 Claude 登录。请检查本机登录后重试。',
      native_source_unknown: '未确认该模型的服务来源。请检查本机 Claude 配置后重试。',
      candidate_changed: '原生配置或候选模型已变化。请重新读取候选并选择模型。',
      rate_limited: '服务已限流，可稍后重验。',
      rate_limit: '服务已限流，可稍后重验。',
      model_not_found: '服务未提供所选模型。可重新读取候选或稍后重验。',
      channel_model_unverified: '服务返回的模型与所选模型不符。',
      claude_verification_timeout: '等待模型回执超时，未确认结果。',
      claude_route_recheck_unverified: '已收到模型回执，但未能复核本机渠道。本次验证未生效，请先重新读取候选。',
      server_auth_unverified: '服务未确认本次登录或模型响应，可稍后重验。',
      authentication_failed: '服务未接受本次身份验证。请检查登录后重试。',
      claude_verification_unavailable: '本次没有获得可核实的回复，可稍后重验。',
      candidate_selection_required: '请重新读取候选并选择要验证的模型。',
      native_probe_failed: 'Claude CLI 未完成本次检查，可稍后重验。',
    }
    return reasons[code] || fallback
  }
  const channelKinds = { subscription: '订阅', relay: '中转', api: 'API' }
  async function readClaudeCandidates(channelID, kind) {
    claudeReview = { channelID, kind, models: [], scope: '', selected: '', message: '' }
    try {
      await refresh()
      const existing = ws.channels.find(c => c.id === channelID)
      if (existing && (existing.app_id !== 'claude' || (kind && existing.kind !== kind))) throw Error('已有同名渠道，请使用可区分的名称。')
      kind = existing?.kind || kind || 'subscription'
      if (!Object.hasOwn(channelKinds, kind)) throw Error('请选择有效的渠道类型。')
      const ref = kind === 'subscription' ? 'os-profile:claude-default' : 'claude-profile:' + kind
      Object.assign(claudeReview, { kind, ref })
      const catalog = await api().ClaudeModelCandidates(channelID, kind, ref)
      claudeReview.models = catalog.candidates || []
      claudeReview.scope = catalog.candidate_scope || ''
      claudeReview.message = catalog.reason ? claudeError(catalog.reason, '未能核实原生来源。') : ''
      if (!claudeReview.message && !claudeReview.models.length) claudeReview.message = 'CLI 未返回候选模型。'
    } catch (err) {
      claudeReview.message = String(err.message || err)
    }
  }
  function claudePanel() {
    if (!claudeReview) return ''
    const { channelID, models, selected, message } = claudeReview
    const linked = ws?.channels.find(c => c.id === channelID && c.app_id === 'claude')
    const verified = linked?.models || []
    return `<section class="card" data-claude-review tabindex="-1"><h2>Claude 模型验证</h2><p>渠道 · ${escape(channelID)} · ${escape(channelKinds[claudeReview.kind] || '')}</p><p>类别由你标注。验证只确认所选模型实际回应，账号、计费和可用额度均未知。</p>
      <p>${linked?.binding_status === 'needs_verification' ? '历史已验证模型（渠道待复核）' : '已验证模型'} · ${escape(verified.join('、') || '暂无')}</p>
      <form data-flow-form="claude-model"><label>CLI 候选模型（待验证）${select('model', models.map(m => [m.value, m.resolved_model && m.resolved_model !== m.value ? m.value + ' · ' + m.resolved_model : m.value]), '选择要验证的模型', selected)}</label>
      <p>点击验证会向所选模型发送一次请求，可能消耗配额。</p>
      <button ${pending || !selected || !claudeReview.scope ? 'disabled' : ''}>验证此模型</button>${btn('claude-reread', '重新读取候选')}</form>
      ${message ? '<p role="status">' + escape(message) + '</p>' : ''}</section>`
  }
  function settings() {
    const prefs = ws?.settings
    if (!prefs) return alert() + waiting() + btn('refresh-settings', '重新读取应用设置')
    const wait = prefs.quota_policy === 'wait'
    return `<article class="page"><h1>应用设置</h1>${alert()}${waiting()}
      <section class="card"><h2>运行与交付</h2>
        <div class="channel-row"><span>额度不足时<small>${wait ? '等待额度恢复' : '寻找可接手的员工'}</small></span>${btn(wait ? 'quota-find_employee' : 'quota-wait', wait ? '改为寻找员工' : '改为等待')}</div>
        <div class="channel-row"><span>允许通过 Git 上传 .crew 项目资料<small>${prefs.allow_project_git_upload ? '已允许' : '已关闭'}</small></span>${btn(prefs.allow_project_git_upload ? 'upload-off' : 'upload-on', prefs.allow_project_git_upload ? '关闭上传许可' : '允许上传')}</div>
      </section><section class="card"><h2>已接入渠道</h2>${ws.channels.map(c =>
        `<div class="channel-row"><span>${escape(c.id)}<small>${escape(c.app_id)} · ${escape(channelKinds[c.kind])} · ${c.enabled ? '已启用' : '已停用'}</small>
        <small>计费来源 · ${escape(c.billing_source || '未知')}</small><small>已核验模型 · ${escape(c.models?.join('、') || '未知')}</small></span>
        ${c.app_id === 'claude' ? btn('claude-list-' + c.id, '查看模型验证') : btn('reverify-' + c.id, '重新验证')}${btn((c.enabled ? 'disable-' : 'enable-') + c.id, c.enabled ? '停用渠道' : '启用渠道')}</div>`
      ).join('') || '<p>尚无已接入渠道。</p>'}${channelDraft ? namedChannelForm() : btn('add-channel', '添加渠道')}</section>${claudePanel()}${employeeSettings()}</article>`
  }
  function namedChannelForm() {
    const options = apps.filter(a => a.kind === 'local_cli' && a.status === 'detected')
    return `<form data-flow-form="named-channel">${field('name', '渠道名称', channelDraft.name)}
      <label>本机配置${select('app', options.map(a => [a.id, a.name]), '选择已有配置', channelDraft.app)}</label>
      <label>渠道类型${select('kind', ['codex', 'claude'].includes(channelDraft.app) ? Object.entries(channelKinds) : [['subscription', '订阅']], '选择类型', channelDraft.kind)}</label>
      ${channelDraft.app === 'codex' && channelDraft.kind !== 'subscription' ? '<label>已有 Codex 提供方 ID<input required name="provider" pattern="[A-Za-z][A-Za-z0-9_\\-]{0,63}" value="' + escape(channelDraft.provider) + '"></label>' : ''}
      ${channelDraft.app === 'claude' ? '<p>使用当前本机 Claude CLI 配置。请选择类别并为此渠道命名。</p>' : ''}
      <button ${pending || !options.length ? 'disabled' : ''}>${channelDraft.app === 'claude' ? '查看候选模型' : '验证并添加'}</button>${btn('cancel-channel', '取消')}</form>`
  }
  function employeeSettings() {
    const employees = ws.employees.filter(e => e.project_id && !e.archived)
    if (!employees.length) return ''
    if (!configDraft) return `<section class="card"><h2>员工配置</h2>${employees.map(e => {
      const project = ws.projects.find(p => p.id === e.project_id)
      return `<div class="channel-row"><span>${escape(e.name)}<small>${escape(project?.name)} · ${escape(e.config.model)}</small></span>${btn('configure-' + e.id, '修改' + e.name + '的配置')}</div>`
    }).join('')}</section>`
    const d = configDraft
    const current = ws.channels.find(c => c.id === d.channel_id)
    const available = ws.channels.filter(c => c.id === d.originalChannel || channels().includes(c))
    const models = [...new Set([...(current?.models || []), ...(d.channel_id === d.originalChannel ? [d.originalModel] : [])])]
    return `<form class="card" data-flow-form="configure"><h2>${escape(d.name)}的配置</h2>
      <label>执行渠道${select('channel_id', available.map(c => [c.id, c.app_id + ' · ' + c.id]), '选择渠道', d.channel_id)}</label>
      <label>执行模型${select('model', models.map(m => [m, m]), '选择模型', d.model)}</label>
      <label>员工职责<textarea required name="duty_prompt">${escape(d.duty_prompt)}</textarea></label>
      <p>渠道和模型从下次执行起使用。</p><button ${pending ? 'disabled' : ''}>保存员工配置</button>${btn('cancel-config', '取消')}</form>`
  }
  function connectSection() {
    return `<section class="card"><h2>接入渠道</h2><p>选择已有的本机配置并验证可用模型。</p>
      ${btn('scan', apps.length ? '重新扫描' : '扫描本机应用')}
      ${apps
        .map((a) => {
          const linked = ws.channels.find((c) => c.app_id === a.id)
          const status = linked
            ? linked.binding_status === 'needs_verification'
              ? '需重新验证'
              : '已验证'
            : a.kind === 'hosted'
              ? '托管服务 · 尚无渠道验证入口'
              : a.status === 'detected'
                ? '已发现 · 尚未验证'
                : '当前不可用'
          const unavailable = a.status !== 'detected'
          let actions = ''
          if (a.id === 'claude') {
            actions = ws.channels.filter(c => c.app_id === a.id)
              .map(c => btn('claude-list-' + c.id, '重验 · ' + c.id, unavailable)).join('')
            actions += btn('add-claude', '添加 Claude 渠道', unavailable)
          } else if (a.kind === 'local_cli') {
            actions = linked ? btn('reverify-' + linked.id, '重新验证渠道', unavailable) : btn('connect-' + a.id, '验证并接入', unavailable)
          }
          return `<div class="channel-row"><span>${escape(a.name)}<small>${escape(status)}</small></span>${actions}</div>`
        })
        .join('')}${channelDraft ? namedChannelForm() : ''}</section>`
  }
  function controllerForm() {
    const channel = channels().find((c) => c.id === draft.channel)
    return `<form class="card" data-flow-form="controller"><h2>创建总控</h2>
      <label>已验证渠道${select(
        'channel',
        channels().map((c) => [c.id, c.app_id + ' · ' + c.id]),
        '选择渠道',
        draft.channel,
      )}</label>
      <label>总控模型${
        channel?.models === null
          ? '<span>当前渠道尚无可核验的模型目录。</span>'
          : select(
              'model',
              (channel?.models || []).map((m) => [m, m]),
              '手动选择模型',
              draft.model,
            )
      }</label>
      ${field('name', '总控名称', draft.name || '总控')}<button class="primary" ${pending || !channel?.models?.length ? 'disabled' : ''}>确认模型并创建总控</button></form>`
  }
  function history() {
    return `<div role="log" class="chat-log">${turns
      .map(
        (
          t,
        ) => `<div><small>你</small><p>${escape(t.user)}</p></div><div><small>${escape(active()?.name || '管理者')}</small>
      <p>${escape(t.reply ? parseReply(t.reply).message : t.state === 'failed' ? '回复失败 · ' + (t.detail || '上游未交付文本') : t.detail || '等待原生回复…')}</p>
      ${t.handoff_run ? '<p>本轮已从原管理对话交接 · ' + escape(t.handoff_from || t.handoff_run) + ' → ' + escape(t.session || '等待新会话身份') + '</p>' : ''}
      <details><summary>执行记录</summary><small class="mono">${escape(t.run)}<br>${escape(t.session || '会话身份待确认')}</small></details></div>`,
      )
      .join('')}</div>`
  }
  function chat(setup = false) {
    return `${history()}<form class="card" data-flow-form="${setup ? 'guide' : 'chat'}"><label>消息<textarea name="message" rows="2" required>${escape(messages.get(employeeID) || '')}</textarea></label>
       <button class="primary" ${pending || running() ? 'disabled' : ''}>发送</button>${setup && !turns.length ? btn('introduce', '开始配置对话') : ''}</form>`
  }
  function recommendation() {
    if (!draft.roles?.length) return ''
    return `<form class="card" data-flow-form="roles"><h2>确认员工配置</h2>${field('mode', '工作模式', draft.mode)}
      ${draft.roles
        .map(
          (
            r,
            i,
          ) => `<fieldset><legend>${i === 0 ? '顶层协调员' : '执行者'}</legend>${i > 1 ? '<label>所属岗位' + select('samePosition' + i, [['new', '新建岗位'], ...draft.roles.slice(1, i).flatMap((other, j) => !other.samePosition || other.samePosition === 'new' ? [[String(j + 1), other.position + '（' + other.name + '）']] : [])], '选择岗位', r.samePosition || 'new') + '</label>' : ''}${!r.samePosition || r.samePosition === 'new' ? field('position' + i, '岗位', r.position) : ''}${field('name' + i, '员工名称', r.name)}${field('duty' + i, '职责', r.duty)}
      <label>渠道${select(
        'channel' + i,
        channels().map((c) => [c.id, c.app_id + ' · ' + c.id]),
        '选择已接入渠道',
        r.channel_id,
      )}</label>
      <label>模型<input required name="model${i}" list="models${i}" value="${escape(r.model)}"><datalist id="models${i}">${(channels().find((c) => c.id === r.channel_id)?.models || []).map((m) => `<option value="${escape(m)}"></option>`).join('')}</datalist></label></fieldset>`,
        )
        .join('')}
      <button class="primary" ${pending ? 'disabled' : ''}>确认配置并选择场景</button></form>`
  }
  function scene() {
    return `<form class="card" data-flow-form="scene"><h2>选择运行场景</h2><label>场景${select(
      'kind',
      [
        ['daily', '日常项目'],
        ['project', '项目文件夹'],
        ['topic', '虚拟专题'],
      ],
      '选择场景',
      draft.kind,
    )}</label>
      ${field('projectName', '名称', draft.projectName || '')}${draft.kind === 'project' ? `<p>${escape(draft.folder || '尚未选择文件夹')}</p>${btn('folder', '选择项目文件夹')}` : ''}
      <button class="primary" ${pending ? 'disabled' : ''}>创建项目和员工</button>${btn('edit', '返回编辑配置')}</form>`
  }
  function team(p) {
    return `<section class="card"><h2>${escape(p.name)}</h2><p>${escape(p.work_mode)} · ${escape({ daily: '日常项目', project: '项目文件夹', topic: '虚拟专题' }[p.kind] || p.kind)}</p>
    ${ws.positions
      .filter((r) => r.project_id === p.id)
      .map(
        (r) =>
          `<div class="channel-row"><strong>${escape(r.name)}</strong><span>${
            ws.employees
              .filter((e) => e.position_id === r.id && !e.archived)
              .map((e) => escape(e.name) + ' · ' + escape(e.config.model))
              .join('、') || '空缺'
          }</span></div>`,
      )
      .join('')}
    </section>`
  }
  function setup() {
    let body
    if (!loaded) body = btn('reload', '读取组织')
    else if (draft.queue?.length)
      body = `<section class="card"><h2>继续保存组织</h2><p>还有 ${draft.queue.length} 项待确认回执。</p>${btn('continue', '继续保存')}</section>`
    else if (!controller())
      body = connectSection() + (channels().length ? controllerForm() : '')
    else if (ws.projects.length)
      body =
        ws.projects
          .map((p) => team(p) + btn('goal-' + p.id, '与总控讨论工作目标'))
          .join('') + connectSection()
    else if (draft.confirmed) body = scene()
    else
      body = `<h2>与${escape(controller().name)}配置团队</h2>${chat(true)}${connectSection()}${recommendation()}`
    return `<article class="page setup"><div class="intro"><h1>${ws?.projects.length ? '项目与团队' : '首次使用'}</h1></div>${alert()}${waiting()}${body}${claudePanel()}</article>`
  }
  async function readChat(id) {
    clearTimeout(timer)
    const changedEmployee = employeeID !== id
    employeeID = id
    const data = await api().ManagementChat(id)
    if (employeeID !== id) return
    const changed =
      changedEmployee || JSON.stringify(turns) !== JSON.stringify(data || [])
    turns = data || []
    const t = last()
    if (
      id === controller()?.id &&
      t?.state === 'delivered' &&
      t.run !== draft.lastPlanTurn
    ) {
      const parsed = parseReply(t.reply)
      if (
        parsed.roles &&
        !draft.queue?.length &&
        !draft.confirmed &&
        !ws.projects.length
      ) {
        draft.roles = parsed.roles
        draft.mode = parsed.mode
      }
      draft.lastPlanTurn = t.run
      await save()
    }
    if (changed) redraw()
    if (running())
      timer = setTimeout(
        () =>
          readChat(id).catch((e) => {
            error = String(e)
            redraw()
          }),
        1200,
      )
  }
  async function initialize() {
    await refresh()
    draft = JSON.parse(await api().ReadSetupDraft())
    loaded = true
    if (controller()) await readChat(controller().id)
  }
  async function dispatch(message, guide) {
    const id = guide ? controller().id : active()?.id
    if (!id) throw Error('尚未选择管理者。')
    await api().SendManagement(id, message, guide)
    messages.delete(id)
    await readChat(id)
  }
  async function flush() {
    while (draft.queue?.length) {
      try {
        await call(draft.queue[0])
      } catch (e) {
        if (
          e.rejected &&
          ['controller.create', 'project.create'].includes(draft.queue[0].op)
        ) {
          draft.queue = []
          await save()
          await refresh()
        }
        throw e
      }
      draft.queue.shift()
      await save()
    }
    await refresh()
    if (controller()) await readChat(controller().id)
  }
  async function queue(commands) {
    draft.queue = commands
    await save()
    await flush()
  }
  function action(key) {
    return busy(async () => {
      if (key === 'cancel-config') {
        configDraft = null
        return
      }
      if (key.startsWith('configure-')) {
        const emp = ws.employees.find(e => e.id === key.slice('configure-'.length))
        if (!emp) throw Error('无法找到所选员工。')
        configDraft = { ...emp.config, id: emp.id, name: emp.name, originalModel: emp.config.model, originalChannel: emp.config.channel_id }
        return
      }
      if (key === 'claude-reread' && claudeReview) {
        await readClaudeCandidates(claudeReview.channelID, claudeReview.kind)
        return
      }
      if (key.startsWith('claude-list-')) {
        await readClaudeCandidates(key.slice('claude-list-'.length))
        return
      }
      if (key === 'archive-selected') {
        const emp = active()
        if (!emp?.project_id || emp.archived) return
        await call(command('employee.archive', { employee_id: emp.id, archived: true }))
        await refresh()
        return
      }
      if (key === 'add-channel' || key === 'add-claude') {
        claudeReview = null
        apps = await api().ScanApplications()
        channelDraft = { name: '', app: key === 'add-claude' ? 'claude' : '', kind: 'subscription', provider: '' }
        return
      }
      if (key === 'cancel-channel') { channelDraft = null; return }
      if (key === 'refresh-settings') return refresh()
      if (key.startsWith('quota-') || key.startsWith('upload-')) {
        const expected = ws.settings
        const next = { ...expected }
        if (key.startsWith('quota-')) next.quota_policy = key.slice('quota-'.length)
        else next.allow_project_git_upload = key === 'upload-on'
        try {
          await call(command('settings.update', { expected_settings: expected, settings: next }))
        } finally {
          await refresh()
        }
        return
      }
      if (key.startsWith('enable-') || key.startsWith('disable-')) {
        const enabled = key.startsWith('enable-')
        await call(command('channel.enable', {
          channel_id: key.slice(enabled ? 7 : 8), enabled,
        }))
        await refresh()
        return
      }
      if (key === 'reload') {
        await initialize()
        return
      }
      if (key === 'scan') {
        apps = await api().ScanApplications()
        return
      }
      if (key.startsWith('reverify-')) {
        const channel = ws.channels.find((c) => c.id === key.slice(9))
        await call(
          command('channel.reverify', {
            channel_id: channel.id,
            expected_revision: channel.binding_revision || 0,
          }),
        )
        await refresh()
        return
      }
      if (key.startsWith('connect-')) {
        const app = key.slice(8)
        const req = command('channel.connect', {
          channel_id: 'channel-' + app,
          app_id: app,
          kind: 'subscription',
          credential_ref: 'os-profile:' + app + '-default',
          enabled: true,
        })
        await call(req)
        await refresh()
        return
      }
      if (key === 'introduce') {
        await dispatch('请开始团队配置对话，先询问我的工作模式。', true)
        return
      }
      if (key.startsWith('goal-')) {
        await refresh()
        const project = ws.projects.find((p) => p.id === key.slice(5))
        if (!project) throw Error('项目已不可用')
        const members = ws.employees
          .filter((e) => e.project_id === project.id && !e.archived)
          .map((e) => ({
            岗位: ws.positions.find((p) => p.id === e.position_id)?.name,
            姓名: e.name,
          }))
        await readChat(controller().id)
        await navigate('employee')
        await dispatch(
          '项目「' +
            project.name +
            '」已确认的团队是 ' +
            JSON.stringify(members) +
            '。请以这些最终配置为准，询问我接下来希望团队达成的目标。',
          false,
        )
        return
      }
      if (key === 'folder') {
        const path = await api().PickProjectDirectory()
        if (path) draft.folder = path
        await save()
        return
      }
      if (key === 'edit') {
        draft.confirmed = false
        await save()
        return
      }
      if (key === 'continue') return flush()
      if (key.startsWith('project-')) {
        selectedProject = key.slice(8)
        await navigate('project', selectedProject)
        selectedRoles.clear()
        return
      }
      if (key.startsWith('position-')) {
        const id = key.slice(9)
        if (selectedRoles.has(id)) selectedRoles.delete(id)
        else selectedRoles.add(id)
        return
      }
      if (key.startsWith('employee-')) {
        await readChat(key.slice(9))
        await navigate('employee')
      }
    })
  }
  function submit(kind, data) {
    return busy(async () => {
      if (kind === 'claude-model') {
        if (!claudeReview?.scope || !claudeReview.models.some(m => m.value === data.model) || claudeReview.selected !== data.model) return
        const { channelID, selected } = claudeReview
        claudeReview.message = ''
        try {
          const channel = ws.channels.find(c => c.id === channelID)
          if (channel && (channel.app_id !== 'claude' || (channel.kind || 'subscription') !== claudeReview.kind)) throw Error('渠道名称已被其他应用使用。')
          const selection = { channel_id: channelID, candidate_scope: claudeReview.scope, model_value: selected }
          await call(channel
            ? command('channel.reverify', { ...selection, expected_revision: channel.binding_revision || 0 })
            : command('channel.connect', { ...selection, app_id: 'claude', kind: claudeReview.kind, credential_ref: claudeReview.ref, enabled: true }))

          await refresh()
          claudeReview.message = '所选模型验证成功。'
        } catch (err) {
          const reason = err.code === 'unavailable' ? err.reason : err.code
          if (reason === 'candidate_changed' || reason === 'claude_route_recheck_unverified') claudeReview.scope = ''
          claudeReview.message = claudeError(reason, err.code === 'unavailable' ? '本次未完成模型验证，可稍后重验。' : String(err.message || err))
        }
      } else if (kind === 'named-channel') {
        const id = data.name.trim()
        const app = apps.find(a => a.kind === 'local_cli' && a.status === 'detected' && a.id === data.app)
        if (!app || !id) throw Error('请选择已有配置并填写渠道名称。')
        if (ws.channels.some(c => c.id === id)) throw Error('已有同名渠道，请使用可区分的名称。')
        if (app.id === 'claude') {
          channelDraft = null
          await readClaudeCandidates(id, data.kind)
          return
        }
        const kind = data.kind
        if (kind !== 'subscription' && (app.id !== 'codex' || !['api', 'relay'].includes(kind) || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(data.provider || '')))
          throw Error('请输入原生 Codex 配置中已有的提供方 ID。')
        const ref = kind === 'subscription' ? 'os-profile:' + app.id + '-default' : 'codex-provider:' + data.provider
        await call(command('channel.connect', { channel_id: id, app_id: app.id, kind, credential_ref: ref, enabled: true }))
        channelDraft = null
        await refresh()
      } else if (kind === 'configure') {
        const d = configDraft
        const ch = ws.channels.find(c => c.id === data.channel_id)
        if (!d || !ch || !data.model || !data.duty_prompt.trim()) throw Error('请选择渠道与模型并填写职责。')
        await call(command('employee.configure', {
          employee_id: d.id, expected_revision: d.revision,
          config: { revision: d.revision + 1, harness: ch.app_id, channel_id: ch.id, model: data.model, duty_prompt: data.duty_prompt.trim() },
        }))
        configDraft = null
        await refresh()
      } else if (kind === 'controller') {
        await queue([
          controllerCommand(
            channels().find((c) => c.id === data.channel),
            data.model,
            data.name,
          ),
        ])
      } else if (kind === 'guide' || kind === 'chat') {
        await dispatch(data.message, kind === 'guide')
      } else if (kind === 'roles') {
        const roles = draft.roles.map((r, i) => ({
          ...r,
          position: data['position' + i] ?? r.position,
          name: data['name' + i],
          duty: data['duty' + i],
          channel_id: data['channel' + i],
          model: data['model' + i],
        }))
        teamCommands(
          {
            kind: 'daily',
            name: '日常项目',
            folder: '',
            mode: data.mode,
            roles,
          },
          ws,
        )
        Object.assign(draft, { roles, mode: data.mode, confirmed: true })
        await save()
      } else if (kind === 'scene') {
        await queue(
          teamCommands(
            {
              kind: data.kind,
              name: data.projectName,
              folder: draft.folder,
              mode: draft.mode,
              roles: draft.roles,
            },
            ws,
          ),
        )
      }
    })
  }
  function change(form, name, value) {
    if (form === 'claude-model' && claudeReview && name === 'model') {
      claudeReview.selected = value
      claudeReview.message = ''
      redraw()
    } else if (form === 'named-channel' && channelDraft) {
      channelDraft[name] = value
      if (name === 'app' && value !== 'codex') channelDraft.kind = 'subscription'
      if (name === 'app' || name === 'kind') redraw()
    } else if (form === 'configure' && configDraft) {
      configDraft[name] = value
      if (name === 'channel_id') { configDraft.model = ''; redraw() }
    } else if (form === 'guide' || form === 'chat') {
      messages.set(employeeID, value)
    } else if (form === 'roles') {
      if (name.startsWith('samePosition')) {
        const index = Number(name.slice('samePosition'.length))
        draft.roles[index].samePosition = value
        for (const role of draft.roles)
          if (role.samePosition === String(index)) role.samePosition = value === 'new' ? String(index) : value
        redraw()
        return
      }
      const parts = name.match(/^(position|name|duty|channel|model)([0-9]+)$/)
      if (parts)
        draft.roles[Number(parts[2])][
          parts[1] === 'channel' ? 'channel_id' : parts[1]
        ] = value
      if (name === 'mode') draft.mode = value
    } else if (form === 'controller') {
      draft[name] = value
      if (name === 'channel') {
        draft.model = ''
        redraw()
      }
    } else if (form === 'scene') {
      draft[name] = value
      if (name === 'kind') redraw()
    }
  }
  function tree(employeeStatus) {
    if (!controller()) return ''
    function node(p) {
      const children = ws.positions.filter(
        (v) => v.parent_id === p.id && v.project_id === selectedProject,
      )
      const employees = ws.employees.filter(
        (e) => e.position_id === p.id,
      )
      return `<div class="tree">${btn('position-' + p.id, p.name + (selectedRoles.has(p.id) ? ' ▾' : ' ▸'))}
      ${selectedRoles.has(p.id) ? employees.map((e) => btn('employee-' + e.id, e.name + (e.archived ? ' · 已归档 · ' : ' · ') + employeeStatus(e))).join('') + children.map(node).join('') : ''}</div>`
    }
    const c = controller()
    return (
      btn('employee-' + c.id, c.name + ' · ' + employeeStatus(c)) +
      '<h3>项目目录</h3>' +
      (!ws.projects.length ? '<p>尚无项目</p>' : '') +
      ws.projects
        .map(
          (p) =>
            btn('project-' + p.id, p.name) +
            (p.id === selectedProject
              ? ws.positions
                  .filter(
                    (pos) =>
                      pos.project_id === p.id &&
                      pos.parent_id === c.position_id,
                  )
                  .map(node)
                  .join('')
              : ''),
        )
        .join('')
    )
  }
  return {
    selectController: () => {
      if (controller() && employeeID !== controller().id)
        busy(() => readChat(controller().id))
    },
    setup,
    settings,
    claudePanel,
    tree,
    chat: () => alert() + (active()?.archived ? history() : chat()),
    alert,
    active,
    action,
    submit,
    change,
    init: () => busy(initialize),
    workspace: () => ws,
    projectCall: call,
    refreshOrganization: refresh,
    manager: () =>
      ws?.positions.find((p) => p.id === active()?.position_id)?.level !==
      'executor',
  }
}
