import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Root } from './app/Root'
import './styles/index.css'

/**
 * 入口：加载 ./features/Workbench 的默认导出（业务开发独占 src/features/）。
 * 模块不存在时入口仍可运行，显示接线说明，不使用任何样例业务数据。
 */
const modules = import.meta.glob(
  [
    './features/Workbench/index.tsx',
    './features/Workbench/index.ts',
    './features/Workbench.tsx',
    './features/Workbench.ts',
  ],
  { eager: false },
)

const container = document.getElementById('root')
if (!container) throw new Error('缺少 #root 容器')

createRoot(container).render(
  <StrictMode>
    <Root modules={modules} />
  </StrictMode>,
)
