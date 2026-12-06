/** 员工移至其他岗位抽屉（§18.5.3） */
import { useEffect, useRef, useState } from 'react'
import { formatBridgeErrorMessage, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Employee, Position } from '@/features/types'
import { dimensionLabel, sortPositionsByDimension } from '../labels'
import { Button, FormField, FormSection, Select, SidePanel, useToast } from '@/ui'
import { IconAlertCircle } from '@/ui/icons'

export interface MovePositionPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  employee?: Employee
  positions: Position[]
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onAfterWrite: () => Promise<void>
}

export function MovePositionPanel({
  open,
  onOpenChange,
  projectId,
  projectName,
  employee,
  positions,
  client,
  returnFocusRef,
  onAfterWrite,
}: MovePositionPanelProps) {
  const { toast } = useToast()
  const selectRef = useRef<HTMLButtonElement>(null)
  const [targetPositionId, setTargetPositionId] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setTargetPositionId('')
    setError(undefined)
    setFormError(null)
    setSubmitting(false)
    requestStateRef.current = null
  }, [open, employee?.id])

  const targetOptions = sortPositionsByDimension(
    positions.filter((p) => p.id !== employee?.position_id),
  ).map((p) => ({
    value: p.id,
    label: p.name,
    meta: dimensionLabel(p.dimension),
  }))

  const isDirty = targetPositionId !== ''

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!employee || submitting) return
    if (!targetPositionId) {
      setError('请选择目标岗位')
      selectRef.current?.focus()
      return
    }
    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const signature = JSON.stringify({
      projectId,
      employeeId: employee.id,
      targetPositionId,
    })
    const requestId =
      requestStateRef.current?.signature === signature
        ? requestStateRef.current.requestId
        : (requestStateRef.current = { signature, requestId: newRequestId() }).requestId

    setSubmitting(true)
    setError(undefined)
    setFormError(null)
    try {
      await client.saveEmployee(
        {
          project_id: projectId,
          employee_id: employee.id,
          position_id: targetPositionId,
          name: employee.name,
          channel_id: employee.channel_id,
          model: employee.model,
          effort: employee.effort,
          instructions: employee.instructions,
          enabled: employee.enabled,
        },
        requestId,
      )
      const targetName = positions.find((p) => p.id === targetPositionId)?.name ?? targetPositionId
      await onAfterWrite()
      onOpenChange(false)
      toast({ message: `已将「${employee.name}」移至「${targetName}」`, tone: 'done' })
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
      title="移至其他岗位"
      subtitle={employee ? `${employee.name} · ${projectName}` : projectName}
      size="sm"
      dirty={isDirty}
      busy={submitting}
      initialFocusRef={selectRef}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <Button variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="submit"
            form="move-position-form"
            variant="primary"
            loading={submitting}
            disabled={submitting || targetOptions.length === 0}
          >
            确认移岗
          </Button>
        </>
      }
    >
      <form id="move-position-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <FormSection title="选择目标岗位">
          <FormField label="目标岗位" required error={error}>
            <Select
              ref={selectRef}
              aria-label="目标岗位"
              value={targetPositionId}
              options={targetOptions}
              emptyLabel="项目内没有其他可移入的岗位"
              disabled={submitting}
              onChange={(val) => {
                setTargetPositionId(val)
                if (error) setError(undefined)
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
