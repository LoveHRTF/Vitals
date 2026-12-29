// 核心类型分组：由服务端 device.core_types（sysctl hw.perflevelN.*，按 CPU 序号顺序）驱动。
// 不再假设「前 e 个是 E 核、其余是 P 核」——S+P 机型（无 E 核）会被标错。
import type { DeviceInfo } from './types'

export interface CoreGroup {
  /** 短标签：P / E / S … */
  label: string
  /** sysctl 原名：Performance / Efficiency / Super … */
  name: string
  count: number
  /** perflevel 序号：0 = 性能最高 */
  level: number
  /** 该组第一个核在 per_core 数组里的下标 */
  start: number
}

const STYLES: Record<string, { color: string; hue: number; sat: number }> = {
  P: { color: '#10b981', hue: 158, sat: 55 },
  E: { color: '#3b82f6', hue: 217, sat: 72 },
  S: { color: '#d97706', hue: 32, sat: 80 },
}
const OTHER = { color: '#8b5cf6', hue: 262, sat: 60 }

export function coreStyle(label: string) {
  return STYLES[label] ?? OTHER
}

/** 按 CPU 序号顺序的分组；coreN = per_core 实际长度（0 = 还没数据，按声明的数量） */
export function coreGroups(device: DeviceInfo | undefined | null, coreN: number): CoreGroup[] {
  const types = device?.core_types ?? []
  let raw: { label: string; name: string; count: number; level: number }[]
  if (types.length) {
    raw = types
  } else if (device) {
    // 旧服务端（没有 core_types）：沿用 E 在前、P 在后的旧约定
    const e = device.cores.e
    const p = coreN > 0 ? Math.max(0, coreN - e) : device.cores.p
    raw = [
      { label: 'E', name: 'Efficiency', count: e, level: 1 },
      { label: 'P', name: 'Performance', count: p, level: 0 },
    ]
  } else {
    raw = coreN > 0 ? [{ label: 'CPU', name: 'CPU', count: coreN, level: 0 }] : []
  }
  const out: CoreGroup[] = []
  let start = 0
  for (const t of raw) {
    if (t.count <= 0) continue
    out.push({ ...t, start })
    start += t.count
  }
  return out
}

/** 性能从高到低排（图例/图表顺序） */
export function byLevel(groups: CoreGroup[]): CoreGroup[] {
  return [...groups].sort((a, b) => a.level - b.level)
}

export function groupOf(groups: CoreGroup[], i: number): CoreGroup | undefined {
  return groups.find((g) => i >= g.start && i < g.start + g.count)
}

/** 第 i 个核的标签：E0 / P3 / S1 */
export function coreLabel(groups: CoreGroup[], i: number): string {
  const g = groupOf(groups, i)
  return g ? `${g.label}${i - g.start}` : `#${i}`
}

/** 同类型内按核序号递减亮度以区分 */
export function coreColor(groups: CoreGroup[], i: number): string {
  const g = groupOf(groups, i)
  if (!g) return OTHER.color
  const st = coreStyle(g.label)
  const n = Math.max(1, g.count - 1)
  const l = 68 - ((i - g.start) / n) * 33
  return `hsl(${st.hue} ${st.sat}% ${l.toFixed(0)}%)`
}

/** "12 P + 4 E（共 16）" */
export function coresSummary(device: DeviceInfo | undefined | null): string {
  if (!device) return '—'
  const gs = byLevel(coreGroups(device, 0))
  const total = gs.reduce((s, g) => s + g.count, 0)
  return `${gs.map((g) => `${g.count} ${g.label}`).join(' + ')}（共 ${total}）`
}
