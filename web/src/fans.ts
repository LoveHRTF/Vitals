import { palette } from './theme'
import type { FanMetrics } from './types'

// 前四只风扇用界面风格的序列色，再多的沿用固定色
const extra = ['#e11d48', '#06b6d4', '#84cc16', '#f97316']

// SMC 名称包含物理编号。某只风扇短暂缺测时，其他曲线仍保持原来的颜色和序列。
export function fanSeries(fans: FanMetrics[]) {
  const { green, blue, amber, violet } = palette()
  const colors = [green, blue, amber, violet, ...extra]
  return fans.map((fan, i) => {
    const index = Number(/^Fan (\d+)$/.exec(fan.name)?.[1] ?? i)
    return {
      name: `fan.${index}.rpm`, label: fan.name, color: colors[index % colors.length],
      dash: index % 2 ? [5, 3] : undefined,
    }
  })
}
