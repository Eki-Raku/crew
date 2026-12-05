import type { ComponentType } from 'react'
import type { ShellConfig } from './AppShell'

export type WorkbenchModuleMap = Record<string, () => Promise<unknown>>

export interface LoadedWorkbench {
  Component: ComponentType
  shell?: ShellConfig
  /** 实际命中的模块路径，便于排错 */
  source: string
}

const PREFERRED = ['/features/Workbench/index.tsx', '/features/Workbench/index.ts', '/features/Workbench.tsx', '/features/Workbench.ts']

function pickKey(modules: WorkbenchModuleMap): string | undefined {
  for (const suffix of PREFERRED) {
    const hit = Object.keys(modules).find((key) => key.endsWith(suffix))
    if (hit) return hit
  }
  return undefined
}

/**
 * 解析业务页：约定入口加载 ./features/Workbench 的默认导出。
 * 模块不存在时返回 null（入口继续运行并显示接线说明），存在但无默认导出时抛错。
 */
export async function resolveWorkbench(modules: WorkbenchModuleMap): Promise<LoadedWorkbench | null> {
  const key = pickKey(modules)
  if (!key) return null
  const loaded = (await modules[key]()) as { default?: unknown; shell?: ShellConfig }
  if (typeof loaded.default !== 'function') {
    throw new Error(`${key} 必须提供默认导出的 React 组件`)
  }
  return { Component: loaded.default as ComponentType, shell: loaded.shell, source: key }
}
