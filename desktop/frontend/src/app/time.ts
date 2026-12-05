/**
 * 事件时间统一口径（依据 advisory-input/事件时间契约.md 与 XIE 20:05 补充）。
 *
 * 规则：
 * - 只格式化调用方给出的时间。缺时间或无法解析时返回 null，由调用方省略该时间，
 *   绝不借用其他事件的时间，也不回退到回读时间或文件修改时间。
 * - 一律按本机时区显示；跨日必须带日期；普通摘要到分。
 * - 需要分辨同一分钟内的先后时（领取 / 开工等有时间依据的事件）用 precision: 'second'。
 * - 更高精度的原值（UTC RFC3339，含小数秒）只放技术详情，用 formatEventTimeRaw 原样保留。
 * - 排序优先用事件自身时间；同秒或缺时间时用项目日志 event_seq；两者都没有时返回 0，保持原顺序。
 */

export type TimePrecision = 'minute' | 'second'

export interface EventTimeLike {
  /** 事件自身的 UTC RFC3339 时间 */
  at?: string | null
  /** 项目日志登记序号 */
  seq?: number | null
}

export function parseEventTime(value?: string | null): Date | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  const ms = Date.parse(trimmed)
  if (Number.isNaN(ms)) return null
  return new Date(ms)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export interface FormatEventTimeOptions {
  precision?: TimePrecision
  /** 用于判断是否跨日；默认当前时间 */
  now?: Date
}

export function formatEventTime(value?: string | null, options?: FormatEventTimeOptions): string | null {
  const date = parseEventTime(value)
  if (!date) return null
  const now = options?.now ?? new Date()
  const precision = options?.precision ?? 'minute'
  const clock =
    precision === 'second'
      ? `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
      : `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (sameDay) return clock
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

/** 技术详情用：原样返回持久记录的时间字符串，不做时区换算与截断。 */
export function formatEventTimeRaw(value?: string | null): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

export function sameMinute(a?: string | null, b?: string | null): boolean {
  const da = parseEventTime(a)
  const db = parseEventTime(b)
  if (!da || !db) return false
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate() &&
    da.getHours() === db.getHours() &&
    da.getMinutes() === db.getMinutes()
  )
}

/** 一组事件里若存在同分钟的两个有效时间，返回 'second'，否则返回基准精度。 */
export function pickPrecision(values: Array<string | null | undefined>, base: TimePrecision = 'minute'): TimePrecision {
  if (base === 'second') return 'second'
  const valid = values.map((value) => parseEventTime(value)).filter((date): date is Date => date !== null)
  for (let i = 0; i < valid.length; i += 1) {
    for (let j = i + 1; j < valid.length; j += 1) {
      if (sameMinute(valid[i].toISOString(), valid[j].toISOString())) return 'second'
    }
  }
  return 'minute'
}

/** 事件先后：先比事件时间，同秒或缺时间时比 event_seq，都不可靠时返回 0。 */
export function compareEventOrder(a: EventTimeLike, b: EventTimeLike): number {
  const ta = parseEventTime(a.at)
  const tb = parseEventTime(b.at)
  if (ta && tb && ta.getTime() !== tb.getTime()) return ta.getTime() - tb.getTime()
  if (typeof a.seq === 'number' && typeof b.seq === 'number' && a.seq !== b.seq) return a.seq - b.seq
  return 0
}

/** 核对视图：日期 + 时分秒 + 本机时区偏移，用于分辨同一分钟内的先后。 */
export function formatEventTimeDetail(value?: string | null): string | null {
  const date = parseEventTime(value)
  if (!date) return null
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const zone = `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${zone}`
}
