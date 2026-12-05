import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/index.css'
import './specimen.css'
import { SpecimenPage } from './SpecimenPage'

const root = document.getElementById('root')
if (!root) throw new Error('root not found')

createRoot(root).render(
  <StrictMode>
    <SpecimenPage />
  </StrictMode>,
)
