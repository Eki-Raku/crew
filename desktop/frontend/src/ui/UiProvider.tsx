/** UiProvider — Tooltip & Toast Provider 统一导出（§6.12 / §18.8） */
import { type ReactNode } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import { ToastProvider } from './Toast'

export interface UiProviderProps {
  children: ReactNode
}

export function UiProvider({ children }: UiProviderProps) {
  return (
    <Tooltip.Provider delayDuration={600}>
      <ToastProvider>{children}</ToastProvider>
    </Tooltip.Provider>
  )
}
