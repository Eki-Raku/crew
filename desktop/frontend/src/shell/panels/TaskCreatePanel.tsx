/** 项目内新建任务右侧抽屉（§19.3-五：绑定团队 / 绑定单个员工双模式） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Channel, Employee, Position, TaskBindingKind, Team } from '@/features/types'
import {
  Button,
  ChannelIcon,
  channelShortName,
  Combobox,
  FormField,
  FormSection,
  SegmentedControl,
  Select,
  SidePanel,
  Textarea,
  TextInput,
  useToast,
  type ComboboxOption,
} from '@/ui'
import { IconAlertCircle } from '@/ui/icons'
import { employeeGroup, groupLabel } from '../labels'

const MAX_BRIEF_BYTES = 128 * 1024

export interface TaskCreatePanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  teams: Team[]
  employees: Employee[]
  positions: Position[]
  channels: Channel[]
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onGoTeam?: (teamId?: string) => void
  onGoCreateEmployee?: () => void
  onAfterWrite: (createdCaseId?: string) => Promise<void>
}

export function TaskCreatePanel({
  open,
  onOpenChange,
  projectId,
  projectName,
  teams,
  employees,
  positions,
  channels,
  client,
  returnFocusRef,
  onGoTeam,
  onGoCreateEmployee,
  onAfterWrite,
}: TaskCreatePanelProps) {
  const { toast } = useToast()
  const titleRef = useRef<HTMLInputElement>(null)

  const [bindingKind, setBindingKind] = useState<TaskBindingKind>('team')
  const [teamId, setTeamId] = useState('')
  const [managerId, setManagerId] = useState('')
  const [execEmployeeIds, setExecEmployeeIds] = useState<string[]>([])
  const [soloEmployeeId, setSoloEmployeeId] = useState('')
  const [soloQuery, setSoloQuery] = useState('')
  const [title, setTitle] = useState('')
  const [briefName, setBriefName] = useState('')
  const [briefMarkdown, setBriefMarkdown] = useState('')
  const [pickingBrief, setPickingBrief] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [errors, setErrors] = useState<{
    teamId?: string
    managerId?: string
    soloEmployeeId?: string
    title?: string
    brief?: string
  }>({})

  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)

  const activeTeams = useMemo(() => teams.filter((t) => !t.archived), [teams])
  const posMap = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions])
  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees])
  const channelMap = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels])
  const enabledEmployees = useMemo(() => employees.filter((e) => e.enabled), [employees])

  useEffect(() => {
    if (!open) return
    const defaultTeam = activeTeams[0]?.id ?? ''
    setBindingKind('team')
    setTeamId(defaultTeam)
    setManagerId('')
    setExecEmployeeIds([])
    setSoloEmployeeId('')
    setSoloQuery('')
    setTitle('')
    setBriefName('')
    setBriefMarkdown('')
    setPickingBrief(false)
    setSubmitting(false)
    setFormError(null)
    setErrors({})
    requestStateRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId])

  const selectedTeam = useMemo(
    () => activeTeams.find((t) => t.id === teamId),
    [activeTeams, teamId],
  )

  const teamMgmtMembers = useMemo(() => {
    if (!selectedTeam) return []
    return selectedTeam.members
      .map((m) => empMap.get(m.employee_id))
      .filter(
        (e): e is Employee =>
          e !== undefined && e.enabled && employeeGroup(e, posMap) === 'management',
      )
  }, [selectedTeam, empMap, posMap])

  const teamExecMembers = useMemo(() => {
    if (!selectedTeam) return []
    return selectedTeam.members
      .map((m) => empMap.get(m.employee_id))
      .filter(
        (e): e is Employee =>
          e !== undefined && e.enabled && employeeGroup(e, posMap) === 'execution',
      )
  }, [selectedTeam, empMap, posMap])

  useEffect(() => {
    if (!open) return
    if (teamMgmtMembers.length > 0 && !teamMgmtMembers.some((m) => m.id === managerId)) {
      setManagerId(teamMgmtMembers[0].id)
    } else if (teamMgmtMembers.length === 0) {
      setManagerId('')
    }
    setExecEmployeeIds((prev) => {
      const next = prev.filter((id) => teamExecMembers.some((m) => m.id === id))
      return next.length === prev.length ? prev : next
    })
  }, [open, teamId, teamMgmtMembers, teamExecMembers, managerId])

  const teamOptions = useMemo(
    () =>
      activeTeams.map((t) => {
        const members = t.members
          .map((m) => empMap.get(m.employee_id))
          .filter((e): e is Employee => e !== undefined && e.enabled)
        const mgmt = members.filter((e) => employeeGroup(e, posMap) === 'management').length
        const exec = members.filter((e) => employeeGroup(e, posMap) === 'execution').length
        return {
          value: t.id,
          label: `${t.name}（管理 ${mgmt} · 执行 ${exec}）`,
        }
      }),
    [activeTeams, empMap, posMap],
  )

  const managerOptions = useMemo(
    () =>
      teamMgmtMembers.map((m) => {
        const pos = posMap.get(m.position_id)
        return {
          value: m.id,
          label: `${m.name} · ${pos?.name ?? '管理组'}`,
        }
      }),
    [teamMgmtMembers, posMap],
  )

  const soloEmployeeOptions: ComboboxOption[] = useMemo(
    () =>
      enabledEmployees.map((e) => {
        const pos = posMap.get(e.position_id)
        const ch = channelMap.get(e.channel_id)
        return {
          value: e.id,
          label: e.name,
          description: `${pos?.name ?? '未知岗位'} · ${groupLabel(pos?.group)} · ${ch ? channelShortName(ch) : e.channel_id}`,
        }
      }),
    [enabledEmployees, posMap, channelMap],
  )

  const isDirty = Boolean(title.trim() || briefMarkdown.trim())

  const handlePickBrief = async () => {
    if (!client || pickingBrief || submitting) return
    setPickingBrief(true)
    setFormError(null)
    try {
      const picked = await client.pickMVPBrief()
      if (!picked) return
      setBriefName(picked.name)
      setBriefMarkdown(picked.markdown)
      setErrors((prev) => ({ ...prev, brief: undefined }))
      if (!title.trim()) {
        const baseName = picked.name.replace(/\.md$/i, '').trim()
        if (baseName) {
          setTitle(baseName)
          setErrors((prev) => ({ ...prev, title: undefined }))
        }
      }
    } catch (err) {
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setPickingBrief(false)
    }
  }

  const teamModeBlocked = bindingKind === 'team' && Boolean(selectedTeam) && teamMgmtMembers.length === 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || pickingBrief || teamModeBlocked) return

    const nextErrors: typeof errors = {}
    if (bindingKind === 'team') {
      if (!teamId || !selectedTeam) {
        nextErrors.teamId = '请选择要绑定的团队'
      } else if (teamMgmtMembers.length === 0 || !managerId) {
        nextErrors.managerId = '请选择该团队的一位管理组成员作为负责人'
      }
    } else {
      if (!soloEmployeeId || !enabledEmployees.some((emp) => emp.id === soloEmployeeId)) {
        nextErrors.soloEmployeeId = '请选择一位启用中的员工'
      }
    }

    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      nextErrors.title = '请输入任务标题'
    } else if (trimmedTitle.length > 120) {
      nextErrors.title = '任务标题最多 120 个字符'
    }

    const trimmedBrief = briefMarkdown.trim()
    if (!trimmedBrief) {
      nextErrors.brief = '请填写任务说明或选择 .md 任务书'
    } else if (new TextEncoder().encode(briefMarkdown).length > MAX_BRIEF_BYTES) {
      nextErrors.brief = '任务书内容超过 128 KiB 上限'
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      if (nextErrors.title) titleRef.current?.focus()
      return
    }

    if (!client) {
      setFormError('当前未连接桌面宿主，无法创建任务。')
      return
    }

    const briefPayload = {
      name: briefName.trim() || `${trimmedTitle}.md`,
      markdown: briefMarkdown,
    }
    const payload =
      bindingKind === 'team'
        ? {
            project_id: projectId,
            title: trimmedTitle,
            team_id: teamId,
            manager_id: managerId,
            employee_ids: execEmployeeIds,
            brief: briefPayload,
          }
        : {
            project_id: projectId,
            title: trimmedTitle,
            employee_id: soloEmployeeId,
            brief: briefPayload,
          }

    const signature = JSON.stringify(payload)
    const requestId =
      requestStateRef.current?.signature === signature
        ? requestStateRef.current.requestId
        : (requestStateRef.current = { signature, requestId: newRequestId() }).requestId

    setSubmitting(true)
    setFormError(null)
    setErrors({})
    try {
      const res = await client.createCase(payload, requestId)
      await onAfterWrite(res.case_id)
      onOpenChange(false)
      toast({ message: `已创建任务「${trimmedTitle}」`, tone: 'done' })
    } catch (err) {
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="新建任务"
      subtitle={`所属项目：${projectName}`}
      size="md"
      dirty={isDirty}
      busy={submitting || pickingBrief}
      initialFocusRef={titleRef}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <Button variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="submit"
            form="task-create-panel-form"
            variant="primary"
            loading={submitting}
            disabled={submitting || pickingBrief || teamModeBlocked}
          >
            创建并开始对话
          </Button>
        </>
      }
    >
      <form id="task-create-panel-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <FormSection title="指派方式">
          <SegmentedControl
            aria-label="指派方式"
            value={bindingKind}
            disabled={submitting}
            options={[
              { value: 'team', label: '绑定团队' },
              { value: 'employee', label: '绑定单个员工' },
            ]}
            onChange={(val) => {
              if (val === 'team' || val === 'employee') {
                setBindingKind(val)
                setErrors({})
                setFormError(null)
              }
            }}
          />

          {bindingKind === 'team' ? (
            <>
              <FormField label="选择团队" required error={errors.teamId}>
                <Select
                  aria-label="选择团队"
                  value={teamId}
                  options={teamOptions}
                  placeholder="请选择团队"
                  disabled={submitting || activeTeams.length === 0}
                  onChange={(val) => {
                    setTeamId(val)
                    setErrors((prev) => ({ ...prev, teamId: undefined, managerId: undefined }))
                  }}
                />
              </FormField>

              {selectedTeam && teamMgmtMembers.length === 0 && (
                <div className="cw-shell__channel-disabled-hint" role="status">
                  <IconAlertCircle size={14} className="cw-shell__channel-disabled-icon" />
                  <span className="cw-shell__channel-disabled-text">
                    该团队管理组暂无启用成员，无法指定负责人
                  </span>
                  {onGoTeam && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onOpenChange(false)
                        onGoTeam(selectedTeam.id)
                      }}
                    >
                      去团队页添加员工
                    </Button>
                  )}
                </div>
              )}

              <FormField
                label="负责人（管理组）"
                required
                error={errors.managerId}
                hint="你仅与负责人对话，由其统筹并分派给执行组"
              >
                <Select
                  aria-label="负责人（管理组）"
                  value={managerId}
                  options={managerOptions}
                  placeholder={teamMgmtMembers.length === 0 ? '暂无管理组成员' : '请选择负责人'}
                  disabled={submitting || teamMgmtMembers.length === 0}
                  onChange={(val) => {
                    setManagerId(val)
                    setErrors((prev) => ({ ...prev, managerId: undefined }))
                  }}
                />
              </FormField>

              <FormField
                label="执行成员（该团队执行组，可多选）"
                hint="允许创建时先不选，后续在讨论阶段补充执行名单"
              >
                {teamExecMembers.length === 0 ? (
                  <div className="cw-shell__panel-muted-line">该团队执行组暂无启用成员</div>
                ) : (
                  <div className="cw-shell__panel-team-checklist">
                    {teamExecMembers.map((emp) => {
                      const pos = posMap.get(emp.position_id)
                      const ch = channelMap.get(emp.channel_id)
                      return (
                        <label key={emp.id} className="cw-shell__panel-check-row">
                          <input
                            type="checkbox"
                            checked={execEmployeeIds.includes(emp.id)}
                            disabled={submitting}
                            onChange={(e) => {
                              const checked = e.target.checked
                              setExecEmployeeIds((prev) =>
                                checked
                                  ? [...prev, emp.id]
                                  : prev.filter((id) => id !== emp.id),
                              )
                            }}
                          />
                          <span>{emp.name}</span>
                          <span className="cw-shell__tag">{pos?.name ?? '执行组'}</span>
                          {ch && (
                            <span className="cw-shell__panel-member-meta">
                              <ChannelIcon id={ch.id} provider={ch.provider} size={14} />
                              <span>{channelShortName(ch)}</span>
                            </span>
                          )}
                        </label>
                      )
                    })}
                  </div>
                )}
              </FormField>
            </>
          ) : (
            <>
              <FormField
                label="选择员工"
                required
                error={errors.soloEmployeeId}
                hint="单人任务不区分管理组与执行组；你将直接与该员工对话并由其独立执行交付"
              >
                <Combobox
                  aria-label="选择员工"
                  value={soloQuery}
                  selectedValue={soloEmployeeId}
                  options={soloEmployeeOptions}
                  hideValueSlug
                  strictFilter
                  placeholder="搜索或选择任意启用员工（如：陈实）"
                  disabled={submitting || enabledEmployees.length === 0}
                  error={Boolean(errors.soloEmployeeId)}
                  onChange={(text) => {
                    setSoloQuery(text)
                    const match = enabledEmployees.find((e) => e.name === text)
                    setSoloEmployeeId(match ? match.id : '')
                    if (errors.soloEmployeeId) {
                      setErrors((prev) => ({ ...prev, soloEmployeeId: undefined }))
                    }
                  }}
                  onSelectOption={(opt) => {
                    setSoloEmployeeId(opt.value)
                    setSoloQuery(opt.label ?? '')
                    setErrors((prev) => ({ ...prev, soloEmployeeId: undefined }))
                  }}
                />
              </FormField>
              {enabledEmployees.length === 0 && (
                <div className="cw-shell__channel-disabled-hint">
                  <IconAlertCircle size={14} className="cw-shell__channel-disabled-icon" />
                  <span className="cw-shell__channel-disabled-text">
                    还没有可用员工，请先创建员工
                  </span>
                  {onGoCreateEmployee && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onOpenChange(false)
                        onGoCreateEmployee()
                      }}
                    >
                      去新建员工
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </FormSection>

        <FormSection title="任务内容">
          <FormField label="任务标题" required error={errors.title}>
            <TextInput
              ref={titleRef}
              aria-label="任务标题"
              value={title}
              placeholder="例如：重构登录鉴权中间件"
              disabled={submitting}
              onChange={(e) => {
                setTitle(e.target.value)
                if (errors.title) setErrors((prev) => ({ ...prev, title: undefined }))
              }}
            />
          </FormField>

          <FormField
            label="任务书 / 任务说明"
            required
            error={errors.brief}
            labelAction={
              <Button
                variant="ghost"
                size="sm"
                loading={pickingBrief}
                disabled={submitting}
                onClick={() => void handlePickBrief()}
              >
                选择 .md 文件
              </Button>
            }
          >
            <Textarea
              aria-label="任务书 / 任务说明"
              minRows={3}
              maxRows={10}
              value={briefMarkdown}
              placeholder="描述背景、目标、约束与验收标准…"
              disabled={submitting}
              onChange={(e) => {
                setBriefMarkdown(e.target.value)
                if (errors.brief) setErrors((prev) => ({ ...prev, brief: undefined }))
              }}
            />
          </FormField>
        </FormSection>

        {formError && (
          <div className="cw-shell__panel-form-error" role="alert">
            <IconAlertCircle size={14} />
            <span>{formError}</span>
          </div>
        )}
      </form>
    </SidePanel>
  )
}
