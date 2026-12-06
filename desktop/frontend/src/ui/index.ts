/** UI Kit 统一导出 */

// Provider
export { UiProvider } from './UiProvider'

// Basic Components
export { Button } from './Button'
export type { ButtonProps } from './Button'

export { IconButton } from './IconButton'
export type { IconButtonProps } from './IconButton'

export { TextInput } from './TextInput'
export type { TextInputProps } from './TextInput'

export { SplitButton } from './SplitButton'
export type { SplitButtonProps, SplitButtonMenuItem } from './SplitButton'

export { Switch } from './Switch'
export type { SwitchProps } from './Switch'

// List Components
export { List, Row } from './List'
export type { ListProps, RowProps, ListHandle } from './List'

// Status Components
export { StatusIcon } from './StatusIcon'
export type { StatusIconProps } from './StatusIcon'

export { StatusSquare } from './StatusSquare'
export type { StatusSquareProps } from './StatusSquare'

export { StageBar } from './StageBar'
export type { StageBarProps, StageStatus } from './StageBar'

export { WaitingLine } from './WaitingLine'
export type { WaitingLineProps } from './WaitingLine'

// Inspector Components
export { FactTable } from './FactTable'
export type { FactTableProps, FactTableRow } from './FactTable'

export { InspectorSection } from './InspectorSection'
export type { InspectorSectionProps } from './InspectorSection'

// Navigation Components
export { Tabs } from './Tabs'
export type { TabsProps, Tab } from './Tabs'

export { Menu } from './Menu'
export type { MenuProps, MenuItem, MenuGroup } from './Menu'

// Overlay Components
export { Dialog } from './Dialog'
export type { DialogProps } from './Dialog'

export { Popover } from './Popover'
export type { PopoverProps } from './Popover'

// Utility Components
export { EmptyState } from './EmptyState'
export type { EmptyStateProps } from './EmptyState'

export { ActivityTime } from './ActivityTime'
export type { ActivityTimeProps } from './ActivityTime'

export { Readout } from './Readout'
export type { ReadoutProps } from './Readout'

// Icons
export * from './icons'

// Re-export StatusType
export type { StatusType } from './StatusIcon'

// New Components (0.6.0)
export { DataTable } from './DataTable'
export type { DataTableProps, DataTableColumn } from './DataTable'

export { StatCard } from './StatCard'
export type { StatCardProps } from './StatCard'

export { SettingsGroup, SettingsRow } from './SettingsGroup'
export type { SettingsGroupProps, SettingsRowProps } from './SettingsGroup'

export { StatusBadge } from './StatusBadge'
export type { StatusBadgeProps } from './StatusBadge'

export { Panel } from './Panel'
export type { PanelProps } from './Panel'

// Segmented Control (0.7.0)
export { SegmentedControl } from './SegmentedControl'
export type { SegmentedControlProps, SegmentedControlOption } from './SegmentedControl'

// Chart Components (0.7.0)
export { ProgressBar, QuotaBar } from './charts/ProgressBar'
export type { ProgressBarProps } from './charts/ProgressBar'

export { Ring } from './charts/Ring'
export type { RingProps, RingSegment } from './charts/Ring'
export { fitCenterLabel } from './charts/fitCenterLabel'
export type { FitCenterLabelInput, FitCenterLabelOutput } from './charts/fitCenterLabel'

export { LineChart, Sparkline } from './charts/LineChart'
export type { LineChartProps, LineChartDataPoint, LineChartSeries } from './charts/LineChart'

export { BarChart } from './charts/BarChart'
export type { BarChartProps, BarChartDataPoint, BarChartVariant } from './charts/BarChart'

export { ChartLegend } from './charts/ChartLegend'
export type { ChartLegendProps, ChartLegendItem } from './charts/ChartLegend'

export { ChartPanel } from './charts/ChartPanel'
export type { ChartPanelProps } from './charts/ChartPanel'

// Formatting
export { formatCompactCount } from '@/lib/format'

// Toolbar Components (0.7.0)
export { Toolbar } from './toolbar/Toolbar'
export type { ToolbarProps } from './toolbar/Toolbar'

export { SearchInput } from './toolbar/SearchInput'
export type { SearchInputProps } from './toolbar/SearchInput'

export { GroupBySelect } from './toolbar/GroupBySelect'
export type { GroupBySelectProps, GroupByOption } from './toolbar/GroupBySelect'

export { FilterChips } from './toolbar/FilterChips'
export type { FilterChipsProps, FilterChip } from './toolbar/FilterChips'

export { GroupedList } from './toolbar/GroupedList'
export type { GroupedListProps, GroupedListGroup } from './toolbar/GroupedList'

// Form & SidePanel Components (0.7.3)
export { SidePanel, useSidePanelClose } from './SidePanel'
export type { SidePanelProps } from './SidePanel'

export { FormSection } from './FormSection'
export type { FormSectionProps } from './FormSection'

export { FormField } from './FormField'
export type { FormFieldProps } from './FormField'

export { Select } from './Select'
export type { SelectProps, SelectOption } from './Select'

export { Combobox } from './Combobox'
export type { ComboboxProps, ComboboxOption } from './Combobox'

export { Textarea } from './Textarea'
export type { TextareaProps } from './Textarea'

export { PathField } from './PathField'
export type { PathFieldProps } from './PathField'

export { ToastProvider, useToast } from './Toast'
export type { ToastItem, ToastContextValue } from './Toast'
