import { useId, useState } from 'react'
import { Banner, Button, Card, EmptyState, Field, Section, TextInput } from '@/components'
import { MVPBridgeError } from './bridge'
import { validateProjectForm } from './state'
import type { MVPOperationClient } from './bridge'
import type { Project } from './types'

export interface ProjectCreateCardProps {
  client: MVPOperationClient
  projects: Project[]
  selectedProjectId: string
  onSelectProject: (projectId: string) => void
  onCreated: (projectId: string) => Promise<void> | void
  onError: (message: string) => void
  compact?: boolean
}

export function ProjectGate({
  client,
  projects,
  selectedProjectId,
  onSelectProject,
  onCreated,
  onError,
  compact = false,
}: ProjectCreateCardProps) {
  const nameId = useId()
  const dirId = useId()
  const [name, setName] = useState('')
  const [directory, setDirectory] = useState('')
  const [picking, setPicking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [pickNotice, setPickNotice] = useState('')
  const [pendingRequest, setPendingRequest] = useState<{
    requestId: string
    name: string
    directory: string
  } | null>(null)

  const handlePickDirectory = async () => {
    if (picking || submitting) return
    setPicking(true)
    setFormError('')
    setPickNotice('')
    try {
      const picked = await client.pickProjectDirectory()
      if (picked === null) {
        setPickNotice('已取消选择目录，原有草稿已保留。')
        return
      }
      setDirectory(picked)
      if (!name.trim()) {
        const parts = picked.split(/[\\/]/).filter(Boolean)
        const last = parts.at(-1)
        if (last) setName(last)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setFormError(msg)
      onError(msg)
    } finally {
      setPicking(false)
    }
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submitting) return
    const validation = validateProjectForm(name, directory)
    if (validation) {
      setFormError(validation)
      return
    }
    const trimmedName = name.trim()
    const trimmedDir = directory.trim()
    const requestId =
      pendingRequest &&
      pendingRequest.name === trimmedName &&
      pendingRequest.directory === trimmedDir
        ? pendingRequest.requestId
        : undefined

    setSubmitting(true)
    setFormError('')
    setPickNotice('')
    try {
      const res = await client.createProject(trimmedName, trimmedDir, requestId)
      setPendingRequest(null)
      setName('')
      setDirectory('')
      await onCreated(res.project_id)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (err instanceof MVPBridgeError && err.transport && requestId) {
        setPendingRequest({ requestId, name: trimmedName, directory: trimmedDir })
      }
      setFormError(msg)
      onError(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const createForm = (
    <Card
      title="创建项目工作区"
      subtitle="选择本地中文或英文绝对目录；取消目录弹窗不会丢失当前填写。"
    >
      <form className="cw-stack" onSubmit={handleSubmit} noValidate>
        {formError ? <Banner tone="danger" title="创建项目失败" description={formError} /> : null}
        {pickNotice ? <Banner tone="info" description={pickNotice} /> : null}

        <Field label="项目名称" htmlFor={nameId} required>
          <TextInput
            id={nameId}
            name="project_name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setFormError('')
            }}
            placeholder="例如：我的开发项目"
            required
          />
        </Field>

        <Field
          label="本地项目目录"
          htmlFor={dirId}
          required
          hint="须为可访问的本机绝对路径，支持中文及空格目录。"
          actions={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={picking}
              onClick={handlePickDirectory}
            >
              选择项目目录
            </Button>
          }
        >
          <TextInput
            id={dirId}
            name="project_directory"
            value={directory}
            onChange={(e) => {
              setDirectory(e.target.value)
              setFormError('')
            }}
            placeholder="/Users/.../我的审计项目"
            className="cw-mono"
            required
          />
        </Field>

        <div className="cw-row cw-row--end">
          <Button type="submit" variant="primary" loading={submitting}>
            创建并进入项目
          </Button>
        </div>
      </form>
    </Card>
  )

  if (compact) {
    return (
      <Section title="项目切换与新建">
        {projects.length > 0 ? (
          <div className="cw-row" role="group" aria-label="已保存项目列表">
            {projects.map((proj) => (
              <Button
                key={proj.id}
                variant={proj.id === selectedProjectId ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => onSelectProject(proj.id)}
              >
                {proj.name}
              </Button>
            ))}
          </div>
        ) : null}
        {createForm}
      </Section>
    )
  }

  return (
    <div className="cw-stack cw-stack--loose">
      <EmptyState
        title="当前工作区暂无项目"
        description="先选择一个本地项目目录创建工作区，再配置团队岗位、任务书与项目交付。"
      />
      {createForm}
    </div>
  )
}
