import type {
  AuditCase,
  BriefPickResult,
  CaseCreateInput,
  CaseDispatchResult,
  Channel,
  ChannelInspectResult,
  ChannelModelsResult,
  EmployeePage,
  EmployeeSaveInput,
  MVPDesktopBridge,
  MVPErrorCode,
  MVPResponse,
  MachineQuotaResult,
  MasterOverview,
  PositionArchiveInput,
  PositionCreateInput,
  PositionGroup,
  PositionUpdateInput,
  ProjectArchiveInput,
  ProjectSnapshot,
  ProjectUpdateInput,
  ProviderKind,
  QuotaHistoryResult,
  QuotaStatusResult,
  Task,
  TaskCreateInput,
  TaskEventPage,
  TaskReviewInput,
  TeamArchiveInput,
  TeamCreateInput,
  TeamMemberInput,
  TeamUpdateInput,
  TokenUsageHistory,
  WorkspaceSnapshot,
  Artifact,
} from './types'

export class MVPBridgeError extends Error {
  readonly code: MVPErrorCode
  readonly transport: boolean

  constructor(code: MVPErrorCode, message: string, transport = false) {
    super(message)
    this.name = 'MVPBridgeError'
    this.code = code
    this.transport = transport
  }
}

export const ALLOWED_PROVIDER_DOC_URLS = new Set<string>([
  'https://developers.openai.com/codex/models/',
  'https://antigravity.google/docs/models',
  'https://antigravity.google/docs/models#when-to-use-orchestrator',
])

export function openWhitelistedExternalUrl(url: string): boolean {
  if (!ALLOWED_PROVIDER_DOC_URLS.has(url) || typeof window === 'undefined') {
    return false
  }
  const rt = (window as unknown as { runtime?: { BrowserOpenURL?: (target: string) => void } })
    .runtime
  if (rt && typeof rt.BrowserOpenURL === 'function') {
    rt.BrowserOpenURL(url)
    return true
  }
  return false
}

export function getWindowDesktopBridge(): MVPDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { go?: { main?: { Desktop?: MVPDesktopBridge } } }).go?.main?.Desktop
}

export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export interface MVPOperationClient {
  hasBridge(): boolean
  canOpenDirectory(): boolean
  openDirectory(projectId: string): Promise<void>
  pickProjectDirectory(): Promise<string | null>
  pickMVPBrief(): Promise<BriefPickResult | null>
  readWorkspace(includeArchived?: boolean): Promise<WorkspaceSnapshot>
  readMasterOverview(): Promise<MasterOverview>
  createProject(name: string, directory: string, requestId?: string): Promise<{ project_id: string }>
  updateProject(input: ProjectUpdateInput, requestId?: string): Promise<{ project_id: string }>
  archiveProject(input: ProjectArchiveInput, requestId?: string): Promise<{ project_id: string; archived: boolean }>
  readEmployees(options?: {
    group?: PositionGroup
    position_id?: string
    team_id?: string
    channel_id?: string
    enabled?: boolean | null
    query?: string
  }): Promise<EmployeePage | null>
  readTaskEvents(projectId: string, range: { from: string; to: string; tz: string }): Promise<TaskEventPage | null>
  readUsageHistory(range: { from: string; to: string; tz: string }): Promise<TokenUsageHistory | null>
  readMachineQuota(): Promise<MachineQuotaResult | null>
  readQuotaStatus(projectId: string, channelId: string): Promise<QuotaStatusResult | null>
  refreshQuota(projectId: string | undefined, channelId: string): Promise<QuotaStatusResult | null>
  updateQuotaSettings(
    projectId: string | undefined,
    channelId: string,
    webReadEnabled: boolean,
  ): Promise<QuotaStatusResult>
  readQuotaHistory(
    projectId: string | undefined,
    channelId: string,
    range: { from: string; to: string },
  ): Promise<QuotaHistoryResult | null>
  readProject(projectId: string): Promise<ProjectSnapshot>
  createPosition(
    input: PositionCreateInput,
    requestId?: string,
  ): Promise<{ position_id: string }>
  updatePosition(input: PositionUpdateInput, requestId?: string): Promise<{ position_id: string }>
  archivePosition(input: PositionArchiveInput, requestId?: string): Promise<{ position_id: string; archived: boolean }>
  saveEmployee(input: EmployeeSaveInput, requestId?: string): Promise<{ employee_id: string }>
  createTeam(input: TeamCreateInput, requestId?: string): Promise<{ team_id: string }>
  updateTeam(input: TeamUpdateInput, requestId?: string): Promise<{ team_id: string }>
  archiveTeam(input: TeamArchiveInput, requestId?: string): Promise<{ team_id: string; archived: boolean }>
  setTeamMember(input: TeamMemberInput, requestId?: string): Promise<{ team_id: string; employee_id: string }>
  removeTeamMember(input: TeamMemberInput, requestId?: string): Promise<{ team_id: string; employee_id: string }>
  addChannel(
    appId: ProviderKind,
    requestId?: string,
  ): Promise<{ channel_id: string }>
  enableChannel(
    channelId: string,
    enabled: boolean,
    requestId?: string,
  ): Promise<{ channel_id: string }>
  refreshChannels(
    projectId: string,
    channelId?: string,
    requestId?: string,
  ): Promise<{ channels?: Channel[] }>
  inspectChannel(
    projectId: string,
    channelId: string,
    model?: string,
    refresh?: boolean,
  ): Promise<ChannelInspectResult>
  listChannelModels(
    channelId: string,
    refresh?: boolean,
  ): Promise<ChannelModelsResult>
  createTask(input: TaskCreateInput, requestId?: string): Promise<{ task_id: string }>
  dispatchTask(
    projectId: string,
    taskId: string,
    employeeId: string,
    requestId?: string,
  ): Promise<{ execution_id: string }>
  readArtifact(
    projectId: string,
    taskId: string,
    executionId: string,
    artifactId: string,
  ): Promise<{ text: string; artifact: Artifact }>
  reviewTask(input: TaskReviewInput, requestId?: string): Promise<{ task_id: string }>
  createCase(input: CaseCreateInput, requestId?: string): Promise<{ case_id: string }>
  updateCaseRoster(
    projectId: string,
    caseId: string,
    employeeIds: string[],
    requestId?: string,
  ): Promise<{ case_id: string }>
  readCase(projectId: string, caseId: string): Promise<AuditCase>
  sendCaseMessage(
    projectId: string,
    caseId: string,
    text: string,
    action: 'discuss' | 'dispatch',
    requestId?: string,
  ): Promise<{ case_id: string; execution_id: string }>
  dispatchCase(
    projectId: string,
    caseId: string,
    version: number,
    requestId?: string,
  ): Promise<CaseDispatchResult>
}

const MISSING_BRIDGE_MSG = '桌面服务尚未连接，请在 Crew 桌面窗口中运行以使用真实本机能力。'

function isUnknownOpError(error: unknown): boolean {
  return (
    error instanceof MVPBridgeError &&
    (error.code === 'invalid_request' ||
      /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(`${error.message} ${error.code}`))
  )
}

export function createMVPClient(
  getBridge: () => MVPDesktopBridge | undefined = getWindowDesktopBridge,
): MVPOperationClient {
  async function call<T>(op: string, data: Record<string, unknown>, requestId?: string): Promise<T> {
    const bridge = getBridge()
    if (!bridge || typeof bridge.CallMVP !== 'function') {
      throw new MVPBridgeError('unavailable', MISSING_BRIDGE_MSG, true)
    }

    const payload: Record<string, unknown> = { op, data }
    if (requestId) {
      payload.request_id = requestId
    }

    let raw: string
    try {
      raw = await bridge.CallMVP(JSON.stringify(payload))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '桌面桥调用失败')
      throw new MVPBridgeError('unavailable', msg || '桌面桥调用失败', true)
    }

    let parsed: MVPResponse<T>
    try {
      parsed = JSON.parse(raw) as MVPResponse<T>
    } catch {
      throw new MVPBridgeError('unavailable', '桌面服务返回了无法解析的响应格式。', true)
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new MVPBridgeError('unavailable', '桌面服务返回了无效响应。', true)
    }

    if (!parsed.ok) {
      const code = parsed.error?.code || 'unavailable'
      const message = parsed.error?.message || '操作失败，请稍后重试。'
      throw new MVPBridgeError(code, message, false)
    }

    return parsed.data
  }

  return {
    hasBridge() {
      const bridge = getBridge()
      return Boolean(bridge && typeof bridge.CallMVP === 'function')
    },

    canOpenDirectory() {
      const bridge = getBridge()
      return Boolean(bridge && typeof bridge.OpenMVPProjectDirectory === 'function')
    },

    async openDirectory(projectId: string) {
      const bridge = getBridge()
      if (!bridge || typeof bridge.OpenMVPProjectDirectory !== 'function') {
        throw new MVPBridgeError(
          'unavailable',
          '当前桌面桥暂未提供打开项目文件夹接口，可复制路径打开。',
          true,
        )
      }
      await bridge.OpenMVPProjectDirectory(projectId)
    },

    async pickProjectDirectory() {
      const bridge = getBridge()
      if (!bridge || typeof bridge.PickProjectDirectory !== 'function') {
        throw new MVPBridgeError('unavailable', MISSING_BRIDGE_MSG, true)
      }
      const picked = await bridge.PickProjectDirectory()
      return picked ? picked : null
    },

    async pickMVPBrief() {
      const bridge = getBridge()
      if (!bridge || typeof bridge.PickMVPBrief !== 'function') {
        throw new MVPBridgeError('unavailable', '当前桌面桥尚未提供任务书选择接口（PickMVPBrief）。', true)
      }
      const raw = await bridge.PickMVPBrief()
      if (!raw) return null
      let parsed: BriefPickResult
      try {
        parsed = JSON.parse(raw) as BriefPickResult
      } catch {
        throw new MVPBridgeError('invalid_request', '读取的任务书返回格式无效，请重新选择 .md 文件。', false)
      }
      if (!parsed || typeof parsed.name !== 'string' || typeof parsed.markdown !== 'string') {
        throw new MVPBridgeError('invalid_request', '读取的任务书缺少文件名或正文内容。', false)
      }
      return parsed
    },

    readWorkspace(includeArchived = false) {
      return call<WorkspaceSnapshot>('workspace.read', includeArchived ? { include_archived: true } : {})
    },

    readMasterOverview() {
      return call<MasterOverview>('master.overview.read', {})
    },

    createProject(name, directory, requestId = newRequestId()) {
      return call<{ project_id: string }>('project.create', { name, directory }, requestId)
    },

    updateProject(input, requestId = newRequestId()) {
      return call<{ project_id: string }>('project.update', { ...input }, requestId)
    },

    archiveProject(input, requestId = newRequestId()) {
      return call<{ project_id: string; archived: boolean }>('project.archive', { ...input }, requestId)
    },

    async readEmployees(options) {
      async function readPages(canRestart: boolean): Promise<EmployeePage | null> {
        const employees: EmployeePage['employees'] = []
        let cursor: string | undefined
        for (let index = 0; index < 10; index++) {
          let page: EmployeePage
          try {
            page = await call<EmployeePage>('workspace.employees.read', {
              enabled: options?.enabled !== undefined ? options.enabled : true,
              limit: 200,
              page_cursor: cursor,
              ...(options?.team_id ? { team_id: options.team_id } : {}),
              ...(options?.group && options?.team_id ? { group: options.group } : {}),
              ...(options?.position_id ? { position_id: options.position_id } : {}),
              ...(options?.channel_id ? { channel_id: options.channel_id } : {}),
              ...(options?.query ? { query: options.query } : {}),
            })
          } catch (error) {
            if (error instanceof MVPBridgeError) {
              if (index === 0 && (error.code === 'invalid_request' ||
                /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))) return null
              if (index > 0 && canRestart && error.code === 'cursor_invalid') return readPages(false)
            }
            throw error
          }
          employees.push(...page.employees)
          if (page.next_page_cursor === null) return { ...page, employees }
          cursor = page.next_page_cursor
        }
        throw new MVPBridgeError('unavailable', '员工目录超过 10 页。')
      }
      return readPages(true)
    },

    async readTaskEvents(projectId, range) {
      const events: TaskEventPage['events'] = []
      let cursor: string | undefined
      for (let index = 0; index < 20; index++) {
        let page: TaskEventPage
        try {
          page = await call<TaskEventPage>('task.events.read', {
            project_id: projectId, ...range, limit: 500, page_cursor: cursor,
          })
        } catch (error) {
          if (index === 0 && error instanceof MVPBridgeError &&
              (error.code === 'invalid_request' || /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))) return null
          throw error
        }
        events.push(...page.events)
        if (page.next_page_cursor === null) return { ...page, events }
        cursor = page.next_page_cursor
      }
      throw new MVPBridgeError('unavailable', '任务事件历史超过 20 页。')
    },

    async readUsageHistory(range) {
      try {
        return await call<TokenUsageHistory>('usage.history.read', {
          from: range.from,
          to: range.to,
          tz: range.tz,
        })
      } catch (error) {
        if (
          error instanceof MVPBridgeError &&
          (error.code === 'invalid_request' ||
            /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))
        ) {
          return null
        }
        throw error
      }
    },

    async readMachineQuota() {
      try {
        return await call<MachineQuotaResult>('quota.machine.read', {})
      } catch (error) {
        if (
          error instanceof MVPBridgeError &&
          (error.code === 'invalid_request' ||
            /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))
        ) {
          return null
        }
        throw error
      }
    },

    async readQuotaStatus(projectId, channelId) {
      try {
        return await call<QuotaStatusResult>('quota.status.read', {
          project_id: projectId,
          channel_id: channelId,
        })
      } catch (error) {
        if (
          error instanceof MVPBridgeError &&
          (error.code === 'invalid_request' ||
            /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))
        ) {
          return null
        }
        throw error
      }
    },

    async refreshQuota(projectId, channelId) {
      try {
        const payload = projectId
          ? { project_id: projectId, channel_id: channelId }
          : { channel_id: channelId }
        return await call<QuotaStatusResult>('quota.refresh', payload)
      } catch (error) {
        if (
          error instanceof MVPBridgeError &&
          (error.code === 'invalid_request' ||
            /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))
        ) {
          return null
        }
        throw error
      }
    },

    updateQuotaSettings(projectId, channelId, webReadEnabled) {
      const payload = projectId
        ? { project_id: projectId, channel_id: channelId, web_read_enabled: webReadEnabled }
        : { channel_id: channelId, web_read_enabled: webReadEnabled }
      return call<QuotaStatusResult>('quota.settings.update', payload)
    },

    async readQuotaHistory(projectId, channelId, range) {
      try {
        const payload = projectId
          ? { project_id: projectId, channel_id: channelId, from: range.from, to: range.to }
          : { channel_id: channelId, from: range.from, to: range.to }
        return await call<QuotaHistoryResult>('quota.history.read', payload)
      } catch (error) {
        if (
          error instanceof MVPBridgeError &&
          (error.code === 'invalid_request' ||
            /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(error.message + ' ' + error.code))
        ) {
          return null
        }
        throw error
      }
    },

    readProject(projectId) {
      return call<ProjectSnapshot>('project.read', { project_id: projectId })
    },

    createPosition(input, requestId = newRequestId()) {
      return call<{ position_id: string }>(
        'position.create',
        { ...input },
        requestId,
      )
    },

    updatePosition(input, requestId = newRequestId()) {
      return call<{ position_id: string }>('position.update', { ...input }, requestId)
    },

    archivePosition(input, requestId = newRequestId()) {
      return call<{ position_id: string; archived: boolean }>('position.archive', { ...input }, requestId)
    },

    saveEmployee(input, requestId = newRequestId()) {
      return call<{ employee_id: string }>('employee.save', { ...input }, requestId)
    },

    createTeam(input, requestId = newRequestId()) {
      return call<{ team_id: string }>('team.create', { ...input }, requestId)
    },

    updateTeam(input, requestId = newRequestId()) {
      return call<{ team_id: string }>('team.update', { ...input }, requestId)
    },

    archiveTeam(input, requestId = newRequestId()) {
      return call<{ team_id: string; archived: boolean }>('team.archive', { ...input }, requestId)
    },

    setTeamMember(input, requestId = newRequestId()) {
      return call<{ team_id: string; employee_id: string }>('team.member.set', { ...input }, requestId)
    },

    removeTeamMember(input, requestId = newRequestId()) {
      return call<{ team_id: string; employee_id: string }>('team.member.remove', { ...input }, requestId)
    },

    addChannel(appId, requestId = newRequestId()) {
      return call<{ channel_id: string }>(
        'channel.add',
        { app_id: appId },
        requestId,
      )
    },

    enableChannel(channelId, enabled, requestId = newRequestId()) {
      return call<{ channel_id: string }>(
        'channel.enable',
        { channel_id: channelId, enabled },
        requestId,
      )
    },

    refreshChannels(projectId, channelId, requestId = newRequestId()) {
      return call<{ channels?: Channel[] }>(
        'channel.refresh',
        channelId ? { project_id: projectId, channel_id: channelId } : { project_id: projectId },
        requestId,
      )
    },

    inspectChannel(projectId, channelId, model = '', refresh = false) {
      return call<ChannelInspectResult>('channel.inspect', {
        project_id: projectId,
        channel_id: channelId,
        model,
        refresh,
      })
    },

    async listChannelModels(channelId, refresh = false) {
      try {
        const res = await call<ChannelModelsResult>('channel.models', {
          channel_id: channelId,
          ...(refresh ? { refresh: true } : {}),
        })
        return {
          ...res,
          models: Array.isArray(res.models) ? res.models : [],
        }
      } catch (error) {
        if (isUnknownOpError(error)) {
          return {
            channel_id: channelId,
            status: 'unavailable',
            reason: 'unsupported',
            source_label: channelId,
            models: [],
          }
        }
        throw error
      }
    },

    createTask(input, requestId = newRequestId()) {
      return call<{ task_id: string }>('task.create', { ...input }, requestId)
    },

    dispatchTask(projectId, taskId, employeeId, requestId = newRequestId()) {
      return call<{ execution_id: string }>(
        'task.dispatch',
        { project_id: projectId, task_id: taskId, employee_id: employeeId },
        requestId,
      )
    },

    readArtifact(projectId, taskId, executionId, artifactId) {
      return call<{ text: string; artifact: Artifact }>('artifact.read', {
        project_id: projectId,
        task_id: taskId,
        execution_id: executionId,
        artifact_id: artifactId,
      })
    },

    reviewTask(input, requestId = newRequestId()) {
      return call<{ task_id: string }>('task.review', { ...input }, requestId)
    },

    createCase(input, requestId = newRequestId()) {
      return call<{ case_id: string }>('case.create', { ...input }, requestId)
    },

    updateCaseRoster(projectId, caseId, employeeIds, requestId = newRequestId()) {
      return call<{ case_id: string }>(
        'case.roster',
        { project_id: projectId, case_id: caseId, employee_ids: employeeIds },
        requestId,
      )
    },

    readCase(projectId, caseId) {
      return call<AuditCase>('case.read', { project_id: projectId, case_id: caseId })
    },

    sendCaseMessage(projectId, caseId, text, action, requestId = newRequestId()) {
      return call<{ case_id: string; execution_id: string }>(
        'case.message',
        { project_id: projectId, case_id: caseId, text, action },
        requestId,
      )
    },

    dispatchCase(projectId, caseId, version, requestId = newRequestId()) {
      return call<CaseDispatchResult>(
        'case.dispatch',
        { project_id: projectId, case_id: caseId, version },
        requestId,
      )
    },
  }
}

export function isTaskInFlight(task: Task): boolean {
  if (['starting', 'running'].includes(task.state)) return true
  const latest = task.executions.at(-1)
  return Boolean(latest && ['starting', 'running'].includes(latest.state))
}

export function isUnsupportedOpError(error: unknown): boolean {
  if (!(error instanceof MVPBridgeError)) return false
  return /unknown[_ ](?:op|operation)|未知操作|不支持的操作/i.test(`${error.message} ${error.code}`)
}

export function formatBridgeErrorMessage(error: unknown, fallback = '操作失败，请稍后重试。'): string {
  if (isUnsupportedOpError(error)) {
    return '当前宿主版本暂不支持该操作'
  }
  if (error instanceof MVPBridgeError) {
    return error.message || fallback
  }
  if (error instanceof Error) {
    return error.message || fallback
  }
  return fallback
}
