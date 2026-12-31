import { palette } from './theme'
import type { FanMetrics } from './types'

// Fixed colors for fans beyond the four that use the theme's series colors
const extra = ['#e11d48', '#06b6d4', '#84cc16', '#f97316']

// SMC fan names carry the physical index, so the other fans keep their color and series when one briefly drops out.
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
