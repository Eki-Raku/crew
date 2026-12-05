import { useEffect, useState } from 'react'
import type { ComponentType } from 'react'
import { Banner, Button, Card, EmptyState, ErrorBoundary, SkeletonText, ToastProvider } from '../components'
import { AppShell, ShellSlotProvider } from './AppShell'
import type { ShellConfig } from './AppShell'
import { bridgeMode } from './bridge'
import { resolveWorkbench } from './loadWorkbench'
import type { WorkbenchModuleMap } from './loadWorkbench'
import { ShellApp } from '@/shell/ShellApp'
import { UiProvider } from '@/ui'

type State =
  | { status: 'loading' }
  | { status: 'empty' }
  | { status: 'ready'; Component: ComponentType; shell?: ShellConfig }
  | { status: 'error'; message: string }

export function Root({ modules }: { modules: WorkbenchModuleMap }) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [mode, setMode] = useState(() => bridgeMode())

  // 检查是否 legacy 模式
  const isLegacy = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('legacy') === '1'

  useEffect(() => {
    setMode(bridgeMode())
  }, [])

  useEffect(() => {
    if (!isLegacy) {
      // 新外壳不需要加载 Workbench
      setState({ status: 'empty' })
      return
    }

    // legacy 模式：加载旧 Workbench
    let alive = true
    resolveWorkbench(modules)
      .then((loaded) => {
        if (!alive) return
        if (!loaded) {
          setState({ status: 'empty' })
          return
        }
        setState({ status: 'ready', Component: loaded.Component, shell: loaded.shell })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setState({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      alive = false
    }
  }, [modules, isLegacy])

  // 默认：新外壳
  if (!isLegacy) {
    // 设置主题
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = 'light'
    }
    return (
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
  }

  // legacy=1：旧外壳
  const shell: ShellConfig = state.status === 'ready' && state.shell ? state.shell : { title: 'Crew 工作台' }

  return (
    <ToastProvider>
      <ShellSlotProvider>
        <AppShell
          mode={mode}
          config={{
            ...shell,
            banner:
              mode === 'desktop' ? shell.banner : (
                <Banner
                  tone="warning"
                  title="未连接桌面宿主"
                  description="当前不在 Wails 桌面环境内，无法读取或写入本机状态。真实状态只来自本机执行回执。"
                />
              ),
          }}
        >
          <ErrorBoundary>
            {state.status === 'loading' ? (
              <div className="cw-page">
                <Card title="正在加载工作台">
                  <SkeletonText lines={4} />
                </Card>
              </div>
            ) : null}
            {state.status === 'empty' ? (
              <div className="cw-page">
                <EmptyState
                  icon="⌗"
                  title="业务页尚未接入"
                  description="入口约定加载 src/features/Workbench 的默认导出。业务开发接入后，此处会自动渲染真实工作台；组件与样式可先在预览入口查看。"
                  action={
                    <div className="cw-row">
                      <code>npm run dev:preview</code>
                      <span className="cw-muted">或打开 /preview.html</span>
                    </div>
                  }
                />
              </div>
            ) : null}
            {state.status === 'error' ? (
              <div className="cw-page">
                <Card title="业务页加载失败">
                  <Banner tone="danger" title="接线错误" description={state.message} />
                  <div className="cw-row" style={{ marginTop: 'var(--cw-space-3)' }}>
                    <Button onClick={() => window.location.reload()}>重新加载</Button>
                  </div>
                </Card>
              </div>
            ) : null}
            {state.status === 'ready' ? <state.Component /> : null}
          </ErrorBoundary>
        </AppShell>
      </ShellSlotProvider>
    </ToastProvider>
  )
}
