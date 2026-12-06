import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { OnboardingBanner } from '@/shell/OnboardingBanner'
import { HomePage } from '@/shell/HomePage'
import { TeamPage } from '@/shell/TeamPage'
import { EmployeesPage } from '@/shell/EmployeesPage'
import { PRESET_AGILE_POSITIONS, createPresetAgileTeam } from '@/shell/dev/fixtureBridge'

afterEach(() => {
  cleanup()
})

describe('首次运行三步上手引导（§19.5 #2）', () => {
  it('channels_enabled=0, employees=0, teams_with_members=0 时在首页、团队页、员工页均渲染 OnboardingBanner 且不含 primary 按钮', () => {
    const onboarding = { channels_enabled: 0, employees: 0, teams_with_members: 0 }
    const teams = [createPresetAgileTeam()]

    const home = render(
      <UiProvider>
        <HomePage
          emptyProject
          selection={null}
          tokenHistory={null}
          onboarding={onboarding}
          onNavigate={() => {}}
        />
      </UiProvider>,
    )
    const homeBanner = within(home.container).getByTestId('onboarding-banner')
    expect(homeBanner).toBeVisible()
    expect(within(homeBanner).getByText('完成 0 / 3')).toBeVisible()
    expect(within(homeBanner).getByRole('button', { name: '去绑定渠道' })).toHaveClass('ui-button--secondary')
    expect(homeBanner.querySelectorAll('button.ui-button--primary')).toHaveLength(0)
    home.unmount()

    const team = render(
      <UiProvider>
        <TeamPage
          teams={teams}
          positions={PRESET_AGILE_POSITIONS}
          employees={[]}
          channels={[]}
          onboarding={onboarding}
          onSelectTeam={() => {}}
        />
      </UiProvider>,
    )
    expect(within(team.container).getByTestId('onboarding-banner')).toBeVisible()
    team.unmount()

    const emp = render(
      <UiProvider>
        <EmployeesPage
          employees={[]}
          positions={PRESET_AGILE_POSITIONS}
          teams={teams}
          channels={[]}
          onboarding={onboarding}
        />
      </UiProvider>,
    )
    expect(within(emp.container).getByTestId('onboarding-banner')).toBeVisible()
    emp.unmount()
  })

  it('逐步推进 1 -> 2 -> 3 时同步更新状态，全部 > 0 后自动消失', () => {
    const noop = () => {}
    const { rerender } = render(
      <UiProvider>
        <OnboardingBanner
          onboarding={{ channels_enabled: 1, employees: 0, teams_with_members: 0 }}
          vacantCount={7}
          onGoChannels={noop}
          onCreateEmployee={noop}
          onGoTeam={noop}
        />
      </UiProvider>,
    )
    expect(screen.getByText('完成 1 / 3')).toBeVisible()
    expect(screen.getByText('已启用 1 个渠道')).toBeVisible()
    expect(screen.getByRole('button', { name: '新建员工' })).toHaveClass('ui-button--secondary')

    rerender(
      <UiProvider>
        <OnboardingBanner
          onboarding={{ channels_enabled: 1, employees: 1, teams_with_members: 0 }}
          vacantCount={6}
          onGoChannels={noop}
          onCreateEmployee={noop}
          onGoTeam={noop}
        />
      </UiProvider>,
    )
    expect(screen.getByText('完成 2 / 3')).toBeVisible()
    expect(screen.getByText('已创建 1 位员工')).toBeVisible()
    expect(screen.getByRole('button', { name: '去团队页补齐' })).toHaveClass('ui-button--secondary')

    rerender(
      <UiProvider>
        <OnboardingBanner
          onboarding={{ channels_enabled: 1, employees: 1, teams_with_members: 1 }}
          vacantCount={6}
          onGoChannels={noop}
          onCreateEmployee={noop}
          onGoTeam={noop}
        />
      </UiProvider>,
    )
    expect(screen.queryByTestId('onboarding-banner')).toBeNull()
  })
})
