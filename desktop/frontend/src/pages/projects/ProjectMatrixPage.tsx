/** 项目空间 L1：大图标卡片项目矩阵（UX-WHITEPAPER §7.2） */
import { Button, ChannelIcon, EmptyState, formatCompactCount } from '@/ui'
import { FolderOpen, IconEdit, IconPlus, IconTrash } from '@/ui/icons'
import type { Channel, Employee, MasterOverview, Project, Team } from '@/features/types'
import './ProjectSpace.css'

const PROJECT_TINTS = [
  { bg: 'rgb(74 68 196 / 10%)', fg: '#4a44c4' },
  { bg: 'rgb(15 111 138 / 10%)', fg: '#0f6f8a' },
  { bg: 'rgb(39 107 69 / 10%)', fg: '#276b45' },
  { bg: 'rgb(138 90 0 / 10%)', fg: '#8a5a00' },
  { bg: 'rgb(124 58 237 / 10%)', fg: '#6d28d9' },
  { bg: 'rgb(180 83 9 / 10%)', fg: '#b45309' },
]

export function projectTint(projectId: string) {
  let hash = 0
  for (let i = 0; i < projectId.length; i++) {
    hash = (hash * 31 + projectId.charCodeAt(i)) >>> 0
  }
  return PROJECT_TINTS[hash % PROJECT_TINTS.length]
}

export interface ProjectMatrixPageProps {
  projects: Project[]
  teams: Team[]
  employees: Employee[]
  channels?: Channel[]
  overview?: MasterOverview | null
  hasBridge: boolean
  canWrite: boolean
  onEnterProject: (projectId: string) => void
  onCreateProject?: () => void
  onEditProject?: (project: Project) => void
  onDeleteProject?: (project: Project) => void
}

function resolveMemberVendor(member: Employee, channelsById: Map<string, Channel>): {
  provider?: string
  id?: string
  label: string
} {
  const model = (member.model ?? '').trim().toLowerCase()
  if (model.startsWith('claude') || model.includes('anthropic')) {
    return { provider: 'claude', id: member.channel_id, label: 'Claude' }
  }
  if (model.startsWith('gemini') || model.includes('google')) {
    return { provider: 'gemini', id: member.channel_id, label: 'Gemini' }
  }
  if (model.startsWith('grok') || model.includes('xai')) {
    return { provider: 'grok', id: member.channel_id, label: 'Grok' }
  }
  if (
    model.startsWith('gpt') ||
    model.startsWith('o1') ||
    model.startsWith('o3') ||
    model.startsWith('o4') ||
    model.includes('codex') ||
    model.includes('openai')
  ) {
    return { provider: 'codex', id: member.channel_id, label: 'OpenAI' }
  }
  const ch = channelsById.get(member.channel_id)
  return {
    provider: ch?.provider,
    id: member.channel_id,
    label: ch?.name ?? member.channel_id ?? 'AI',
  }
}

function resolveProjectTeamInfo(
  projectId: string,
  teams: Team[],
  employees: Employee[],
  overview?: MasterOverview | null,
) {
  const empById = new Map(employees.map((e) => [e.id, e]))
  const matchedTeams = (overview?.teams ?? [])
    .filter((t) => t.projects.some((p) => p.id === projectId))
    .map((t) => teams.find((item) => item.id === t.id))
    .filter((t): t is Team => Boolean(t))

  // 兜底：若 overview 暂无团队映射，但仅有 1 个有成员的活跃团队且有项目任务时参考匹配
  const effectiveTeams = matchedTeams
  const memberIds: string[] = []
  const seen = new Set<string>()
  for (const t of effectiveTeams) {
    for (const m of t.members) {
      if (!seen.has(m.employee_id)) {
        seen.add(m.employee_id)
        memberIds.push(m.employee_id)
      }
    }
  }
  const members = memberIds
    .map((id) => empById.get(id))
    .filter((e): e is Employee => Boolean(e))

  const teamLabel =
    effectiveTeams.length === 0
      ? null
      : effectiveTeams.length === 1
        ? effectiveTeams[0].name
        : `${effectiveTeams[0].name} 等 ${formatCompactCount(effectiveTeams.length)} 个团队`

  return { members, teamLabel }
}

export function ProjectMatrixPage({
  projects,
  teams,
  employees,
  channels = [],
  overview,
  hasBridge,
  canWrite,
  onEnterProject,
  onCreateProject,
  onEditProject,
  onDeleteProject,
}: ProjectMatrixPageProps) {
  const channelsById = new Map(channels.map((c) => [c.id, c]))
  if (!hasBridge) {
    return (
      <div className="cw-shell__page-content">
        <EmptyState message="未连接桌面宿主" />
      </div>
    )
  }

  return (
    <div className="cw-shell__page-content">
      <div className="cw-proj-matrix-wrap">
        <div className="cw-proj-matrix-header">
          <div className="cw-proj-matrix-heading">
            <h1 className="cw-shell__page-title">项目空间</h1>
            <span className="cw-proj-matrix-count">{formatCompactCount(projects.length)} 个项目</span>
          </div>
          {onCreateProject && (
            <Button
              variant="primary"
              size="sm"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={onCreateProject}
            >
              <IconPlus size={14} />
              新建项目
            </Button>
          )}
        </div>

        {projects.length === 0 ? (
          <EmptyState
            title="本机还没有项目"
            message="创建项目并绑定工作目录后，即可在这里以卡片矩阵管理各项目并进入协作。"
            action={
              onCreateProject ? (
                <Button variant="primary" disabled={!canWrite} onClick={onCreateProject}>
                  新建项目
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="cw-proj-matrix-grid" role="list" aria-label="项目列表">
            {projects.map((proj) => {
              const tint = projectTint(proj.id)
              const { members, teamLabel } = resolveProjectTeamInfo(proj.id, teams, employees, overview)
              const visibleMembers = members.slice(0, 4)
              const overflowCount = Math.max(0, members.length - visibleMembers.length)

              return (
                <div
                  key={proj.id}
                  role="listitem"
                  tabIndex={0}
                  className="cw-proj-card"
                  aria-label={`进入项目 ${proj.name}`}
                  onClick={() => onEnterProject(proj.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onEnterProject(proj.id)
                    }
                  }}
                >
                  <div className="cw-proj-card__top">
                    <div
                      className="cw-proj-card__icon"
                      style={{ background: tint.bg, color: tint.fg }}
                      aria-hidden="true"
                    >
                      <FolderOpen size={16} />
                    </div>
                    <div
                      className="cw-proj-card__actions"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      {onEditProject && (
                        <button
                          type="button"
                          className="cw-proj-card__icon-btn"
                          aria-label={`编辑项目 ${proj.name}`}
                          title={canWrite ? '编辑项目' : '只读预览模式，无法修改'}
                          disabled={!canWrite}
                          onClick={() => onEditProject(proj)}
                        >
                          <IconEdit size={14} />
                        </button>
                      )}
                      {onDeleteProject && (
                        <button
                          type="button"
                          className="cw-proj-card__icon-btn cw-proj-card__icon-btn--danger"
                          aria-label={`删除项目 ${proj.name}`}
                          title={canWrite ? '删除项目' : '只读预览模式，无法修改'}
                          disabled={!canWrite}
                          onClick={() => onDeleteProject(proj)}
                        >
                          <IconTrash size={14} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="cw-proj-card__body">
                    <h2 className="cw-proj-card__name" title={proj.name}>
                      {proj.name}
                    </h2>
                    <div className="cw-proj-card__team">
                      {teamLabel ? (
                        <>
                          {visibleMembers.length > 0 && (
                            <div className="cw-proj-card__avatars" aria-label="团队成员 AI 厂商图标">
                              {visibleMembers.map((member) => {
                                const vendor = resolveMemberVendor(member, channelsById)
                                return (
                                  <span
                                    key={member.id}
                                    className="cw-proj-card__avatar-item cw-proj-card__vendor-badge"
                                    title={vendor.label}
                                  >
                                    <ChannelIcon
                                      id={vendor.id}
                                      provider={vendor.provider}
                                      size={14}
                                    />
                                  </span>
                                )
                              })}
                              {overflowCount > 0 && (
                                <span className="cw-proj-card__avatar-more">+{overflowCount}</span>
                              )}
                            </div>
                          )}
                          <span className="cw-proj-card__team-name" title={teamLabel}>
                            {teamLabel}
                          </span>
                        </>
                      ) : (
                        <span className="cw-proj-card__team-empty">暂未关联团队</span>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
