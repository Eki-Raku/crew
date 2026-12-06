import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatCompactCount } from '@/lib/format'
import { formatTokensCompact } from '@/features/usage'
import { abbreviateLabel } from '@/ui/charts/fitCenterLabel'

function collectSourceFiles(dir: string): string[] {
  const result: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      result.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx|js)$/.test(entry) && !/\.(test|spec)\.(ts|tsx|js)$/.test(entry)) {
      result.push(full)
    }
  }
  return result
}

describe('formatCompactCount 全应用统一数字格式权威表', () => {
  const authoritativeTable: Array<[number | null | undefined, string]> = [
    [0, '0'],
    [-0, '0'],
    [5, '5'],
    [999, '999'],
    [1000, '1K'],
    [1500, '1.5K'],
    [12345, '12.3K'],
    [999_499, '999K'],
    [999_500, '1M'],
    [999_999, '1M'],
    [1e6, '1M'],
    [2_560_000, '2.56M'],
    [999_499_999, '999M'],
    [999.5e6, '1B'],
    [1e9, '1B'],
    [2.56e9, '2.56B'],
    [1.2e12, '1200B'],
    [-5, '-5'],
    [-1500, '-1.5K'],
    [-999_500, '-1M'],
    [-999.5e6, '-1B'],
    [null, '—'],
    [undefined, '—'],
    [Number.NaN, '—'],
    [Number.POSITIVE_INFINITY, '—'],
    [Number.NEGATIVE_INFINITY, '—'],
  ]

  it.each(authoritativeTable)('formatCompactCount(%s) === %s', (input, expected) => {
    expect(formatCompactCount(input)).toBe(expected)
  })

  it('formatTokensCompact 是 formatCompactCount 的同一别名', () => {
    expect(formatTokensCompact).toBe(formatCompactCount)
  })

  it('abbreviateLabel 走共享格式化并使用大写 K/M/B', () => {
    expect(abbreviateLabel('1000')).toBe('1K')
    expect(abbreviateLabel('12345')).toBe('12.3K')
    expect(abbreviateLabel('999500')).toBe('1M')
    expect(abbreviateLabel('1234567')).toBe('1.23M')
    expect(abbreviateLabel('99.9%')).toBe('100%')
  })
})

describe('守卫测试：禁止在共享模块外手写数量缩写逻辑', () => {
  const srcRoot = resolve(process.cwd(), 'src')
  const sourceFiles = collectSourceFiles(srcRoot)

  // 显式白名单：共享格式化模块自身
  const SELF_MODULE = 'lib/format.ts'

  // 禁止的缩写模式：
  // 1) 手写按 1e3 / 1e6 / 1e9 / 1_000 缩放
  // 2) 手写 `/ 1000).toFixed` 缩放
  // 3) 手写 `'k'` / `'K'` / `'M'` / `'B'` 单位后缀拼接（如 `}k`、`+ 'K'` 等）
  const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
    { name: '手写 / 1e3 | 1e6 | 1e9 缩放', regex: /\/\s*1e[369]\b/g },
    { name: '手写 / 1_000 缩放', regex: /\/\s*1_000(?:_000)*\b/g },
    { name: '手写 / 1000).toFixed 缩放', regex: /\/\s*1000\s*\)?\s*\.toFixed\b/g },
    { name: '模板字符串手写 k/K/M/B 数量后缀', regex: /\$\{[^}]+\}[kKMB]\b/g },
    { name: '字符串拼接手写 k/K/M/B 数量后缀', regex: /\+\s*['"][kKMB]['"]/g },
  ]

  // 允许的例外（必须显式写明理由）
  const WHITELIST: Record<string, string> = {
    // 字节数格式化（bytes / 1024 -> KB）不属于「数量」规则
    // 当前无触发上述数量缩写正则的例外，保留映射结构以便审计
  }

  it('src 下所有业务与组件文件均未出现手写缩写逻辑', () => {
    const violations: string[] = []
    for (const file of sourceFiles) {
      const rel = relative(srcRoot, file).replace(/\\/g, '/')
      if (rel === SELF_MODULE) continue
      if (rel in WHITELIST) continue

      const content = readFileSync(file, 'utf8')
      for (const { name, regex } of forbiddenPatterns) {
        regex.lastIndex = 0
        const match = regex.exec(content)
        if (match) {
          violations.push(`${rel}: 命中「${name}」(${match[0]})`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
