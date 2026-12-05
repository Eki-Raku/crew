/**
 * 预览专用样例：仅用于演示组件结构与主路径版式。
 * 禁止被业务页面引用；真实业务状态只能来自桌面宿主回执。
 */

export const SAMPLE_BRIEF_PATH = '样例/合成小项目/安全审计任务书.md'

export const SAMPLE_BRIEF = `# 安全审计任务书（合成样例）

范围：仅限本仓库自带的合成小项目，不接触任何真实用户数据。
性质：防御性代码审查。不制作漏洞利用、不构造攻击载荷。

## 目标
1. 逐文件审阅输入校验、鉴权边界与密钥处理。
2. 给出风险说明与修复建议，标注严重级别与证据位置。

## 约束
- 只读审查，不修改被审代码。
- 结论必须能定位到文件与行号。

## 验收条件
- 覆盖全部指定模块，列出未覆盖项与原因。
- 每条风险含：位置、影响、修复建议。
- 输出为可读 Markdown 报告。
`

export interface SampleDispatchRow {
  employee: string
  post: string
  scope: string
  goal: string
  constraints: string
  acceptance: string
  contextVersion: string
}

export const SAMPLE_DISPATCH: SampleDispatchRow[] = [
  {
    employee: '样例员工甲',
    post: '输入校验审查',
    scope: '仅 input/ 与 api/ 目录',
    goal: '找出未校验的外部输入',
    constraints: '只读；不制作漏洞利用',
    acceptance: '逐条给出位置、影响、修复建议',
    contextVersion: 'ctx-3',
  },
  {
    employee: '样例员工乙',
    post: '密钥与鉴权审查',
    scope: '仅 auth/ 与 config/ 目录',
    goal: '找出硬编码密钥与越权路径',
    constraints: '只读；不导出任何凭据',
    acceptance: '逐条给出位置、影响、修复建议',
    contextVersion: 'ctx-3',
  },
]

export const SAMPLE_ACCEPTANCE = [
  { key: 'coverage', label: '覆盖全部指定模块', description: '未覆盖项需列出原因', status: 'pass' as const },
  { key: 'evidence', label: '每条风险可定位到文件与行号', status: 'pass' as const },
  { key: 'defensive', label: '仅防御性内容，无漏洞利用', status: 'pending' as const },
  { key: 'report', label: '输出可读 Markdown 报告', status: 'unknown' as const },
]
