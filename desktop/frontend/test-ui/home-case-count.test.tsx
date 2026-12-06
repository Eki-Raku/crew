import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import snapshot from '../src/frame/snapshot.json'
import { HomePage } from '../src/shell/HomePage'
import { UiProvider } from '../src/ui'

const project = snapshot.projects[0]
const now = new Date('2026-12-05T15:59:59Z')

afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '?')
})

function totalCard() {
  const label = screen.getByText('任务总数')
  return label.closest('.ui-stat-card') as HTMLElement
}

describe('首页任务总数计入团队任务与单人任务', () => {
  it('任务书数量与旧固定目标任务合计，并在副标题注明任务书数量', () => {
    window.history.replaceState({}, '', '?data=snapshot')
    const { rerender } = render(
      <UiProvider>
        <HomePage tokenHistory={null} now={now} project={project} selection={null} />
      </UiProvider>,
    )
    const legacy = project.tasks.length
    expect(totalCard()).toHaveTextContent(new RegExp(`^任务总数${legacy}`))
    expect(totalCard()).not.toHaveTextContent('任务书')

    rerender(
      <UiProvider>
        <HomePage tokenHistory={null} now={now} project={project} selection={null} caseCount={3} />
      </UiProvider>,
    )
    expect(totalCard()).toHaveTextContent(new RegExp(`^任务总数${legacy + 3}`))
    expect(totalCard()).toHaveTextContent('任务书 3')
  })
})
