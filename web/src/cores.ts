import { hueSat, palette, storedTheme } from './theme'
import { tr } from './i18n'
// 核心类型分组：由服务端 device.core_types（按 CPU 序号顺序的连续段）驱动。
// 不假设有几种核心、也不假设它们怎么排：
//   M1–M4          E 段在前、P 段在后
//   M5 Pro / Max   P（Performance）在前、S（Super）在后，没有 E
//   M6             E、S、P 三种，序号不按性能高低排
//   M1 / M2 Ultra  每个 die 各有一段 E —— 同一种核心在序号上不连续
// 所以一个分组记的是「这种核心占了哪些 CPU 序号」，而不是「从第几个开始连续几个」。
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
  /** 该组全部核在 per_core 数组里的下标（升序；不一定连续） */
  indices: number[]
}

/** 取出某一组的各核数据（per_core、逐核序列等按 CPU 序号排的数组） */
export function pick<T>(g: CoreGroup, arr: readonly T[]): T[] {
  return g.indices.filter((i) => i < arr.length).map((i) => arr[i])
}

// 核心类型 → 界面风格里的哪个序列色
const TONES: Record<string, 'green' | 'blue' | 'amber'> = { P: 'green', E: 'blue', S: 'amber' }
// 默认风格下逐核心曲线的色相 / 饱和度是手调的，其余风格从序列色算
const CLASSIC: Record<string, { hue: number; sat: number }> = {
  green: { hue: 158, sat: 55 }, blue: { hue: 217, sat: 72 }, amber: { hue: 32, sat: 80 }, violet: { hue: 262, sat: 60 },
}

// 同一台机器上标签撞了（服务端会给后一个加级号，如 "P1"）→ 按首字母取色；都不认识的用紫色
export function coreStyle(label: string): { color: string; hue: number; sat: number } {
  const tone = TONES[label] ?? TONES[label[0]] ?? 'violet'
  const color = palette()[tone]
  if (storedTheme() === 'classic') return { color, ...CLASSIC[tone] }
  const { hue, sat } = hueSat(color)
  return { color, hue, sat: Math.min(sat, 80) }
}

/** 每种核心一组，按首次出现的 CPU 序号排；coreN = per_core 实际长度（0 = 还没数据，按声明的数量） */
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
    const idx = Array.from({ length: t.count }, (_, k) => start + k)
    // 同一级、同一标签的后续段并进已有的组（Ultra 的第二段 E）
    const prev = out.find((g) => g.level === t.level && g.label === t.label)
    if (prev) {
      prev.indices.push(...idx)
      prev.count += t.count
    } else {
      out.push({ ...t, start, indices: idx })
    }
    start += t.count
  }
  return out
}

/** 性能从高到低排（图例/图表顺序） */
export function byLevel(groups: CoreGroup[]): CoreGroup[] {
  return [...groups].sort((a, b) => a.level - b.level)
}

export function groupOf(groups: CoreGroup[], i: number): CoreGroup | undefined {
  return groups.find((g) => g.indices.includes(i))
}

/** 第 i 个核的标签：E0 / P3 / S1（同类型内的序号，跨段连续编号） */
export function coreLabel(groups: CoreGroup[], i: number): string {
  const g = groupOf(groups, i)
  return g ? `${g.label}${g.indices.indexOf(i)}` : `#${i}`
}

/** 同类型内按核序号递减亮度以区分 */
export function coreColor(groups: CoreGroup[], i: number): string {
  const g = groupOf(groups, i)
  if (!g) return palette().violet
  const st = coreStyle(g.label)
  const n = Math.max(1, g.count - 1)
  const l = 68 - (g.indices.indexOf(i) / n) * 33
  return `hsl(${st.hue} ${st.sat}% ${l.toFixed(0)}%)`
}

/** "12 P + 4 E（共 16）" */
export function coresSummary(device: DeviceInfo | undefined | null): string {
  if (!device) return '—'
  const gs = byLevel(coreGroups(device, 0))
  const total = gs.reduce((s, g) => s + g.count, 0)
  return `${gs.map((g) => `${g.count} ${g.label}`).join(' + ')} ${tr(`(${total} total)`, `（共 ${total}）`)}`
}
