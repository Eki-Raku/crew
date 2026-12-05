/**
 * 桌面桥接层：生产代码唯一允许直接访问 window.go 的模块。
 *
 * 约定（依据 contracts/、bridge-contract.md 与 desktop/mvp.go）：
 * - 绑定对象是 window.go.main.Desktop（Wails Bind 的是 main.Desktop）。
 * - 每次调用实时读取 window.go?.main?.Desktop，不在模块加载时缓存；
 *   桥接缺失时显式返回 unavailable，绝不回退到样例或假数据。
 * - 生产构建不内置任何模拟注入入口；测试或独立预览请使用 createBridge(bindings) 或隔离测试夹具。
 */

export type EnvelopeMethod = 'CallOrganization' | 'DispatchProject' | 'StopProject' | 'PlanProjectGit'

export interface DesktopBindings {
  CallMVP?: (request: string) => Promise<string>
  PickProjectDirectory?: () => Promise<string>
  PickMVPBrief?: () => Promise<string>
  OpenDirectory?: (path: string) => Promise<void>
  ScanApplications?: () => Promise<unknown>
  ClaudeModelCandidates?: (channelID: string, kind: string, credentialRef: string) => Promise<unknown>
  ManagementChat?: (employee: string) => Promise<unknown>
  SendManagement?: (employee: string, message: string, onboarding: boolean) => Promise<unknown>
  StartTask?: (prompt: string) => Promise<unknown>
  CurrentTask?: () => Promise<unknown>
  RecordProjectAcceptance?: (decision: unknown) => Promise<void>
  ProjectArtifact?: (project: string, execution: string, id: string) => Promise<string>
  ProjectGitBranches?: (project: string, root: string) => Promise<unknown>
  ReadSetupDraft?: () => Promise<string>
  SaveSetupDraft?: (raw: string) => Promise<void>
  OpenProjectNativeSession?: (
    project: string,
    employee: string,
    run: string,
    session: string,
    confirmClosed: boolean,
  ) => Promise<void>
  OpenTerminal?: () => Promise<void>
  SelectApplication?: (id: string) => Promise<boolean>
  CallOrganization?: (request: string) => Promise<string>
  DispatchProject?: (request: string) => Promise<string>
  StopProject?: (request: string) => Promise<string>
  PlanProjectGit?: (request: string) => Promise<string>
  [key: string]: unknown
}

export interface BridgeError {
  code: string
  detail: string
  /** reject：调用本身失败；domain：响应内 ok:false；unavailable：不在桌面宿主内 */
  channel: 'reject' | 'domain' | 'unavailable'
}

export type BridgeResult<T> = { ok: true; data: T } | { ok: false; error: BridgeError }

export type BridgeMode = 'desktop' | 'browser'

declare global {
  interface Window {
    go?: { main?: { Desktop?: DesktopBindings } }
  }
}

export function desktop(): DesktopBindings | null {
  return typeof window !== 'undefined' ? (window.go?.main?.Desktop ?? null) : null
}

export function bridgeMode(): BridgeMode {
  return desktop() ? 'desktop' : 'browser'
}

export function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const random = Math.random().toString(36).slice(2, 10)
  return `ui-${Date.now().toString(36)}-${random}`
}

function unavailable<T>(): BridgeResult<T> {
  return {
    ok: false,
    error: { code: 'unavailable', detail: '当前不在桌面宿主内，无法调用本机接口', channel: 'unavailable' },
  }
}

function toBridgeError(error: unknown): BridgeError {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    const code = typeof record.code === 'string' ? record.code : 'rejected'
    const detail =
      typeof record.message === 'string'
        ? record.message
        : typeof record.detail === 'string'
          ? record.detail
          : String(error)
    return { code, detail, channel: 'reject' }
  }
  return { code: 'rejected', detail: String(error), channel: 'reject' }
}

export function buildEnvelope(op: string, data: unknown, requestId = createRequestId()): string {
  return JSON.stringify({ version: 'crew.v1', kind: 'request', request_id: requestId, op, data })
}

interface EnvelopeResponse {
  ok?: boolean
  data?: unknown
  error?: { code?: string; detail?: string; message?: string }
}

export interface CallOptions {
  /** 调用方传入的幂等请求 ID；通信异常重试时保留同一 ID 与相同 data。 */
  requestId?: string
}

export interface BridgeClient {
  mode: () => BridgeMode
  desktop: () => DesktopBindings | null
  call: <T = unknown>(method: EnvelopeMethod, op: string, data: unknown, options?: CallOptions) => Promise<BridgeResult<T>>
  callMVP: <T = unknown>(op: string, data: unknown, options?: CallOptions) => Promise<BridgeResult<T>>
  invoke: <T = unknown>(method: string, ...args: unknown[]) => Promise<BridgeResult<T>>
}

/** 工厂函数：生产默认读取 window.go?.main?.Desktop；测试夹具可显式注入 bindings。 */
export function createBridge(getBindings: () => DesktopBindings | null = desktop): BridgeClient {
  return {
    mode: () => (getBindings() ? 'desktop' : 'browser'),
    desktop: getBindings,
    async call<T = unknown>(
      method: EnvelopeMethod,
      op: string,
      data: unknown,
      options?: CallOptions,
    ): Promise<BridgeResult<T>> {
      const api = getBindings()
      const fn = api?.[method]
      if (typeof fn !== 'function') return unavailable<T>()
      try {
        const raw = await (fn as (request: string) => Promise<string>)(
          buildEnvelope(op, data, options?.requestId),
        )
        const parsed = JSON.parse(raw) as EnvelopeResponse
        if (parsed.ok === false) {
          return {
            ok: false,
            error: {
              code: parsed.error?.code ?? 'domain_error',
              detail: parsed.error?.message ?? parsed.error?.detail ?? '操作被拒绝',
              channel: 'domain',
            },
          }
        }
        return { ok: true, data: parsed.data as T }
      } catch (error) {
        return { ok: false, error: toBridgeError(error) }
      }
    },
    async callMVP<T = unknown>(op: string, data: unknown, options?: CallOptions): Promise<BridgeResult<T>> {
      const api = getBindings()
      const fn = api?.CallMVP
      if (typeof fn !== 'function') return unavailable<T>()
      try {
        const payload: Record<string, unknown> = { op, data }
        if (options?.requestId) payload.request_id = options.requestId
        const raw = await fn(JSON.stringify(payload))
        const parsed = JSON.parse(raw) as EnvelopeResponse
        if (parsed.ok === false) {
          return {
            ok: false,
            error: {
              code: parsed.error?.code ?? 'domain_error',
              detail: parsed.error?.message ?? parsed.error?.detail ?? '操作被拒绝',
              channel: 'domain',
            },
          }
        }
        return { ok: true, data: parsed.data as T }
      } catch (error) {
        return { ok: false, error: toBridgeError(error) }
      }
    },
    async invoke<T = unknown>(method: string, ...args: unknown[]): Promise<BridgeResult<T>> {
      const api = getBindings()
      const fn = api?.[method]
      if (typeof fn !== 'function') return unavailable<T>()
      try {
        const data = (await (fn as (...params: unknown[]) => Promise<unknown>)(...args)) as T
        return { ok: true, data }
      } catch (error) {
        return { ok: false, error: toBridgeError(error) }
      }
    },
  }
}

const defaultBridge = createBridge(desktop)

/** A 类：JSON 信封调用，两条失败通道统一成 BridgeResult。 */
export function call<T = unknown>(
  method: EnvelopeMethod,
  op: string,
  data: unknown,
  options?: CallOptions,
): Promise<BridgeResult<T>> {
  return defaultBridge.call<T>(method, op, data, options)
}

/** MVP 主路径：CallMVP({op, request_id?, data})，统一处理 ok:false（error.message）与 reject 通道。 */
export function callMVP<T = unknown>(op: string, data: unknown, options?: CallOptions): Promise<BridgeResult<T>> {
  return defaultBridge.callMVP<T>(op, data, options)
}

/** B 类：有类型方法调用。 */
export function invoke<T = unknown>(method: string, ...args: unknown[]): Promise<BridgeResult<T>> {
  return defaultBridge.invoke<T>(method, ...args)
}
