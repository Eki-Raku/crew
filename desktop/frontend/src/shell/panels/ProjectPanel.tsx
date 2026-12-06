/** 新建 / 编辑项目右侧抽屉（§18.5.1 / §18.6 / §18.7） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, MVPBridgeError, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Project } from '@/features/types'
import {
  Button,
  Dialog,
  FormField,
  FormSection,
  formatCompactCount,
  PathField,
  SidePanel,
  TextInput,
  useToast,
} from '@/ui'
import { IconAlertCircle } from '@/ui/icons'

export interface ProjectPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  project?: Project
  allProjects: Project[]
  runningTaskCount?: number
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onAfterWrite: (focusProjectId?: string) => Promise<void>
  onReconcileWorkspace?: () => Promise<Project[]>
}

export function ProjectPanel({
  open,
  onOpenChange,
  mode,
  project,
  allProjects,
  runningTaskCount = 0,
  client,
  returnFocusRef,
  onAfterWrite,
  onReconcileWorkspace,
}: ProjectPanelProps) {
  const { toast } = useToast()
  const nameRef = useRef<HTMLInputElement>(null)
  const cancelArchiveRef = useRef<HTMLButtonElement>(null)

  const [name, setName] = useState('')
  const [directory, setDirectory] = useState('')
  const [initialSnapshot, setInitialSnapshot] = useState({ name: '', directory: '' })
  const [errors, setErrors] = useState<{ name?: string; directory?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)

  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)
  const archiveRequestIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) return
    const nextName = mode === 'edit' ? (project?.name ?? '') : ''
    const nextDir = mode === 'edit' ? (project?.directory ?? '') : ''
    setName(nextName)
    setDirectory(nextDir)
    setInitialSnapshot({ name: nextName, directory: nextDir })
    setErrors({})
    setFormError(null)
    setSubmitting(false)
    setArchiveOpen(false)
    setArchiving(false)
    setArchiveError(null)
    requestStateRef.current = null
    archiveRequestIdRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, project?.id])

  const isDirty = name !== initialSnapshot.name || directory !== initialSnapshot.directory
  const editTargetMissing = mode === 'edit' && project != null && !allProjects.some((p) => p.id === project.id)

  const validateName = (rawName: string): string | undefined => {
    const trimmed = rawName.trim()
    if (!trimmed) return '请输入项目名称'
    if (trimmed.length > 80) return '项目名称最多 80 个字符'
    const conflict = allProjects.some(
      (p) => p.name.trim() === trimmed && (mode === 'create' || p.id !== project?.id),
    )
    if (conflict) return '已存在同名项目，请更换名称'
    return undefined
  }

  const validateDirectory = (rawDir: string): string | undefined => {
    const trimmed = rawDir.trim()
    if (!trimmed) return '请选择或输入项目工作目录'
    if (!trimmed.startsWith('/')) return '请填写以 / 开头的绝对目录路径'
    return undefined
  }

  const getRequestId = (signature: string) => {
    if (requestStateRef.current?.signature === signature) {
      return requestStateRef.current.requestId
    }
    const requestId = newRequestId()
    requestStateRef.current = { signature, requestId }
    return requestId
  }

  const primaryDisabled = useMemo(() => {
    if (submitting || editTargetMissing) return true
    if (mode === 'edit' && !isDirty) return true
    return false
  }, [submitting, editTargetMissing, mode, isDirty])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || editTargetMissing) return
    if (mode === 'edit' && !isDirty) return

    const nameErr = validateName(name)
    const dirErr = validateDirectory(directory)
    if (nameErr || dirErr) {
      setErrors({ name: nameErr, directory: dirErr })
      if (nameErr) nameRef.current?.focus()
      return
    }

    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const trimmedName = name.trim()
    const trimmedDir = directory.trim()
    const signature = JSON.stringify({ mode, id: project?.id ?? '', name: trimmedName, directory: trimmedDir })
    const requestId = getRequestId(signature)

    setSubmitting(true)
    setFormError(null)
    setErrors({})

    try {
      if (mode === 'create') {
        const res = await client.createProject(trimmedName, trimmedDir, requestId)
        await onAfterWrite(res.project_id)
        onOpenChange(false)
        toast({ message: `已创建项目「${trimmedName}」`, tone: 'done' })
      } else if (project) {
        await client.updateProject(
          { project_id: project.id, name: trimmedName, directory: trimmedDir },
          requestId,
        )
        await onAfterWrite(project.id)
        onOpenChange(false)
        toast({ message: `已保存项目「${trimmedName}」`, tone: 'done' })
      }
    } catch (err) {
      if (err instanceof MVPBridgeError && err.transport && onReconcileWorkspace) {
        try {
          const projects = await onReconcileWorkspace()
          const matched =
            mode === 'create'
              ? projects.find((p) => p.name === trimmedName && p.directory === trimmedDir)
              : projects.find((p) => p.id === project?.id && p.name === trimmedName && p.directory === trimmedDir)
          if (matched) {
            await onAfterWrite(matched.id)
            onOpenChange(false)
            toast({
              message: mode === 'create' ? `已创建项目「${trimmedName}」` : `已保存项目「${trimmedName}」`,
              tone: 'done',
            })
            return
          }
        } catch {
          // ignore reconcile failure and surface transport warning
        }
        setFormError('通信异常，未能确认保存结果，请核对后重试')
        return
      }

      if (err instanceof MVPBridgeError) {
        if (err.code === 'directory_unavailable') {
          setErrors({ directory: err.message || '该目录不存在或无法访问，请重新选择' })
          return
        }
        if (err.code === 'conflict') {
          if (/目录|路径|directory/i.test(err.message)) {
            setErrors({ directory: err.message })
          } else {
            setErrors({ name: err.message || '已存在同名项目，请更换名称' })
          }
          return
        }
        if (err.code === 'not_found') {
          setFormError('对象已不存在或已被归档，请刷新后重试')
          void onAfterWrite()
          return
        }
      }
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmArchive = async () => {
    if (!client || !project || archiving) return
    if (!archiveRequestIdRef.current) {
      archiveRequestIdRef.current = newRequestId()
    }
    setArchiving(true)
    setArchiveError(null)
    try {
      await client.archiveProject({ project_id: project.id, archived: true }, archiveRequestIdRef.current)
      setArchiveOpen(false)
      onOpenChange(false)
      await onAfterWrite()
      toast({ message: `已归档项目「${project.name}」`, tone: 'done' })
    } catch (err) {
      setArchiveError(formatBridgeErrorMessage(err))
    } finally {
      setArchiving(false)
    }
  }

  const title = mode === 'create' ? '新建项目' : '编辑项目'
  const submitLabel = mode === 'create' ? '创建项目' : '保存'

  return (
    <>
      <SidePanel
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        subtitle="仅登记本机工作目录，不改动磁盘文件"
        size="sm"
        dirty={isDirty}
        busy={submitting || archiving}
        initialFocusRef={nameRef}
        returnFocusRef={returnFocusRef}
        footerStart={
          mode === 'edit' && project ? (
            <Button
              variant="danger"
              disabled={submitting || editTargetMissing}
              onClick={() => {
                setArchiveError(null)
                archiveRequestIdRef.current = null
                setArchiveOpen(true)
              }}
            >
              归档项目
            </Button>
          ) : undefined
        }
        footer={
          <>
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              form="project-panel-form"
              variant="primary"
              loading={submitting}
              disabled={primaryDisabled}
              aria-label={mode === 'edit' && !isDirty ? '尚未修改内容' : undefined}
            >
              {submitLabel}
            </Button>
          </>
        }
      >
        <form id="project-panel-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          {editTargetMissing && (
            <div className="cw-shell__panel-inline-error" role="alert">
              <IconAlertCircle size={14} />
              <span>该对象已不存在或已被归档，无法继续保存</span>
            </div>
          )}

          <FormSection title="基本信息">
            <FormField label="项目名称" required error={errors.name}>
              <TextInput
                ref={nameRef}
                value={name}
                placeholder="例如：Crew 桌面端"
                disabled={submitting}
                onChange={(e) => {
                  setName(e.target.value)
                  if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
                  if (formError) setFormError(null)
                }}
                onBlur={() => {
                  const err = validateName(name)
                  if (err) setErrors((prev) => ({ ...prev, name: err }))
                }}
              />
            </FormField>

            <FormField
              label="工作目录"
              required
              error={errors.directory}
              hint="填写本机可访问的绝对路径，支持中文与空格"
            >
              <PathField
                value={directory}
                placeholder="/Users/name/work/crew"
                disabled={submitting}
                onChange={(val) => {
                  setDirectory(val)
                  if (errors.directory) setErrors((prev) => ({ ...prev, directory: undefined }))
                  if (formError) setFormError(null)
                }}
                onBlur={() => {
                  const err = validateDirectory(directory)
                  if (err) setErrors((prev) => ({ ...prev, directory: err }))
                }}
                onPickDirectory={client ? () => client.pickProjectDirectory() : undefined}
                onPickError={(err) => {
                  const msg =
                    err instanceof Error && err.message
                      ? err.message
                      : '该目录不存在或无法访问，请重新选择'
                  setErrors((prev) => ({ ...prev, directory: msg }))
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

      {project && (
        <Dialog
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
          stacked
          dismissDisabled={archiving}
          initialFocusRef={cancelArchiveRef}
          title={`归档项目「${project.name}」`}
          footer={
            <>
              <Button
                ref={cancelArchiveRef}
                variant="secondary"
                disabled={archiving}
                onClick={() => setArchiveOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={archiving}
                onClick={() => void handleConfirmArchive()}
              >
                归档项目
              </Button>
            </>
          }
        >
          <div className="cw-shell__confirm-body">
            <p className="ui-dialog__body-text">
              归档后该项目将从工作区列表隐藏，不再参与自动轮询。本机目录中的文件不会被删除。
            </p>
            <code className="cw-shell__mono-path">{project.directory}</code>
            {runningTaskCount > 0 && (
              <p className="cw-shell__confirm-warning">
                当前仍有 {formatCompactCount(runningTaskCount)} 个执行中的任务，归档不会强制中止已有进程
              </p>
            )}
            {archiveError && (
              <div className="cw-shell__panel-form-error" role="alert">
                <IconAlertCircle size={14} />
                <span>{archiveError}</span>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
