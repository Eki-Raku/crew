const COMPACT_COUNT_UNITS: Array<[number, string]> = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
]

/**
 * 全应用唯一的数量紧凑格式化函数（DESIGN.md「数字格式」）：
 * - < 1000 原样（整数不带小数、不带千分位）
 * - >= 1000 依次使用 K / M / B（B 为最大单位，不再进位）
 * - 最多 3 位有效数字，去掉多余的 0 和小数点，进位正确（不出现 1000K / 1000M）
 * - 负数带负号；0 返回 "0"；null / undefined / NaN / ±Infinity 返回 "—"
 */
export function formatCompactCount(value: number | null | undefined, _locale?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  if (value === 0) {
    return '0'
  }
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)

  for (let i = 0; i < COMPACT_COUNT_UNITS.length; i++) {
    const [size, suffix] = COMPACT_COUNT_UNITS[i]
    if (abs >= size) {
      const scaled = Number((abs / size).toPrecision(3))
      if (scaled >= 1000 && i > 0) {
        const [nextSize, nextSuffix] = COMPACT_COUNT_UNITS[i - 1]
        const nextScaled = Number((abs / nextSize).toPrecision(3))
        return `${sign}${nextScaled}${nextSuffix}`
      }
      return `${sign}${scaled}${suffix}`
    }
  }

  const rounded = Number(abs.toPrecision(3))
  if (rounded >= 1000) {
    return `${sign}1K`
  }
  return `${sign}${rounded}`
}
