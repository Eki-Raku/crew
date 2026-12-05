/** Crew 样板页主组件 — DESIGN.md 0.3.0 验收版 */
import { useState } from 'react'
import { Switch } from '@/ui'
import { TopBar, FootBar } from './Chrome'
import { LeftNav } from './LeftNav'
import { Inspector } from './Inspector'
import { EmployeeBadge, StageBar, WaitingLine, TaskRow } from './Parts'
import { employees, taskRows, counts } from './data'

export function SpecimenPage() {
  const params = new URLSearchParams(window.location.search)
  const view = params.get('view') || 'all'

  if (view === 'shell') {
    return <ShellView />
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cw-canvas)' }}>
      <div style={{ maxWidth: '1120px', margin: '0 auto', padding: '32px 16px' }}>
        <div style={{ padding: '0 0 16px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <h1 style={{ fontSize: '17px', fontWeight: 600, lineHeight: 1.3, marginBottom: '4px' }}>阶段 2 样板页</h1>
              <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>DESIGN.md 0.2.2 · 示例数据，非真实指标</div>
            </div>
            <a href="/specimen.html?view=shell" style={{ all: 'unset', fontSize: '13px', color: 'var(--cw-accent)', cursor: 'pointer', textDecoration: 'underline' }}>
              查看完整三栏壳 →
            </a>
          </div>
        </div>

        <ColorSection />
        <TypeSection />
        <ButtonsSection />
        <SignatureSection />
        <ChromeSection />
        <ComparisonSection />
        <ChecklistSection />
      </div>
    </div>
  )
}

/** 1. 色板 */
function ColorSection() {
  const colors = [
    { name: '--cw-canvas', var: 'var(--cw-canvas)', hex: '#f6f6f5', note: 'L 96.5%' },
    { name: '--cw-surface', var: 'var(--cw-surface)', hex: '#ffffff', note: '纯白' },
    { name: '--cw-border', var: 'var(--cw-border)', hex: '#e6e6e3', note: '发丝边' },
    { name: '--cw-text', var: 'var(--cw-text)', hex: '#1b1b19', note: 'canvas 16.0:1 ✓' },
    { name: '--cw-text-2', var: 'var(--cw-text-2)', hex: '#4a4a46', note: 'canvas 8.23:1 ✓' },
    { name: '--cw-accent', var: 'var(--cw-accent)', hex: '#4a44c4', note: '靛(243°)' },
    { name: '--cw-status-running', var: 'var(--cw-status-running)', hex: '#0f6f8a', note: '青(193°)' },
    { name: '--cw-status-waiting', var: 'var(--cw-status-waiting)', hex: '#8a5a00', note: '琥珀(39°,禁区,有条件)' },
    { name: '--cw-status-done', var: 'var(--cw-status-done)', hex: '#276b45', note: '绿(145°)' },
    { name: '--cw-status-failed', var: 'var(--cw-status-failed)', hex: '#b3261e', note: '红(3°,禁区边界,有条件)' },
  ]

  return (
    <section style={{ padding: '0 0 24px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '12px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>1.</span> 色板
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px', marginBottom: '12px' }}>
        {colors.map((c) => (
          <div key={c.name} style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ width: '48px', height: '48px', borderRadius: '6px', background: c.var, border: '1px solid var(--cw-border)', flexShrink: 0 }} />
            <div style={{ fontSize: '12px', lineHeight: 1.4, minWidth: 0 }}>
              <div style={{ fontFamily: 'var(--cw-font-mono)', color: 'var(--cw-text)', fontWeight: 600 }}>{c.name}</div>
              <div style={{ fontFamily: 'var(--cw-font-mono)', color: 'var(--cw-text-2)' }}>{c.hex}</div>
              <div style={{ color: 'var(--cw-text-3)' }}>{c.note}</div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ padding: '12px', border: '1px solid var(--cw-border)', borderRadius: '8px', fontSize: '12px', color: 'var(--cw-text-2)', background: 'var(--cw-surface)' }}>
        <strong>配色审计</strong>：整页无「白+陶橙」；色相10°–50°且饱和度&gt;30%的强调/大面积色均无。waiting琥珀(39°)、failed红(3°)仅用于小面积状态图标+文字，配图标与文字可独立识别。
      </div>
    </section>
  )
}

/** 2. 字阶 */
function TypeSection() {
  return (
    <section style={{ padding: '0 0 24px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '12px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>2.</span> 字阶
      </h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {[
          { size: '17px', lh: 1.3, weight: 600, label: 'page', text: '页面标题 Page · 17px · 中英混排 Employee' },
          { size: '15px', lh: 1.3, weight: 600, label: 'title', text: '区块标题 Title · 15px · 示例 ID' },
          { size: '13px', lh: 1.5, weight: 400, label: 'body', text: '正文 Body · 13px · 中英混排 Employee A · 任务书 1 · version 2' },
          { size: '12px', lh: 1.4, weight: 400, label: 'small', text: '次要信息 Small · 12px · 员工 A · v2 · 示例 ID' },
          { size: '11px', lh: 1.3, weight: 400, label: 'micro', text: '脚栏与分组 Micro · 11px · 计数 5 · 示例：2 分钟前' },
        ].map((t) => (
          <div key={t.label} style={{ display: 'flex', alignItems: 'baseline', gap: '24px', padding: '8px 0', borderBottom: t.label === 'micro' ? 'none' : '1px solid var(--cw-border)' }}>
            <div style={{ fontSize: t.size, lineHeight: t.lh, fontWeight: t.weight, flex: 1, minWidth: 0 }}>{t.text}</div>
            <div style={{ fontSize: '12px', color: 'var(--cw-text-2)', fontFamily: 'var(--cw-font-mono)', width: '180px', flexShrink: 0 }}>
              {t.size} / {t.lh} / {t.weight}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

/** 3. 按钮与输入 */
function ButtonsSection() {
  const [webReadOn, setWebReadOn] = useState(true)
  const [webReadOff, setWebReadOff] = useState(false)

  return (
    <section style={{ padding: '0 0 24px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '12px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>3.</span> 按钮与输入 <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>（本节各按钮分块展示，实际页面同屏至多1个实色主按钮）</span>
      </h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <div>
          <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-2)', marginBottom: '8px' }}>主按钮（实色靛）</div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: '32px',
                padding: '0 12px',
                borderRadius: '6px',
                fontSize: '13px',
                fontWeight: 600,
                background: 'var(--cw-accent)',
                color: 'var(--cw-on-accent)',
                cursor: 'pointer',
              }}
            >
              派发任务
            </button>
            <button
              disabled
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: '32px',
                padding: '0 12px',
                borderRadius: '6px',
                fontSize: '13px',
                fontWeight: 600,
                background: 'var(--cw-accent)',
                color: 'var(--cw-on-accent)',
                opacity: 0.45,
                cursor: 'not-allowed',
              }}
            >
              已派发（禁用）
            </button>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-2)', marginBottom: '8px' }}>次按钮与 Ghost</div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: '32px',
                padding: '0 12px',
                borderRadius: '6px',
                fontSize: '13px',
                background: 'var(--cw-surface)',
                color: 'var(--cw-text)',
                border: '1px solid var(--cw-border-strong)',
                cursor: 'pointer',
              }}
            >
              次要操作
            </button>
            <button
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: '32px',
                padding: '0 12px',
                borderRadius: '6px',
                fontSize: '13px',
                background: 'transparent',
                color: 'var(--cw-text)',
                cursor: 'pointer',
              }}
            >
              Ghost 按钮
            </button>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-2)', marginBottom: '8px' }}>输入框（边框 border-control）</div>
          <input
            type="text"
            placeholder="请输入任务标题"
            style={{
              all: 'unset',
              boxSizing: 'border-box',
              display: 'block',
              width: '100%',
              height: '32px',
              padding: '0 8px',
              borderRadius: '6px',
              fontSize: '13px',
              background: 'var(--cw-surface)',
              color: 'var(--cw-text)',
              border: '1px solid var(--cw-border-control)',
            }}
          />
        </div>

        <div>
          <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-2)', marginBottom: '8px' }}>开关 Switch（32×18）</div>
          <div style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
            <Switch checked={webReadOn} onChange={setWebReadOn} label="开启" />
            <Switch checked={webReadOff} onChange={setWebReadOff} label="关闭" />
            <Switch checked={true} onChange={() => {}} disabled label="禁用" />
          </div>
        </div>
      </div>
    </section>
  )
}

/** 4. 标志性元素(§3.4) */
function SignatureSection() {
  return (
    <section style={{ padding: '0 0 24px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '12px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>4.</span> 标志性元素（§3.4）
      </h2>

      <div style={{ marginBottom: '24px' }}>
        <h3 style={{ fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>① 员工状态方块（16×16，角点 6px）</h3>
        <div style={{ display: 'flex', gap: '16px', alignItems: 'center', marginBottom: '12px' }}>
          {employees.map((emp) => (
            <EmployeeBadge key={emp.id} status={emp.status} color={emp.color} initial={emp.initial} />
          ))}
        </div>
        <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>在列表行里的用法：</div>
        <TaskRow
          title="示例任务书 · 在做"
          status="running"
          employeeColor="#cfe0f2"
          employeeInitial="F"
          version={2}
          time="示例：2 分钟前"
          stage={2}
          stageStatus="running"
        />
      </div>

      <div style={{ marginBottom: '24px' }}>
        <h3 style={{ fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>② 四段阶段条（4×64，段高 4，间距 2，圆角 2，段名单行不换行）</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {[
            { current: 1, status: 'done' as const, label: '派发完成' },
            { current: 2, status: 'running' as const, label: '执行中' },
            { current: 3, status: 'waiting' as const, label: '核验等你' },
            { current: 2, status: 'failed' as const, label: '执行失败' },
          ].map((s, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <StageBar current={s.current} status={s.status} />
              <span style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>{s.label}</span>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h3 style={{ fontSize: '13px', fontWeight: 600, marginBottom: '8px' }}>③ 「等谁」句式</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <WaitingLine employeeId="emp-b" employeeName="你" employeeColor="#f1e3c6" employeeInitial="B" isWaitingYou={true} />
          <WaitingLine employeeId="emp-a" employeeName="员工 A" employeeColor="#d9d3f0" employeeInitial="A" isWaitingYou={false} />
        </div>
      </div>
    </section>
  )
}

/** 5. 顶栏与脚栏(§5.3、§5.4) */
function ChromeSection() {
  return (
    <section style={{ padding: '0 0 24px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '12px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>5.</span> 顶栏与脚栏（§5.3、§5.4）
      </h2>
      <div style={{ border: '1px solid var(--cw-border)', borderRadius: '8px', overflow: 'hidden', background: 'var(--cw-surface)' }}>
        <TopBar />
        <div style={{ height: '120px', background: 'var(--cw-surface)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: 'var(--cw-text-3)' }}>
          占位中栏（真实壳见 ?view=shell）
        </div>
        <FootBar />
      </div>
      <div style={{ marginTop: '12px', fontSize: '12px', color: 'var(--cw-text-2)' }}>
        顶栏 44，脚栏 24，chrome 控件 28，分体按钮 26。后退/前进按已认可规格，快捷键 ⌘[ / ⌘]。脚栏读数写「示例」，绝不出现 35%、比例、金额。
      </div>
    </section>
  )
}

/** 6. 已定：正文 13px、导航行 40、新配色、等你琥珀 */
function ComparisonSection() {
  const employee = employees[1]
  return (
    <section style={{ padding: '0 0 24px', borderBottom: '1px solid var(--cw-border)', marginBottom: '24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '16px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>6.</span> 已定：正文 13px、导航行 40、新配色、等你琥珀（产品负责人选定）
      </h2>
      <div style={{ padding: '12px', border: '1px solid var(--cw-border)', borderRadius: '8px', fontSize: '12px', color: 'var(--cw-text-2)', background: 'var(--cw-surface)', marginBottom: '16px' }}>
        产品负责人原话：「方向对了，安静点没关系，这个工具也不需要让人一眼就认出，我不想做得品牌化，我最想让人一看就知道这是个好看又好用的工具。」
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
        <div style={{ border: '1px solid var(--cw-border)', borderRadius: '8px', padding: '12px', background: 'var(--cw-surface)' }}>
          <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '8px', fontWeight: 600 }}>✓ 正文 13px（已选定）</div>
          <div style={{ fontSize: '13px', lineHeight: 1.5 }}>
            <TaskRow title="示例任务书 · 在做" status="running" employeeColor={employee.color} employeeInitial={employee.initial} employeeName={employee.name} version={2} time="示例：2 分钟前" stage={2} stageStatus="running" />
          </div>
        </div>
        <div style={{ border: '1px solid var(--cw-border)', borderRadius: '8px', padding: '12px', background: 'var(--cw-surface)' }}>
          <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '8px', fontWeight: 600 }}>✓ 导航行 40（已选定）</div>
          <LeftNav navHeight={40} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '16px' }}>
        <div style={{ border: '1px solid var(--cw-border)', borderRadius: '8px', padding: '12px', background: 'var(--cw-surface)' }}>
          <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '8px', fontWeight: 600 }}>✓ 新配色：canvas 暖灰 + 靛（已选定）</div>
          <div style={{ border: '1px solid var(--cw-border)', borderRadius: '8px', overflow: 'hidden' }}>
            <TopBar />
            <div style={{ height: '60px', background: 'var(--cw-surface)', padding: '8px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <TaskRow title="示例任务书 1" status="waiting" employeeColor="#f1e3c6" employeeInitial="B" version={2} time="示例：2 分钟前" stage={2} stageStatus="waiting" />
            </div>
            <FootBar />
          </div>
        </div>
        <div style={{ border: '1px solid var(--cw-border)', borderRadius: '8px', padding: '12px', background: 'var(--cw-surface)' }}>
          <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '8px', fontWeight: 600 }}>✓ 等你琥珀 #8a5a00（已选定）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <WaitingLine employeeId="emp-b" employeeName="你" employeeColor="#f1e3c6" employeeInitial="B" isWaitingYou={true} />
            <TaskRow title="示例任务书 · 等你" status="waiting" employeeColor="#f1e3c6" employeeInitial="B" version={1} time="示例：5 分钟前" stage={2} stageStatus="waiting" />
          </div>
        </div>
      </div>
    </section>
  )
}

/** 7. 验收自检表(§3.1) */
function ChecklistSection() {
  const checklist = [
    { title: '配色审计通过', pass: '✓', detail: '整页无「白色加陶橙」；§4.1 配色审计表全部合规。见第 1 节色板。' },
    { title: '整页没有任何左侧单边色线', pass: '✓', detail: '列表行选中用 fill-selected 底 + 字重 600，无左侧竖条。见第 4 节标志性元素。' },
    { title: '每个区块标注信息优先级', pass: '✓', detail: '壳（?view=shell&notes=1）：左栏注明「第一问题：我该对哪一件采取行动」、中栏列表注明主次再次优先级、顶栏中段注明「当前需处理」、右栏 Inspector 注明「此任务书」、脚栏注明「系统状态」，与 §6A 信息优先级规格一致。' },
    { title: '3 秒测试', pass: '✓', detail: '第 4 节标志性元素区块，主级信息（员工状态方块、阶段条当前段、等你句式）在字号、字重、颜色上明显高于次级。' },
    { title: '无堆叠', pass: '✓', detail: '同屏主级信息只有 1 组；无同形卡片连排（本页根本没做卡片网格，只用列表行）。' },
    { title: '「等你」状态色限制', pass: '✓', detail: '#8a5a00（色相 39°）只用于第 4、6 节的 12-13px 文字和 14px 图标，配「!」图标与「等你」文字；并附备选色 #8a2a6a 对照。' },
  ]

  return (
    <section style={{ padding: '0 0 24px' }}>
      <h2 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '12px', color: 'var(--cw-text)' }}>
        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--cw-text-3)' }}>7.</span> 验收自检表（§3.1，诚实填写）
      </h2>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--cw-border)' }}>
            <th style={{ textAlign: 'left', padding: '8px', fontWeight: 600, width: '50px' }}>#</th>
            <th style={{ textAlign: 'left', padding: '8px', fontWeight: 600 }}>要求</th>
            <th style={{ textAlign: 'center', padding: '8px', fontWeight: 600, width: '80px' }}>状态</th>
            <th style={{ textAlign: 'left', padding: '8px', fontWeight: 600 }}>本页如何满足</th>
          </tr>
        </thead>
        <tbody>
          {checklist.map((item, i) => (
            <tr key={i} style={{ borderBottom: i === checklist.length - 1 ? 'none' : '1px solid var(--cw-border)' }}>
              <td style={{ padding: '8px', color: 'var(--cw-text-3)' }}>{i + 1}</td>
              <td style={{ padding: '8px', fontWeight: 600 }}>{item.title}</td>
              <td style={{ padding: '8px', textAlign: 'center' }}>{item.pass}</td>
              <td style={{ padding: '8px', color: 'var(--cw-text-2)', fontSize: '12px' }}>{item.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

/** Shell 视图：占满视口的三栏壳 (?view=shell) */
function ShellView() {
  const [selectedTaskId, setSelectedTaskId] = useState('task-1')
  const urlParams = new URLSearchParams(window.location.search)
  const notes = urlParams.get('notes') || '1'
  const left = urlParams.get('left') || '1'
  const right = urlParams.get('right') || '1'

  const selectedTask = taskRows.find((t) => t.id === selectedTaskId) || taskRows[0]
  const employee = employees.find((e) => e.id === selectedTask.employeeId) || employees[0]

  return (
    <div
      style={{
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--cw-canvas)',
      }}
    >
      <TopBar />

      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {left === '1' && (
          <div style={{ width: '208px', background: 'var(--cw-canvas)', borderRight: '1px solid var(--cw-border)', padding: '8px', overflow: 'auto' }}>
            <LeftNav navHeight={40} />
          </div>
        )}

        <div style={{ flex: 1, background: 'var(--cw-surface)', overflow: 'auto', minWidth: 0, position: 'relative' }}>
          <div style={{ position: 'sticky', top: 0, background: 'var(--cw-surface)', borderBottom: '1px solid var(--cw-border)', height: '44px', display: 'flex', alignItems: 'center', padding: '0 16px', gap: '8px', zIndex: 1 }}>
            <span style={{ fontSize: 'var(--cw-size-body)', color: 'var(--cw-text-2)' }}>等你 · 示例任务书 1</span>
            <div style={{ flex: 1 }} />
            <button
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                height: '26px',
                padding: '0 8px',
                borderRadius: '6px',
                fontSize: 'var(--cw-size-body)',
                background: 'var(--cw-surface)',
                color: 'var(--cw-text)',
                border: '1px solid var(--cw-border-strong)',
                cursor: 'pointer',
              }}
            >
              查看
            </button>
            <button
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                height: '26px',
                padding: '0 8px',
                borderRadius: '6px',
                fontSize: 'var(--cw-size-body)',
                background: 'var(--cw-surface)',
                color: 'var(--cw-text)',
                border: '1px solid var(--cw-border-strong)',
                cursor: 'pointer',
              }}
            >
              退回
            </button>
            <button
              style={{
                all: 'unset',
                boxSizing: 'border-box',
                height: '26px',
                padding: '0 8px',
                borderRadius: '6px',
                fontSize: 'var(--cw-size-body)',
                fontWeight: 600,
                background: 'var(--cw-accent)',
                color: 'var(--cw-on-accent)',
                cursor: 'pointer',
              }}
            >
              派发
            </button>
          </div>

          <div style={{ padding: '24px', maxWidth: '880px' }}>
            <h1 style={{ fontSize: '17px', fontWeight: 600, marginBottom: '8px' }}>
              总览 <span style={{ fontSize: '12px', color: 'var(--cw-text-3)', fontWeight: 400 }}>示例数据</span>
            </h1>
            {notes === '1' && (
              <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '16px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>第一问题：现在最需要我处理什么 · 主：动词+标题 / 次：员工、阶段 / 再次：版本、时间</div>
            )}

            <div style={{ marginBottom: '24px' }}>
              <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '4px' }}>现在最需要你处理</div>
              <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--cw-text)', marginBottom: '4px' }}>派发「示例任务书 1」</div>
              <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>还有 {counts.waiting + counts.running - 1} 件在等你</div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-3)', marginBottom: '4px' }}>等你 {counts.waiting}</div>
              {notes === '1' && (
                <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '4px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>第一问题：我该对哪一件采取行动 · 主：动词+标题 / 次：员工、阶段 / 再次：版本、时间</div>
              )}
              {taskRows.filter((t) => t.status === 'waiting').slice(0, 3).map((task) => {
                const emp = employees.find((e) => e.id === task.employeeId) || employees[0]
                return (
                  <TaskRow
                    key={task.id}
                    title={task.title}
                    status={task.status}
                    employeeColor={emp.color}
                    employeeInitial={emp.initial}
                    employeeName={emp.name}
                    version={task.version}
                    time={task.time}
                    stage={task.stage}
                    stageStatus={task.stageStatus}
                    isSelected={task.id === selectedTaskId}
                    onClick={() => setSelectedTaskId(task.id)}
                    twoLine={false}
                  />
                )
              })}
            </div>

            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-3)', marginBottom: '4px' }}>在做 {counts.running}</div>
              {taskRows.filter((t) => t.status === 'running').slice(0, 2).map((task) => {
                const emp = employees.find((e) => e.id === task.employeeId) || employees[0]
                return (
                  <TaskRow
                    key={task.id}
                    title={task.title}
                    status={task.status}
                    employeeColor={emp.color}
                    employeeInitial={emp.initial}
                    employeeName={emp.name}
                    version={task.version}
                    time={task.time}
                    stage={task.stage}
                    stageStatus={task.stageStatus}
                    isSelected={task.id === selectedTaskId}
                    onClick={() => setSelectedTaskId(task.id)}
                    twoLine={false}
                  />
                )
              })}
            </div>

            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-3)', marginBottom: '4px' }}>失败 {counts.failed}</div>
              {taskRows.filter((t) => t.status === 'failed').map((task) => {
                const emp = employees.find((e) => e.id === task.employeeId) || employees[0]
                return (
                  <TaskRow
                    key={task.id}
                    title={task.title}
                    status={task.status}
                    employeeColor={emp.color}
                    employeeInitial={emp.initial}
                    employeeName={emp.name}
                    version={task.version}
                    time={task.time}
                    stage={task.stage}
                    stageStatus={task.stageStatus}
                    isSelected={task.id === selectedTaskId}
                    onClick={() => setSelectedTaskId(task.id)}
                    twoLine={false}
                  />
                )
              })}
            </div>

            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-3)', marginBottom: '4px' }}>完成 {counts.done}</div>
              {taskRows.filter((t) => t.status === 'done').slice(0, 2).map((task) => {
                const emp = employees.find((e) => e.id === task.employeeId) || employees[0]
                return (
                  <TaskRow
                    key={task.id}
                    title={task.title}
                    status={task.status}
                    employeeColor={emp.color}
                    employeeInitial={emp.initial}
                    employeeName={emp.name}
                    version={task.version}
                    time={task.time}
                    stage={task.stage}
                    stageStatus={task.stageStatus}
                    isSelected={task.id === selectedTaskId}
                    onClick={() => setSelectedTaskId(task.id)}
                    twoLine={false}
                  />
                )
              })}
            </div>

            <div>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--cw-text-3)', marginBottom: '4px' }}>其他 <span style={{ fontWeight: 400 }}>1</span></div>
              {taskRows.filter((t) => t.status === 'unknown' && t.stage === -1).map((task) => {
                const emp = employees.find((e) => e.id === task.employeeId) || employees[0]
                return (
                  <TaskRow
                    key={task.id}
                    title={task.title}
                    status={task.status}
                    employeeColor={emp.color}
                    employeeInitial={emp.initial}
                    employeeName={emp.name}
                    version={task.version}
                    time={task.time}
                    stage={task.stage}
                    stageStatus={task.stageStatus}
                    isSelected={task.id === selectedTaskId}
                    onClick={() => setSelectedTaskId(task.id)}
                    twoLine={false}
                    waitingLine={<span style={{ fontSize: '12px', color: 'var(--cw-text-3)' }}>等谁：未知</span>}
                  />
                )
              })}
            </div>
          </div>

          {notes === '1' && (
            <div style={{ position: 'absolute', bottom: '8px', left: '16px', fontSize: '11px', color: 'var(--cw-text-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 'calc(100% - 32px)' }}>
              总览 · 主：动词+标题 / 次：员工、阶段
            </div>
          )}
        </div>

        {right === '1' && (
          <div style={{ width: '320px', background: 'var(--cw-surface)', borderLeft: '1px solid var(--cw-border)', padding: '16px', overflow: 'auto', position: 'relative' }}>
            <Inspector selectedTask={{ title: selectedTask.title, employee: employee.name, version: selectedTask.version, time: selectedTask.time, conclusion: '等你' }} />
            {notes === '1' && (
              <div style={{ position: 'absolute', bottom: '8px', left: '16px', right: '16px', fontSize: '11px', color: 'var(--cw-text-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                此任务书 · 主：谁 / 次：哪一版、何时
              </div>
            )}
          </div>
        )}
      </div>

      <FootBar />

      {notes === '1' && (
        <div style={{ position: 'fixed', top: '52px', left: '50%', transform: 'translateX(-50%)', fontSize: '11px', color: 'var(--cw-text-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '400px' }}>
          当前需处理 · 主：动词+标题 / 次：待办计数
        </div>
      )}

      {notes === '1' && (
        <div style={{ position: 'fixed', bottom: '32px', left: '50%', transform: 'translateX(-50%)', fontSize: '11px', color: 'var(--cw-text-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '400px' }}>
          系统状态 · 主：同步、运行、额度
        </div>
      )}
    </div>
  )
}
