import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PreviewApp } from './PreviewApp'
import '../styles/index.css'

const container = document.getElementById('root')
if (!container) throw new Error('缺少 #root 容器')

createRoot(container).render(
  <StrictMode>
    <PreviewApp />
  </StrictMode>,
)
