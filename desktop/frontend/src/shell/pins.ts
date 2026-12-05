/** 置顶管理（本机保存，全局共享一份状态：左栏与各页面看到的是同一份） */
import { useCallback, useSyncExternalStore } from 'react'

export interface Pin {
  kind: 'page' | 'conversation'
  id: string
  label: string
}

export const PINS_STORAGE_KEY = 'crew.shell.pins.v1'
export const MAX_PINS = 8

function isPin(v: unknown): v is Pin {
  if (!v || typeof v !== 'object') return false
  const p = v as Record<string, unknown>
  return (p.kind === 'page' || p.kind === 'conversation') && typeof p.id === 'string' && typeof p.label === 'string'
}

const HIDDEN_PLACEHOLDER_PAGES = new Set(['conversations', 'delivery', 'channels', 'settings'])

function loadPins(): Pin[] {
  try {
    const raw = window.localStorage.getItem(PINS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid = parsed.filter(isPin)
    const cleaned = valid.filter((p) => !(p.kind === 'page' && HIDDEN_PLACEHOLDER_PAGES.has(p.id))).slice(0, MAX_PINS)
    if (cleaned.length !== valid.length) {
      window.localStorage.setItem(PINS_STORAGE_KEY, JSON.stringify(cleaned))
    }
    return cleaned
  } catch {
    return []
  }
}

let current: Pin[] | null = null
const listeners = new Set<() => void>()

function read(): Pin[] {
  if (current === null) current = loadPins()
  return current
}

function write(next: Pin[]) {
  current = next.slice(0, MAX_PINS)
  try {
    window.localStorage.setItem(PINS_STORAGE_KEY, JSON.stringify(current))
  } catch {
    // 本机存储不可用时静默降级为内存
  }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 测试或切换存储后重新从本机读取 */
export function reloadPins() {
  current = loadPins()
  listeners.forEach((l) => l())
}

export function usePins() {
  const pins = useSyncExternalStore(subscribe, read, read)

  const addPin = useCallback((pin: Pin): boolean => {
    const prev = read()
    if (prev.some((p) => p.kind === pin.kind && p.id === pin.id)) return true
    if (prev.length >= MAX_PINS) return false
    write([...prev, pin])
    return true
  }, [])

  const removePin = useCallback((kind: Pin['kind'], id: string) => {
    write(read().filter((p) => !(p.kind === kind && p.id === id)))
  }, [])

  const moveUp = useCallback((index: number) => {
    const prev = read()
    if (index <= 0 || index >= prev.length) return
    const next = [...prev]
    ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
    write(next)
  }, [])

  const moveDown = useCallback((index: number) => {
    const prev = read()
    if (index < 0 || index >= prev.length - 1) return
    const next = [...prev]
    ;[next[index], next[index + 1]] = [next[index + 1], next[index]]
    write(next)
  }, [])

  const isPinned = useCallback(
    (kind: Pin['kind'], id: string) => pins.some((p) => p.kind === kind && p.id === id),
    [pins],
  )

  return { pins, addPin, removePin, moveUp, moveDown, isPinned, canAddMore: pins.length < MAX_PINS }
}
