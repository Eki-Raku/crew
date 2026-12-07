/** 主控对话视图与右栏全局上下文（UX-WHITEPAPER §7.1：纯对话形态，不再与首页数据重叠） */
import { Button, FactTable, formatCompactCount } from '@/ui'
import type { FactTableRow } from '@/ui'
import { FolderOpen, IconPin, IconPlus, MessageSquare } from '@/ui/icons'
import type { MasterOverview, Project, Team } from '@/features/types'
import './Conversations.css'

export interface MasterConversationViewProps {
  projects?: Project[]
  teams?: Team[]
  overview?: MasterOverview | null
  pendingCount?: number
  onEnterProject?: (projectId: string) => void
  onGoProjects: () => void
  onGoHome: () => void
  onCreateProject?: () => void
  canWrite?: boolean
}

export function MasterConversationView({
  projects = [],
  teams = [],
  overview,
  pendingCount: agendaPendingCount = 0,
  onEnterProject,
  onGoProjects,
  onGoHome,
  onCreateProject,
  canWrite = true,
}: MasterConversationViewProps) {
  const activeTeams = teams.filter((t) => !t.archived)
  const totalTasks = overview
    ? overview.projects.reduce((sum, p) => sum + p.tasks.total, 0)
    : 0
  const overviewPending = overview
    ? overview.projects.reduce((sum, p) => sum + p.tasks.waiting_review, 0)
    : 0
  const pendingCount = Math.max(agendaPendingCount, overviewPending)
  return (
    <div className="cw-conv-view" aria-label="主控对话">
      <header className="cw-conv-header">
        <div className="cw-conv-header__left">
          <div className="cw-conv-header__icon" aria-hidden="true">
            <MessageSquare size={16} />
          </div>
          <div className="cw-conv-header__meta">
            <div className="cw-conv-header__title-row">
              <h1 className="cw-conv-header__title">主控对话</h1>
              <span className="cw-conv-header__pin-badge">
                <IconPin size={12} />
                永久置顶
              </span>
            </div>
            <div className="cw-conv-header__sub">
              全局统筹 · 跨项目目标拆解、团队调配与任务总控
            </div>
          </div>
        </div>
        <div className="cw-conv-header__actions">
          <Button variant="secondary" size="sm" onClick={onGoProjects}>
            <FolderOpen size={14} />
            项目空间
          </Button>
          {onCreateProject && (
            <Button variant="primary" size="sm" disabled={!canWrite} onClick={onCreateProject}>
              <IconPlus size={14} />
              新建项目
            </Button>
          )}
        </div>
      </header>

      {/* 紧凑全局态势摘要条（原右栏摘要内联至中栏顶部，不占用右侧固定宽度） */}
      <div className="cw-conv-context-strip" aria-label="全局态势摘要">
        <div className="cw-conv-context-metrics">
          <span>管理项目 <strong>{formatCompactCount(projects.length)}</strong></span>
          <span>活跃团队 <strong>{formatCompactCount(activeTeams.length)}</strong></span>
          <span>在途任务 <strong>{formatCompactCount(totalTasks)}</strong></span>
          <span>待处理 <strong>{formatCompactCount(pendingCount)}</strong></span>
        </div>
        {projects.length > 0 && onEnterProject && (
          <div className="cw-conv-context-projects">
            {projects.slice(0, 4).map((p) => (
              <button
                key={p.id}
                type="button"
                className="cw-conv-header__project-pill"
                onClick={() => onEnterProject(p.id)}
              >
                <FolderOpen size={14} />
                {p.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="cw-conv-stream">
        <div className="cw-conv-stream__inner">
          <section className="cw-conv-master-empty" aria-label="主控对话说明">
            <h2 className="cw-conv-master-empty__title">全局主控通道已就绪</h2>
            <p className="cw-conv-master-empty__desc">
              主控对话位于左栏「对话」区首位并永久置顶，与各项目管理岗对话平级。你可以在这里下达跨项目目标或调配岗位资源；具体项目的任务执行与细节讨论，请在左侧对应管理对话或「项目空间」中查看。
            </p>
            <div className="cw-conv-master-empty__chips">
              <Button variant="secondary" size="sm" onClick={onGoProjects}>
                进入项目空间
              </Button>
              <Button variant="ghost" size="sm" onClick={onGoHome}>
                返回首页待办
              </Button>
            </div>
          </section>
        </div>
      </div>

      <footer className="cw-conv-composer">
        <div className="cw-conv-composer__inner">
          <textarea
            className="cw-conv-composer__input"
            disabled
            aria-label="主控对话输入框"
            placeholder="主控对话实时会话流正在接入；当前可在项目空间新建任务，或点击左栏管理对话继续沟通…"
          />
          <div className="cw-conv-composer__bar">
            <span className="cw-conv-composer__hint">
              按 ⌘⌥I 可随时临时展开右侧协作栏查看完整上下文
            </span>
            <div className="cw-conv-composer__actions">
              <Button variant="primary" size="sm" disabled>
                发送指令
              </Button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}

export function MasterContextInspector({
  projects,
  teams,
  overview,
  pendingCount: agendaPendingCount,
  onEnterProject,
  onCreateProject,
  canWrite,
}: {
  projects: Project[]
  teams: Team[]
  overview?: MasterOverview | null
  pendingCount?: number
  onEnterProject: (projectId: string) => void
  onCreateProject?: () => void
  canWrite: boolean
}) {
  const activeTeams = teams.filter((t) => !t.archived)
  const totalTasks = overview
    ? overview.projects.reduce((sum, p) => sum + p.tasks.total, 0)
    : 0
  const overviewPending = overview
    ? overview.projects.reduce((sum, p) => sum + p.tasks.waiting_review, 0)
    : 0
  const pendingCount = Math.max(agendaPendingCount ?? 0, overviewPending)

  const facts: FactTableRow[] = [
    { label: '管理项目', value: `${formatCompactCount(projects.length)} 个` },
    { label: '活跃团队', value: `${formatCompactCount(activeTeams.length)} 个` },
    { label: '在途任务', value: formatCompactCount(totalTasks) },
    { label: '待处理项', value: formatCompactCount(pendingCount) },
  ]

  return (
    <div className="cw-mod-inspector" aria-label="主控全局上下文">
      {/* 模块 1：身份与主操作 */}
      <section className="cw-mod-card cw-mod-card--hero">
        <div className="cw-mod-card__kicker">
          <span>全局主控</span>
          <span>已就绪</span>
        </div>
        <h3 className="cw-mod-card__title">主控对话</h3>
        <div className="cw-mod-card__sub">统筹跨项目排期与多团队协作</div>
        {onCreateProject && (
          <div className="cw-mod-card__cta">
            <Button
              variant="primary"
              size="sm"
              disabled={!canWrite}
              onClick={onCreateProject}
            >
              <IconPlus size={14} />
              新建项目
            </Button>
          </div>
        )}
      </section>

      {/* 模块 2：全局核心事实 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__section-title">全局态势</div>
        <FactTable facts={facts} />
      </section>

      {/* 模块 3：在途项目直达 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__kicker">
          <span>在途项目</span>
          <span>{formatCompactCount(projects.length)} 个</span>
        </div>
        {projects.length === 0 ? (
          <div className="cw-mod-card__sub">暂无项目</div>
        ) : (
          <div className="cw-mod-subtask-list">
            {projects.slice(0, 6).map((p) => (
              <button
                key={p.id}
                type="button"
                className="cw-mod-subtask-btn"
                onClick={() => onEnterProject(p.id)}
              >
                <span className="cw-mod-subtask-btn__title">{p.name}</span>
                <span className="cw-mod-card__sub">进入</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 模块 4：活跃团队 */}
      <section className="cw-mod-card">
        <div className="cw-mod-card__kicker">
          <span>活跃团队</span>
          <span>{formatCompactCount(activeTeams.length)} 个</span>
        </div>
        {activeTeams.length === 0 ? (
          <div className="cw-mod-card__sub">暂无活跃团队</div>
        ) : (
          <div className="cw-mod-subtask-list">
            {activeTeams.slice(0, 5).map((t) => (
              <div key={t.id} className="cw-mod-turn-item">
                <div style={{ fontWeight: 600, fontSize: '12px' }}>{t.name}</div>
                <div className="cw-mod-turn-item__meta">
                  {formatCompactCount(t.members.length)} 名成员 · {formatCompactCount(t.roles.length)} 个岗位
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
