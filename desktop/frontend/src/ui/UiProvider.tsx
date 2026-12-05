/** UiProvider — Tooltip Provider 统一导出（§6.12） */
import { type ReactNode } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'

export interface UiProviderProps {
  children: ReactNode
}

export function UiProvider({ children }: UiProviderProps) {
  return <Tooltip.Provider delayDuration={600}>{children}</Tooltip.Provider>
}
