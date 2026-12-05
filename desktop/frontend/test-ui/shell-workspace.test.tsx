import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { UiProvider } from '../src/ui'
import { ShellApp } from '../src/shell/ShellApp'
import { createDemoBridge } from '../src/shell/dev/demoBridge'

afterEach(() => {
  cleanup()
  delete window.go
})

function openShell(call?: (raw: string) => Promise<string>) {
  if (call) window.go = { main: { Desktop: { CallMVP: call } } }
  render(<UiProvider><ShellApp /></UiProvider>)
}

it('空项目列表结束加载，保留本机来源并提供旧工作台入口', async () => {
  const { bridge, state } = createDemoBridge()
  state.projects.length = 0
  openShell(raw => bridge.CallMVP!(raw))
  expect(screen.getByRole('button', { name: /加载中/ })).toBeVisible()
  expect(await screen.findByRole('link', { name: '去旧工作台创建项目' })).toHaveAttribute('href', '?legacy=1')
  expect(screen.getByRole('button', { name: /本机还没有项目/ })).toBeVisible()
  expect(screen.getByText('新建项目还在迁入中')).toBeVisible()
  expect(screen.getByText('无待办')).toBeVisible()
  expect(screen.getByText(/数据来源: 本机/)).toBeVisible()
  expect(screen.queryByText('加载中')).toBeNull()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()
})

it('宿主读取失败显示原始错误', async () => {
  openShell(async () => { throw new Error('读取工作区时权限不足') })
  expect(await screen.findByRole('alert')).toHaveTextContent('读取工作区时权限不足')
  expect(screen.getByRole('button', { name: /读取失败/ })).toBeVisible()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()
  expect(screen.queryByText('无待办')).toBeNull()
})

it('无宿主保留原提示', () => {
  openShell()
  expect(screen.getByTitle('未连接桌面宿主')).toBeVisible()
  expect(screen.getByText('在 Crew 桌面窗口中运行才能读取本机项目。')).toBeVisible()
  expect(screen.queryByRole('link', { name: /创建项目/ })).toBeNull()
})

it('正常读取后顶栏和首页显示项目数据', async () => {
  const { bridge } = createDemoBridge()
  openShell(raw => bridge.CallMVP!(raw))
  expect(await screen.findByRole('button', { name: /演示项目/ })).toBeVisible()
  expect(document.querySelector('.cw-shell__home-dashboard')).toHaveTextContent('等你处理')
})
