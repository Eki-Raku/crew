import { useEffect, useRef, useState } from 'react'
import { Button, ChannelIcon, channelShortName, EmptyState, resolveChannelMarkKind, SettingsGroup, Switch } from '@/ui'
import type {
  ChannelCatalogItem,
  MachineQuotaTool,
  ProviderKind,
  QuotaStatusResult,
} from '@/features/types'
import { physicalChannelId, resolveChannelSampleSummary } from '@/features/quota'
import type { SnapChannel } from '@/frame/chrome'

const SUBSCRIPTION_APPS: ProviderKind[] = ['codex', 'antigravity']

function formatCliMissingHint(appId: ProviderKind): string {
  return appId === 'codex'
    ? '本机未找到 codex 命令，请先安装并登录 Codex CLI'
    : '本机未找到 agy 命令，请先安装并登录 Antigravity'
}

export interface SettingsPageProps {
  projectId?: string
  channels: SnapChannel[]
  channelCatalog?: ChannelCatalogItem[]
  onAddChannel?: (appId: ProviderKind) => Promise<void>
  onEnableChannel?: (channelId: string, enabled: boolean) => Promise<void>
  focusChannelsSignal?: number
  quotaByChannel: Record<string, QuotaStatusResult | null>
  onUpdateQuotaSettings: (channelId: string, webReadEnabled: boolean) => Promise<QuotaStatusResult>
  onRefreshQuota: (channelId: string) => Promise<QuotaStatusResult | null>
  machineQuotaTools?: MachineQuotaTool[]
  onUpdateMachineQuotaSettings?: (channelId: string, webReadEnabled: boolean) => Promise<QuotaStatusResult>
  onRefreshMachineQuota?: (channelId: string) => Promise<QuotaStatusResult | null>
}

export function SettingsPage({
  projectId,
  channels,
  channelCatalog,
  onAddChannel,
  onEnableChannel,
  focusChannelsSignal,
  quotaByChannel,
  onUpdateQuotaSettings,
  onRefreshQuota,
  machineQuotaTools,
  onUpdateMachineQuotaSettings,
  onRefreshMachineQuota,
}: SettingsPageProps) {
  const [optimisticWebRead, setOptimisticWebRead] = useState<Record<string, boolean>>({})
  const [inlineErrors, setInlineErrors] = useState<Record<string, string>>({})
  const [cooldowns, setCooldowns] = useState<Record<string, boolean>>({})
  const [refreshing, setRefreshing] = useState<Record<string, boolean>>({})
  const [connectingChannel, setConnectingChannel] = useState<Record<string, boolean>>({})
  const [enablingChannel, setEnablingChannel] = useState<Record<string, boolean>>({})
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const channelsSectionRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!focusChannelsSignal) return
    const el = channelsSectionRef.current
    if (!el) return
    el.scrollIntoView?.({ block: 'start' })
    el.focus?.({ preventScroll: true })
  }, [focusChannelsSignal])

  useEffect(() => {
    return () => {
      Object.values(timersRef.current).forEach((t) => clearTimeout(t))
    }
  }, [])

  const resolveStatus = (ch: SnapChannel): QuotaStatusResult | null | undefined => {
    const physId = projectId ? physicalChannelId(projectId, ch.id) : ch.id
    return quotaByChannel[physId] ?? quotaByChannel[ch.id]
  }

  const handleToggle = async (ch: SnapChannel, nextEnabled: boolean) => {
    const stateKey = `project:${ch.id}`
    const physId = projectId ? physicalChannelId(projectId, ch.id) : ch.id
    const current = resolveStatus(ch)
    const prevEnabled = current?.settings.web_read_enabled ?? true

    setOptimisticWebRead((prev) => ({ ...prev, [stateKey]: nextEnabled }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[stateKey]
      return copy
    })

    try {
      await onUpdateQuotaSettings(physId, nextEnabled)
      setOptimisticWebRead((prev) => {
        const copy = { ...prev }
        delete copy[stateKey]
        return copy
      })
    } catch (error) {
      setOptimisticWebRead((prev) => ({ ...prev, [stateKey]: prevEnabled }))
      const message = error instanceof Error ? error.message : '更新失败'
      setInlineErrors((prev) => ({ ...prev, [stateKey]: message }))
    }
  }

  const handleRefresh = async (ch: SnapChannel) => {
    const stateKey = `project:${ch.id}`
    if (cooldowns[stateKey] || refreshing[stateKey]) return
    const physId = projectId ? physicalChannelId(projectId, ch.id) : ch.id

    setCooldowns((prev) => ({ ...prev, [stateKey]: true }))
    if (timersRef.current[stateKey]) clearTimeout(timersRef.current[stateKey])
    timersRef.current[stateKey] = setTimeout(() => {
      setCooldowns((prev) => ({ ...prev, [stateKey]: false }))
    }, 30_000)

    setRefreshing((prev) => ({ ...prev, [stateKey]: true }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[stateKey]
      return copy
    })

    try {
      await onRefreshQuota(physId)
    } catch (error) {
      const message = error instanceof Error ? error.message : '刷新失败'
      setInlineErrors((prev) => ({ ...prev, [stateKey]: message }))
    } finally {
      setRefreshing((prev) => ({ ...prev, [stateKey]: false }))
    }
  }

  const handleMachineToggle = async (tool: MachineQuotaTool, nextEnabled: boolean) => {
    if (!onUpdateMachineQuotaSettings) return
    const stateKey = `machine:${tool.channel_id}`
    const prevEnabled = tool.settings.web_read_enabled

    setOptimisticWebRead((prev) => ({ ...prev, [stateKey]: nextEnabled }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[stateKey]
      return copy
    })

    try {
      await onUpdateMachineQuotaSettings(tool.channel_id, nextEnabled)
      setOptimisticWebRead((prev) => {
        const copy = { ...prev }
        delete copy[stateKey]
        return copy
      })
    } catch (error) {
      setOptimisticWebRead((prev) => ({ ...prev, [stateKey]: prevEnabled }))
      const message = error instanceof Error ? error.message : '更新失败'
      setInlineErrors((prev) => ({ ...prev, [stateKey]: message }))
    }
  }

  const handleMachineRefresh = async (tool: MachineQuotaTool) => {
    if (!onRefreshMachineQuota) return
    const stateKey = `machine:${tool.channel_id}`
    if (cooldowns[stateKey] || refreshing[stateKey]) return

    setCooldowns((prev) => ({ ...prev, [stateKey]: true }))
    if (timersRef.current[stateKey]) clearTimeout(timersRef.current[stateKey])
    timersRef.current[stateKey] = setTimeout(() => {
      setCooldowns((prev) => ({ ...prev, [stateKey]: false }))
    }, 30_000)

    setRefreshing((prev) => ({ ...prev, [stateKey]: true }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[stateKey]
      return copy
    })

    try {
      await onRefreshMachineQuota(tool.channel_id)
    } catch (error) {
      const message = error instanceof Error ? error.message : '刷新失败'
      setInlineErrors((prev) => ({ ...prev, [stateKey]: message }))
    } finally {
      setRefreshing((prev) => ({ ...prev, [stateKey]: false }))
    }
  }

  const handleAddChannel = async (appId: ProviderKind) => {
    if (!onAddChannel) return
    const stateKey = `catalog:${appId}`
    setConnectingChannel((prev) => ({ ...prev, [appId]: true }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[stateKey]
      return copy
    })
    try {
      await onAddChannel(appId)
    } catch (error) {
      const message = error instanceof Error ? error.message : '连接失败'
      setInlineErrors((prev) => ({ ...prev, [stateKey]: message }))
    } finally {
      setConnectingChannel((prev) => ({ ...prev, [appId]: false }))
    }
  }

  const handleToggleChannelEnabled = async (appId: ProviderKind, nextEnabled: boolean) => {
    if (!onEnableChannel) return
    const stateKey = `catalog:${appId}`
    setEnablingChannel((prev) => ({ ...prev, [appId]: true }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[stateKey]
      return copy
    })
    try {
      await onEnableChannel(appId, nextEnabled)
    } catch (error) {
      const message = error instanceof Error ? error.message : '更新失败'
      setInlineErrors((prev) => ({ ...prev, [stateKey]: message }))
    } finally {
      setEnablingChannel((prev) => ({ ...prev, [appId]: false }))
    }
  }

  const hasMachineSection = Boolean(machineQuotaTools && machineQuotaTools.length > 0)
  const detectedMachineTools = (machineQuotaTools ?? []).filter((t) => t.detected)
  const undetectedMachineTools = (machineQuotaTools ?? []).filter((t) => !t.detected)

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <h1 className="cw-shell__page-title">设置</h1>
        <section
          ref={channelsSectionRef}
          id="settings-channels"
          tabIndex={-1}
          aria-label="订阅渠道"
          className="cw-shell__settings-section-anchor"
        >
          <SettingsGroup title="订阅渠道">
            {SUBSCRIPTION_APPS.map((appId) => {
              const item = channelCatalog?.find((c) => c.app_id === appId)
              const displayName = item?.name || channelShortName({ id: appId, provider: appId })
              const statusText = !item
                ? '未知'
                : !item.connected
                  ? '未连接'
                  : item.enabled === true
                    ? '已启用'
                    : item.enabled === false
                      ? '已停用'
                      : '未知'
              const cliMissing = item ? item.cli_found === false : false
              const stateKey = `catalog:${appId}`
              const inlineError = inlineErrors[stateKey]

              return (
                <div
                  key={appId}
                  className="cw-shell__settings-quota-row"
                  data-testid={`channel-catalog-row-${appId}`}
                >
                  <div className="cw-shell__settings-quota-main">
                    <div className="cw-shell__settings-quota-channel" title={displayName} aria-label={displayName}>
                      <ChannelIcon id={appId} provider={appId} size={14} />
                      <strong>{displayName}</strong>
                      <span className="cw-shell__settings-channel-status">{statusText}</span>
                    </div>
                    {cliMissing && (
                      <div className="cw-shell__quota-muted-note">
                        {formatCliMissingHint(appId)}
                      </div>
                    )}
                    {inlineError && (
                      <div className="cw-shell__quota-inline-error" role="alert">
                        {inlineError}
                      </div>
                    )}
                  </div>
                  <div className="cw-shell__settings-quota-controls">
                    {item && !item.connected ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={Boolean(connectingChannel[appId])}
                        onClick={() => void handleAddChannel(appId)}
                      >
                        连接
                      </Button>
                    ) : item && item.connected && item.enabled !== null && item.enabled !== undefined ? (
                      <Switch
                        checked={item.enabled}
                        disabled={Boolean(enablingChannel[appId])}
                        onChange={(next) => void handleToggleChannelEnabled(appId, next)}
                        aria-label={`${displayName} 启用`}
                      />
                    ) : null}
                  </div>
                </div>
              )
            })}
          </SettingsGroup>
        </section>
        {hasMachineSection && (
          <SettingsGroup title="本机工具额度采集">
            {detectedMachineTools.map((tool) => {
              const stateKey = `machine:${tool.channel_id}`
              const shortName = channelShortName({ id: tool.channel_id, provider: tool.channel_id })
              const webReadEnabled =
                stateKey in optimisticWebRead
                  ? optimisticWebRead[stateKey]
                  : tool.settings.web_read_enabled
              const disabledReason = tool.settings.disabled_reason ?? null
              const isTosBlocked = disabledReason === 'tos_blocked'

              const summary = resolveChannelSampleSummary(tool.channel_sample_state, {
                id: tool.channel_id,
                provider: tool.channel_id,
              })
              const markKind = resolveChannelMarkKind(tool.channel_id, tool.channel_id)
              const isClaude = markKind === 'claude'
              const isAntigravity = markKind === 'antigravity'
              const inlineError = inlineErrors[stateKey]

              return (
                <div key={tool.channel_id} className="cw-shell__settings-quota-row">
                  <div className="cw-shell__settings-quota-main">
                    <div className="cw-shell__settings-quota-channel" title={shortName} aria-label={shortName}>
                      <ChannelIcon id={tool.channel_id} provider={tool.channel_id} size={14} />
                      <strong>{shortName}</strong>
                    </div>
                    <div className="cw-shell__settings-quota-meta">
                      <span>每 15 分钟自动采集 · 手动刷新间隔不少于 30 秒</span>
                      <span>最近成功：{summary.latestSuccessText}</span>
                      {summary.activeErrorText && <span>最近错误：{summary.activeErrorText}</span>}
                    </div>
                    {summary.webUnavailableNote && (
                      <div className="cw-shell__quota-muted-note">
                        {summary.webUnavailableNote}
                      </div>
                    )}
                    {isAntigravity && (
                      <div className="cw-shell__quota-muted-note">
                        通过官方命令 agy --print /usage 读取额度。
                      </div>
                    )}
                    {isClaude && (
                      <div className="cw-shell__quota-muted-note">
                        读取额度需要可用的订阅登录凭据；读不到时如实显示未采样，不影响其他渠道。可随时关闭此项读取。
                      </div>
                    )}
                    {isTosBlocked && (
                      <div className="cw-shell__quota-tos-note" role="status">
                        <span>厂商拒绝·已自动关闭</span>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleMachineToggle(tool, true)}
                        >
                          重新开启
                        </Button>
                      </div>
                    )}
                    {inlineError && (
                      <div className="cw-shell__quota-inline-error" role="alert">
                        {inlineError}
                      </div>
                    )}
                  </div>
                  <div className="cw-shell__settings-quota-controls">
                    <Switch
                      checked={webReadEnabled}
                      onChange={(next) => void handleMachineToggle(tool, next)}
                      label={isAntigravity ? '官方命令读取' : '网页读取'}
                      aria-label={`${shortName} ${isAntigravity ? '官方命令读取' : '网页读取'}`}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(cooldowns[stateKey] || refreshing[stateKey])}
                      onClick={() => void handleMachineRefresh(tool)}
                    >
                      立即刷新
                    </Button>
                  </div>
                </div>
              )
            })}
            {undetectedMachineTools.length > 0 && (
              <div className="cw-shell__quota-muted-note">
                未检测到：{undetectedMachineTools.map((t) => channelShortName({ id: t.channel_id, provider: t.channel_id })).join('、')}
              </div>
            )}
          </SettingsGroup>
        )}
        {channels.length === 0 && !hasMachineSection ? (
          <EmptyState message="未配置渠道" />
        ) : channels.length > 0 ? (
          <SettingsGroup title={hasMachineSection ? '项目渠道额度采集' : '额度采集'}>
            {channels.map((ch) => {
              const stateKey = `project:${ch.id}`
              const status = resolveStatus(ch)
              const shortName = channelShortName(ch)
              const webReadEnabled =
                stateKey in optimisticWebRead
                  ? optimisticWebRead[stateKey]
                  : (status?.settings.web_read_enabled ?? true)
              const disabledReason = status?.settings.disabled_reason ?? null
              const isTosBlocked = disabledReason === 'tos_blocked'

              const sampleStates = status?.channel_sample_state ?? []
              const summary = resolveChannelSampleSummary(sampleStates, ch)
              const markKind = resolveChannelMarkKind(ch.id, ch.provider)
              const isClaude = markKind === 'claude'
              const isAntigravity = markKind === 'antigravity'
              const inlineError = inlineErrors[stateKey]

              return (
                <div key={ch.id} className="cw-shell__settings-quota-row">
                  <div className="cw-shell__settings-quota-main">
                    <div className="cw-shell__settings-quota-channel" title={ch.name} aria-label={ch.name}>
                      <ChannelIcon id={ch.id} provider={ch.provider} size={14} />
                      <strong>{shortName}</strong>
                    </div>
                    <div className="cw-shell__settings-quota-meta">
                      <span>每 15 分钟自动采集 · 手动刷新间隔不少于 30 秒</span>
                      <span>最近成功：{summary.latestSuccessText}</span>
                      {summary.activeErrorText && <span>最近错误：{summary.activeErrorText}</span>}
                    </div>
                    {summary.webUnavailableNote && (
                      <div className="cw-shell__quota-muted-note">
                        {summary.webUnavailableNote}
                      </div>
                    )}
                    {isAntigravity && (
                      <div className="cw-shell__quota-muted-note">
                        通过官方命令 agy --print /usage 读取额度。
                      </div>
                    )}
                    {isClaude && (
                      <div className="cw-shell__quota-muted-note">
                        首次读取会请求访问钥匙串中的 Claude Code 登录信息，请在系统弹窗中点“允许”。Crew 只在读取时使用，不保存。
                      </div>
                    )}
                    {isTosBlocked && (
                      <div className="cw-shell__quota-tos-note" role="status">
                        <span>厂商拒绝·已自动关闭</span>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleToggle(ch, true)}
                        >
                          重新开启
                        </Button>
                      </div>
                    )}
                    {inlineError && (
                      <div className="cw-shell__quota-inline-error" role="alert">
                        {inlineError}
                      </div>
                    )}
                  </div>
                  <div className="cw-shell__settings-quota-controls">
                    <Switch
                      checked={webReadEnabled}
                      onChange={(next) => void handleToggle(ch, next)}
                      label={isAntigravity ? '官方命令读取' : '网页读取'}
                      aria-label={`${shortName} ${isAntigravity ? '官方命令读取' : '网页读取'}`}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(cooldowns[stateKey] || refreshing[stateKey])}
                      onClick={() => void handleRefresh(ch)}
                    >
                      立即刷新
                    </Button>
                  </div>
                </div>
              )
            })}
          </SettingsGroup>
        ) : null}
      </div>
    </div>
  )
}
