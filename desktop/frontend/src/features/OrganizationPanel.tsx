import type { KeyboardEvent } from 'react'
import { useRef } from 'react'
import { ActionBar, Workspace } from '@/app/workspace'
import type { WorkAction, WorkStatus } from '@/app/workspace'
import { Banner, OrgGraph } from '@/components'
import type { OrgGraphPosition } from '@/components'
import { channelLabel, positionName } from './state'
import type { OrgEditMode, TeamSelection } from './state'
import type { Channel, Employee, Position } from './types'

export interface OrganizationPanelProps {
  projectName: string
  channels: Channel[]
  positions: Position[]
  employees: Employee[]
  selection: TeamSelection
  editMode: OrgEditMode
  editingTargetName?: string
  refreshingChannel?: boolean
  channelPendingId?: string
  projectError?: string
  onRetryProject?: () => Promise<void>
  onSelectTarget: (target: TeamSelection) => void
  onStartCreatePosition: () => void
  onStartCreateMember: (positionId?: string) => void
  onStartEditMember: (memberId: string) => void
  onRefreshChannel: (channelId: string, model?: string) => Promise<void>
  onToggleChannel: (channel: Channel, nextEnabled: boolean) => Promise<void>
}

/**
 * 团队与渠道页（arrange 模式）：
 * 顶部唯一 ActionBar 承担主/次操作，画布仅展示组织结构图；点击节点仅更新选中与右栏。
 */
export function OrganizationPanel({
  projectName,
  channels,
  positions,
  employees,
  selection,
  editMode,
  editingTargetName,
  refreshingChannel = false,
  channelPendingId = '',
  projectError = '',
  onRetryProject,
  onSelectTarget,
  onStartCreatePosition,
  onStartCreateMember,
  onStartEditMember,
  onRefreshChannel,
  onToggleChannel,
}: OrganizationPanelProps) {
  const orgWrapRef = useRef<HTMLDivElement | null>(null)

  const handleOrgKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return
    const key = event.key
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
    const target = event.target as HTMLElement | null
    if (!target || !target.classList.contains('cw-org__node')) return
    const container = orgWrapRef.current
    if (!container) return
    const nodes = Array.from(container.querySelectorAll<HTMLButtonElement>('button.cw-org__node'))
    if (nodes.length === 0) return
    const currentIndex = nodes.indexOf(target as HTMLButtonElement)
    if (currentIndex < 0) return
    event.preventDefault()
    if (key === 'ArrowDown') {
      nodes[(currentIndex + 1) % nodes.length]?.focus()
    } else if (key === 'ArrowUp') {
      nodes[(currentIndex - 1 + nodes.length) % nodes.length]?.focus()
    } else if (key === 'Home') {
      nodes[0]?.focus()
    } else if (key === 'End') {
      nodes[nodes.length - 1]?.focus()
    }
  }

  const graphPositions: OrgGraphPosition[] = positions.map((pos) => {
    const members = employees.filter((e) => e.position_id === pos.id)
    return {
      id: pos.id,
      name: pos.name,
      members: members.map((emp) => {
        const ch = channels.find((c) => c.id === emp.channel_id)
        return {
          id: emp.id,
          name: emp.name,
          channelLabel: ch ? ch.name : '未绑定渠道',
          enabled: emp.enabled,
        }
      }),
    }
  })

  const selectedNodeType =
    selection.kind === 'project' || selection.kind === 'position' || selection.kind === 'member'
      ? selection.kind
      : undefined
  const selectedNodeId =
    selection.kind === 'position' || selection.kind === 'member' ? selection.id : undefined

  const selectedPos =
    selection.kind === 'position' ? positions.find((p) => p.id === selection.id) : undefined
  const selectedMember =
    selection.kind === 'member' ? employees.find((e) => e.id === selection.id) : undefined
  const selectedChannel =
    selection.kind === 'channel' ? channels.find((c) => c.id === selection.id) : undefined

  let status: WorkStatus = { label: `${positions.length} 个岗位 · ${employees.length} 位成员`, tone: 'info' }
  let context: string | undefined = projectName
  let primary: WorkAction | null = null
  let secondary: WorkAction[] = []

  if (editMode) {
    const editLabel =
      editMode.kind === 'create-position'
        ? '正在新建岗位'
        : editMode.kind === 'create-member'
          ? '正在新增成员'
          : `正在编辑「${editingTargetName || '成员'}」`
    status = { label: editLabel, tone: 'accent', symbol: '✎' }
    context = '请在右栏底部保存或取消'
    primary = null
    secondary = []
  } else if (projectError && onRetryProject) {
    status = { label: '读取失败', tone: 'danger', symbol: '!' }
    context = projectError
    primary = { id: 'retry-project', label: '重试', onRun: onRetryProject }
  } else if (selectedMember) {
    status = {
      label: selectedMember.enabled ? '可用' : '已停用',
      tone: selectedMember.enabled ? 'success' : 'warning',
      symbol: selectedMember.enabled ? '✓' : '!',
    }
    context = `${selectedMember.name} · ${positionName(positions, selectedMember.position_id)}`
    primary = {
      id: 'edit-member',
      label: '编辑配置',
      onRun: () => onStartEditMember(selectedMember.id),
    }
    secondary = [
      {
        id: 'add-peer',
        label: '在同岗位增员',
        onRun: () => onStartCreateMember(selectedMember.position_id),
      },
    ]
  } else if (selectedPos) {
    const count = employees.filter((e) => e.position_id === selectedPos.id).length
    status = { label: `${selectedPos.name} · ${count} 人`, tone: 'neutral' }
    context = projectName
    primary = {
      id: 'add-member',
      label: `给「${selectedPos.name}」增员`,
      onRun: () => onStartCreateMember(selectedPos.id),
    }
    secondary = [{ id: 'create-pos', label: '新建岗位', onRun: onStartCreatePosition }]
  } else if (selectedChannel) {
    status = {
      label: selectedChannel.enabled ? '已启用' : '已停用',
      tone: selectedChannel.enabled ? 'success' : 'warning',
      symbol: selectedChannel.enabled ? '✓' : '!',
    }
    context = channelLabel(selectedChannel)
    primary = {
      id: 'refresh-channel',
      label: '刷新模型与额度',
      busy: refreshingChannel,
      onRun: () => onRefreshChannel(selectedChannel.id, selection.kind === 'channel' ? selection.model : undefined),
    }
    secondary = [
      {
        id: 'toggle-channel',
        label: selectedChannel.enabled ? '停用' : '启用',
        busy: channelPendingId === selectedChannel.id,
        onRun: () => onToggleChannel(selectedChannel, !selectedChannel.enabled),
      },
    ]
  } else if (positions.length === 0) {
    status = { label: '空团队', tone: 'neutral' }
    context = projectName
    primary = { id: 'create-pos', label: '新建岗位', onRun: onStartCreatePosition }
  } else {
    status = { label: `${positions.length} 个岗位 · ${employees.length} 位成员`, tone: 'info' }
    context = projectName
    primary = { id: 'create-pos', label: '新建岗位', onRun: onStartCreatePosition }
  }

  return (
    <Workspace
      mode="arrange"
      action={
        <ActionBar
          placement="top"
          status={status}
          context={context}
          primary={primary}
          secondary={secondary}
        />
      }
    >
      {projectError && !onRetryProject ? (
        <Banner tone="danger" title="组织状态异常" description={projectError} />
      ) : null}
      <div ref={orgWrapRef} className="cw-wb__org-wrap" onKeyDown={handleOrgKeyDown}>
        <OrgGraph
          projectName={projectName}
          positions={graphPositions}
          selectedType={selectedNodeType}
          selectedId={selectedNodeId}
          onSelectProject={() => onSelectTarget({ kind: 'project' })}
          onSelectPosition={(positionId) => onSelectTarget({ kind: 'position', id: positionId })}
          onSelectMember={(memberId) => {
            const emp = employees.find((e) => e.id === memberId)
            onSelectTarget({ kind: 'member', id: memberId, model: emp?.model })
          }}
        />
      </div>
    </Workspace>
  )
}
