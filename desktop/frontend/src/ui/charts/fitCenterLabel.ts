/** 环形图中心文字适配（DESIGN §15A）— 保证中心文字始终收在内圈里 */

export interface FitCenterLabelInput {
  size: number
  strokeWidth: number
  value: string
  sublabel?: string
}

export interface FitCenterLabelOutput {
  /** 大数字字号 */
  fontSize: number
  /** 显示文本（可能缩写） */
  text: string
  /** 副标签是否显示在圈内（不显示时放进 title / aria） */
  showSublabel: boolean
  /** center：圈内；side：数值放在环右侧 */
  mode: 'center' | 'side'
  /** 内圈可用宽度（内切正方形边长） */
  availableWidth: number
  /** 内圈可用高度 */
  availableHeight: number
  /** 大数字估算宽度 */
  textWidth: number
  /** 副标签估算宽度（不显示时为 0） */
  sublabelWidth: number
  /** 中心文字块总高度 */
  blockHeight: number
}

export const RING_SIDE_THRESHOLD = 72
export const RING_MIN_FONT = 10
export const RING_MAX_FONT = 28
export const RING_SUB_FONT = 11
export const RING_INNER_PADDING = 2
/** 行高系数 */
export const RING_LINE = 1.2
/** 两行之间的间距 */
export const RING_GAP = 2

/** 估算文字宽度：CJK 1.0em、数字 0.62em、其他 0.6em（保守） */
export function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if ((c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xff00 && c <= 0xffef)) w += fontSize
    else if (/[0-9]/.test(ch)) w += fontSize * 0.62
    else if (/[.,:]/.test(ch)) w += fontSize * 0.32
    else w += fontSize * 0.6
  }
  return w
}

/** 数字缩写：12345 → 12.3k，1234567 → 1.2M；百分比保留整数 */
export function abbreviateLabel(text: string): string {
  const pct = text.match(/^(\d+(?:\.\d+)?)%$/)
  if (pct) return `${Math.round(parseFloat(pct[1]))}%`
  const num = text.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)$/)
  if (num) {
    const n = parseFloat(num[1])
    if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`
    if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`
    if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`
  }
  return text
}

/** 最后手段：截断并加省略号，直到放得下 */
function truncateToFit(text: string, fontSize: number, max: number): string {
  const chars = Array.from(text)
  while (chars.length > 1 && estimateTextWidth(chars.join('') + '…', fontSize) > max) chars.pop()
  return chars.length === Array.from(text).length ? text : chars.join('') + '…'
}

export function fitCenterLabel({ size, strokeWidth, value, sublabel }: FitCenterLabelInput): FitCenterLabelOutput {
  const inner = Math.max(0, size - 2 * strokeWidth - 2 * RING_INNER_PADDING)
  // 内切正方形边长 = 直径 / √2
  const availableWidth = inner / Math.SQRT2
  const availableHeight = inner / Math.SQRT2

  if (size < RING_SIDE_THRESHOLD) {
    return {
      fontSize: 13, text: value, showSublabel: false, mode: 'side',
      availableWidth, availableHeight, textWidth: 0, sublabelWidth: 0, blockHeight: 0,
    }
  }

  const fitsWidth = (t: string, fs: number) => estimateTextWidth(t, fs) <= availableWidth
  const fitsHeight = (fs: number) => fs * RING_LINE <= availableHeight

  let fontSize = Math.min(RING_MAX_FONT, Math.floor(availableHeight / RING_LINE))
  let text = value
  while (fontSize > RING_MIN_FONT && !(fitsWidth(text, fontSize) && fitsHeight(fontSize))) fontSize -= 1
  if (!fitsWidth(text, fontSize)) {
    text = abbreviateLabel(value)
    fontSize = Math.min(RING_MAX_FONT, Math.floor(availableHeight / RING_LINE))
    while (fontSize > RING_MIN_FONT && !(fitsWidth(text, fontSize) && fitsHeight(fontSize))) fontSize -= 1
  }
  if (!fitsWidth(text, fontSize)) text = truncateToFit(text, fontSize, availableWidth)

  const textWidth = estimateTextWidth(text, fontSize)
  const subW = sublabel ? estimateTextWidth(sublabel, RING_SUB_FONT) : 0
  const twoLineHeight = fontSize * RING_LINE + RING_GAP + RING_SUB_FONT * RING_LINE
  const showSublabel = !!sublabel && subW <= availableWidth && twoLineHeight <= availableHeight
  return {
    fontSize, text, showSublabel, mode: 'center',
    availableWidth, availableHeight, textWidth,
    sublabelWidth: showSublabel ? subW : 0,
    blockHeight: showSublabel ? twoLineHeight : fontSize * RING_LINE,
  }
}
