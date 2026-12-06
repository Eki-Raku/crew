/** 首次运行三步上手引导条（§19.3-一，复用于首页 / 团队页 / 员工页） */
import type { OnboardingStatus } from '@/features/types'
import { Button, formatCompactCount } from '@/ui'
import { IconCheck, IconAlertCircle, IconCircle } from '@/ui/icons'

export interface OnboardingBannerProps {
  onboarding?: OnboardingStatus | null
  vacantCount?: number
  onGoChannels: () => void
  onCreateEmployee: () => void
  onGoTeam: () => void
}

export function OnboardingBanner({
  onboarding,
  vacantCount = 7,
  onGoChannels,
  onCreateEmployee,
  onGoTeam,
}: OnboardingBannerProps) {
  if (!onboarding) return null

  const step1Done = onboarding.channels_enabled > 0
  const step2Done = onboarding.employees > 0
  const step3Done = onboarding.teams_with_members > 0

  if (step1Done && step2Done && step3Done) {
    return null
  }

  const doneCount = (step1Done ? 1 : 0) + (step2Done ? 1 : 0) + (step3Done ? 1 : 0)
  const currentStep = !step1Done ? 1 : !step2Done ? 2 : 3

  return (
    <section
      className="cw-shell__onboarding-banner"
      aria-label="首次运行三步上手引导"
      data-testid="onboarding-banner"
    >
      <div className="cw-shell__onboarding-head">
        <span className="cw-shell__onboarding-title">
          快速上手 · 已预置敏捷开发岗位与团队模板
        </span>
        <span className="cw-shell__onboarding-progress">
          完成 {formatCompactCount(doneCount)} / 3
        </span>
      </div>
      <div className="cw-shell__onboarding-steps">
        <div className="cw-shell__onboarding-step" data-done={step1Done}>
          <div className="cw-shell__onboarding-step-title">
            {step1Done ? (
              <IconCheck size={14} className="cw-shell__status-done-icon" />
            ) : currentStep === 1 ? (
              <IconAlertCircle size={14} className="cw-shell__status-waiting-icon" />
            ) : (
              <IconCircle size={14} className="cw-shell__status-muted-icon" />
            )}
            <span>① 绑定渠道</span>
          </div>
          <div className="cw-shell__onboarding-step-desc">
            {step1Done
              ? `已启用 ${formatCompactCount(onboarding.channels_enabled)} 个渠道`
              : '需先启用至少 1 个本机订阅渠道'}
          </div>
          <div className="cw-shell__onboarding-step-action">
            <Button
              variant={currentStep === 1 ? 'secondary' : 'ghost'}
              size="sm"
              onClick={onGoChannels}
            >
              {step1Done ? '查看渠道' : '去绑定渠道'}
            </Button>
          </div>
        </div>

        <div className="cw-shell__onboarding-step" data-done={step2Done}>
          <div className="cw-shell__onboarding-step-title">
            {step2Done ? (
              <IconCheck size={14} className="cw-shell__status-done-icon" />
            ) : currentStep === 2 ? (
              <IconAlertCircle size={14} className="cw-shell__status-waiting-icon" />
            ) : (
              <IconCircle size={14} className="cw-shell__status-muted-icon" />
            )}
            <span>② 用预置岗位创建员工</span>
          </div>
          <div className="cw-shell__onboarding-step-desc">
            {step2Done
              ? `已创建 ${formatCompactCount(onboarding.employees)} 位员工`
              : '已有 7 个预置岗位可用'}
          </div>
          <div className="cw-shell__onboarding-step-action">
            <Button
              variant={currentStep === 2 ? 'secondary' : 'ghost'}
              size="sm"
              onClick={onCreateEmployee}
            >
              新建员工
            </Button>
          </div>
        </div>

        <div className="cw-shell__onboarding-step" data-done={step3Done}>
          <div className="cw-shell__onboarding-step-title">
            {step3Done ? (
              <IconCheck size={14} className="cw-shell__status-done-icon" />
            ) : currentStep === 3 ? (
              <IconAlertCircle size={14} className="cw-shell__status-waiting-icon" />
            ) : (
              <IconCircle size={14} className="cw-shell__status-muted-icon" />
            )}
            <span>③ 把员工填进团队</span>
          </div>
          <div className="cw-shell__onboarding-step-desc">
            {step3Done
              ? `${formatCompactCount(onboarding.teams_with_members)} 个团队已有成员`
              : `敏捷软件开发团队 ${formatCompactCount(vacantCount)} 空缺`}
          </div>
          <div className="cw-shell__onboarding-step-action">
            <Button
              variant={currentStep === 3 ? 'secondary' : 'ghost'}
              size="sm"
              onClick={onGoTeam}
            >
              去团队页补齐
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
