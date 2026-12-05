import { useEffect, useRef, useState } from 'react'
import { Button, ChannelIcon, channelShortName, EmptyState, SettingsGroup } from '@/ui'
import type { QuotaStatusResult } from '@/features/types'
import { formatQuotaLocalDateTime, physicalChannelId, quotaErrorLabel } from '@/features/quota'
import type { SnapChannel } from '@/frame/chrome'

export interface SettingsPageProps {
  projectId?: string
  channels: SnapChannel[]
  quotaByChannel: Record<string, QuotaStatusResult | null>
  onUpdateQuotaSettings: (channelId: string, webReadEnabled: boolean) => Promise<QuotaStatusResult>
  onRefreshQuota: (channelId: string) => Promise<QuotaStatusResult | null>
}

export function SettingsPage({
  projectId,
  channels,
  quotaByChannel,
  onUpdateQuotaSettings,
  onRefreshQuota,
}: SettingsPageProps) {
  const [optimisticWebRead, setOptimisticWebRead] = useState<Record<string, boolean>>({})
  const [inlineErrors, setInlineErrors] = useState<Record<string, string>>({})
  const [cooldowns, setCooldowns] = useState<Record<string, boolean>>({})
  const [refreshing, setRefreshing] = useState<Record<string, boolean>>({})
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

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
    const physId = projectId ? physicalChannelId(projectId, ch.id) : ch.id
    const current = resolveStatus(ch)
    const prevEnabled = current?.settings.web_read_enabled ?? true

    setOptimisticWebRead((prev) => ({ ...prev, [ch.id]: nextEnabled }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[ch.id]
      return copy
    })

    try {
      await onUpdateQuotaSettings(physId, nextEnabled)
      setOptimisticWebRead((prev) => {
        const copy = { ...prev }
        delete copy[ch.id]
        return copy
      })
    } catch (error) {
      setOptimisticWebRead((prev) => ({ ...prev, [ch.id]: prevEnabled }))
      const message = error instanceof Error ? error.message : '更新失败'
      setInlineErrors((prev) => ({ ...prev, [ch.id]: message }))
    }
  }

  const handleRefresh = async (ch: SnapChannel) => {
    if (cooldowns[ch.id] || refreshing[ch.id]) return
    const physId = projectId ? physicalChannelId(projectId, ch.id) : ch.id

    setCooldowns((prev) => ({ ...prev, [ch.id]: true }))
    if (timersRef.current[ch.id]) clearTimeout(timersRef.current[ch.id])
    timersRef.current[ch.id] = setTimeout(() => {
      setCooldowns((prev) => ({ ...prev, [ch.id]: false }))
    }, 30_000)

    setRefreshing((prev) => ({ ...prev, [ch.id]: true }))
    setInlineErrors((prev) => {
      const copy = { ...prev }
      delete copy[ch.id]
      return copy
    })

    try {
      await onRefreshQuota(physId)
    } catch (error) {
      const message = error instanceof Error ? error.message : '刷新失败'
      setInlineErrors((prev) => ({ ...prev, [ch.id]: message }))
    } finally {
      setRefreshing((prev) => ({ ...prev, [ch.id]: false }))
    }
  }

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <h1 className="cw-shell__page-title">设置</h1>
        {channels.length === 0 ? (
          <EmptyState message="未配置渠道" />
        ) : (
          <SettingsGroup title="额度采集">
            {channels.map((ch) => {
              const status = resolveStatus(ch)
              const shortName = channelShortName(ch)
              const webReadEnabled =
                ch.id in optimisticWebRead
                  ? optimisticWebRead[ch.id]
                  : (status?.settings.web_read_enabled ?? true)
              const disabledReason = status?.settings.disabled_reason ?? null
              const isTosBlocked = disabledReason === 'tos_blocked'

              const sampleStates = status?.channel_sample_state ?? []
              const latestSuccess = sampleStates
                .map((s) => s.last_success_at)
                .filter((v): v is string => Boolean(v))
                .sort((a, b) => Date.parse(b) - Date.parse(a))[0]
              const latestErrorState = sampleStates
                .filter((s) => Boolean(s.last_error_code))
                .sort((a, b) => Date.parse(b.last_error_at ?? '') - Date.parse(a.last_error_at ?? ''))[0]
              const errorText = quotaErrorLabel(latestErrorState?.last_error_code)
              const inlineError = inlineErrors[ch.id]

              return (
                <div key={ch.id} className="cw-shell__settings-quota-row">
                  <div className="cw-shell__settings-quota-main">
                    <div className="cw-shell__settings-quota-channel" title={ch.name} aria-label={ch.name}>
                      <ChannelIcon id={ch.id} provider={ch.provider} size={14} />
                      <strong>{shortName}</strong>
                    </div>
                    <div className="cw-shell__settings-quota-meta">
                      <span>每 15 分钟自动采集 · 手动刷新间隔不少于 30 秒</span>
                      <span>最近成功：{latestSuccess ? formatQuotaLocalDateTime(latestSuccess) : '未知'}</span>
                      {errorText && <span>最近错误：{errorText}</span>}
                    </div>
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
                    <label className="cw-shell__settings-toggle">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={`${shortName} 网页读取`}
                        checked={webReadEnabled}
                        onChange={(e) => void handleToggle(ch, e.target.checked)}
                      />
                      <span>网页读取</span>
                    </label>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(cooldowns[ch.id] || refreshing[ch.id])}
                      onClick={() => void handleRefresh(ch)}
                    >
                      立即刷新
                    </Button>
                  </div>
                </div>
              )
            })}
          </SettingsGroup>
        )}
      </div>
    </div>
  )
}
