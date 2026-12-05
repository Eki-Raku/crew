import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function BaseIcon({ size = 16, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  )
}

/** 组织图谱线框图标（团队入口） */
export function NavTeamIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="7" y="2.5" width="6" height="4" rx="1" />
      <path d="M10 6.5v3.5M4.5 10h11M4.5 10v2.5M15.5 10v2.5" />
      <rect x="2" y="12.5" width="5" height="4.5" rx="1" />
      <rect x="13" y="12.5" width="5" height="4.5" rx="1" />
    </BaseIcon>
  )
}

/** 对话与任务书线框图标（经理沟通入口） */
export function NavCaseIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.5 5.5A2 2 0 0 1 5.5 3.5h9a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H8.5l-3.5 2.5V14h-.5a1 1 0 0 1-1-1V5.5Z" />
      <path d="M7 7.5h6M7 10.5h4" />
    </BaseIcon>
  )
}

/** 执行与交付线框图标（任务执行入口） */
export function NavDeliveryIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3.5" y="3.5" width="13" height="13" rx="2" />
      <path d="m7 10 2 2 4-4" />
    </BaseIcon>
  )
}

/** 组件总览线框图标 */
export function NavGridIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="3" y="3" width="5.5" height="5.5" rx="1" />
      <rect x="11.5" y="3" width="5.5" height="5.5" rx="1" />
      <rect x="3" y="11.5" width="5.5" height="5.5" rx="1" />
      <rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1" />
    </BaseIcon>
  )
}

/** 布局与窗口线框图标 */
export function NavLayoutIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
      <path d="M7 3.5v13M13.5 3.5v13" />
    </BaseIcon>
  )
}

/** 右侧检查器栏开关线框图标 */
export function SidebarRightIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
      <path d="M12.5 3.5v13" />
    </BaseIcon>
  )
}

/** 项目文件夹线框图标 */
export function FolderIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h3.6l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v6.7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5V6Z" />
    </BaseIcon>
  )
}

/** 岗位节点线框图标 */
export function RoleIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 6.5h12a1.5 1.5 0 0 1 1.5 1.5v6.5A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5V8A1.5 1.5 0 0 1 4 6.5Z" />
      <path d="M7.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 12.5 5v1.5" />
    </BaseIcon>
  )
}

/** 成员节点线框图标 */
export function UserIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="10" cy="6.8" r="2.8" />
      <path d="M4.5 16c.6-2.7 2.8-4.2 5.5-4.2s4.9 1.5 5.5 4.2" />
    </BaseIcon>
  )
}

/** 浅色太阳线框图标 */
export function SunIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M15.3 4.7 14 6M6 14l-1.3 1.3" />
    </BaseIcon>
  )
}

/** 深色月亮线框图标 */
export function MoonIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M15.5 12.2A6 6 0 0 1 7.8 4.5a6.2 6.2 0 1 0 7.7 7.7Z" />
    </BaseIcon>
  )
}

/** 关闭线框图标 */
export function CloseIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />
    </BaseIcon>
  )
}
