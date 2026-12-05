import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { FrameChrome, SnapProject } from './chrome'
import { FrameShell } from './FrameShell'
import snapshot from './snapshot.json'
import './frame.css'

// 框架评审入口：只渲染空壳与页眉 / 页脚，不加载业务页，不访问桌面桥接。
// 页眉 / 页脚读数来自白鹭审计验收隔离数据的脱敏只读快照；?data=none 查看无项目时的样子。
const withData = new URLSearchParams(window.location.search).get('data') !== 'none'

const chrome: FrameChrome | undefined = withData
  ? {
      projects: snapshot.projects as SnapProject[],
      sync: { kind: 'snapshot', at: snapshot.sampledAt, source: snapshot.label },
    }
  : undefined

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <FrameShell chrome={chrome} />
  </StrictMode>,
)
