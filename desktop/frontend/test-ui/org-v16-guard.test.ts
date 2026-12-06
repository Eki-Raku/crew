import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function walkSrcFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...walkSrcFiles(full))
    } else if (/\.(ts|tsx|js|jsx|css)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

describe('schema v16 旧模型残余源码静态守卫（§19.5 #8）', () => {
  it('src/ 下不得出现建议分组、default_group、岗位库、MovePositionPanel、旧分组切换或岗位维度词', () => {
    const srcRoot = resolve(__dirname, '../src')
    const files = walkSrcFiles(srcRoot)
    const banned = [
      'default_group',
      'defaultGroup',
      '建议分组',
      '岗位库',
      'MovePositionPanel',
      '移至管理组',
      '移至执行组',
      'PositionDimension',
      '管理协调',
      '控制执行',
      'position_dimension',
    ]
    const violations: string[] = []
    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const word of banned) {
        if (content.includes(word)) {
          violations.push(`${file}: ${word}`)
        }
      }
      if (/岗位[\s\S]{0,40}dimension|dimension[\s\S]{0,40}岗位/i.test(content)) {
        violations.push(`${file}: 岗位 dimension`)
      }
    }
    expect(violations).toEqual([])
  })
})
