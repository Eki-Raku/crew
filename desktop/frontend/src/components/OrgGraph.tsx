import { useRef } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Badge } from './Badge'
import { FolderIcon, RoleIcon, UserIcon } from './Icons'

export interface OrgGraphMember {
  id: string
  name: string
  channelLabel: string
  modelLabel?: string
  enabled: boolean
  badge?: ReactNode
  /** 仅供悬停提示，不在图谱节点内铺长段职责文本（完整职责在右栏展示） */
  meta?: string
}

export interface OrgGraphPosition {
  id: string
  name: string
  members: OrgGraphMember[]
  emptyAction?: ReactNode
}

export interface OrgGraphProps {
  projectName: string
  projectMeta?: string
  positions: OrgGraphPosition[]
  selectedType?: 'project' | 'position' | 'member'
  selectedId?: string
  onSelectProject?: () => void
  onSelectPosition?: (positionId: string) => void
  onSelectMember?: (memberId: string) => void
  /** 非空或空岗位均可直接触发增员 */
  onAddMember?: (positionId: string) => void
  emptyAction?: ReactNode
  toolbar?: ReactNode
  className?: string
}

interface FlatNode {
  key: string
  type: 'project' | 'position' | 'member'
  id: string
  positionId?: string
  memberIndex?: number
  siblingMemberKeys?: string[]
  firstChildKey?: string
  parentKey?: string
}

/**
 * 组织关系结构图：图谱为核心视觉重心，以清晰导线呈现「项目 → 岗位 → 并列成员」真实关系，
 * 不虚构成员间汇报线；成员节点只保留姓名、状态与极简渠道/模型身份，完整详情归口右栏检查器。
 * 支持方向键（ArrowUp/ArrowDown/ArrowLeft/ArrowRight）、Home/End 键盘导航与选中。
 */
export function OrgGraph({
  projectName,
  projectMeta,
  positions,
  selectedType,
  selectedId,
  onSelectProject,
  onSelectPosition,
  onSelectMember,
  onAddMember,
  emptyAction,
  toolbar,
  className,
}: OrgGraphProps) {
  const projectSelected = selectedType === 'project'
  const totalMembers = positions.reduce((sum, pos) => sum + pos.members.length, 0)
  const buttonMapRef = useRef<Map<string, HTMLButtonElement | null>>(new Map())

  const projectKey = 'project:root'
  const flatNodes: FlatNode[] = [
    {
      key: projectKey,
      type: 'project',
      id: 'root',
      firstChildKey: positions[0] ? `position:${positions[0].id}` : undefined,
    },
  ]

  for (const pos of positions) {
    const posKey = `position:${pos.id}`
    const memberKeys = pos.members.map((m) => `member:${m.id}`)
    flatNodes.push({
      key: posKey,
      type: 'position',
      id: pos.id,
      parentKey: projectKey,
      firstChildKey: memberKeys[0],
    })
    pos.members.forEach((member, idx) => {
      flatNodes.push({
        key: `member:${member.id}`,
        type: 'member',
        id: member.id,
        positionId: pos.id,
        memberIndex: idx,
        siblingMemberKeys: memberKeys,
        parentKey: posKey,
      })
    })
  }

  const nodeByKey = new Map(flatNodes.map((n) => [n.key, n]))

  const focusAndSelect = (targetKey?: string) => {
    if (!targetKey) return
    const node = nodeByKey.get(targetKey)
    if (!node) return
    buttonMapRef.current.get(targetKey)?.focus()
    if (node.type === 'project') onSelectProject?.()
    else if (node.type === 'position') onSelectPosition?.(node.id)
    else onSelectMember?.(node.id)
  }

  const handleNodeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentKey: string) => {
    const idx = flatNodes.findIndex((n) => n.key === currentKey)
    if (idx < 0) return
    const current = flatNodes[idx]

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = flatNodes[(idx + 1) % flatNodes.length]
      focusAndSelect(next?.key)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const prev = flatNodes[(idx - 1 + flatNodes.length) % flatNodes.length]
      focusAndSelect(prev?.key)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (current.type === 'member' && current.siblingMemberKeys && current.memberIndex !== undefined) {
        const nextSibling = current.siblingMemberKeys[current.memberIndex + 1]
        if (nextSibling) focusAndSelect(nextSibling)
      } else if (current.firstChildKey) {
        focusAndSelect(current.firstChildKey)
      }
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (current.type === 'member' && current.siblingMemberKeys && current.memberIndex !== undefined && current.memberIndex > 0) {
        focusAndSelect(current.siblingMemberKeys[current.memberIndex - 1])
      } else if (current.parentKey) {
        focusAndSelect(current.parentKey)
      }
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusAndSelect(flatNodes[0]?.key)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusAndSelect(flatNodes[flatNodes.length - 1]?.key)
    }
  }

  const registerRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) buttonMapRef.current.set(key, el)
    else buttonMapRef.current.delete(key)
  }

  return (
    <div className={['cw-org', className ?? ''].filter(Boolean).join(' ')} role="region" aria-label="组织结构图">
      <div className="cw-org__root-row">
        <button
          ref={registerRef(projectKey)}
          type="button"
          className={['cw-org__node', 'cw-org__node--project', projectSelected ? 'cw-org__node--selected' : '']
            .filter(Boolean)
            .join(' ')}
          aria-pressed={projectSelected}
          onClick={() => onSelectProject?.()}
          onKeyDown={(e) => handleNodeKeyDown(e, projectKey)}
        >
          <span className="cw-org__icon cw-org__icon--project" aria-hidden="true">
            <FolderIcon size={16} />
          </span>
          <span className="cw-org__node-body">
            <span className="cw-org__node-title">{projectName}</span>
            <span className="cw-org__node-sub">
              {projectMeta ?? `${positions.length} 个岗位 · ${totalMembers} 位成员`}
            </span>
          </span>
          {projectSelected ? <span className="cw-org__selected-pill">✓ 已选</span> : null}
        </button>
        {toolbar ? <div className="cw-org__toolbar">{toolbar}</div> : null}
      </div>

      {positions.length === 0 ? (
        <div className="cw-org__empty">
          <div className="cw-org__empty-title">当前项目尚未建立岗位</div>
          <div className="cw-org__empty-desc">新建岗位后，可在分支下配置独立执行成员或项目经理。</div>
          {emptyAction ? <div className="cw-org__empty-action">{emptyAction}</div> : null}
        </div>
      ) : (
        <ul className="cw-org__branches" aria-label="岗位分支列表">
          {positions.map((pos) => {
            const posKey = `position:${pos.id}`
            const posSelected = selectedType === 'position' && selectedId === pos.id
            return (
              <li key={pos.id} className="cw-org__branch">
                <div className="cw-org__position-row">
                  <button
                    ref={registerRef(posKey)}
                    type="button"
                    className={['cw-org__node', 'cw-org__node--position', posSelected ? 'cw-org__node--selected' : '']
                      .filter(Boolean)
                      .join(' ')}
                    aria-pressed={posSelected}
                    onClick={() => onSelectPosition?.(pos.id)}
                    onKeyDown={(e) => handleNodeKeyDown(e, posKey)}
                  >
                    <span className="cw-org__icon cw-org__icon--position" aria-hidden="true">
                      <RoleIcon size={15} />
                    </span>
                    <span className="cw-org__node-title">{pos.name}</span>
                    <Badge tone="neutral">{pos.members.length} 人</Badge>
                    {posSelected ? <span className="cw-org__selected-pill">✓</span> : null}
                  </button>
                  {onAddMember ? (
                    <button
                      type="button"
                      className="cw-org__add-btn"
                      onClick={() => onAddMember(pos.id)}
                      aria-label={`向${pos.name}添加成员`}
                    >
                      + 增员
                    </button>
                  ) : null}
                </div>

                {pos.members.length === 0 ? (
                  <div className="cw-org__members-empty">
                    <span className="cw-muted">该岗位暂无成员</span>
                    {pos.emptyAction}
                  </div>
                ) : (
                  <ul className="cw-org__members" aria-label={`${pos.name}并列成员`}>
                    {pos.members.map((member) => {
                      const memberKey = `member:${member.id}`
                      const memberSelected = selectedType === 'member' && selectedId === member.id
                      const identity = member.modelLabel
                        ? `${member.channelLabel} · ${member.modelLabel}`
                        : member.channelLabel
                      return (
                        <li key={member.id} className="cw-org__member-item">
                          <button
                            ref={registerRef(memberKey)}
                            type="button"
                            title={member.meta || identity}
                            className={[
                              'cw-org__node',
                              'cw-org__node--member',
                              memberSelected ? 'cw-org__node--selected' : '',
                              !member.enabled ? 'cw-org__node--disabled' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            aria-pressed={memberSelected}
                            onClick={() => onSelectMember?.(member.id)}
                            onKeyDown={(e) => handleNodeKeyDown(e, memberKey)}
                          >
                            <span className="cw-org__icon cw-org__icon--member" aria-hidden="true">
                              <UserIcon size={15} />
                            </span>
                            <span className="cw-org__node-body">
                              <span className="cw-org__node-head">
                                <span className="cw-org__node-title cw-truncate">{member.name}</span>
                                <span
                                  className={[
                                    'cw-org__status',
                                    member.enabled ? 'cw-org__status--on' : 'cw-org__status--off',
                                  ].join(' ')}
                                >
                                  {member.enabled ? '可用' : '停用'}
                                </span>
                                {member.badge}
                              </span>
                              <span className="cw-org__node-sub cw-truncate">{identity}</span>
                            </span>
                            {memberSelected ? <span className="cw-org__selected-pill">✓</span> : null}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
