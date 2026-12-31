import { hueSat, palette, storedTheme } from './theme'
import { tr } from './i18n'
// Core groups come from the server's device.core_types (runs of cores in CPU index order).
// Nothing is assumed about how many core types there are or how they are ordered:
//   M1–M4          the E run first, then P
//   M5 Pro / Max   P (Performance) first, then S (Super); no E
//   M6             E, S and P; the index order does not follow performance
//   M1 / M2 Ultra  one E run per die, so one core type is not contiguous
// So a group records the CPU indices of its cores, not a start and a length.
import type { DeviceInfo } from './types'

export interface CoreGroup {
  /** Short label: P / E / S … */
  label: string
  /** sysctl name: Performance / Efficiency / Super … */
  name: string
  count: number
  /** perflevel index: 0 = fastest */
  level: number
  /** Index in per_core of the group's first core */
  start: number
  /** Indices in per_core of all the group's cores: ascending, not always contiguous */
  indices: number[]
}

/** Picks one group's entries from an array ordered by CPU index (per_core, per-core series). */
export function pick<T>(g: CoreGroup, arr: readonly T[]): T[] {
  return g.indices.filter((i) => i < arr.length).map((i) => arr[i])
}

const TONES: Record<string, 'green' | 'blue' | 'amber'> = { P: 'green', E: 'blue', S: 'amber' }
// The classic theme's per-core hue and saturation are hand-tuned; other themes derive them from the series color
const CLASSIC: Record<string, { hue: number; sat: number }> = {
  green: { hue: 158, sat: 55 }, blue: { hue: 217, sat: 72 }, amber: { hue: 32, sat: 80 }, violet: { hue: 262, sat: 60 },
}

// When two labels collide on one machine the server adds the level to the later one ("P1"),
// so fall back to the first letter. Unknown labels are violet.
export function coreStyle(label: string): { color: string; hue: number; sat: number } {
  const tone = TONES[label] ?? TONES[label[0]] ?? 'violet'
  const color = palette()[tone]
  if (storedTheme() === 'classic') return { color, ...CLASSIC[tone] }
  const { hue, sat } = hueSat(color)
  return { color, hue, sat: Math.min(sat, 80) }
}

/** One group per core type, ordered by first CPU index. coreN is the actual per_core length (0 = no data yet: use the declared counts). */
export function coreGroups(device: DeviceInfo | undefined | null, coreN: number): CoreGroup[] {
  const types = device?.core_types ?? []
  let raw: { label: string; name: string; count: number; level: number }[]
  if (types.length) {
    raw = types
  } else if (device) {
    // Server without core_types: assume E first, then P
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
    // A later run with the same level and label joins the existing group (the second E run of an Ultra)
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

/** Fastest first: the legend and chart order. */
export function byLevel(groups: CoreGroup[]): CoreGroup[] {
  return [...groups].sort((a, b) => a.level - b.level)
}

export function groupOf(groups: CoreGroup[], i: number): CoreGroup | undefined {
  return groups.find((g) => g.indices.includes(i))
}

/** E0 / P3 / S1: the number counts within the core type and continues across runs. */
export function coreLabel(groups: CoreGroup[], i: number): string {
  const g = groupOf(groups, i)
  return g ? `${g.label}${g.indices.indexOf(i)}` : `#${i}`
}

/** Lightness falls with the index within the core type, to tell the cores apart. */
export function coreColor(groups: CoreGroup[], i: number): string {
  const g = groupOf(groups, i)
  if (!g) return palette().violet
  const st = coreStyle(g.label)
  const n = Math.max(1, g.count - 1)
  const l = 68 - (g.indices.indexOf(i) / n) * 33
  return `hsl(${st.hue} ${st.sat}% ${l.toFixed(0)}%)`
}

/** "12 P + 4 E (16 total)" */
export function coresSummary(device: DeviceInfo | undefined | null): string {
  if (!device) return '—'
  const gs = byLevel(coreGroups(device, 0))
  const total = gs.reduce((s, g) => s + g.count, 0)
  return `${gs.map((g) => `${g.count} ${g.label}`).join(' + ')} ${tr(`(${total} total)`, `（共 ${total}）`)}`
}
