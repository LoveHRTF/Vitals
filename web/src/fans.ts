import type { FanMetrics } from './types'

const colors = ['#10b981', '#3b82f6', '#d97706', '#a855f7', '#e11d48', '#06b6d4', '#84cc16', '#f97316']

// SMC 名称包含物理编号。某只风扇短暂缺测时，其他曲线仍保持原来的颜色和序列。
export function fanSeries(fans: FanMetrics[]) {
  return fans.map((fan, i) => {
    const index = Number(/^Fan (\d+)$/.exec(fan.name)?.[1] ?? i)
    return {
      name: `fan.${index}.rpm`, label: fan.name, color: colors[index % colors.length],
      dash: index % 2 ? [5, 3] : undefined,
    }
  })
}
