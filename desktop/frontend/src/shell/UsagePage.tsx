import { UsageOverview } from '@/ui/usage/UsageOverview'
import type { TokenUsageHistory } from '@/features/types'

interface UsagePageProps {
  history: TokenUsageHistory | null
  channels: Array<{ id: string; name: string; provider?: string }>
  preview?: boolean
}

export function UsagePage({ history, channels, preview }: UsagePageProps) {
  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__usage-page">
        <div className="cw-shell__usage-page-header">
          <div>
            <h1 className="cw-shell__home-h1">用量</h1>
            <div className="cw-shell__home-timestamp">只统计 Crew 员工的用量</div>
          </div>
          {preview && <small className="cw-shell__preview-badge">预览数据</small>}
        </div>
        <UsageOverview variant="page" history={history} channels={channels} />
      </div>
    </div>
  )
}
