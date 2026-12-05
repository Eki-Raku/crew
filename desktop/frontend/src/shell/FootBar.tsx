/** 新外壳 — 脚栏组件 */
import { Readout } from '@/ui'
import type { FooterReading } from '@/frame/chrome'

interface FootBarProps {
  readings: FooterReading[]
}

export function FootBar({ readings }: FootBarProps) {
  return (
    <div className="cw-shell__foot">
      {readings.map((r) => {
        const details = r.details && r.details.length > 0 && (
          <div style={{ padding: '8px', fontSize: '11px' }}>
            <div style={{ fontWeight: 600, marginBottom: '4px' }}>{r.title}</div>
            {r.details.map((d, i) => (
              <div key={i} style={{ marginBottom: '2px' }}>
                <span style={{ color: 'var(--cw-text-2)' }}>{d.label}:</span> {d.value}
              </div>
            ))}
          </div>
        )
        return (
          <Readout
            key={r.id}
            text={r.short}
            tone={r.tone}
            details={details}
          />
        )
      })}
    </div>
  )
}
