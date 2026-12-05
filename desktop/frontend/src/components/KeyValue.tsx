import type { ReactNode } from 'react'

export interface KeyValueItem {
  key: string
  label: ReactNode
  value: ReactNode
  mono?: boolean
}

export interface KeyValueProps {
  items: KeyValueItem[]
  className?: string
}

export function KeyValue({ items, className }: KeyValueProps) {
  return (
    <dl className={['cw-kv', className ?? ''].filter(Boolean).join(' ')}>
      {items.map((item) => (
        <div key={item.key} style={{ display: 'contents' }}>
          <dt className="cw-kv__term">{item.label}</dt>
          <dd className={['cw-kv__value', item.mono ? 'cw-kv__value--mono' : ''].filter(Boolean).join(' ')}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}
