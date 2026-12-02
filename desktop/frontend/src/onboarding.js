// Wire operations use stable IDs so interrupted confirmation can replay its receipts.
export function command(op, data, id = crypto.randomUUID()) {
  return { version: 'crew.v1', kind: 'request', request_id: id, op, data }
}

export function controllerOf(workspace) {
  const position = workspace?.positions.find((p) => p.level === 'controller')
  return (
    position &&
    workspace.employees.find(
      (e) => !e.archived && e.position_id === position.id,
    )
  )
}

export function verifiedChannels(workspace) {
  return (
    workspace?.channels.filter(
      (c) => c.enabled && c.connection === 'verified',
    ) ?? []
  )
}

export function controllerCommand(channel, model, name) {
  if (
    !channel ||
    !model.trim() ||
    !name.trim() ||
    (channel.models && !channel.models.includes(model))
  )
    throw Error('请选择已验证渠道和可用模型，填写总控名称。')
  const id = crypto.randomUUID()
  return command(
    'controller.create',
    {
      employee_id: 'employee-' + id,
      position_id: 'position-' + id,
      name: name.trim(),
      config: {
        revision: 1,
        model: model.trim(),
        harness: channel.app_id,
        channel_id: channel.id,
        duty_prompt:
          '通过对话明确工作模式，给出岗位与员工配置建议；在用户确认后协调工作。',
      },
      confirmation: { kind: 'user', ref: 'selection:' + id },
    },
    id,
  )
}

export function teamCommands({ kind, name, folder, mode, roles }, workspace) {
  const controller = controllerOf(workspace)
  if (
    !controller ||
    !['daily', 'project', 'topic'].includes(kind) ||
    !name.trim() ||
    !mode.trim() ||
    (kind === 'project' && !folder)
  )
    throw Error('请填写工作模式、场景名称和所需目录。')
  if (
    !roles.length ||
    roles[0].level !== 'coordinator' ||
    roles.slice(1).some((r) => r.level !== 'executor')
  )
    throw Error('需配置一位顶层协调员及其执行岗位。')
  const project = 'project-' + crypto.randomUUID()
  const positions = []
  const rolesToPosition = new Map()
  const assignments = roles.map((role, i) => {
    if (role.samePosition != null && role.samePosition !== 'new') {
      const index = Number(role.samePosition)
      if (!Number.isInteger(index) || index < 1 || index >= i || roles[index].samePosition != null && roles[index].samePosition !== 'new')
        throw Error('请选择本团队同一上级下已建立的执行岗位。')
      return rolesToPosition.get(index)
    }
    if (!role.position?.trim()) throw Error('请填写新岗位的名称。')
    const position = {
      id: 'position-' + crypto.randomUUID(), project_id: project,
      name: role.position.trim(), level: role.level,
      parent_id: i === 0 ? controller.position_id : positions[0].id,
    }
    positions.push(position)
    rolesToPosition.set(i, position.id)
    return position.id
  })
  const confirm = { kind: 'user', ref: 'confirmation:' + crypto.randomUUID() }
  const commands = [
    command('project.create', {
      project_id: project,
      kind,
      name: name.trim(),
      work_mode: mode.trim(),
      roots: kind === 'project' ? [folder] : [],
      positions,
      confirmation: confirm,
    }),
  ]
  for (const [index, r] of roles.entries()) {
    const c = verifiedChannels(workspace).find((c) => c.id === r.channel_id)
    if (
      !r.name.trim() ||
      !r.duty.trim() ||
      !r.model.trim() ||
      !c ||
      (c.models && !c.models.includes(r.model))
    )
      throw Error('请核对每个岗位的名称、职责、已验证渠道与模型。')
    commands.push(
      command('employee.hire', {
        project_id: project,
        employee_id: 'employee-' + crypto.randomUUID(),
        name: r.name.trim(),
        position_id: assignments[index],
        config: {
          revision: 1,
          model: r.model.trim(),
          harness: c.app_id,
          channel_id: c.id,
          duty_prompt: r.duty.trim(),
        },
        confirmation: confirm,
      }),
    )
  }
  return commands
}

export function parseReply(text) {
  let reply
  try {
    reply = JSON.parse(
      text
        .trim()
        .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
        .replace(/\s*\x60\x60\x60$/, ''),
    )
  } catch {
    return { message: text }
  }
  if (!reply || typeof reply.message !== 'string') return { message: text }
  if (
    !Array.isArray(reply.roles) ||
    !reply.roles.length ||
    reply.roles.length > 20 ||
    typeof reply.work_mode !== 'string'
  )
    return { message: reply.message }
  const fields = ['name', 'position', 'duty', 'model', 'channel_id', 'level']
  if (
    !reply.roles.every(
      (r) => r && fields.every((k) => typeof r[k] === 'string'),
    ) ||
    reply.roles[0].level !== 'coordinator' ||
    reply.roles.slice(1).some((r) => r.level !== 'executor')
  )
    return { message: reply.message }
  return {
    message: reply.message,
    mode: reply.work_mode,
    roles: reply.roles.map((r) =>
      Object.fromEntries(fields.map((k) => [k, r[k]])),
    ),
  }
}
